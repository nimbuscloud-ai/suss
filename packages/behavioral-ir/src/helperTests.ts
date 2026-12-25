/**
 * Which of a path's conditions a helper tests.
 *
 *   function handle(response) {
 *     if (response.status === 422) { return null; }
 *     return response.json();
 *   }
 *
 * A client that passes its response to `handle` has the test for 422 on
 * its own paths, since a status the helper handles is one the client
 * handles. Other clients pass theirs to `handle` as well, so the test
 * doesn't say that this client expects a 422.
 */

import { stableJson } from "./effectIdentity.js";
import { readWrapperMetadata } from "./metadata.js";

import type { Predicate, Transition } from "./index.js";
import type { HelperTests } from "./metadata.js";

/** The path's conditions without the ones that only a helper tests. */
export function ownConditions(transition: Transition): readonly Predicate[] {
  const tested = readWrapperMetadata(transition)?.tested;
  if (tested === undefined) {
    return transition.conditions;
  }
  const byHelpers = new Set(
    tested.flatMap(({ conditions }) => conditions.map(stableJson)),
  );
  return transition.conditions.filter(
    (condition) => !byHelpers.has(stableJson(condition)),
  );
}

/** For a diff, since moving a test into a helper changes nothing about what the unit does. */
export function withoutHelperTests(transition: Transition): Transition {
  const { wrappers: _all, ...others } = transition.metadata ?? {};
  const { tested: _, ...wrappers } = readWrapperMetadata(transition) ?? {};
  return { ...transition, metadata: { ...others, wrappers } };
}

/** The helper that tests this condition of the path, or undefined when the unit tests it itself. */
export function helperTesting(
  transition: Transition,
  condition: Predicate,
): HelperTests["from"] | undefined {
  const text = stableJson(condition);
  return readWrapperMetadata(transition)?.tested?.find(({ conditions }) =>
    conditions.some((one) => stableJson(one) === text),
  )?.from;
}
