import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  cloneState,
  keepPeak,
  keepRun,
  keptRunKey,
  printOf,
  pruneKept,
  storedPeak,
  sussEnvironment,
  useKept,
} from "./keptMainRuns.mjs";

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "kept-main-"));
}

function gitRepo() {
  const dir = tempDir();
  const git = (...args) => spawnSync("git", ["-C", dir, ...args]);
  git("init", "-q");
  fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");
  fs.writeFileSync(path.join(dir, "app.ts"), "export const a = 1;\n");
  git("add", "-A");
  git(
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.com",
    "commit",
    "-q",
    "-m",
    "one",
  );
  return dir;
}

test("a clone with nothing changed lists nothing", () => {
  assert.deepEqual(cloneState(gitRepo()), []);
});

test("an edit, an untracked file and an installed dependency each change the clone's state", () => {
  const dir = gitRepo();
  const clean = keptRunKey({ state: cloneState(dir) });

  fs.writeFileSync(path.join(dir, "app.ts"), "export const a = 2;\n");
  const edited = keptRunKey({ state: cloneState(dir) });
  fs.mkdirSync(path.join(dir, "src", "deep"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "deep", "new.ts"), "x\n");
  const untracked = keptRunKey({ state: cloneState(dir) });
  fs.mkdirSync(path.join(dir, "node_modules", "lib"), { recursive: true });
  fs.writeFileSync(path.join(dir, "node_modules", "lib", "index.d.ts"), "x\n");
  const installed = keptRunKey({ state: cloneState(dir) });

  assert.equal(new Set([clean, edited, untracked, installed]).size, 4);
  assert.ok(
    cloneState(dir).some((line) => line.startsWith("src/deep/new.ts ")),
  );
});

test("a changed script gives another print, and the same text gives the same one", () => {
  const script = path.join(tempDir(), "check.mjs");
  fs.writeFileSync(script, "one");
  const before = printOf([script]);
  fs.writeFileSync(script, "two");
  const after = printOf([script]);
  fs.writeFileSync(script, "one");

  assert.notEqual(before, after);
  assert.equal(printOf([script]), before);
});

test("only SUSS_ variables count toward the key", () => {
  assert.deepEqual(
    sussEnvironment({ SUSS_B: "2", PATH: "/bin", SUSS_A: "1" }),
    { SUSS_A: "1", SUSS_B: "2" },
  );
});

test("a kept run comes back as runOnce would give it, copied to the new output", () => {
  const root = tempDir();
  const outDir = tempDir();
  const first = path.join(outDir, "first.json");
  fs.writeFileSync(first, '{"summaries":[]}');
  const errors = ["src/a.ts: boom"];
  const run = {
    outFile: first,
    wallMs: 1500,
    peakBytes: 42,
    summaries: 0,
    errors,
  };
  const where = { root, print: "abc", slug: "app", key: "k".repeat(64) };

  assert.equal(
    useKept({ ...where, outFile: path.join(outDir, "x.json") }),
    null,
  );
  keepRun({ ...where, run });
  const second = path.join(outDir, "main", "app.json");
  const kept = useKept({ ...where, outFile: second });

  assert.equal(kept.kept, true);
  assert.equal(kept.wallMs, 1500);
  assert.equal(kept.exit, 0);
  assert.deepEqual(kept.errors, errors);
  assert.equal(fs.readFileSync(second, "utf8"), '{"summaries":[]}');
  assert.equal(
    useKept({ ...where, key: "j".repeat(64), outFile: second }),
    null,
  );
});

test("pruning keeps the current build and the most recently used others", () => {
  const root = tempDir();
  const ages = { old: 1000, older: 500, recent: 3000, current: 1 };
  for (const [name, seconds] of Object.entries(ages)) {
    fs.mkdirSync(path.join(root, name));
    fs.utimesSync(path.join(root, name), seconds, seconds);
  }

  const removed = pruneKept({ root, print: "current", builds: 3 });

  assert.deepEqual(removed.sort(), ["older"]);
  assert.deepEqual(fs.readdirSync(root).sort(), ["current", "old", "recent"]);
});

test("an input's stored memory is the most any main build's run needed", () => {
  const root = tempDir();
  const outFile = path.join(tempDir(), "out.json");
  fs.writeFileSync(outFile, "[]");
  const keep = (print, slug, peakBytes) =>
    keepRun({
      root,
      print,
      slug,
      key: "a".repeat(64),
      run: { outFile, wallMs: 1, peakBytes, summaries: 0 },
    });

  assert.equal(
    storedPeak({ root: path.join(root, "none"), slug: "app" }),
    null,
  );
  keep("one", "app", 10);
  keep("two", "app", 30);
  keep("two", "app-web", 90);
  keep("two", "unmeasured", null);
  assert.equal(storedPeak({ root, slug: "app" }), 30);
  assert.equal(storedPeak({ root, slug: "unmeasured" }), null);

  keepPeak({ root, slug: "app", peakBytes: 40 });
  keepPeak({ root, slug: "unmeasured", peakBytes: 5 });
  assert.equal(storedPeak({ root, slug: "app" }), 40);
  assert.equal(storedPeak({ root, slug: "unmeasured" }), 5);

  pruneKept({ root, print: "two", builds: 1 });
  assert.deepEqual(fs.readdirSync(root).sort(), [
    "app.peak.json",
    "two",
    "unmeasured.peak.json",
  ]);
});

test("a kept run says whether other apps ran beside it", () => {
  const root = tempDir();
  const outFile = path.join(tempDir(), "out.json");
  fs.writeFileSync(outFile, "[]");
  const where = { root, print: "abc", key: "k".repeat(64) };
  const run = { outFile, wallMs: 1, peakBytes: 2, summaries: 0 };

  keepRun({ ...where, slug: "alone", run });
  keepRun({ ...where, slug: "beside", run: { ...run, besideOthers: true } });

  assert.equal(
    useKept({ ...where, slug: "alone", outFile }).besideOthers,
    false,
  );
  assert.equal(
    useKept({ ...where, slug: "beside", outFile }).besideOthers,
    true,
  );
});
