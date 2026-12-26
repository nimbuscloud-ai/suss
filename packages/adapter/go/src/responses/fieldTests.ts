/**
 * Tests a helper makes of a builder's field, or of a parameter. The helper
 * is read without its caller, so the test is remembered and settled at
 * each call from the value the caller's path gave it.
 */

import { scalarOf } from "@suss/values";

import { operandsOf, predicateOf } from "../paths/predicates.js";
import { localDeclarationFor } from "../values/bindings.js";
import { evaluatedValue } from "../values/evaluator.js";
import { broughtUp, conditionText, isOneOf } from "./conditions.js";
import { loopsAround } from "./placing.js";
import { changedBy, EVERY_BUILDER, valueByCaller } from "./state.js";
import { settledScalar, valueAt } from "./values.js";
import { writesToName } from "./writes.js";

import type { ComparisonOp, Predicate, ValueRef } from "@suss/behavioral-ir";
import type { ConditionInfo, RawCondition } from "@suss/extractor";
import type { GoNode } from "../parser.js";
import type { GoRun } from "../paths/bodyPaths.js";
import type { GoResponseScope } from "../terminals.js";
import type { PlacedStep } from "./builderSteps.js";
import type { FollowedRead, PathState, Step } from "./state.js";
import type { OpenField, SentValue } from "./values.js";

/** A test the caller can settle, once it knows what the values in it are. */
interface FieldTest {
  /** The scope whose terms the values are in. */
  readonly scope: GoResponseScope;
  readonly predicate: Predicate;
  /** What each open value in the predicate is, by the name the predicate gives it. */
  readonly values: ReadonlyMap<string, SentValue>;
}

export const fieldTests = new WeakMap<RawCondition, FieldTest>();

/** A condition's text with the values it tests, since two builders' tests can be written the same. */
export function testText(condition: RawCondition): string {
  const values = [...(fieldTests.get(condition)?.values.values() ?? [])];
  const open = values.map((value) =>
    value.kind === "written" ? value.node.id : value,
  );
  return JSON.stringify([conditionText(condition), open]);
}

/** Remembers what a condition tests, when it tests a parameter or a builder's field as the function got it. */
export function noteFieldTest(
  condition: RawCondition,
  expression: GoNode | null,
  scope: GoResponseScope,
  placed: readonly PlacedStep<Step>[],
): void {
  if (!scope.hasCaller) {
    return;
  }
  const values = new Map<string, SentValue>();
  const inputs = new Map<number, ValueRef>();
  for (const operand of expression === null ? [] : operandsOf(expression)) {
    const value = valueAt(operand, scope);
    const settled =
      value.kind === "written" ? settledScalar(value, scope.run) : null;
    if (settled !== null) {
      inputs.set(operand.id, { type: "literal", value: settled });
      continue;
    }

    // `predicateOf` puts a constant it finds itself ahead of the inputs, and that one can be out of date.
    if (scalarOf(evaluatedValue(operand)) !== null) {
      return;
    }

    if (isAsGiven(operand, value, scope, placed)) {
      const name = JSON.stringify(value);
      values.set(name, value);
      inputs.set(operand.id, { type: "dependency", name, accessChain: [] });
    }
  }

  if (expression !== null && values.size > 0) {
    const predicate = predicateOf(expression, undefined, inputs);
    fieldTests.set(condition, { scope, predicate, values });
  }
}

/**
 * Whether a path needed the call to fail, as the one past
 * `if err := enc.Encode(v); err != nil` did. Its test then comes out the
 * other way when the error is nil.
 */
export function needsFailure(
  call: GoNode,
  { expression, polarity }: ConditionInfo<GoNode>,
  { run }: GoResponseScope,
): boolean {
  if (expression === null) {
    return false;
  }
  const inputs = new Map(
    operandsOf(expression)
      .filter((operand) => isErrorOf(operand, call))
      .map((operand): [number, ValueRef] => [operand.id, THE_ERROR]),
  );
  const values = new Map([[THE_ERROR.name, NO_ERROR]]);
  const isTrue =
    inputs.size === 0
      ? null
      : settled(predicateOf(expression, undefined, inputs), { values, run });
  return isTrue !== null && isTrue !== (polarity === "positive");
}

const THE_ERROR = {
  type: "dependency",
  name: "",
  accessChain: [],
} satisfies ValueRef;

const NO_ERROR: SentValue = { kind: "zero", text: "nil" };

/** Whether an expression is the call, or a name with the last thing the call gives back, which is where Go puts an error. */
export function isErrorOf(expression: GoNode, call: GoNode): boolean {
  if (expression.id === call.id) {
    return true;
  }
  const declared =
    expression.type === "identifier" ? localDeclarationFor(expression) : null;
  return (
    declared !== null &&
    writesToName(declared.name).some(
      ({ value, target, taken }) =>
        value?.id === call.id && (taken === null || isLastOfItsList(target)),
    )
  );
}

/**
 * Whether `expression` reads `call`'s returned error without any later write
 * to the same error variable between `call` and `expression`.
 */
function isCurrentErrorOf(expression: GoNode, call: GoNode): boolean {
  if (expression.id === call.id) {
    return true;
  }
  const declared =
    expression.type === "identifier" ? localDeclarationFor(expression) : null;
  if (declared === null) {
    return false;
  }
  const writes = writesToName(declared.name);
  const fromCall = writes.some(
    ({ value, target, taken, statement }) =>
      value?.id === call.id &&
      statement.endIndex <= expression.startIndex &&
      (taken === null || isLastOfItsList(target)),
  );
  const overwrittenBefore = writes.some(
    ({ value, statement }) =>
      value?.id !== call.id &&
      statement.startIndex >= call.endIndex &&
      statement.endIndex <= expression.startIndex,
  );
  return fromCall && !overwrittenBefore;
}

function errorInputsOf(
  expression: GoNode,
  call: GoNode,
): Map<number, ValueRef> {
  const directCalls = expression
    .descendantsOfType(["call_expression"])
    .filter((one) => one.id === call.id);
  const matched = [
    ...operandsOf(expression).filter((operand) =>
      isCurrentErrorOf(operand, call),
    ),
    ...(expression.id === call.id ? [expression] : directCalls),
  ];
  return new Map(
    matched.map((node): [number, ValueRef] => [node.id, THE_ERROR]),
  );
}

/** Whether a condition guarantees that `call`'s current returned error is non-nil. */
export function needsCurrentFailure(
  call: GoNode,
  { expression, polarity }: ConditionInfo<GoNode>,
): boolean {
  if (expression === null) {
    return false;
  }
  const inputs = errorInputsOf(expression, call);
  return (
    inputs.size > 0 &&
    predicateGuaranteesError(
      predicateOf(expression, undefined, inputs),
      polarity === "positive",
      true,
    )
  );
}

/** Whether a condition guarantees that `call`'s current returned error is nil. */
export function needsCurrentSuccess(
  call: GoNode,
  { expression, polarity }: ConditionInfo<GoNode>,
): boolean {
  if (expression === null) {
    return false;
  }
  const inputs = errorInputsOf(expression, call);
  return (
    inputs.size > 0 &&
    predicateGuaranteesError(
      predicateOf(expression, undefined, inputs),
      polarity === "positive",
      false,
    )
  );
}

function predicateGuaranteesError(
  predicate: Predicate,
  wantTrue: boolean,
  wantNonNil: boolean,
): boolean {
  if (predicate.type === "nullCheck") {
    return (
      predicate.subject === THE_ERROR &&
      (wantNonNil
        ? predicate.negated === wantTrue
        : predicate.negated !== wantTrue)
    );
  }
  if (predicate.type === "negation") {
    return predicateGuaranteesError(predicate.operand, !wantTrue, wantNonNil);
  }
  if (predicate.type === "compound") {
    const anyArm =
      (predicate.op === "and" && wantTrue) ||
      (predicate.op === "or" && !wantTrue);
    return anyArm
      ? predicate.operands.some((one) =>
          predicateGuaranteesError(one, wantTrue, wantNonNil),
        )
      : predicate.operands.every((one) =>
          predicateGuaranteesError(one, wantTrue, wantNonNil),
        );
  }
  return false;
}

function isLastOfItsList({ id, parent, fieldName }: GoNode): boolean {
  const beside = (parent?.namedChildren ?? []).filter(
    (one) => one.fieldName === fieldName,
  );
  return beside.at(-1)?.id === id;
}

/** Whether a value a test reads is still what the function was given. */
function isAsGiven(
  operand: GoNode,
  value: SentValue,
  { fn }: GoResponseScope,
  placed: readonly PlacedStep<Step>[],
): boolean {
  if (value.kind !== "field") {
    return value.kind === "parameter";
  }
  return (
    loopsAround(operand, fn).length === 0 &&
    !placed.some(
      ({ node, step }) =>
        node.startIndex < operand.endIndex && mayWrite(step, value),
    )
  );
}

function mayWrite(step: Step, { id, field }: OpenField): boolean {
  return (
    step.kind === "unread" ||
    changedBy(step).some(
      (one) =>
        (one.id === id || one.id === EVERY_BUILDER) &&
        (one.field === null || one.field === field),
    )
  );
}

/**
 * A function's conditions at a call, or null when one of them can't be
 * met there. A test the path settles goes away, and one that depends on
 * something the caller was given itself becomes the caller's.
 */
export function conditionsAtCall(
  conditions: readonly RawCondition[],
  followed: FollowedRead,
  before: PathState,
  scope: GoResponseScope,
): RawCondition[] | null {
  const { read, call } = followed;
  const kept: RawCondition[] = [];
  for (const condition of conditions) {
    if (!isOneOf(condition, read.scope)) {
      kept.push(condition);
      continue;
    }
    const still = broughtUp(condition, call, scope);
    const test = fieldTests.get(condition);
    if (test === undefined) {
      kept.push(still);
      continue;
    }
    const values = new Map(
      [...test.values].map(([name, value]) => [
        name,
        valueByCaller(value, followed, before.fields, scope),
      ]),
    );
    const isTrue = settled(test.predicate, { values, run: read.scope.run });
    if (isTrue === null) {
      kept.push(still);
      noteStillOpen(still, { ...test, scope, values });
      continue;
    }

    if (isTrue !== (condition.polarity === "positive")) {
      return null;
    }
  }
  return kept;
}

/** Remembers a test that has come up to a caller, when that function's own caller can still settle it. */
function noteStillOpen(condition: RawCondition, test: FieldTest): void {
  const isOpen = [...test.values.values()].some(
    ({ kind }) => kind === "field" || kind === "parameter",
  );
  if (isOpen && test.scope.hasCaller) {
    fieldTests.set(condition, test);
  }
}

/** The tests among a path's conditions that a caller can still settle, as text. */
export function openTests(conditions: readonly RawCondition[]): string[] {
  return conditions.filter((one) => fieldTests.has(one)).map(testText);
}

type Scalar = string | number | boolean | null;

/** Go's zero value of whatever type the other side has. */
const ZERO = Symbol("zero");

interface Settling {
  readonly values: ReadonlyMap<string, SentValue>;
  readonly run: GoRun;
}

type SettledBy = {
  readonly [Kind in Predicate["type"]]: (
    predicate: Extract<Predicate, { type: Kind }>,
    settling: Settling,
  ) => boolean | null;
};

const never = (): null => null;

const SETTLED_BY: SettledBy = {
  comparison: ({ left, op, right }, settling) =>
    compared(scalarOfRef(left, settling), op, scalarOfRef(right, settling)),
  nullCheck: ({ subject, negated }, settling) => {
    const isNull = isNil(valueOfRef(subject, settling));
    return isNull === null ? null : isNull !== negated;
  },
  truthinessCheck: ({ subject, negated }, settling) => {
    const isTrue = compared(scalarOfRef(subject, settling), "eq", true);
    return isTrue === null ? null : isTrue !== negated;
  },
  negation: ({ operand }, settling) => {
    const isTrue = settled(operand, settling);
    return isTrue === null ? null : !isTrue;
  },
  compound: ({ op, operands }, settling) => {
    const each = operands.map((operand) => settled(operand, settling));
    // One false settles an `and`, and one true settles an `or`.
    const decides = op === "or";
    if (each.includes(decides)) {
      return decides;
    }
    return each.includes(null) ? null : !decides;
  },
  typeCheck: never,
  propertyExists: never,
  call: never,
  opaque: never,
};

/** Whether a predicate is true for these values, or null when suss can't tell. */
function settled(predicate: Predicate, settling: Settling): boolean | null {
  // The table gives each type the predicate of that type, which TypeScript can't follow through the lookup.
  const settle = SETTLED_BY[predicate.type] as (
    predicate: Predicate,
    settling: Settling,
  ) => boolean | null;
  return settle(predicate, settling);
}

function valueOfRef(ref: ValueRef, { values }: Settling): SentValue | null {
  return ref.type === "dependency" ? (values.get(ref.name) ?? null) : null;
}

function scalarOfRef(
  ref: ValueRef,
  settling: Settling,
): Scalar | typeof ZERO | undefined {
  if (ref.type === "literal") {
    return ref.value;
  }
  const value = valueOfRef(ref, settling);
  if (value?.kind === "zero") {
    return ZERO;
  }
  return value?.kind === "written"
    ? (settledScalar(value, settling.run) ?? undefined)
    : undefined;
}

const ZEROES: Readonly<Record<string, Scalar>> = {
  number: 0,
  string: "",
  boolean: false,
};

function compared(
  one: Scalar | typeof ZERO | undefined,
  op: ComparisonOp,
  other: Scalar | typeof ZERO | undefined,
): boolean | null {
  if (one === ZERO && other === ZERO) {
    return COMPARES[op](0, 0);
  }

  if (typeof one === "symbol") {
    return compared(ZEROES[typeof other], op, other);
  }

  if (typeof other === "symbol") {
    return compared(one, op, ZEROES[typeof one]);
  }
  const isComparable =
    one !== null &&
    other !== null &&
    one !== undefined &&
    other !== undefined &&
    typeof one === typeof other;
  return isComparable ? COMPARES[op](one, other) : null;
}

type Compare = (
  one: NonNullable<Scalar>,
  other: NonNullable<Scalar>,
) => boolean;

const COMPARES: Record<ComparisonOp, Compare> = {
  eq: (one, other) => one === other,
  neq: (one, other) => one !== other,
  gt: (one, other) => one > other,
  gte: (one, other) => one >= other,
  lt: (one, other) => one < other,
  lte: (one, other) => one <= other,
};

/** The expressions that are never `nil`. */
const NEVER_NIL: ReadonlySet<string> = new Set([
  "composite_literal",
  "func_literal",
]);

/** Whether a value is `nil`, or null when suss can't tell. */
function isNil(value: SentValue | null): boolean | null {
  if (value?.kind === "zero") {
    return true;
  }

  if (value?.kind !== "written") {
    return null;
  }
  const { node } = value;
  if (node.type === "nil") {
    return true;
  }
  const built =
    node.type === "unary_expression" ? node.childForFieldName("operand") : node;
  return NEVER_NIL.has(built?.type ?? "") ? false : null;
}
