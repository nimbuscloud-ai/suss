/**
 * Turns a condition expression into a Predicate.
 *
 * The checker reads a transition's conditions to tell a status test from an
 * ordinary one, and an opaque condition gives it nothing to read. Each side
 * of a comparison goes through the shared value evaluator, so a status
 * written as a named constant comes out as its number.
 */

import { settledLiteralOf, settledRefOf, takenOverUnread } from "@suss/values";

import { allChildren, children, field } from "../ast.js";
import {
  evaluatedValue,
  moduleOf,
  writtenNodeOf,
} from "../values/evaluator.js";
import { originOf } from "../values/origin.js";
import { caseArmOf, patternTestText } from "./caseArms.js";

import type { ComparisonOp, Predicate, ValueRef } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { PyNode } from "../parser.js";
import type { CaseArm, PatternTest } from "./caseArms.js";

/** Python's own spelling of each operator the IR models. */
const COMPARISONS: Record<string, ComparisonOp> = {
  "==": "eq",
  "!=": "neq",
  "<>": "neq",
  ">": "gt",
  ">=": "gte",
  "<": "lt",
  "<=": "lte",
};

/** Joined with a space so `is not` and `not in` come out as one operator. */
function operatorText(node: PyNode): string {
  return allChildren(node)
    .filter((child) => !child.isNamed)
    .map((child) => child.text)
    .join(" ");
}

/**
 * What each operand of a body's conditions reads, by node id, for the
 * operands whose value came from exactly one input and for those that
 * start at a name captured from a function around the unit.
 * `guardInputs` builds it, and a client adds what reads its response's
 * status, from `statusReadsIn`.
 */
export type GuardInputs = ReadonlyMap<number, ValueRef>;

function valueRefOf(
  node: PyNode,
  facts: Database | undefined,
  inputs: GuardInputs | undefined,
): ValueRef {
  const written = settledRefOf(evaluatedValue(node, facts));
  if (written !== null) {
    return written;
  }
  const input = inputs?.get(node.id);
  if (input !== undefined) {
    return input;
  }

  const [name, ...accessChain] = attributeChain(node) ?? [];
  return name === undefined || accessChain.length === 0
    ? { type: "unresolved", sourceText: node.text }
    : { type: "dependency", name, accessChain };
}

/** What a comparison reads: `r.status_code` for `(status := r.status_code)`, and anything else as written. */
function operandOf(node: PyNode): PyNode {
  const inner =
    node.type === "parenthesized_expression" ? node.namedChild(0) : null;
  return inner?.type === "named_expression"
    ? (field(inner, "value") ?? node)
    : node;
}

/**
 * What a test is about. An input is given as the input, even when the
 * callers suss read all pass it the same literal, since a test of a
 * literal says nothing about when the path runs.
 */
function subjectRefOf(
  node: PyNode,
  facts: Database | undefined,
  inputs: GuardInputs | undefined,
): ValueRef {
  const read = inputs?.get(node.id);
  return read?.type === "input" ? read : valueRefOf(node, facts, inputs);
}

/** `left <op> right`. A literal beside something unread stays, as the status in `response.status_code == expected`. */
function comparing(
  left: PyNode,
  op: ComparisonOp,
  right: PyNode,
  facts: Database | undefined,
  inputs: GuardInputs | undefined,
): Predicate {
  const sides = [left, right].map((side) => valueRefOf(side, facts, inputs));
  const refOf = sides.every(({ type }) => type === "literal")
    ? subjectRefOf
    : valueRefOf;
  return {
    type: "comparison",
    left: refOf(left, facts, inputs),
    op,
    right: refOf(right, facts, inputs),
  };
}

/**
 * `response.status_code` as the name it starts from and the members read
 * off it. The checker finds a status test by matching those members, so it
 * needs the parts and cannot use the text. Null for anything with a call or
 * a subscript in it, where the value depends on more than the name.
 */
export function attributeChain(
  node: PyNode,
  tail: string[] = [],
): string[] | null {
  if (node.type === "identifier") {
    return [node.text, ...tail];
  }
  if (node.type !== "attribute") {
    return null;
  }
  const object = field(node, "object");
  const attribute = field(node, "attribute");
  if (object === null || attribute === null) {
    return null;
  }
  return attributeChain(object, [attribute.text, ...tail]);
}

const opaqueOf = (node: PyNode): Predicate => ({
  type: "opaque",
  sourceText: node.text,
  reason: "complexExpression",
});

/** `x is None` and `x is not None`, which is how Python asks about null. */
function nullCheckOf(
  subject: PyNode,
  negated: boolean,
  facts: Database | undefined,
  inputs: GuardInputs | undefined,
): Predicate {
  return {
    type: "nullCheck",
    subject: subjectRefOf(subject, facts, inputs),
    negated,
  };
}

/** `400 <= status < 500`, which is true when each neighbouring pair is. */
function chainedComparison(
  node: PyNode,
  operands: readonly PyNode[],
  facts: Database | undefined,
  inputs: GuardInputs | undefined,
): Predicate {
  const pairs = allChildren(node)
    .filter((child) => !child.isNamed)
    .map((operator, at): Predicate | null => {
      const op = COMPARISONS[operator.text];
      const [left, right] = [operands[at], operands[at + 1]];
      return op === undefined || left === undefined || right === undefined
        ? null
        : comparing(left, op, right, facts, inputs);
    });
  const read = pairs.filter((pair): pair is Predicate => pair !== null);
  return read.length < pairs.length ? opaqueOf(node) : joined("and", read);
}

/** Between the two numbers, the first included and the last not, as `range` counts. */
function fromUpTo(subject: ValueRef, first: number, end: number): Predicate {
  return joined("and", [
    {
      type: "comparison",
      left: subject,
      op: "gte",
      right: { type: "literal", value: first },
    },
    {
      type: "comparison",
      left: subject,
      op: "lt",
      right: { type: "literal", value: end },
    },
  ]);
}

/**
 * `status in (404, 410)` as an equality with each one, the way TypeScript
 * reads `[404, 410].includes(status)`, and `status in range(200, 300)` as
 * its two bounds. Null when suss can't tell every value in the collection.
 */
function membershipOf(
  tested: PyNode,
  collection: PyNode,
  facts: Database | undefined,
  inputs: GuardInputs | undefined,
): Predicate | null {
  const subject = subjectRefOf(tested, facts, inputs);
  const bounds = rangeBounds(collection, facts);
  if (bounds !== null) {
    return fromUpTo(subject, ...bounds);
  }

  const items = evaluatedValue(collection, facts);
  if (
    items.kind !== "sequence" ||
    items.items.length === 0 ||
    takenOverUnread(items)
  ) {
    return null;
  }
  const values = items.items.map((item) =>
    item.presence === "optional" ? null : settledRefOf(item.value),
  );
  const settled = values.flatMap((value) => (value === null ? [] : [value]));
  return settled.length < values.length
    ? null
    : joined(
        "or",
        settled.map((value) => ({
          type: "comparison",
          left: subject,
          op: "eq",
          right: value,
        })),
      );
}

/** The two numbers of `range(200, 300)`, called on the builtin. */
function rangeBounds(
  node: PyNode,
  facts: Database | undefined,
): [first: number, end: number] | null {
  const call = node.type === "call" ? node : writtenNodeOf(node, facts);
  const callee = call?.type === "call" ? field(call, "function") : null;
  const origin = callee === null ? null : originOf(callee, moduleOf(callee));
  if (origin?.module !== "builtins" || origin.name !== "range") {
    return null;
  }
  const [first, end, ...step] = children(
    call === null ? null : field(call, "arguments"),
  ).map((argument) => settledLiteralOf(evaluatedValue(argument, facts)));
  return typeof first === "number" &&
    typeof end === "number" &&
    step.length === 0
    ? [first, end]
    : null;
}

/** `status // 100 == 2`, which is true from 200 up to 300. */
function classOfStatus(
  left: PyNode,
  operator: string,
  right: PyNode,
  facts: Database | undefined,
  inputs: GuardInputs | undefined,
): Predicate | null {
  if (
    left.type !== "binary_operator" ||
    field(left, "operator")?.text !== "//" ||
    (operator !== "==" && operator !== "!=")
  ) {
    return null;
  }
  const divided = field(left, "left");
  const by = field(left, "right");
  const size = by === null ? null : settledLiteralOf(evaluatedValue(by, facts));
  const quotient = settledLiteralOf(evaluatedValue(right, facts));
  if (
    divided === null ||
    typeof size !== "number" ||
    typeof quotient !== "number" ||
    size <= 0
  ) {
    return null;
  }
  const within = fromUpTo(
    subjectRefOf(operandOf(divided), facts, inputs),
    quotient * size,
    (quotient + 1) * size,
  );
  return operator === "==" ? within : { type: "negation", operand: within };
}

function comparisonOf(
  node: PyNode,
  facts: Database | undefined,
  inputs: GuardInputs | undefined,
): Predicate {
  const [left, right, ...further] = children(node).map(operandOf);
  if (left === undefined || right === undefined) {
    return opaqueOf(node);
  }

  if (further.length > 0) {
    return chainedComparison(node, [left, right, ...further], facts, inputs);
  }

  const operator = operatorText(node);
  if (operator === "in" || operator === "not in") {
    const among = membershipOf(left, right, facts, inputs);
    if (among === null) {
      return opaqueOf(node);
    }
    return operator === "in" ? among : { type: "negation", operand: among };
  }

  const byHundreds = classOfStatus(left, operator, right, facts, inputs);
  if (byHundreds !== null) {
    return byHundreds;
  }
  if (operator === "is" && right.type === "none") {
    return nullCheckOf(left, false, facts, inputs);
  }
  if (operator === "is not" && right.type === "none") {
    return nullCheckOf(left, true, facts, inputs);
  }
  if (operator === "is" && left.type === "none") {
    return nullCheckOf(right, false, facts, inputs);
  }

  const op = COMPARISONS[operator];
  return op === undefined
    ? opaqueOf(node)
    : comparing(left, op, right, facts, inputs);
}

type PatternReading<T> = {
  [K in PatternTest["kind"]]: (
    test: Extract<PatternTest, { kind: K }>,
    facts: Database | undefined,
    inputs: GuardInputs | undefined,
  ) => T;
};

const PATTERN_PREDICATES: PatternReading<Predicate> = {
  equals: ({ subject, pattern }, facts, inputs) =>
    comparing(subject, "eq", pattern, facts, inputs),
  isNone: (test, facts, inputs) =>
    nullCheckOf(test.subject, false, facts, inputs),
  matches: (test) => ({
    type: "opaque",
    sourceText: patternTestText(test),
    reason: "complexExpression",
  }),
};

/** The values each test's predicate may read an input from, as `operandsOf` gives them for a comparison. */
const PATTERN_OPERANDS: PatternReading<PyNode[]> = {
  equals: (test) =>
    [test.subject, test.pattern].filter((one) => SUBJECT_TYPES.has(one.type)),
  isNone: (test) =>
    SUBJECT_TYPES.has(test.subject.type) ? [test.subject] : [],
  matches: () => [],
};

/** Any one of a case's tests picks it, and its guard must also be true. */
function caseArmPredicate(
  arm: CaseArm,
  facts: Database | undefined,
  inputs: GuardInputs | undefined,
): Predicate {
  const tests = arm.tests.map((test) =>
    (
      PATTERN_PREDICATES[test.kind] as (
        one: PatternTest,
        given: Database | undefined,
        read: GuardInputs | undefined,
      ) => Predicate
    )(test, facts, inputs),
  );
  const guard =
    arm.guard === null ? [] : [predicateOf(arm.guard, facts, inputs)];
  return joined("and", [
    ...(tests.length === 0 ? [] : [joined("or", tests)]),
    ...guard,
  ]);
}

/** Several predicates joined with `op`, or the one predicate when there is only one. */
function joined(op: "and" | "or", operands: Predicate[]): Predicate {
  const [only] = operands;
  return operands.length === 1 && only !== undefined
    ? only
    : { type: "compound", op, operands };
}

/** A condition this does not model stays opaque, with its source text. */
export function predicateOf(
  node: PyNode,
  facts?: Database | undefined,
  inputs?: GuardInputs | undefined,
): Predicate {
  const arm = caseArmOf(node);
  if (arm !== null) {
    return caseArmPredicate(arm, facts, inputs);
  }

  if (node.type === "parenthesized_expression") {
    const inner = node.namedChild(0);
    return inner == null ? opaqueOf(node) : predicateOf(inner, facts, inputs);
  }

  if (node.type === "comparison_operator") {
    return comparisonOf(node, facts, inputs);
  }

  if (node.type === "not_operator") {
    const operand = field(node, "argument") ?? node.namedChild(0);
    return operand == null
      ? opaqueOf(node)
      : { type: "negation", operand: predicateOf(operand, facts, inputs) };
  }

  if (
    node.type === "identifier" ||
    node.type === "attribute" ||
    inputs?.has(node.id) === true
  ) {
    return {
      type: "truthinessCheck",
      subject: subjectRefOf(node, facts, inputs),
      negated: false,
    };
  }

  return opaqueOf(node);
}

/**
 * The same with both sides of an `and` or an `or` read as well, for a
 * client's test of a status. Every other condition with one of those in
 * it stays opaque, so what a summary says about it doesn't change here.
 */
export function predicateOfBothSides(
  node: PyNode,
  facts?: Database | undefined,
  inputs?: GuardInputs | undefined,
): Predicate {
  const read = (one: PyNode | null): Predicate =>
    one === null ? opaqueOf(node) : predicateOfBothSides(one, facts, inputs);
  if (node.type === "parenthesized_expression") {
    return read(node.namedChild(0));
  }
  if (node.type === "not_operator") {
    return { type: "negation", operand: read(field(node, "argument")) };
  }
  if (node.type !== "boolean_operator") {
    return predicateOf(node, facts, inputs);
  }
  return {
    type: "compound",
    op: field(node, "operator")?.text === "and" ? "and" : "or",
    operands: [read(field(node, "left")), read(field(node, "right"))],
  };
}

/** The subjects a guard can test whose source the walk can follow. */
const SUBJECT_TYPES = new Set(["identifier", "attribute", "subscript"]);

/**
 * The values `predicateOf` reads a condition's subjects from, so a body
 * can ask where all of them came from before it builds any predicate.
 */
export function operandsOf(node: PyNode): PyNode[] {
  const arm = caseArmOf(node);
  if (arm !== null) {
    const tested = arm.tests.flatMap((test) =>
      (PATTERN_OPERANDS[test.kind] as (one: PatternTest) => PyNode[])(test),
    );
    return arm.guard === null ? tested : [...tested, ...operandsOf(arm.guard)];
  }
  if (
    node.type === "parenthesized_expression" ||
    node.type === "not_operator"
  ) {
    const inner = field(node, "argument") ?? node.namedChild(0);
    return inner == null ? [] : operandsOf(inner);
  }
  if (node.type === "comparison_operator") {
    return children(node)
      .map(operandOf)
      .filter((child) => SUBJECT_TYPES.has(child.type));
  }
  return SUBJECT_TYPES.has(node.type) ? [node] : [];
}
