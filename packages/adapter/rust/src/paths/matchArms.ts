/**
 * What each arm of a Rust `match` tests. Rust tries the arms in order
 * and runs the first that matches, so an arm runs only when no earlier
 * arm matched. The path engine reads a switch's groups as excluding
 * each other, which arms with different variants or literals do. When an
 * earlier arm can match some of the same values, such as one with a
 * guard or a binding, the later arm's condition says that it did not.
 *
 * A literal is compared with `==`, and any other pattern reads as
 * `subject matches P`. A guard after the pattern must also be true.
 */

import { LITERAL_TYPES } from "../facts/literals.js";
import { valuesIn } from "../facts/values.js";
import { COMMENTS } from "../parser.js";
import { lastSegmentOf } from "./nameReading.js";

import type { RustNode } from "../parser.js";

/** The literal patterns an arm tests with `==`. */
export const LITERAL_PATTERNS: ReadonlySet<string> = new Set([
  ...LITERAL_TYPES,
  "negative_literal",
]);

/** The patterns that match what the one pattern inside them matches. */
const WRAPPERS: ReadonlySet<string> = new Set([
  "ref_pattern",
  "mut_pattern",
  "reference_pattern",
  "captured_pattern",
]);

/** An arm's pattern without its guard, and the guard. */
export function patternParts(arm: RustNode): {
  pattern: RustNode | null;
  guard: RustNode | null;
} {
  const written = arm.childForFieldName("pattern");
  const guard = written?.childForFieldName("condition") ?? null;
  const pattern =
    valuesIn(written).find((child) => child.id !== guard?.id) ?? null;
  return { pattern, guard };
}

/** The pattern inside a wrapper: `P` in `ref P`, `&P` and `name @ P`. */
export function unwrappedPattern(pattern: RustNode): RustNode {
  if (!WRAPPERS.has(pattern.type)) {
    return pattern;
  }
  const inner = valuesIn(pattern).at(-1);
  return inner === undefined || inner.id === pattern.id
    ? pattern
    : unwrappedPattern(inner);
}

/** Whether a name in a pattern binds the value: a lowercase name does, and a capitalized one is a constant or a unit variant. */
function binds(pattern: RustNode): boolean {
  return pattern.type === "identifier" && !/^[A-Z]/.test(pattern.text);
}

/** Whether a pattern matches every value: `_`, a name, or a tuple of those. */
export function matchesAll(pattern: RustNode | null): boolean {
  if (pattern === null) {
    // `_` is an anonymous token, so its match_pattern has no named child.
    return true;
  }
  const inner = unwrappedPattern(pattern);
  if (inner.type === "tuple_pattern") {
    return valuesIn(inner).every(matchesAll);
  }
  return binds(inner) || inner.type === "remaining_field_pattern";
}

/**
 * The variant a pattern tests for, by its last segment, or null when it
 * tests something else. An all-capitals name is a constant, which can
 * equal another constant, so it is not read as a variant.
 */
function variantOf(pattern: RustNode): string | null {
  const path =
    pattern.type === "tuple_struct_pattern" || pattern.type === "struct_pattern"
      ? pattern.childForFieldName("type")
      : pattern;
  if (
    path === null ||
    (path.type !== "identifier" && path.type !== "scoped_identifier")
  ) {
    return null;
  }
  const last = lastSegmentOf(path);
  return /^[A-Z]/.test(last) && /[a-z]/.test(last) ? last : null;
}

/** The patterns inside a tuple or a tuple variant, in order, with each `_`, which is an anonymous token. */
function partsOf(pattern: RustNode): RustNode[] {
  const type = pattern.childForFieldName("type");
  return pattern.children.filter(
    (child) =>
      (child.isNamed || child.type === "_") &&
      child.id !== type?.id &&
      !COMMENTS.has(child.type),
  );
}

/** Whether every part of one pattern can match what the same part of the other does. */
function partsOverlap(first: RustNode, second: RustNode): boolean {
  const left = partsOf(first);
  const right = partsOf(second);
  return (
    left.length !== right.length ||
    left.every((part, at) => {
      const other = right[at];
      return other === undefined || overlaps(part, other);
    })
  );
}

/** Whether some value can match both patterns. When the two cannot be compared, they can. */
export function overlaps(
  first: RustNode | null,
  second: RustNode | null,
): boolean {
  if (first === null || second === null) {
    return true;
  }
  const left = unwrappedPattern(first);
  const right = unwrappedPattern(second);
  if (left.type === "or_pattern") {
    return left.namedChildren.some((one) => overlaps(one, right));
  }

  if (right.type === "or_pattern") {
    return right.namedChildren.some((one) => overlaps(left, one));
  }

  if (LITERAL_PATTERNS.has(left.type) && LITERAL_PATTERNS.has(right.type)) {
    return left.text === right.text;
  }

  if (left.type === "tuple_pattern" && right.type === "tuple_pattern") {
    return partsOverlap(left, right);
  }
  const leftVariant = variantOf(left);
  const rightVariant = variantOf(right);
  if (leftVariant === null || rightVariant === null) {
    return true;
  }

  if (leftVariant !== rightVariant) {
    return false;
  }
  return (
    left.type !== "tuple_struct_pattern" ||
    right.type !== "tuple_struct_pattern" ||
    partsOverlap(left, right)
  );
}

/** What a pattern tests about `subject`: `subject == 1` for a literal, `subject matches P` for anything else. */
function patternTest(subject: string, pattern: RustNode | null): string {
  if (pattern?.type === "or_pattern") {
    return pattern.namedChildren
      .map((one) => patternTest(subject, one))
      .join(" || ");
  }
  const text = pattern?.text ?? "_";
  return pattern !== null && LITERAL_PATTERNS.has(pattern.type)
    ? `${subject} == ${text}`
    : `${subject} matches ${text}`;
}

/** What one arm tests on its own, with its guard. */
function ownTest(subject: string, arm: RustNode): string {
  const { pattern, guard } = patternParts(arm);
  const test = patternTest(subject, pattern);
  if (guard === null) {
    return test;
  }
  return pattern?.type === "or_pattern"
    ? `(${test}) && ${guard.text}`
    : `${test} && ${guard.text}`;
}

/** The condition an arm runs under: its own test, after each earlier arm that could have matched first did not. */
export function armCondition(
  subject: string,
  earlier: readonly RustNode[],
  arm: RustNode,
): string {
  const { pattern, guard } = patternParts(arm);
  const notMatched = earlier
    .filter((one) => overlaps(patternParts(one).pattern, pattern))
    .map((one) => `!(${ownTest(subject, one)})`);
  const own = ownTest(subject, arm);
  // An or-pattern's `||` would otherwise bind looser than the `&&` before it.
  const grouped =
    notMatched.length > 0 && pattern?.type === "or_pattern" && guard === null;
  return [...notMatched, grouped ? `(${own})` : own].join(" && ");
}

/**
 * The arm that runs when no other does: the first one that matches
 * every value, or else the last arm when it has no guard, since Rust
 * rejects a match whose arms leave a value unmatched. -1 when neither.
 */
export function defaultArmOf(arms: readonly RustNode[]): number {
  const catchAll = arms.findIndex((arm) => {
    const { pattern, guard } = patternParts(arm);
    return guard === null && matchesAll(pattern);
  });
  if (catchAll !== -1) {
    return catchAll;
  }
  const last = arms.at(-1);
  return last !== undefined && patternParts(last).guard === null
    ? arms.length - 1
    : -1;
}
