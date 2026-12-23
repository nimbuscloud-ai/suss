/**
 * dogfoodBaseline.mjs: how the dogfood counts are stored and read back.
 *
 * A run writes one file, scripts/dogfood-counts.json, with each
 * package's counts keyed by directory and the two counts no package
 * owns, the cross-package pairs and the finding errors. The totals are
 * the sums of the package counts, so they are not stored.
 *
 * Readers get the counts back as `{ totals, packages }`, with the
 * packages keyed by directory and in name order. The same reader serves
 * this checkout, a build of the merge base, a record fetched from
 * origin, and the per-package files a commit from before the counts
 * left git committed.
 */

import fs from "node:fs";
import path from "node:path";

import { listFilesAtRef, readJsonFromRef } from "./baselineCompare.mjs";
import {
  COMMITTED_BASELINE_REL_PATH,
  COMMITTED_PACKAGE_BASELINE_FILE,
  COUNTS_REL_PATH,
} from "./dogfoodOutputs.mjs";
import { ROOT } from "./workspacePackages.mjs";

/**
 * Put the package counts and the shared counts together. `packages` maps
 * a package directory to its counts, and `shared` has `pairs` and
 * `findingErrors`. A partial run also has `requested`, the directories it
 * was asked to read, and gets no totals.
 */
export function assembleBaseline({ packages, shared, requested }) {
  const ordered = Object.entries(packages).sort(([, a], [, b]) =>
    a.name.localeCompare(b.name),
  );
  if (requested !== undefined) {
    return { totals: {}, packages: Object.fromEntries(ordered), requested };
  }

  const counts = ordered.map(([, one]) => one);
  const countIn = (one, field) =>
    typeof one[field] === "number" ? one[field] : 0;
  const sum = (field) =>
    counts.reduce((total, one) => total + countIn(one, field), 0);
  const carried = (field) =>
    shared[field] === undefined ? {} : { [field]: shared[field] };

  return {
    totals: {
      packages: counts.length,
      packagesWithExports: counts.filter((one) => one.exports > 0).length,
      exports: sum("exports"),
      internal: sum("internal"),
      consumers: sum("consumers"),
      ...carried("pairs"),
      unfollowedCalls: sum("unfollowedCalls"),
      ...carried("findingErrors"),
    },
    packages: Object.fromEntries(ordered),
  };
}

/** Write the counts a run measured under `root`, with what a partial run was asked for. */
export function writeCounts({ root = ROOT, packages, shared, requested }) {
  fs.writeFileSync(
    path.join(root, COUNTS_REL_PATH),
    `${JSON.stringify({ requested, packages, shared }, null, 2)}\n`,
  );
}

/** Whether counts, as stored or as assembled, are from a run that read only some packages. */
export function isPartial(counts) {
  return counts.requested !== undefined;
}

/**
 * The counts the last dogfood run under `root` measured, or
 * `{ found: false }` when none has run there. `file` is where they were
 * read from, so a caller can pass the file on as it is.
 */
export function readCounts(root = ROOT) {
  const file = path.join(root, COUNTS_REL_PATH);
  if (!fs.existsSync(file)) {
    return { found: false };
  }
  return {
    found: true,
    file,
    value: assembleBaseline(JSON.parse(fs.readFileSync(file, "utf8"))),
  };
}

/**
 * The counts a git ref committed, or `{ found: false }` when the ref has
 * none, which is every commit since the counts left git. A ref from
 * before the counts were split into package files has them all in the
 * one file, and that file is returned as it is.
 */
export function readCommittedBaseline(ref) {
  const shared = readJsonFromRef(ref, COMMITTED_BASELINE_REL_PATH);
  if (!shared.found) {
    return { found: false };
  }
  if (shared.value.packages !== undefined) {
    return shared;
  }

  const packages = {};
  for (const file of listFilesAtRef(ref, "packages")) {
    if (path.posix.basename(file) === COMMITTED_PACKAGE_BASELINE_FILE) {
      packages[path.posix.dirname(file)] = readJsonFromRef(ref, file).value;
    }
  }
  return {
    found: true,
    value: assembleBaseline({ packages, shared: shared.value }),
  };
}
