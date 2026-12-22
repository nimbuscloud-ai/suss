/**
 * Tests of a builder's field, or of a parameter, in a helper. The helper
 * is read without its caller, so the test is remembered and settled at
 * each call from the value the caller's path gave the field.
 */

import { scalarOf } from "@suss/values";

import { evaluatedValue } from "../values/evaluator.js";
import { changedBy, conditionText, valueByCaller } from "./state.js";
import { valueAt } from "./values.js";

import type { RawCondition } from "@suss/extractor";
import type { GoNode } from "../parser.js";
import type { GoRun } from "../paths/bodyPaths.js";
import type { GoResponseScope } from "../terminals.js";
import type { PlacedStep } from "./builderSteps.js";
import type { FollowedRead, PathState, Step } from "./state.js";
import type { OpenField, OpenValue, SentValue } from "./values.js";
import type { EarlierStatus } from "./written.js";

/** A test of a builder's field against a literal, for the caller to settle from what the field had at the call. */
interface FieldTest extends Comparison {
  /** The scope whose terms `value` is in. */
  readonly scope: GoResponseScope;
  readonly value: Exclude<OpenValue, EarlierStatus>;
  /** The literal the field is compared with, null for `nil`. */
  readonly literal: string | number | boolean | null;
}

interface Comparison {
  readonly compares: "equal" | "less" | "atMost";
  /** Whether the condition is true where the comparison is. */
  readonly whenTrue: boolean;
}

export const fieldTests = new WeakMap<RawCondition, FieldTest>();

export function withoutFieldTests(
  conditions: readonly RawCondition[],
): RawCondition[] {
  return conditions.filter((condition) => !fieldTests.has(condition));
}

/** A condition's text with the field it tests, since two builders' tests can be written the same. */
export function testText(condition: RawCondition): string {
  const test = fieldTests.get(condition);
  return JSON.stringify([conditionText(condition), test?.value ?? null]);
}

const COMPARISONS: Record<string, Comparison> = {
  "==": { compares: "equal", whenTrue: true },
  "!=": { compares: "equal", whenTrue: false },
  "<": { compares: "less", whenTrue: true },
  ">=": { compares: "less", whenTrue: false },
  "<=": { compares: "atMost", whenTrue: true },
  ">": { compares: "atMost", whenTrue: false },
};

/** Remembers what a condition tests, when it tests a builder's field as the function got it. */
export function noteFieldTest(
  condition: RawCondition,
  expression: GoNode | null,
  scope: GoResponseScope,
  placed: readonly PlacedStep<Step>[],
): void {
  const test = expression === null ? null : fieldTestIn(expression, scope);
  if (
    expression === null ||
    test === null ||
    changedBefore(expression, test.value, scope, placed)
  ) {
    return;
  }
  const whenTrue = test.whenTrue === (condition.polarity === "positive");
  fieldTests.set(condition, { ...test, scope, whenTrue });
}

interface TestedField extends Omit<FieldTest, "scope"> {
  readonly value: OpenField;
}

const FIELD_TESTS: Record<
  string,
  (expression: GoNode, scope: GoResponseScope) => TestedField | null
> = {
  parenthesized_expression: (expression, scope) => {
    const [inner] = expression.namedChildren;
    return inner === undefined ? null : fieldTestIn(inner, scope);
  },
  unary_expression: (expression, scope) => {
    const operand = expression.childForFieldName("operand");
    const inner =
      operand === null || expression.childForFieldName("operator")?.text !== "!"
        ? null
        : fieldTestIn(operand, scope);
    return inner === null ? null : { ...inner, whenTrue: !inner.whenTrue };
  },
  selector_expression: (expression, scope) => {
    const value = valueAt(expression, scope);
    return value.kind === "field"
      ? { value, literal: true, compares: "equal", whenTrue: true }
      : null;
  },
  binary_expression: (expression, scope) => {
    const operator = expression.childForFieldName("operator")?.text ?? "";
    const comparison = COMPARISONS[operator];
    const left = expression.childForFieldName("left");
    const right = expression.childForFieldName("right");
    if (comparison === undefined || left === null || right === null) {
      return null;
    }
    const value = valueAt(left, scope);
    if (value.kind !== "field") {
      return null;
    }

    if (right.type === "nil") {
      return { value, literal: null, ...comparison };
    }
    const literal = scalarOf(evaluatedValue(right, scope.run.db));
    return literal === null ? null : { value, literal, ...comparison };
  },
};

function fieldTestIn(
  expression: GoNode,
  scope: GoResponseScope,
): TestedField | null {
  return FIELD_TESTS[expression.type]?.(expression, scope) ?? null;
}

/** Whether the function may have written the field by the time the test runs, so the test doesn't see what the caller left there. */
function changedBefore(
  test: GoNode,
  value: OpenField,
  { fn }: GoResponseScope,
  placed: readonly PlacedStep<Step>[],
): boolean {
  return (
    loopsAround(test, fn).length > 0 ||
    placed.some(
      ({ node, step }) =>
        node.startIndex < test.startIndex && mayWrite(step, value),
    )
  );
}

function mayWrite(step: Step, { id, field }: OpenField): boolean {
  return (
    step.kind === "unread" ||
    changedBy(step).some(
      (one) => one.id === id && (one.field === null || one.field === field),
    )
  );
}

/** The loops of the function whose body the node runs in. */
export function loopsAround(node: GoNode, fn: GoNode): GoNode[] {
  const loops: GoNode[] = [];
  for (
    let at = node;
    at.parent !== null && at.parent.id !== fn.id;
    at = at.parent
  ) {
    if (at.parent.type === "for_statement" && at.fieldName === "body") {
      loops.push(at.parent);
    }
  }
  return loops;
}

/**
 * A function's conditions at a call, or null when one of them can't hold
 * there. A test of a builder's field that the path settles goes away, and
 * one that depends on a builder the caller was given itself becomes the
 * caller's.
 */
export function conditionsAtCall(
  conditions: readonly RawCondition[],
  followed: FollowedRead,
  before: PathState,
  scope: GoResponseScope,
): RawCondition[] | null {
  const { read } = followed;
  const kept: RawCondition[] = [];
  for (const condition of conditions) {
    const test = fieldTests.get(condition);
    if (test === undefined || test.scope !== read.scope) {
      kept.push(condition);
      continue;
    }
    const value = valueByCaller(test.value, followed, before.fields);
    const isTrue = COMPARES[test.compares](value, test.literal, read.scope.run);
    if (isTrue !== null && isTrue !== test.whenTrue) {
      return null;
    }

    if (isTrue === null) {
      const still = { ...condition };
      if (value.kind === "field" || value.kind === "parameter") {
        fieldTests.set(still, { ...test, scope, value });
      }
      kept.push(still);
    }
  }
  return kept;
}

const ZEROES: ReadonlySet<FieldTest["literal"]> = new Set([null, 0, "", false]);

/** The expressions that are never `nil`. */
const NEVER_NIL: ReadonlySet<string> = new Set([
  "composite_literal",
  "func_literal",
]);

/** Compares a value with a literal, or gives null when suss can't tell. */
type Compare = (
  value: SentValue,
  literal: FieldTest["literal"],
  run: GoRun,
) => boolean | null;

const COMPARES: Record<Comparison["compares"], Compare> = {
  equal: equalsLiteral,
  less: byNumber((one, other) => one < other),
  atMost: byNumber((one, other) => one <= other),
};

function byNumber(compare: (one: number, other: number) => boolean): Compare {
  return (value, literal, run) => {
    const settled =
      value.kind === "written"
        ? scalarOf(evaluatedValue(value.node, run.db))
        : null;
    const number = value.kind === "zero" ? 0 : settled;
    return typeof number === "number" && typeof literal === "number"
      ? compare(number, literal)
      : null;
  };
}

function equalsLiteral(
  value: SentValue,
  literal: FieldTest["literal"],
  run: GoRun,
): boolean | null {
  if (value.kind === "zero") {
    return ZEROES.has(literal);
  }

  if (value.kind !== "written") {
    return null;
  }
  const { node } = value;
  if (literal !== null) {
    const settled = scalarOf(evaluatedValue(node, run.db));
    return settled === null ? null : settled === literal;
  }

  if (node.type === "nil") {
    return true;
  }
  const built =
    node.type === "unary_expression" ? node.childForFieldName("operand") : node;
  return NEVER_NIL.has(built?.type ?? "") ? false : null;
}
