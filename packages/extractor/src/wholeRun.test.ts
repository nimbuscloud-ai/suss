import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NOTHING_UNREAD } from "./runUnread.js";
import { noopTimer } from "./timing.js";
import { wholeRun } from "./wholeRun.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { AdapterStamp } from "./adapterStamp.js";
import type { WholeRunCacheOptions, WholeRunInput } from "./wholeRun.js";

const SUMMARY: BehavioralSummary = {
  kind: "library",
  location: { file: "a.go", range: { start: 1, end: 1 }, exportName: "x" },
  identity: { name: "x", exportPath: ["x"], boundaryBinding: null },
  inputs: [],
  transitions: [],
  gaps: [],
  confidence: { source: "inferred_static", level: "high" },
};

/** A stamp for a built adapter, or for one run from source. */
function stampOf(built: boolean): AdapterStamp {
  return {
    codeStamp: () => ({ kind: "bundle", hash: "one" }),
    packsDigest: (packs) =>
      packs.map(({ name, version }) => `${name}@${version}`).join(),
    declineWhenRunFromSource: (cacheDir) => (built ? cacheDir : null),
  };
}

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-whole-run-"));
  fs.writeFileSync(path.join(root, "a.go"), "package a\n");
  fs.writeFileSync(path.join(root, "go.mod"), "module a\n");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** Runs once, and says how many times the project was read and what the cache decided. */
async function runOnce(
  change: Partial<WholeRunInput> = {},
  options: WholeRunCacheOptions = {},
  { keep = true, summaries = [SUMMARY] } = {},
) {
  let reads = 0;
  const decided: string[] = [];
  const result = await wholeRun(
    {
      cacheDir: path.join(root, "cache"),
      onCacheDiagnostic: ({ kind }) => decided.push(kind),
      ...options,
    },
    {
      stamp: stampOf(true),
      root,
      files: [path.join(root, "a.go")],
      manifests: [path.join(root, "go.mod")],
      packs: [{ name: "gin" }],
      gapHandling: undefined,
      ...change,
    },
    noopTimer(),
    async () => {
      reads += 1;
      return { result: { summaries, unread: NOTHING_UNREAD }, keep };
    },
  );
  return { summaries: result.summaries, reads, decided };
}

describe("a run the cache keeps whole", () => {
  it("is read once while nothing changes", async () => {
    expect((await runOnce()).decided).toEqual(["miss"]);
    const again = await runOnce();
    expect(again).toMatchObject({ reads: 0, decided: ["hit"] });
    expect(again.summaries).toEqual([SUMMARY]);
  });

  it("is read again after an edit to a source file or a manifest", async () => {
    await runOnce();
    fs.writeFileSync(path.join(root, "a.go"), "package a // edited\n");
    expect((await runOnce()).reads).toBe(1);
    fs.writeFileSync(path.join(root, "go.mod"), "module other\n");
    expect((await runOnce()).reads).toBe(1);
    expect((await runOnce()).reads).toBe(0);
  });

  it("isn't read again when only a file's time moved", async () => {
    await runOnce();
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(path.join(root, "a.go"), later, later);
    expect(await runOnce()).toMatchObject({ reads: 0, decided: ["hit"] });
  });

  it("isn't kept when the adapter says so, or when it found nothing", async () => {
    await runOnce({}, {}, { keep: false });
    expect((await runOnce({}, {}, { summaries: [] })).reads).toBe(1);
    expect((await runOnce()).reads).toBe(1);
  });

  it("isn't looked up with the cache off, or by an adapter run from source", async () => {
    await runOnce();
    const off = await runOnce({}, { cacheDir: null });
    expect(off).toMatchObject({ reads: 1, decided: [] });
    const fromSource = await runOnce({ stamp: stampOf(false) });
    expect(fromSource).toMatchObject({ reads: 1, decided: [] });
  });
});
