/**
 * A cached run after somebody changed which JavaScript a run reads next to
 * a tsconfig. It has to say what a run with an empty cache says. A run from
 * source declines to cache, so `../version.js` is mocked here.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTypeScriptAdapter } from "../adapter.js";

vi.mock("../version.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../version.js")>()),
  declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
}));

import type { CacheDiagnostic, PatternPack } from "@suss/extractor";
import type { JavaScriptOutside } from "./javascriptLeftOut.js";

const pack: PatternPack = {
  name: "test-javascript-outside",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    { kind: "handler", match: { type: "namedExport", names: ["get"] } },
  ],
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
  ],
  inputMapping: { type: "positionalParams", params: [] },
};

let dir: string;

beforeEach(() => {
  dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-javascript-cache-")),
  );
  write({
    "package.json": { name: "gadgets", main: "server.js" },
    "tsconfig.json": {},
    "src/health.ts": "export function get() { return 1; }",
    "server.js": "export function get() { return 2; }",
  });
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function write(files: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      typeof value === "string" ? value : JSON.stringify(value),
    );
  }
}

interface Run {
  files: string[];
  summaries: unknown[];
  outside: JavaScriptOutside | undefined;
  cache: CacheDiagnostic["kind"] | undefined;
}

async function run(cached: boolean): Promise<Run> {
  const caches: CacheDiagnostic[] = [];
  const reads: JavaScriptOutside[] = [];
  const summaries = await createTypeScriptAdapter({
    tsConfigFilePath: path.join(dir, "tsconfig.json"),
    projectRoot: dir,
    frameworks: [pack],
    cacheDir: cached ? path.join(dir, ".suss", "cache") : null,
    onCacheDiagnostic: (diagnostic) => caches.push(diagnostic),
    onTsconfigRead: (read) => reads.push(read.javascriptOutside),
  }).extractAll();
  expect(reads).toHaveLength(1);
  return {
    files: summaries
      .map(({ location }) => path.relative(dir, location.file))
      .sort(),
    summaries,
    outside: reads[0],
    cache: caches.at(-1)?.kind,
  };
}

async function runAfter(change: Record<string, unknown>): Promise<Run> {
  const before = await run(true);
  expect(before.files).toEqual(["server.js", "src/health.ts"]);
  expect(before.outside?.read?.summary.count).toBe(1);

  write(change);
  const after = await run(true);
  const cold = await run(false);
  expect(after.summaries).toEqual(cold.summaries);
  expect(after.outside).toEqual(cold.outside);
  return after;
}

describe("a cached run in a project with JavaScript outside its tsconfig", () => {
  it("gets the adapter's read of the tsconfig when nothing changed", async () => {
    const { cache, files, outside } = await runAfter({});

    expect(cache).toBe("hit");
    expect(files).toEqual(["server.js", "src/health.ts"]);
    expect(outside?.read?.summary.count).toBe(1);
  });

  it("reads a new JavaScript file and counts it", async () => {
    const { cache, files, outside } = await runAfter({
      "parts.js": "export function get() { return 3; }",
    });

    expect(cache).not.toBe("hit");
    expect(files).toEqual(["parts.js", "server.js", "src/health.ts"]);
    expect(outside?.read?.summary.count).toBe(2);
  });

  it.each([
    [
      "allowJs false is written into the tsconfig",
      { "tsconfig.json": { compilerOptions: { allowJs: false } } },
      { count: 1, allowJs: false },
    ],
    [
      "its exclude matches the file",
      { "tsconfig.json": { exclude: ["server.js"] } },
      { count: 1, excluded: 1 },
    ],
    [
      "package.json doesn't point to the file any more",
      { "package.json": { name: "gadgets" } },
      { count: 1 },
    ],
    [
      "a build tool wrote over the file",
      { "server.js": `export function get(){${"f(t=>t.id);".repeat(99)}}` },
      null,
    ],
  ])("drops the JavaScript once %s", async (_when, change, leftOut) => {
    const { files, outside } = await runAfter(change);

    expect(files).toEqual(["src/health.ts"]);
    expect(outside?.read).toBeNull();
    if (leftOut === null) {
      expect(outside?.leftOut).toBeNull();
    } else {
      expect(outside?.leftOut).toMatchObject(leftOut);
    }
  });
});
