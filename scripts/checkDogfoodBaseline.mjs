/**
 * checkDogfoodBaseline.mjs: compare a fresh dogfood run's counts with the
 * counts of the commit this branch left main at, and fail when one moved
 * the wrong way and no commit message on the branch says it should.
 *
 * Nothing is committed, so two branches never conflict over a count. The
 * base's counts come from a record CI pushed to `refs/dogfood/<tree>`,
 * from the files a commit from before the counts left git committed, or
 * from building the base and running its own dogfood.
 *
 *   node scripts/checkDogfoodBaseline.mjs                    after npm run dogfood
 *   node scripts/checkDogfoodBaseline.mjs --base origin/x    against another branch
 *   node scripts/checkDogfoodBaseline.mjs --record-dir <dir> also write counts by tree
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { reportRegressions } from "./baselineCompare.mjs";
import { buildAt } from "./comparisonBuild.mjs";
import {
  assembleBaseline,
  isPartial,
  readCommittedBaseline,
  readCounts,
} from "./dogfoodBaseline.mjs";
import { compareCounts, parseDeclarations } from "./dogfoodCompare.mjs";
import { COUNTS_REL_PATH } from "./dogfoodOutputs.mjs";
import { COUNTS_IN_RECORD, recordRef } from "./dogfoodRecords.mjs";
import { ROOT } from "./workspacePackages.mjs";

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    base: { type: "string", default: "origin/main" },
    "record-dir": { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

if (values.help === true) {
  process.stdout.write(
    `checkDogfoodBaseline.mjs: compare this tree's dogfood counts with the merge base's

  --base <ref>        the branch this one merges into, default origin/main
  --record-dir <dir>  write the counts this run measured to <dir>/<tree>.json
`,
  );
  process.exit(0);
}

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

function git(args) {
  const res = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  return { ok: res.status === 0, out: (res.stdout ?? "").trim() };
}

function gitOrFail(args, message) {
  const res = git(args);
  if (!res.ok) {
    fail(message);
  }
  return res.out;
}

/**
 * The counts CI recorded for `tree`. The record is read through
 * FETCH_HEAD, which belongs to this worktree, so checking never adds a
 * ref the other checkouts of the repository share.
 */
function recordedCounts(tree) {
  if (!git(["fetch", "--quiet", "--no-tags", "origin", recordRef(tree)]).ok) {
    return null;
  }
  const raw = git(["show", `FETCH_HEAD:${COUNTS_IN_RECORD}`]);
  if (!raw.ok) {
    return null;
  }
  return {
    counts: assembleBaseline(JSON.parse(raw.out)),
    source: "the counts CI recorded for its tree",
  };
}

/** The baseline files the base committed, when it is from before they left git. */
function committedCounts(sha) {
  const committed = readCommittedBaseline(sha);
  if (!committed.found) {
    return null;
  }
  return {
    counts: committed.value,
    source: "the dogfood-baseline.json files it committed",
  };
}

/**
 * Build the base, run its own dogfood over its own source, and read the
 * counts it wrote. The build and the counts are kept for the next check.
 */
function builtCounts(sha) {
  const build = buildAt(sha);
  const log = path.join(build.dir, "scripts", "dogfood-run.log");
  const kept = readCounts(build.dir);
  if (!kept.found || isPartial(kept.value)) {
    console.log(`Running dogfood at ${build.sha}, with its output in ${log}.`);
    const out = fs.openSync(log, "w");
    const res = spawnSync(process.execPath, ["scripts/dogfood.mjs"], {
      cwd: build.dir,
      stdio: ["ignore", out, out],
    });
    fs.closeSync(out);
    if (res.status !== 0) {
      console.log(
        `The base's dogfood run exited ${res.status}. Its counts are still compared if it wrote them.`,
      );
    }
  }
  const counts = readCounts(build.dir);
  if (!counts.found) {
    fail(
      `The dogfood run at ${build.sha} wrote no ${COUNTS_REL_PATH}, so there is nothing to compare against. Its output is in ${log}.`,
    );
  }
  return {
    counts: counts.value,
    file: counts.file,
    source: `a dogfood run of a build in ${build.dir}`,
  };
}

/** Copy measured counts to `<dir>/<tree>.json`, which CI pushes as a record. */
function record(dir, tree, file) {
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(file, path.join(dir, `${tree}.json`));
}

const head = readCounts();
if (!head.found) {
  fail(`${COUNTS_REL_PATH} is missing. Run \`npm run dogfood\` first.`);
}
const partial = isPartial(head.value);

const mergeBase = gitOrFail(
  ["merge-base", "HEAD", values.base],
  `Cannot find where this branch left ${values.base}. Fetch it first, for example with \`git fetch origin main\`.`,
);
const headSha = gitOrFail(["rev-parse", "HEAD"], "Cannot resolve HEAD.");
const short = mergeBase.slice(0, 9);

/** Why this run's counts are not the counts of HEAD's tree, or null when they are. */
function reasonNotToRecord() {
  if (partial) {
    return "The dogfood run was partial";
  }
  if (git(["status", "--porcelain", "--untracked-files=no"]).out !== "") {
    return "Tracked files have uncommitted changes";
  }
  return null;
}

if (values["record-dir"] !== undefined) {
  const reason = reasonNotToRecord();
  if (reason === null) {
    record(
      values["record-dir"],
      gitOrFail(["rev-parse", "HEAD^{tree}"], "Cannot resolve HEAD's tree."),
      head.file,
    );
  } else {
    console.log(`${reason}, so this run's counts are not recorded.`);
  }
}

if (mergeBase === headSha) {
  console.log(
    `HEAD is where it left ${values.base}, so there is no branch to compare.`,
  );
  process.exit(0);
}

const baseTree = gitOrFail(
  ["rev-parse", `${mergeBase}^{tree}`],
  `Cannot resolve the tree of ${mergeBase}.`,
);
const base =
  recordedCounts(baseTree) ??
  committedCounts(mergeBase) ??
  builtCounts(mergeBase);

if (values["record-dir"] !== undefined && base.file !== undefined) {
  record(values["record-dir"], baseTree, base.file);
}

const messages = gitOrFail(
  ["log", "--format=%B%x00", `${mergeBase}..HEAD`],
  `Cannot read the commits between ${mergeBase} and HEAD.`,
).split("\0");
const declared = parseDeclarations(messages);
const result = compareCounts({ base: base.counts, head: head.value, declared });

console.log(
  `Comparing with ${short}, where this branch left ${values.base}, read from ${base.source}.`,
);
for (const [label, declaration] of declared) {
  const change = declaration.gone ? "gone" : declaration.change;
  console.log(`  declared in a commit message: ${label} ${change}`);
}
const measured = Object.keys(head.value.packages).length;
const packagesInBase = Object.keys(base.counts.packages).length;
if (partial) {
  console.log(
    `\nThe dogfood run was partial: it read ${measured} of ${packagesInBase} packages. The rest and the totals are not compared here. CI compares them all.`,
  );
} else {
  console.log("\nTotals:");
  for (const line of result.totalLines) {
    console.log(line);
  }
}
console.log("\nPer package:");
for (const line of result.packageLines) {
  console.log(line);
}
for (const label of result.notCompared) {
  console.log(
    `\nA commit message declares a move of "${label}", which this partial run did not measure.`,
  );
}
for (const label of result.unmatched) {
  console.log(
    `\nA commit message declares a move of "${label}", and ${short} has no count by that name. Name a count the way the lines above print it.`,
  );
}

const declarations = result.regressions.map((r) => `  ${r.declare}`).join("\n");
const failed = reportRegressions({
  title: `suss sees less of this tree than it saw of ${short}, where this branch left ${values.base}:`,
  regressions: result.regressions,
  hint: `Either a recognizer stopped firing, or the code these counted changed. \`unfollowedCalls\` and \`findingErrors\` fail on a rise rather than a drop, because they count what suss could not see. If the change is what you meant, such as a deleted export or an inlined helper, add these lines to a commit message on this branch, where a reviewer reads them:\n\n${declarations}\n\nLines for the same count add up across commits.`,
});

if (failed) {
  process.exit(1);
}
if (result.lost.length > 0) {
  fail(
    `The partial run was asked for ${result.lost.join(", ")} and counted nothing there, while ${short} has counts for it. The run's own output says why. If the package is meant to go, a complete \`npm run dogfood\` shows which totals to declare.`,
  );
}

if (partial && measured === 0) {
  console.log("Nothing was compared, because the run read no package.");
  process.exit(0);
}

const compared = partial
  ? `No dogfood count of the ${measured} measured package(s)`
  : "No dogfood count";
console.log(
  `\n✓ ${compared} moved further than this branch declares, against ${short}.`,
);
