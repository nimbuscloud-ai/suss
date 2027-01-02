/**
 * Which way a comparison with fixed values comes out when the value that
 * was read is missing, worked out the same way for every adapter:
 *
 *   process.env.VERBOSE === "true"          // false without VERBOSE
 *   os.environ.get("MODE") not in ("a",)    // true without MODE
 *
 * So a program that only compares a value has a way on without it, and
 * the adapter can look at what runs there. The adapter says how its
 * language writes a comparison, and what it reads for a missing value.
 */

import type { RuledOut } from "./testedReads.js";

/** Null is the language's own word for a missing value. */
export type FixedValue = string | number | boolean | null;

/** `value` compared with each of `fixed`. */
export interface FixedComparison<N> {
  readonly value: N;
  readonly fixed: readonly N[];
  /** What the comparison comes out as when one of them is equal: true for `==`, false for `!=`. */
  readonly whenEqual: boolean;
}

/** What only the adapter can say about a comparison. */
export interface ComparisonReading<N> {
  /** The comparisons a node makes. An equality is one for each of its sides, since either can be the read. */
  comparisonsAt(node: N): readonly FixedComparison<N>[];
  /** The value an expression writes out, or undefined when it isn't known. */
  fixedValue(node: N): FixedValue | undefined;
  /**
   * What an expression is when the value is missing, or undefined when it
   * isn't made from the read, or throws. Go reads the zero value of the
   * type, which the value it's compared with gives.
   */
  whenMissing(node: N, comparedWith: FixedValue): FixedValue | undefined;
}

/** Null for a node that isn't a comparison of the read, or that a missing value doesn't decide. */
export function comparedWhenMissing<N>(
  node: N,
  reading: ComparisonReading<N>,
): boolean | null {
  for (const { value, fixed, whenEqual } of reading.comparisonsAt(node)) {
    const equal = fixed.map((one) => {
      const written = reading.fixedValue(one);
      const missing =
        written === undefined ? undefined : reading.whenMissing(value, written);
      return missing === undefined ? null : missing === written;
    });
    if (equal.includes(true)) {
      return whenEqual;
    }
    if (equal.length > 0 && !equal.includes(null)) {
      return !whenEqual;
    }
  }
  return null;
}

/** What a caller of an adapter's presence reader asks for. */
interface AskedFor {
  readonly what?: RuledOut;
  readonly leavesOut?: string;
}

/** Whether the value is there once a comparison came out as `outcome`, because it comes out the other way for a missing one. */
export function isShownByFixed<N>(
  test: N,
  outcome: boolean,
  { what = "missing", leavesOut }: AskedFor,
  reading: ComparisonReading<N>,
): boolean {
  return (
    leavesOut === undefined &&
    what === "missing" &&
    comparedWhenMissing(test, reading) === !outcome
  );
}

/** An equality, which either of its sides can be the read of. */
export function eitherWayRound<N>(
  left: N,
  right: N,
  whenEqual: boolean,
): FixedComparison<N>[] {
  return [
    { value: left, fixed: [right], whenEqual },
    { value: right, fixed: [left], whenEqual },
  ];
}
