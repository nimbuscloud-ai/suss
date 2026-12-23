/**
 * What follows from conditions alone, without the values behind them.
 *
 * Two conditions exclude each other when one tests what the other says
 * is false, `admin?` and `!admin?`. They count as the same test when they
 * print the same, so the caller has to know that nothing changes the
 * value between them. A test that these rules don't see through, such as
 * `x == 1` beside `x == 2`, is taken to be possible.
 */

import { type DispatchTable, dispatchByType } from "@suss/ir-core";

import { formatCondition } from "./conditionText.js";
import { evalPredicate } from "./interpret.js";
import { replacePredicateRefs } from "./statusTests.js";

import type { ComparisonOp, Predicate, ValueRef } from "./index.js";

/** A test and whether it has to be true, after every negation around it. */
interface Required {
  readonly test: string;
  readonly holds: boolean;
}

/** The comparisons written as the opposite of another one, `!=` as not `==`. */
const OPPOSITE_OF: Partial<Record<ComparisonOp, ComparisonOp>> = {
  neq: "eq",
  gte: "lt",
  lte: "gt",
};

/** What each of the conditions needs to be true or false for all of them to hold. */
function requiredBy(conditions: readonly Predicate[]): Required[] {
  return conditions.flatMap((condition) => requirementsOf(condition, true));
}

function requirementsOf(condition: Predicate, holds: boolean): Required[] {
  const itself = (): Required[] => [
    { test: formatCondition(condition), holds },
  ];
  const stated = (p: Extract<Predicate, { negated: boolean }>): Required[] =>
    p.negated
      ? requirementsOf({ ...p, negated: false }, !holds)
      : [{ test: formatCondition(p), holds }];
  const table: DispatchTable<Predicate, Required[]> = {
    negation: (p) => requirementsOf(p.operand, !holds),
    truthinessCheck: stated,
    nullCheck: stated,
    propertyExists: stated,
    comparison: (p) => {
      const opposite = OPPOSITE_OF[p.op];
      return opposite === undefined
        ? itself()
        : requirementsOf({ ...p, op: opposite }, !holds);
    },
    // `a and b` needs both, and `not (a or b)` needs both to be false.
    // The other two say only that one of them is.
    compound: (p) =>
      (p.op === "and") === holds
        ? p.operands.flatMap((operand) => requirementsOf(operand, holds))
        : itself(),
    typeCheck: itself,
    call: itself,
    opaque: itself,
  };
  return dispatchByType(table, condition);
}

/** Whether one of `conditions` tests the opposite of another one, or of one of `others`. */
export function excludeEachOther(
  conditions: readonly Predicate[],
  others: readonly Predicate[] = [],
): boolean {
  const required = requiredBy(conditions);
  const all = [...required, ...requiredBy(others)];
  return required.some((one) =>
    all.some((other) => other.test === one.test && other.holds !== one.holds),
  );
}

/**
 * What is left to test once some values are known: true or false when
 * they settle the condition, and otherwise the part of it they don't, as
 * the source writes it. `known` gives the literal for a value the caller
 * knows, and any other value back. For the action `show`,
 * `action == "show" && signed_in` leaves `signed_in`.
 */
export function leftToTest(
  condition: Predicate,
  known: (value: ValueRef) => ValueRef = (value) => value,
): Predicate | boolean {
  const settled = evalPredicate(replacePredicateRefs(condition, known), {});
  if (settled !== "unknown") {
    return settled === "true";
  }
  if (condition.type === "negation") {
    const inner = leftToTest(condition.operand, known);
    return typeof inner === "boolean"
      ? !inner
      : { type: "negation", operand: inner };
  }
  if (condition.type !== "compound") {
    return condition;
  }
  // An operand that settles the whole condition was dealt with above, so
  // a settled one here has no say in it.
  const operands = condition.operands
    .map((operand) => leftToTest(operand, known))
    .filter((left): left is Predicate => typeof left !== "boolean");
  const [only] = operands;
  return operands.length === 1 && only !== undefined
    ? only
    : { ...condition, operands };
}
