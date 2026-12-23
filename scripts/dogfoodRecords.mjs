/**
 * dogfoodRecords.mjs: the dogfood counts origin has recorded, one per git
 * tree, which `checkDogfoodBaseline.mjs` compares a branch with.
 *
 * A record is a ref, `refs/dogfood/<tree>`. A ref has to point at a
 * commit, so it points at one with a single file, `counts.json`. When a
 * base doesn't have one, the check builds that base and runs its dogfood,
 * which takes minutes, so every commit on main should have a record.
 *
 * Every function takes the checkout it runs git in, so a test can use a
 * repository of its own.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";

import { isPartial } from "./dogfoodBaseline.mjs";
import { ROOT } from "./workspacePackages.mjs";

export const COUNTS_IN_RECORD = "counts.json";

export function recordRef(tree) {
  return `refs/dogfood/${tree}`;
}

/** Git needs an author for the commit a record points at. */
const RECORDER = {
  GIT_AUTHOR_NAME: "github-actions[bot]",
  GIT_AUTHOR_EMAIL: "41898282+github-actions[bot]@users.noreply.github.com",
  GIT_COMMITTER_NAME: "github-actions[bot]",
  GIT_COMMITTER_EMAIL: "41898282+github-actions[bot]@users.noreply.github.com",
};

function git(cwd, args, input) {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    input,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ...RECORDER },
  });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr.trim()}`);
  }
  return res.stdout.trim();
}

/** The trees origin has counts for. */
export function recordedTrees(cwd = ROOT) {
  const listed = git(cwd, ["ls-remote", "origin", recordRef("*")]);
  return new Set(
    listed
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => line.split("/").at(-1)),
  );
}

/**
 * Points a tree's record at `commit`. Two runs can record one tree at the
 * same moment, and origin refuses the second, which is fine as long as the
 * tree has its counts.
 */
function pushRecord(cwd, commit, tree) {
  try {
    git(cwd, ["push", "--quiet", "origin", `${commit}:${recordRef(tree)}`]);
  } catch (error) {
    if (!recordedTrees(cwd).has(tree)) {
      throw error;
    }
  }
}

/**
 * Records the counts in `file`, which a dogfood run wrote, for `tree`.
 * Every later branch from that tree is compared with them, so the counts
 * of a run that read only some packages are refused.
 */
export function recordCounts(tree, file, cwd = ROOT) {
  if (isPartial(JSON.parse(fs.readFileSync(file, "utf8")))) {
    throw new Error(
      `${file} has the counts of a partial dogfood run. Run \`npm run dogfood\` without \`--package\` to record counts.`,
    );
  }

  const blob = git(cwd, ["hash-object", "-w", file]);
  const holder = git(
    cwd,
    ["mktree"],
    `100644 blob ${blob}\t${COUNTS_IN_RECORD}\n`,
  );
  const commit = git(cwd, [
    "commit-tree",
    holder,
    "-m",
    `dogfood counts for tree ${tree}`,
  ]);
  pushRecord(cwd, commit, tree);
}

/** Gives `tree` the counts `from` already has. */
export function copyRecord(from, tree, cwd = ROOT) {
  git(cwd, ["fetch", "--quiet", "--no-tags", "origin", recordRef(from)]);
  pushRecord(cwd, git(cwd, ["rev-parse", "FETCH_HEAD"]), tree);
}

/**
 * Paths a dogfood run doesn't read. Any other file could change a count,
 * and that includes tests, because dogfood reads the functions in them.
 * Leave a path out of here when in doubt: a commit that changes it is
 * then measured, which costs minutes but can't record a wrong count.
 */
const NOT_READ = [
  /^(?:docs|design|skills|\.github)\//,
  /^[^/]+\.md$/,
  /(?:^|\/)(?:README|DESIGN)\.md$/,
  /^packages\/.+\/coverage\/coverage-summary\.json$/,
];

/** Every file of a commit a dogfood run could read, with its content's hash. Two commits with the same ones have the same counts. */
export function filesRead(cwd, commit) {
  return git(cwd, ["ls-tree", "-r", commit])
    .split("\n")
    .filter((line) => {
      const file = line.slice(line.indexOf("\t") + 1);
      return !NOT_READ.some((pattern) => pattern.test(file));
    })
    .join("\n");
}

/** The last commits on this branch, newest first, following the first parent. */
function recentCommits(cwd, limit) {
  return git(cwd, [
    "log",
    "--first-parent",
    `--max-count=${limit}`,
    "--format=%H %T",
  ])
    .split("\n")
    .map((line) => {
      const [commit, tree] = line.split(" ");
      return { commit, tree };
    });
}

/**
 * Copies counts to each recent commit without them, from a commit where
 * dogfood reads the same files. Returns the copies it made, and whether
 * HEAD still has to be measured.
 */
export function copyToRecentCommits({ cwd = ROOT, limit = 30 } = {}) {
  const recorded = recordedTrees(cwd);
  const commits = recentCommits(cwd, limit).map((one) => ({
    ...one,
    reads: filesRead(cwd, one.commit),
  }));
  const treeWith = new Map(
    commits
      .filter(({ tree }) => recorded.has(tree))
      .map(({ reads, tree }) => [reads, tree]),
  );

  const copied = [];
  for (const { commit, tree, reads } of commits) {
    const from = treeWith.get(reads);
    if (from === undefined || recorded.has(tree)) {
      continue;
    }

    copyRecord(from, tree, cwd);
    recorded.add(tree);
    copied.push({ commit, tree, from });
  }
  return { copied, headUnrecorded: !recorded.has(commits[0].tree) };
}
