/**
 * Runs `extract` before and after an edit to a small project, with an empty
 * cache and with one filled on the other side of the edit.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { vi } from "vitest";

import { restoreCacheDir, setCacheDir } from "../cacheDirFlag.js";
import { extractToOutput } from "../extract.js";
import { readSummaries } from "../summaryFile.js";
import { packagesSettled } from "./packagesSettled.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { ExtractOptions } from "../extract.js";

/** Each file's text, or null for a file that isn't there. */
export type Files = Readonly<Record<string, string | null>>;

export type Direction = "made" | "undone";

export interface Change {
  /** What the project has besides `PROJECT`, before and after the edit. */
  readonly files?: Files;
  readonly before: Files;
  readonly after: Files;
  /** The packs both runs use, when they aren't the shop's own. */
  readonly packs?: readonly string[];
  /** The folder both runs read, when it isn't the whole project. */
  readonly folder?: string;
  /**
   * The reason suss gives for a cache miss, such as `packages-changed`,
   * when a run after this edit is right to read everything again.
   */
  readonly startsOver?: string;
}

export interface Run {
  readonly text: string;
  /** What the run said it did with the cache: hit, partial or miss. */
  readonly cache: string | undefined;
  /** Why it was a miss, or undefined when it wasn't one. */
  readonly missReason: string | undefined;
  /** How many files a partial run read again. */
  readonly readAgain: number;
  /** The same file as `text`, read back, with what it shares written out. */
  readonly summaries: readonly BehavioralSummary[];
  /** What the run printed about files the tsconfig leaves out. */
  readonly leftOut: readonly string[];
}

export interface BothWays {
  readonly empty: { readonly before: Run; readonly after: Run };
  /** `again` is the edit made once more, over the cache that the run after undoing it wrote. */
  readonly reused: Readonly<Record<Direction | "again", Run>>;
}

export const json = (value: unknown): string => `${JSON.stringify(value)}\n`;

export const compilerOptions = {
  target: "ES2022",
  module: "ESNext",
  moduleResolution: "Bundler",
  strict: true,
  noEmit: true,
  types: [],
};

/** A shop with one router, mounted in another file. */
export const PROJECT: Files = {
  "package.json": json({
    name: "shop",
    private: true,
    dependencies: { express: "^4.18.2" },
  }),
  "tsconfig.json": json({ compilerOptions, include: ["src"] }),
  "src/orders.ts": `import { Router } from "express";
export const orders = Router();
orders.get("/orders/:id", (req, res) => {
  res.status(200).json({ id: req.params.id });
});
`,
  "src/app.ts": `import express from "express";
import { orders } from "./orders";
const app = express();
app.use(orders);
app.listen(3000);
`,
};

const REPO_MODULES = path.resolve(__dirname, "../../../../node_modules");
const PACKS = ["express", "fetch", "node"];

const roots: string[] = [];
const cacheDirBefore = process.env.SUSS_CACHE_DIR;

export function removeProjects(): void {
  restoreCacheDir(cacheDirBefore);
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** `linked` is the packages of this repository's own that the project uses. */
export function projectFor(
  change: Change,
  linked: readonly string[] = ["express"],
): string {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-partial-")),
  );
  roots.push(root);
  const shop = path.join(root, "shop");
  writeInto(shop, { ...PROJECT, ...change.files, ...change.before });
  installInto(shop, linked);
  return root;
}

export function gitIn(shop: string, ...args: string[]): void {
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd: shop, stdio: "ignore" },
  );
}

/** Makes the shop a repository with one commit. */
export function commitShop(shop: string): void {
  writeInto(shop, { ".gitignore": "node_modules\n" });
  gitIn(shop, "init", "-q");
  gitIn(shop, "add", ".");
  gitIn(shop, "commit", "-qm", "first");
}

/** Commits the shop and checks it out again in `folder`, as a second worktree. */
export function secondWorktree(root: string, folder: string): string {
  const shop = path.join(root, "shop");
  const second = path.join(root, folder);
  commitShop(shop);
  gitIn(shop, "worktree", "add", "-q", second);
  installInto(second, ["express"]);
  return second;
}

function installInto(shop: string, linked: readonly string[]): void {
  fs.mkdirSync(path.join(shop, "node_modules", "@shop"), { recursive: true });
  for (const name of linked) {
    fs.symlinkSync(
      path.join(REPO_MODULES, name),
      path.join(shop, "node_modules", name),
    );
  }
  if (fs.existsSync(path.join(shop, "packages", "parcels"))) {
    fs.symlinkSync(
      path.join(shop, "packages", "parcels"),
      path.join(shop, "node_modules", "@shop", "parcels"),
    );
  }
}

interface RunOptions extends Pick<ExtractOptions, "gaps" | "kept"> {
  /** The checkout of the shop to read, when it isn't the first one. */
  readonly checkout?: string;
  /** The folder to read, when it isn't the whole checkout. */
  readonly folder?: string;
}

/** Reads the shop over the cache in this folder, and writes the output beside that. */
export async function runIn(
  root: string,
  cache: string,
  packs: readonly string[] = PACKS,
  { checkout = "shop", folder = "", ...options }: RunOptions = {},
): Promise<Run> {
  await packagesSettled();
  setCacheDir(path.join(root, cache));
  const output = path.join(root, `${cache}.json`);
  const tsconfig = path.join(root, checkout, "tsconfig.json");
  const said: string[] = [];
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation((one) => {
    said.push(String(one));
    return true;
  });
  try {
    await extractToOutput({
      dir: path.join(root, checkout, folder),
      ...(fs.existsSync(tsconfig) ? { tsconfig } : {}),
      frameworks: [...packs],
      output,
      timing: true,
      ...options,
    });
  } finally {
    stderr.mockRestore();
  }
  return {
    text: fs.readFileSync(output, "utf8"),
    cache: /cache: (\w+)/.exec(said.join(""))?.[1],
    missReason: /cache: miss \(([\w-]+)\)/.exec(said.join(""))?.[1],
    readAgain: Number(/(\d+) re-extracted/.exec(said.join(""))?.[1] ?? 0),
    summaries: readSummaries(output),
    leftOut: [...said.join("").matchAll(/^ *left-out +(.*)$/gm)].map(
      ([, line]) => line ?? "",
    ),
  };
}

/** Makes the edit and undoes it, each time over a cache filled before it, and then makes it again. */
export async function runBothWays(
  change: Change,
  linked?: readonly string[],
): Promise<BothWays> {
  const root = projectFor(change, linked);
  const shop = path.join(root, "shop");
  const { folder = "" } = change;
  const run = (cache: string): Promise<Run> =>
    runIn(root, cache, change.packs, { folder });
  const before = await run("filled-before");
  writeInto(shop, change.after);
  const after = await run("filled-after");
  const made = await run("filled-before");
  writeInto(shop, change.before);
  const undone = await run("filled-after");
  writeInto(shop, change.after);
  const again = await run("filled-after");
  const reused = { made, undone, again };
  refuseUnusedCache(reused, change.startsOver);
  return { empty: { before, after }, reused };
}

/**
 * A run that reads everything again always agrees with one that had an
 * empty cache. So a case whose cache was never used proves nothing, and
 * with the cache off every case would pass that way.
 */
function refuseUnusedCache(
  reused: BothWays["reused"],
  startsOver: string | undefined,
): void {
  const missed = Object.entries(reused).filter(
    ([, { cache }]) => cache !== "partial" && cache !== "hit",
  );
  const unexpected = missed.filter(
    ([, { missReason }]) =>
      startsOver === undefined || missReason !== startsOver,
  );
  if (unexpected.length > 0) {
    const runs = unexpected.map(
      ([name, { cache, missReason }]) =>
        `${name}: ${cache ?? "no cache line"} (${missReason ?? "no reason"})`,
    );
    throw new Error(
      `These runs should have reused the cache and didn't: ${runs.join(", ")}. If starting over is right after this edit, give the reason in \`startsOver\`.`,
    );
  }
  if (startsOver !== undefined && missed.length === 0) {
    throw new Error(
      `The case says that a run starts over (${startsOver}), and every run reused the cache.`,
    );
  }
}

export function writeInto(root: string, files: Files): void {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name);
    if (text === null) {
      fs.rmSync(file, { force: true });
      continue;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}
