/**
 * The tests a statement makes on its way to a read inside of it.
 *
 *   return resp.json()["title"] if resp.ok else None
 *   return resp.ok and resp.json()["title"]
 *
 * An `if` around a read is on the paths to its statement, and these tests
 * aren't, since the statement runs whichever way they come out. The Python,
 * Ruby and Go adapters add them to the read's guards here. TypeScript has
 * them already, because it finds guards by walking up from the read.
 */

import { rawConditionOf } from "./sameTest.js";

import type { Predicate } from "@suss/behavioral-ir";
import type { EffectSite } from "./effectGuards.js";
import type { MirroredNode } from "./paths/mirroredTree.js";
import type { ReadsPlace } from "./sameTest.js";
import type { PassedTest } from "./testedReads.js";

export interface TestsInExpression<N extends MirroredNode> {
  /** Every test passed before the read, as the adapter's `testsBefore` lists them. */
  readonly passed: readonly PassedTest<N>[];
  /** Null for a test that doesn't ask about the status, which rules no response out. */
  readonly statusTest: (test: N) => Predicate | null;
  /** Null for an adapter that compares its tests by their text. */
  readonly readsPlace: ReadsPlace<N> | null;
}

export function behindTestsInExpression<N extends MirroredNode>(
  site: EffectSite,
  { passed, statusTest, readsPlace }: TestsInExpression<N>,
): EffectSite {
  const guards = passed.flatMap(({ test, outcome, inExpression }) => {
    const structured = inExpression === true ? statusTest(test) : null;
    return structured === null
      ? []
      : [
          rawConditionOf(
            {
              sourceText: test.text,
              polarity: outcome ? "positive" : "negative",
              source: "explicit",
              expression: test,
            },
            structured,
            readsPlace,
          ),
        ];
  });
  return guards.length === 0
    ? site
    : { ...site, preconditions: [...(site.preconditions ?? []), ...guards] };
}
