/**
 * recordDogfoodCounts.mjs: record dogfood counts on origin, so the next
 * branch's `check:dogfood` doesn't have to build its base.
 *
 *   node scripts/recordDogfoodCounts.mjs                  copy counts to recent commits without them
 *   node scripts/recordDogfoodCounts.mjs --counts <file>  first record HEAD's, from a dogfood run
 *   node scripts/recordDogfoodCounts.mjs --dir <dir>      record each <tree>.json in a folder
 *
 * In a workflow the first form sets the output `measure` to true when HEAD
 * still has to be measured, and the workflow then runs dogfood and calls
 * the second form.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import {
  copyToRecentCommits,
  recordCounts,
  recordedTrees,
} from "./dogfoodRecords.mjs";
import { ROOT } from "./workspacePackages.mjs";

const { values } = parseArgs({
  options: {
    counts: { type: "string" },
    dir: { type: "string" },
  },
});

function recordEach(files) {
  const recorded = recordedTrees();
  for (const { tree, file } of files) {
    if (recorded.has(tree)) {
      console.log(`Tree ${tree} already has its counts recorded.`);
      continue;
    }

    recordCounts(tree, file);
    console.log(`Recorded the counts for tree ${tree}.`);
  }
}

function headTree() {
  const res = spawnSync("git", ["rev-parse", "HEAD^{tree}"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(`Cannot resolve HEAD's tree: ${res.stderr.trim()}`);
  }
  return res.stdout.trim();
}

function countsIn(dir) {
  return fs
    .readdirSync(dir)
    .filter((name) => /^[0-9a-f]{40}\.json$/.test(name))
    .map((name) => ({
      tree: path.basename(name, ".json"),
      file: path.resolve(dir, name),
    }));
}

if (values.dir !== undefined) {
  recordEach(countsIn(values.dir));
  process.exit(0);
}

if (values.counts !== undefined) {
  recordEach([{ tree: headTree(), file: path.resolve(values.counts) }]);
}

const { copied, headUnrecorded } = copyToRecentCommits();
for (const { commit, from } of copied) {
  console.log(
    `Gave ${commit.slice(0, 9)} the counts of tree ${from}, where dogfood reads the same files.`,
  );
}
console.log(
  headUnrecorded
    ? "HEAD has to be measured: dogfood reads different files in it than in any recent commit with counts."
    : "HEAD has its counts recorded.",
);
if (process.env.GITHUB_OUTPUT !== undefined) {
  fs.appendFileSync(
    process.env.GITHUB_OUTPUT,
    `measure=${String(headUnrecorded)}\n`,
  );
}
