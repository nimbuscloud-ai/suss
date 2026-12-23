import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import {
  copyToRecentCommits,
  recordCounts,
  recordedTrees,
  recordRef,
} from "./dogfoodRecords.mjs";

const tempDirs = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A checkout with an origin of its own, and helpers to commit and measure in it. */
function makeCheckout() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dogfoodRecords-"));
  tempDirs.push(dir);
  const cwd = path.join(dir, "checkout");
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      { cwd: fs.existsSync(cwd) ? cwd : dir, encoding: "utf8", stdio: "pipe" },
    ).trim();
  git("init", "--quiet", "--bare", "origin.git");
  git("init", "--quiet", "checkout");
  git("remote", "add", "origin", path.join(dir, "origin.git"));

  const commit = (files) => {
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
      fs.writeFileSync(path.join(cwd, name), text);
    }
    git("add", "-A");
    git("commit", "--quiet", "--message", "change");
    return git("rev-parse", "HEAD^{tree}");
  };
  const measure = (tree, counts) => {
    const file = path.join(dir, "counts.json");
    fs.writeFileSync(file, JSON.stringify(counts));
    recordCounts(tree, file, cwd);
  };
  const countsOf = (tree) => {
    git("fetch", "--quiet", "origin", recordRef(tree));
    return JSON.parse(git("show", "FETCH_HEAD:counts.json"));
  };
  return { cwd, commit, measure, countsOf };
}

test("a recorded tree gives its counts back", () => {
  const { cwd, commit, measure, countsOf } = makeCheckout();
  const tree = commit({ "packages/a/src/index.ts": "export const a = 1;\n" });
  assert.deepEqual(recordedTrees(cwd), new Set());

  measure(tree, { exports: 1 });
  assert.deepEqual(recordedTrees(cwd), new Set([tree]));
  assert.deepEqual(countsOf(tree), { exports: 1 });
});

test("recording a tree that has counts already leaves them alone", () => {
  const { commit, measure, countsOf } = makeCheckout();
  const tree = commit({ "packages/a/src/index.ts": "export const a = 1;\n" });
  measure(tree, { exports: 1 });
  measure(tree, { exports: 2 });
  assert.deepEqual(countsOf(tree), { exports: 1 });
});

test("the counts of a partial run are never recorded", () => {
  const { cwd, commit, measure } = makeCheckout();
  const tree = commit({ "packages/a/src/index.ts": "export const a = 1;\n" });
  assert.throws(
    () => measure(tree, { requested: [], packages: {}, shared: {} }),
    /partial dogfood run/,
  );
  assert.deepEqual(recordedTrees(cwd), new Set());
});

test("a commit that changes only files dogfood doesn't read gets its parent's counts", () => {
  const { cwd, commit, measure, countsOf } = makeCheckout();
  const measured = commit({
    "packages/a/src/index.ts": "export const a = 1;\n",
    "packages/a/README.md": "before\n",
  });
  measure(measured, { exports: 1 });
  const head = commit({
    "packages/a/README.md": "after\n",
    "packages/a/coverage/coverage-summary.json": "{}\n",
    "docs/index.md": "docs\n",
    ".github/badges/coverage-a.svg": "<svg/>\n",
  });

  const { copied, headUnrecorded } = copyToRecentCommits({ cwd });
  assert.deepEqual(
    copied.map(({ tree, from }) => ({ tree, from })),
    [{ tree: head, from: measured }],
  );
  assert.equal(headUnrecorded, false);
  assert.deepEqual(countsOf(head), { exports: 1 });
});

for (const file of [
  "packages/a/src/index.ts",
  "packages/a/src/index.test.ts",
  "packages/a/src/agentInstructions.md",
  "packages/a/package.json",
  "scripts/dogfood.mjs",
  "intent/a.prd.yaml",
  "package-lock.json",
  "tsconfig.base.json",
]) {
  test(`a commit that changes ${file} has to be measured`, () => {
    const { cwd, commit, measure } = makeCheckout();
    measure(commit({ [file]: "before\n" }), { exports: 1 });
    commit({ [file]: "after\n" });
    assert.deepEqual(copyToRecentCommits({ cwd }), {
      copied: [],
      headUnrecorded: true,
    });
  });
}

test("counts measured on HEAD reach the earlier commits that read the same files", () => {
  const { cwd, commit, measure, countsOf } = makeCheckout();
  const first = commit({ "packages/a/src/index.ts": "export const a = 1;\n" });
  const second = commit({ "README.md": "one\n" });
  const head = commit({ "README.md": "two\n" });
  measure(head, { exports: 1 });

  copyToRecentCommits({ cwd });
  assert.deepEqual(recordedTrees(cwd), new Set([first, second, head]));
  assert.deepEqual(countsOf(first), { exports: 1 });
});
