/**
 * Comparisons between two values a rule body has already bound, such as
 * the places of two statements in one body. Listing the pairs as facts
 * would take a row for every two places, so the join works each one out
 * when it gets there.
 *
 * A comparison only rules a match out, the way a negated literal does. A
 * new fact can't change its outcome, so its rule set can still resume.
 */

import type { Atom, Literal, Term } from "./index.js";

const COMPARISONS: ReadonlyMap<string, (left: Atom, right: Atom) => boolean> =
  new Map([
    ["<", (left, right) => left < right],
    ["<=", (left, right) => left <= right],
    ["!=", (left, right) => left !== right],
  ]);

const comparison = (operator: string, left: Term, right: Term): Literal => ({
  relation: operator,
  terms: [left, right],
  negated: false,
});

/** `left < right`. Both have to be bound by other literals of the body. */
export const less = (left: Term, right: Term): Literal =>
  comparison("<", left, right);

/** `left <= right`, under the same condition. */
export const atMost = (left: Term, right: Term): Literal =>
  comparison("<=", left, right);

/** `left != right`, under the same condition. */
export const differs = (left: Term, right: Term): Literal =>
  comparison("!=", left, right);

export const isComparison = (literal: Literal): boolean =>
  COMPARISONS.has(literal.relation);

/** Whether a literal binds nothing and only rules a match out, so the join takes it as soon as its variables have values. */
export const onlyFilters = (literal: Literal): boolean =>
  literal.negated || isComparison(literal);

/** Whether the comparison is true of these values. */
export function isTrueOf(operator: string, tuple: readonly Atom[]): boolean {
  const compare = COMPARISONS.get(operator);
  const [left, right] = tuple;
  return (
    compare !== undefined &&
    left !== undefined &&
    right !== undefined &&
    compare(left, right)
  );
}
