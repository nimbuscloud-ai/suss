/**
 * behaviourInputs.mjs: a hash of every file that can change what CI's
 * behaviour job and the suites over fixtures find. CI records the hash of a
 * commit that passed, and skips them for a commit with the same one.
 *
 *   node scripts/behaviourInputs.mjs <commit>
 *
 * The hash covers every file dogfood could read, and the workflow files that
 * start these jobs. Tests are part of it, because dogfood counts the calls
 * in them and the self check looks up the test titles that an intent
 * document lists under `coveredBy`.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

import { filesRead } from "./dogfoodRecords.mjs";
import { ROOT } from "./workspacePackages.mjs";

const WORKFLOW = [".github/workflows/ci.yml", ".github/actions"];

export function behaviourInputs(commit, cwd = ROOT) {
  const workflow = execFileSync(
    "git",
    ["ls-tree", "-r", commit, "--", ...WORKFLOW],
    { cwd, encoding: "utf8" },
  );
  return createHash("sha256")
    .update(filesRead(cwd, commit))
    .update("\n")
    .update(workflow)
    .digest("hex")
    .slice(0, 16);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const commit = process.argv[2];
  if (commit === undefined) {
    console.error("usage: node scripts/behaviourInputs.mjs <commit>");
    process.exit(64);
  }
  console.log(behaviourInputs(commit));
}
