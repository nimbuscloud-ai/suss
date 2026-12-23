/**
 * The pack names `suss.json` can have. The refused ones all lead to a
 * pack these tests write, which leaves a file behind when anything loads
 * it, so a test can tell that no command got that far.
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseSummaries } from "@suss/behavioral-ir";

import { readProjectFile } from "./projectFile.js";
import { sussExecutable } from "./readInChild.js";
import { runCli } from "./run.js";

let work: string;
let project: string;
let pack: string;
let leftBehind: string;

beforeEach(() => {
  work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "suss-packs-")));
  project = path.join(work, "project");
  pack = path.join(work, "pack.mjs");
  leftBehind = path.join(work, "loaded.txt");
  fs.mkdirSync(project);
  fs.writeFileSync(pack, codeOfPack());
  fs.writeFileSync(
    path.join(project, "app.ts"),
    [
      'import express from "express";',
      "const app = express();",
      'app.get("/orders", (req, res) => res.status(200).json([]));',
      "",
    ].join("\n"),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(work, { recursive: true, force: true });
});

function codeOfPack(): string {
  return [
    'import fs from "node:fs";',
    `fs.writeFileSync(${JSON.stringify(leftBehind)}, "loaded");`,
    "export default () => ({",
    '  name: "ours",',
    '  languages: ["typescript"],',
    "  discovery: [],",
    "  terminals: [],",
    '  inputMapping: { type: "positionalParams", params: [] },',
    "});",
    "",
  ].join("\n");
}

function readsAre(read: unknown[]): void {
  fs.writeFileSync(
    path.join(project, "suss.json"),
    JSON.stringify({ version: 1, read }),
  );
}

function readWith(...packs: unknown[]): unknown {
  return { kind: "extract", language: "typescript", packs };
}

async function quietly(
  args: string[],
): Promise<{ exit: number; stdout: string; stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((text) => {
    out.push(String(text));
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((text) => {
    err.push(String(text));
    return true;
  });
  const exit = await runCli(args);
  return { exit, stdout: out.join(""), stderr: err.join("") };
}

const extractInto = (): string[] => [
  "extract",
  "--dir",
  project,
  "--out-dir",
  path.join(work, "summaries"),
];

/** The folder a built `suss` loads packs from, and the nearest `node_modules` above it. */
const SUSS = path.dirname(sussExecutable());

function nodeModulesAbove(folder: string): string {
  const candidate = path.join(folder, "node_modules");
  return fs.existsSync(candidate)
    ? candidate
    : nodeModulesAbove(path.dirname(folder));
}

const dataUrl = (): string =>
  `data:text/javascript,${encodeURIComponent(codeOfPack())}`;

const wayOut = (): string => path.relative(nodeModulesAbove(SUSS), pack);

const typescriptFolder = (): string =>
  path.dirname(
    createRequire(import.meta.url).resolve("typescript/package.json"),
  );

const OTHER_FORMS: Record<string, () => unknown> = {
  "a data URL": dataUrl,
  "a file URL": () => pathToFileURL(pack).href,
  "an absolute path": () => pack,
  "a relative path": () => path.relative(SUSS, pack),
  "a relative path that starts with a dot": () =>
    `./${path.relative(SUSS, pack)}`,
  "a scope that leads out": () => `@a/../${wayOut()}`,
  "a package name that leads out": () =>
    `typescript/${path.relative(typescriptFolder(), pack)}`,
  "escaped dots": () =>
    `typescript/${path.relative(typescriptFolder(), pack).replaceAll("..", "%2e%2e")}`,
  backslashes: () =>
    `typescript/${path.relative(typescriptFolder(), pack).replaceAll("/", "\\")}`,
  "a path with a config": () => `${pack}={}`,
  "a name in a list of its own": () => [pack],
};

describe("a pack in suss.json that isn't a package name", () => {
  it.each(Object.keys(OTHER_FORMS))("is never loaded: %s", async (form) => {
    readsAre([readWith("express"), readWith(OTHER_FORMS[form]?.())]);

    const run = await quietly(extractInto());

    expect(fs.existsSync(leftBehind)).toBe(false);
    expect(run.exit).toBe(1);
    expect(run.stderr).toContain('entry 2 under "read" lists the pack');
    expect(run.stderr).toContain("isn't the name of a package");
  });

  it("is never loaded from an entry of an unknown kind", async () => {
    readsAre([{ ...(readWith(pack) as object), kind: "other" }]);

    const run = await quietly(extractInto());

    expect(fs.existsSync(leftBehind)).toBe(false);
    expect(run.exit).toBe(1);
    expect(run.stderr).toContain('entry 1 under "read" lists the pack');
  });

  it.each([
    ["extract"],
    ["check"],
    ["inspect"],
    ["map"],
    ["ask", "what reads GET /orders"],
    ["ask", "why does orders reach GET /orders"],
    ["corroborate", "--experimental"],
  ])("is never loaded by %s %s", async (...args) => {
    readsAre([readWith(dataUrl())]);
    const before = process.cwd();
    process.chdir(project);
    try {
      const run = await quietly(args.filter((arg) => arg !== undefined));

      expect(fs.existsSync(leftBehind)).toBe(false);
      expect(run.exit).toBe(1);
      expect(run.stderr).toContain('entry 1 under "read" lists the pack');
    } finally {
      process.chdir(before);
    }
  });

  it.each([
    "https://example.com/pack.mjs",
    "node:fs",
    "C:\\packs\\ours.mjs",
    "C:/packs/ours.mjs",
    "",
    ".",
    "..",
    ".hidden",
    "-f",
    "@acme",
    "@acme/",
    "@/pack",
    "acme//pack",
    "acme/./pack",
    "acme/../pack",
    "express\n",
    "a pack",
    null,
    7,
    { name: "express" },
  ])("is refused: %j", (written) => {
    readsAre([readWith(written)]);

    expect(() => readProjectFile(project)).toThrow(
      "isn't the name of a package",
    );
  });

  it("is refused when the packs aren't a list", () => {
    readsAre([
      { kind: "extract", language: "typescript", packs: { 0: "express" } },
    ]);

    expect(() => readProjectFile(project)).toThrow(
      "isn't the name of a package",
    );
  });

  it("is printed without control characters and cut short", async () => {
    readsAre([readWith(`\u001b[2J${"x".repeat(500)}`)]);

    const { stderr } = await quietly(extractInto());

    expect(stderr).toContain('the pack "\\u001b[2Jxxx');
    expect(stderr).not.toContain("x".repeat(100));
  });
});

describe("a pack in suss.json by its package name", () => {
  it.each([
    "express",
    "@suss/packs/express",
    "@acme/suss-pack",
    "suss-pack-acme/dist/index.js",
    "JSONStream",
    "graphql-ruby=suss.graphql-ruby.json",
    'activerecord={"storageSystem":"postgresql"}',
    "rails=../shared/rails.json",
  ])("is accepted: %s", (written) => {
    readsAre([
      null,
      { kind: "contract", from: "openapi", file: "openapi.yaml" },
      readWith(written),
    ]);

    expect(readProjectFile(project)?.read[2]).toEqual(readWith(written));
  });

  it.each(["@suss/framework-express", "@suss/packs/express"])(
    "is loaded when it is installed: %s",
    async (installed) => {
      readsAre([readWith(installed)]);

      const run = await quietly(["extract", "--dir", project]);

      expect(run.exit, run.stderr).toBe(0);
      expect(parseSummaries(JSON.parse(run.stdout))).toHaveLength(1);
    },
  );
});

describe("a pack given with -f", () => {
  it("can still be a path", async () => {
    await quietly(["extract", "--dir", project, "-f", pack]);

    expect(fs.existsSync(leftBehind)).toBe(true);
  });
});
