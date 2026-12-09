/**
 * dogfoodUnfollowed.mjs: count the unfollowed calls a package's dogfood
 * summaries record.
 *
 * The package-exports pack writes one caller summary per imported target
 * a function calls, and each summary copies all of the function's gaps.
 * Counting raw gaps multiplies one unfollowed call by the number of
 * summaries on its enclosing function. Counting distinct pairs of
 * written function and callee counts each unfollowed call once.
 */

import {
  functionOf,
  readCallFacts,
  writtenFunctionOf,
} from "../packages/checker/dist/index.js";

/**
 * The test units the vitest pack wrote, and the helpers the reachable
 * closure pulled in only because a test calls them. A helper that some
 * other unit also reaches stays counted, as it was before tests were read.
 */
function summariesOnlyTestsReach(summaries) {
  const tests = summaries.filter((s) => s.kind === "test");
  if (tests.length === 0) {
    return new Set();
  }

  const roots = summaries
    .filter(
      (s) =>
        s.kind !== "test" &&
        s.identity.boundaryBinding?.recognition !== "reachable",
    )
    .map((s) => functionOf(s));
  const reached = readCallFacts(summaries).reachedFrom(roots);
  const fromSource = new Set([...roots, ...reached.keys()]);
  return new Set(
    summaries.filter(
      (s) =>
        s.kind === "test" ||
        (s.identity.boundaryBinding?.recognition === "reachable" &&
          !fromSource.has(functionOf(s))),
    ),
  );
}

/**
 * Count distinct `(function, callee)` pairs for `unfollowedCall` gaps in
 * source summaries, leaving out test units and helpers only tests reach.
 */
export function countUnfollowedCalls(summaries) {
  const testCode = summariesOnlyTestsReach(summaries);
  const seen = new Set();
  for (const summary of summaries) {
    if (testCode.has(summary)) {
      continue;
    }

    const fn = writtenFunctionOf(summary);
    for (const gap of summary.gaps) {
      if (gap.type !== "unfollowedCall") {
        continue;
      }

      seen.add(`${fn}\0${gap.callee ?? gap.description}`);
    }
  }

  return seen.size;
}
