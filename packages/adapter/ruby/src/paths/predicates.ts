/**
 * Records what a condition tests instead of only its source text.
 *
 * The checker needs to know which member a test reads and what it
 * compares against, to find the status a caller's guard checks for. The
 * source text cannot tell it that, so a comparison, a null check and a
 * truthiness check each become their own predicate. Anything not
 * modelled here stays opaque, with its source text.
 */

import { constantOf, writtenLiteralOf } from "@suss/values";

import {
  booleanLiteralValue,
  children,
  field,
  numberLiteralValue,
  stringLiteralValue,
} from "../ast.js";
import { evaluatedValue, writtenNodeOf } from "../values/evaluator.js";
import { caseArmOf, patternTestText } from "./caseArms.js";
import { statusOfClass } from "./statusClasses.js";

import type { Predicate, ValueRef } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { RbNode } from "../parser.js";
import type { CaseArm, PatternTest } from "./caseArms.js";

/** The operators the IR models, by the text Ruby writes them as. */
const OPERATORS: Record<string, "eq" | "neq" | "gt" | "gte" | "lt" | "lte"> = {
  "==": "eq",
  "!=": "neq",
  ">": "gt",
  ">=": "gte",
  "<": "lt",
  "<=": "lte",
};

/** Ruby's own conversions, which say nothing about which member was read. */
export const CONVERSIONS: ReadonlySet<string> = new Set([
  "to_i",
  "to_s",
  "to_sym",
]);

const opaqueOf = (node: RbNode): Predicate => ({
  type: "opaque",
  sourceText: node.text,
  reason: "complexExpression",
});

/**
 * The input each operand of a body's conditions reads, by node id, for
 * the operands whose value came from exactly one input. `guardInputs`
 * builds it, and a client adds what reads its response's status, from
 * `statusReadsIn`.
 */
export type GuardInputs = ReadonlyMap<number, ValueRef>;

/** The operators that join two tests into one. */
const JOINING = new Set(["&&", "||", "and", "or"]);

/** How many names a kept test is followed through to what it was written as. */
const MAX_NAMES = 4;

/** What a condition is read with: where its operands came from, and the run's facts. */
interface Reads {
  readonly inputs: GuardInputs | undefined;
  readonly facts: Database | undefined;
  readonly depth: number;
}

/** What one condition tests. */
export function predicateOf(
  node: RbNode,
  inputs?: GuardInputs,
  facts?: Database,
): Predicate {
  return predicateIn(node, { inputs, facts, depth: 0 });
}

function predicateIn(node: RbNode, reads: Reads): Predicate {
  const arm = caseArmOf(node);
  if (arm !== null) {
    return caseArmPredicate(arm, reads);
  }

  if (node.type === "parenthesized_statements") {
    const inner = node.namedChild(0);
    return inner == null ? opaqueOf(node) : predicateIn(inner, reads);
  }

  if (node.type === "unary" && field(node, "operator")?.text === "!") {
    const operand = field(node, "operand") ?? node.namedChild(0);
    return operand == null
      ? opaqueOf(node)
      : { type: "negation", operand: predicateIn(operand, reads) };
  }

  if (node.type === "binary") {
    return binaryOf(node, reads);
  }

  const asked = calledMethod(node);
  if (asked === "nil?") {
    const receiver = field(node, "receiver");
    return receiver === null
      ? opaqueOf(node)
      : {
          type: "nullCheck",
          subject: valueRefOf(receiver, reads),
          negated: false,
        };
  }

  const tested = testAskedOf(node, asked, reads);
  if (tested !== null) {
    return tested;
  }

  if (node.type === "identifier") {
    const kept = keptTestOf(node, reads);
    if (kept !== null) {
      return kept;
    }
  }

  if (
    node.type === "identifier" ||
    memberChain(node) !== null ||
    reads.inputs?.has(node.id) === true
  ) {
    return {
      type: "truthinessCheck",
      subject: valueRefOf(node, reads),
      negated: false,
    };
  }

  return opaqueOf(node);
}

const KEPT_TEST_TYPES: ReadonlySet<string> = new Set([
  "binary",
  "unary",
  "parenthesized_statements",
  "identifier",
]);

function isKeptTestNode(node: RbNode): boolean {
  if (KEPT_TEST_TYPES.has(node.type)) {
    return true;
  }
  const method = calledMethod(node);
  return method === "nil?" || (method !== null && Object.hasOwn(ASKED, method));
}

/** A name with a test kept in it, `ok = res.is_a?(Net::HTTPSuccess)`, is that test. */
function keptTestOf(node: RbNode, reads: Reads): Predicate | null {
  if (reads.inputs?.has(node.id) === true || reads.depth >= MAX_NAMES) {
    return null;
  }
  const written = writtenNodeOf(node, reads.facts);
  if (written === null || written.id === node.id || !isKeptTestNode(written)) {
    return null;
  }
  const kept = predicateIn(written, { ...reads, depth: reads.depth + 1 });
  return kept.type === "opaque" ? null : kept;
}

/**
 * The values `predicateOf` reads a condition's subjects from, so a body
 * can ask where all of them came from before it builds any predicate.
 */
export function operandsOf(node: RbNode): RbNode[] {
  const arm = caseArmOf(node);
  if (arm !== null) {
    const tested = arm.tests.flatMap((test) =>
      (OPERANDS[test.kind] as (one: PatternTest) => RbNode[])(test),
    );
    return arm.guard === null
      ? tested
      : [...tested, ...operandsOf(arm.guard.test)];
  }

  if (node.type === "parenthesized_statements") {
    const inner = node.namedChild(0);
    return inner == null ? [] : operandsOf(inner);
  }
  if (node.type === "unary" && field(node, "operator")?.text === "!") {
    const operand = field(node, "operand") ?? node.namedChild(0);
    return operand == null ? [] : operandsOf(operand);
  }
  if (node.type === "binary") {
    const operator = field(node, "operator")?.text ?? "";
    const sides = [field(node, "left"), field(node, "right")].filter(
      (side): side is RbNode => side !== null,
    );
    if (JOINING.has(operator)) {
      return sides.flatMap(operandsOf);
    }
    return OPERATORS[operator] === undefined && operator !== "===" ? [] : sides;
  }
  const receiver = field(node, "receiver");
  if (calledMethod(node) === "nil?" && receiver !== null) {
    return operandsOf(receiver);
  }
  if (Object.hasOwn(ASKED, calledMethod(node) ?? "") && receiver !== null) {
    return [receiver, ...children(field(node, "arguments"))].filter(
      mayReadAnInput,
    );
  }
  return mayReadAnInput(node) ? [node] : [];
}

/**
 * Whether a subject is written the way a read of an input is: a name, a
 * member read with no arguments, or an entry read. A literal or a call
 * with arguments computes its value, and asking where it came from costs
 * a walk that ends at the call.
 */
function mayReadAnInput(node: RbNode): boolean {
  return (
    node.type === "identifier" ||
    node.type === "element_reference" ||
    memberChain(node) !== null
  );
}

function binaryOf(node: RbNode, reads: Reads): Predicate {
  const operator = field(node, "operator")?.text ?? "";
  const left = field(node, "left");
  const right = field(node, "right");
  if (left === null || right === null) {
    return opaqueOf(node);
  }
  if (operator === "===") {
    return caseEqualsOf(right, left, reads) ?? opaqueOf(node);
  }
  const op = OPERATORS[operator];
  if (op !== undefined) {
    return {
      type: "comparison",
      left: valueRefOf(left, reads),
      op,
      right: valueRefOf(right, reads),
    };
  }
  if (JOINING.has(operator)) {
    return {
      type: "compound",
      op: operator === "&&" || operator === "and" ? "and" : "or",
      operands: [predicateIn(left, reads), predicateIn(right, reads)],
    };
  }
  return opaqueOf(node);
}

/** `pattern === subject` where Ruby's `===` tests a range, a class of response or a value the project wrote. */
function caseEqualsOf(
  subject: RbNode,
  pattern: RbNode,
  reads: Reads,
): Predicate | null {
  const { facts } = reads;
  const ofClass = statusOfClass(objectRefOf(subject), pattern.text, facts);
  if (ofClass !== null) {
    return ofClass;
  }
  const range = rangeOfNumbers(pattern, facts);
  if (range !== null) {
    return withinRange(valueRefOf(subject, reads), range);
  }
  const value = writtenLiteralOf(evaluatedValue(pattern, facts));
  return value === undefined || value === null
    ? null
    : equalsLiteral(valueRefOf(subject, reads), value);
}

/** The questions a method asks that come down to comparisons, by the method's name. */
const ASKED: Record<
  string,
  (receiver: RbNode, args: readonly RbNode[], reads: Reads) => Predicate | null
> = {
  "include?": amongReceiver,
  "member?": amongReceiver,
  "cover?": amongReceiver,
  "is_a?": isInstance,
  "kind_of?": isInstance,
  "between?": (receiver, [first, last], reads) => {
    const [min, max] = [first, last].map((bound) =>
      bound === undefined ? null : numberOf(bound, reads.facts),
    );
    return typeof min === "number" && typeof max === "number"
      ? withinRange(valueRefOf(receiver, reads), {
          min,
          max,
          excludesMax: false,
        })
      : null;
  },
};

function testAskedOf(
  node: RbNode,
  asked: string | null,
  reads: Reads,
): Predicate | null {
  const read =
    asked === null || !Object.hasOwn(ASKED, asked) ? undefined : ASKED[asked];
  const receiver = field(node, "receiver");
  return read === undefined || receiver === null
    ? null
    : read(receiver, children(field(node, "arguments")), reads);
}

/** `r.is_a?(Net::HTTPSuccess)` */
function isInstance(
  receiver: RbNode,
  [className]: readonly RbNode[],
  { facts }: Reads,
): Predicate | null {
  return className === undefined
    ? null
    : statusOfClass(objectRefOf(receiver), className.text, facts);
}

/**
 * `[404, 410].include?(status)` as an equality with each one, and
 * `(200..299).cover?(status)` as the two bounds. Null when suss can't
 * tell every value in the receiver.
 */
function amongReceiver(
  receiver: RbNode,
  [tested]: readonly RbNode[],
  reads: Reads,
): Predicate | null {
  if (tested === undefined) {
    return null;
  }
  const range = rangeOfNumbers(receiver, reads.facts);
  if (range !== null) {
    return withinRange(valueRefOf(tested, reads), range);
  }
  const listed = evaluatedValue(receiver, reads.facts);
  const values =
    listed.kind === "sequence"
      ? listed.items.map((item) =>
          item.presence === "optional"
            ? undefined
            : writtenLiteralOf(item.value),
        )
      : [];
  const settled = values.flatMap((value) =>
    value === undefined ? [] : [value],
  );
  const subject = valueRefOf(tested, reads);
  return settled.length === 0 || settled.length < values.length
    ? null
    : joined(
        "or",
        settled.map((value) => equalsLiteral(subject, value)),
      );
}

function equalsLiteral(
  left: ValueRef,
  value: string | number | boolean | null,
): Predicate {
  return {
    type: "comparison",
    left,
    op: "eq",
    right: { type: "literal", value },
  };
}

/** A range of numbers, with null for an end the source leaves open, as `400..` does. */
interface NumberRange {
  readonly min: number | null;
  readonly max: number | null;
  readonly excludesMax: boolean;
}

function withinRange(
  left: ValueRef,
  { min, max, excludesMax }: NumberRange,
): Predicate {
  const bound = (op: "gte" | "lt" | "lte", value: number): Predicate => ({
    type: "comparison",
    left,
    op,
    right: { type: "literal", value },
  });
  return joined("and", [
    ...(min === null ? [] : [bound("gte", min)]),
    ...(max === null ? [] : [bound(excludesMax ? "lt" : "lte", max)]),
  ]);
}

/**
 * `200..299`, `200...300` or `400..`, written here or kept in a constant
 * or a local. Null when an end is written and suss can't tell its number.
 */
function rangeOfNumbers(
  node: RbNode,
  facts: Database | undefined,
): NumberRange | null {
  const written = rangeWrittenAt(node) ?? rangeKeptIn(node, facts);
  if (written === null) {
    return null;
  }
  const from = field(written, "begin");
  const to = field(written, "end");
  const min = from === null ? null : numberOf(from, facts);
  const max = to === null ? null : numberOf(to, facts);
  const unread =
    (from !== null && min === null) || (to !== null && max === null);
  return unread || (min === null && max === null)
    ? null
    : { min, max, excludesMax: field(written, "operator")?.text === "..." };
}

function rangeKeptIn(node: RbNode, facts: Database | undefined): RbNode | null {
  const written = writtenNodeOf(node, facts);
  return written === null ? null : rangeWrittenAt(written);
}

function rangeWrittenAt(node: RbNode): RbNode | null {
  if (node.type === "range") {
    return node;
  }
  if (calledMethod(node) === "freeze") {
    const receiver = field(node, "receiver");
    return receiver === null ? null : rangeWrittenAt(receiver);
  }
  const inner =
    node.type === "parenthesized_statements" ? node.namedChild(0) : null;
  return inner === null ? null : rangeWrittenAt(inner);
}

function numberOf(node: RbNode, facts: Database | undefined): number | null {
  const value = constantOf(evaluatedValue(node, facts));
  return typeof value === "number" ? value : null;
}

/** The object a test is asked of, `response`, as the name its members are read off. */
function objectRefOf(node: RbNode): ValueRef | null {
  const chain = memberChain(node);
  const [name, ...accessChain] = chain ?? [];
  return name === undefined ? null : { type: "dependency", name, accessChain };
}

type PatternReading<T> = {
  [K in PatternTest["kind"]]: (
    test: Extract<PatternTest, { kind: K }>,
    reads: Reads,
  ) => T;
};

const quotedTest = (test: PatternTest): Predicate => ({
  type: "opaque",
  sourceText: patternTestText(test),
  reason: "complexExpression",
});

const PATTERN_PREDICATES: PatternReading<Predicate> = {
  equals: (test, reads) => ({
    type: "comparison",
    left: valueRefOf(test.subject, reads),
    op: "eq",
    right: valueRefOf(test.pattern, reads),
  }),
  caseEquals: (test, reads) =>
    caseEqualsOf(test.subject, test.pattern, reads) ?? quotedTest(test),
  matches: (test, reads) =>
    caseEqualsOf(test.subject, test.pattern, reads) ?? quotedTest(test),
  condition: (test, reads) => predicateIn(test.test, reads),
};

/** The nodes each test's predicate reads a value from, as `operandsOf` gives them for a comparison. */
const OPERANDS: PatternReading<RbNode[]> = {
  equals: (test) => [test.subject, test.pattern],
  caseEquals: (test) => [test.subject].filter(mayReadAnInput),
  matches: (test) => [test.subject].filter(mayReadAnInput),
  condition: (test) => operandsOf(test.test),
};

/** Any one of an arm's tests picks it, and its guard must also be true. */
function caseArmPredicate(arm: CaseArm, reads: Reads): Predicate {
  const tests = arm.tests.map((test) =>
    (
      PATTERN_PREDICATES[test.kind] as (
        one: PatternTest,
        given: Reads,
      ) => Predicate
    )(test, reads),
  );
  const guard = arm.guard === null ? [] : [guardPredicate(arm.guard, reads)];
  return joined("and", [
    ...(tests.length === 0 ? [] : [joined("or", tests)]),
    ...guard,
  ]);
}

function guardPredicate(
  guard: NonNullable<CaseArm["guard"]>,
  reads: Reads,
): Predicate {
  const test = predicateIn(guard.test, reads);
  return guard.negated ? { type: "negation", operand: test } : test;
}

/** Several predicates joined with `op`, or the one predicate when there is only one. */
function joined(op: "and" | "or", operands: Predicate[]): Predicate {
  const [only] = operands;
  return operands.length === 1 && only !== undefined
    ? only
    : { type: "compound", op, operands };
}

/** The value one side of a test reads. */
function valueRefOf(node: RbNode, reads: Reads): ValueRef {
  const literal = literalOf(node);
  if (literal !== null) {
    return literal;
  }
  const input = reads.inputs?.get(node.id);
  if (input !== undefined) {
    return input;
  }
  const [name, ...accessChain] = memberChain(node) ?? [];
  return name === undefined || accessChain.length === 0
    ? { type: "unresolved", sourceText: node.text }
    : { type: "dependency", name, accessChain };
}

function literalOf(node: RbNode): ValueRef | null {
  if (node.type === "integer") {
    const value = numberLiteralValue(node);
    return value === null ? null : { type: "literal", value };
  }
  const string = stringLiteralValue(node);
  if (string !== null) {
    return { type: "literal", value: string };
  }
  const boolean = booleanLiteralValue(node);
  return boolean === null ? null : { type: "literal", value: boolean };
}

/**
 * `response.status` as the name it starts from plus the members read off
 * it, so a reader can ask which member the test read. A trailing
 * conversion does not change which member was read, so
 * `response.code.to_i` comes out as `["response", "code"]`. Null for a
 * call with arguments, or a chain that does not start at a name.
 */
function memberChain(node: RbNode, tail: string[] = []): string[] | null {
  if (node.type === "identifier") {
    return [node.text, ...tail];
  }
  const called = calledMethod(node);
  const receiver = field(node, "receiver");
  if (
    called === null ||
    receiver === null ||
    field(node, "arguments") !== null
  ) {
    return null;
  }
  const rest =
    CONVERSIONS.has(called) && tail.length === 0 ? tail : [called, ...tail];
  return memberChain(receiver, rest);
}

/** The method a call invokes, or null for anything other than a call without a block. */
function calledMethod(node: RbNode): string | null {
  if (node.type !== "call" || field(node, "block") !== null) {
    return null;
  }
  return field(node, "method")?.text ?? null;
}
