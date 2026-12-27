import { rawConditionOf, readSame } from "../sameTest.js";

import type { Predicate } from "@suss/behavioral-ir";
import type { RawCondition } from "../index.js";
import type { ReadsPlace } from "../sameTest.js";
import type { ConditionInfo } from "./structuredStatement.js";

const keyOf = (condition: { sourceText: string; polarity: string }): string =>
  `${condition.polarity}:${condition.sourceText}`;

/**
 * The conditions every path to a terminal agrees on. A terminal reached more
 * than one way keeps only the shared ones, so a condition is never claimed
 * for a path without it.
 *
 * `readPredicate` turns the language's own expression handle into a
 * predicate. Without it every condition comes back with `structured: null`.
 */
export function sharedGatingConditions<Cond>(
  paths: readonly (readonly ConditionInfo<Cond>[])[] | undefined,
  readsPlace: ReadsPlace<Cond> | null,
  readPredicate?: (expression: Cond) => Predicate | null,
): RawCondition[] {
  const [first, ...rest] = paths ?? [];
  if (first === undefined) {
    return [];
  }

  const isSameTest = (
    one: ConditionInfo<Cond>,
    other: ConditionInfo<Cond>,
  ): boolean =>
    one.expression === other.expression ||
    one.expression === null ||
    other.expression === null ||
    readsPlace === null ||
    readSame(readsPlace(one.expression), readsPlace(other.expression));

  let shared = first;
  for (const path of rest) {
    const here = byKey(path);
    shared = shared.filter((condition) =>
      here.get(keyOf(condition))?.some((one) => isSameTest(condition, one)),
    );
  }
  return shared.map((condition) =>
    rawConditionOf(
      condition,
      readPredicate === undefined || condition.expression === null
        ? null
        : readPredicate(condition.expression),
      readsPlace,
    ),
  );
}

function byKey<Cond>(
  path: readonly ConditionInfo<Cond>[],
): ReadonlyMap<string, readonly ConditionInfo<Cond>[]> {
  const found = new Map<string, ConditionInfo<Cond>[]>();
  for (const condition of path) {
    const key = keyOf(condition);
    const same = found.get(key);
    if (same === undefined) {
      found.set(key, [condition]);
    } else {
      same.push(condition);
    }
  }
  return found;
}
