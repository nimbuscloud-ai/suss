/**
 * Turns a Go condition into a Predicate.
 *
 * The checker reads a transition's conditions to tell a status test from
 * an ordinary one, and an opaque condition gives it nothing to read. Each
 * side of a comparison goes through the value engine, so a status
 * written as `http.StatusNotFound` comes out as 404. A comparison with
 * `nil` is a null check, as `err != nil` is.
 *
 * The lowering hands over a case clause as the condition of a switch's
 * group. A clause of a switch on a value tests the value against each of
 * the clause's expressions, a clause of a switch with no value tests each
 * expression, and a clause of a type switch tests the value's type.
 */

import { withSecrets } from "@suss/behavioral-ir";
import { constantOf, literalOf, secretsIn } from "@suss/values";

import { evaluatedValue, writtenNodeOf } from "../values/evaluator.js";
import { isDerived } from "../values/nodes.js";

import type { ComparisonOp, Predicate, ValueRef } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { GoNode } from "../parser.js";

/** Go's spelling of each comparison the IR models. */
const COMPARISONS: Record<string, ComparisonOp> = {
  "==": "eq",
  "!=": "neq",
  ">": "gt",
  ">=": "gte",
  "<": "lt",
  "<=": "lte",
};

const JOINS: Record<string, "and" | "or"> = {
  "&&": "and",
  "||": "or",
};

/**
 * The input each operand of a body's conditions reads, by node id, for
 * the operands whose value came from exactly one input.
 */
export type GuardInputs = ReadonlyMap<number, ValueRef>;

/** How many names a kept test is followed through to what it was written as. */
const MAX_NAMES = 4;

const KEPT_TESTS: ReadonlySet<string> = new Set([
  "binary_expression",
  "unary_expression",
  "parenthesized_expression",
  "identifier",
]);

interface Reading {
  readonly facts: Database | undefined;
  readonly inputs: GuardInputs | undefined;
  readonly depth: number;
}

function valueRefOf(node: GoNode, reading: Reading): ValueRef {
  const inner = unwrapped(node);
  const value = evaluatedValue(inner, reading.facts);
  const constant = constantOf(value);
  if (constant !== undefined) {
    return { type: "literal", value: constant };
  }
  const literal = literalOf(value);
  if (literal !== null) {
    return withSecrets({ type: "literal", value: literal }, secretsIn(value));
  }
  const input = reading.inputs?.get(inner.id);
  if (input !== undefined) {
    return input;
  }

  const chain = selectorChain(inner);
  if (chain !== null) {
    const [name, ...accessChain] = chain;
    if (name !== undefined && accessChain.length > 0) {
      return { type: "dependency", name, accessChain };
    }
  }

  return { type: "unresolved", sourceText: inner.text };
}

/** The expression inside any parentheses around it. */
function unwrapped(node: GoNode): GoNode {
  if (node.type !== "parenthesized_expression") {
    return node;
  }
  const inner = node.namedChildren[0];
  return inner === undefined ? node : unwrapped(inner);
}

/**
 * `resp.StatusCode` as the name it starts from and the fields read off
 * it. The checker finds a status test by matching those fields, so it
 * needs the parts and cannot use the text. Null for anything with a call
 * or an index in it, where the value depends on more than the name.
 */
function selectorChain(node: GoNode, tail: string[] = []): string[] | null {
  if (node.type === "identifier") {
    return [node.text, ...tail];
  }
  if (node.type !== "selector_expression") {
    return null;
  }
  const operand = node.childForFieldName("operand");
  const field = node.childForFieldName("field");
  if (operand === null || field === null) {
    return null;
  }
  return selectorChain(unwrapped(operand), [field.text, ...tail]);
}

const opaqueOf = (node: GoNode): Predicate => ({
  type: "opaque",
  sourceText: node.text,
  reason: "complexExpression",
});

function isNil(node: GoNode): boolean {
  return unwrapped(node).type === "nil";
}

/**
 * `x == nil` and `x != nil`, which is how Go asks whether a pointer, an
 * error, a map or a slice is empty. Go has one empty value, so the check
 * matches both empties the IR knows.
 */
function nilCheckOf(
  subject: GoNode,
  negated: boolean,
  reading: Reading,
): Predicate {
  return {
    type: "nullCheck",
    subject: valueRefOf(subject, reading),
    negated,
  };
}

function binaryOf(node: GoNode, reading: Reading): Predicate {
  const left = node.childForFieldName("left");
  const right = node.childForFieldName("right");
  const operator = node.childForFieldName("operator")?.text ?? "";
  if (left === null || right === null) {
    return opaqueOf(node);
  }

  const join = JOINS[operator];
  if (join !== undefined) {
    return joined(join, [
      ...joinedOperands(left, join, reading),
      ...joinedOperands(right, join, reading),
    ]);
  }

  const op = COMPARISONS[operator];
  if (op === undefined) {
    return opaqueOf(node);
  }
  if ((op === "eq" || op === "neq") && isNil(right)) {
    return nilCheckOf(left, op === "neq", reading);
  }
  if ((op === "eq" || op === "neq") && isNil(left)) {
    return nilCheckOf(right, op === "neq", reading);
  }
  return {
    type: "comparison",
    left: valueRefOf(left, reading),
    op,
    right: valueRefOf(right, reading),
  };
}

/** `a && b && c` parses as `(a && b) && c`, and reads as one conjunction of three. */
function joinedOperands(
  node: GoNode,
  join: "and" | "or",
  reading: Reading,
): Predicate[] {
  const predicate = read(node, reading);
  return predicate.type === "compound" && predicate.op === join
    ? predicate.operands
    : [predicate];
}

/** Several predicates joined with `op`, or the one predicate when there is only one. */
function joined(op: "and" | "or", operands: Predicate[]): Predicate {
  const [only] = operands;
  return operands.length === 1 && only !== undefined
    ? only
    : { type: "compound", op, operands };
}

function unaryOf(node: GoNode, reading: Reading): Predicate {
  const operand = node.childForFieldName("operand");
  const operator = node.childForFieldName("operator")?.text;
  if (operand === null || operator !== "!") {
    return opaqueOf(node);
  }
  return { type: "negation", operand: read(operand, reading) };
}

/** What a clause of a switch on a value, or of one with no value, tests. */
function expressionCaseOf(clause: GoNode, reading: Reading): Predicate {
  const tests = (clause.childForFieldName("value")?.namedChildren ?? []).filter(
    (one) => one.type !== "comment",
  );
  if (tests.length === 0) {
    return opaqueOf(clause);
  }
  const tag = clause.parent?.childForFieldName("value") ?? null;
  return joined(
    "or",
    tests.map((test) =>
      tag === null ? read(test, reading) : equalityOf(tag, test, reading),
    ),
  );
}

/** `switch err { case nil: }` tests `err == nil`, which is a null check like any other. */
function equalityOf(tag: GoNode, test: GoNode, reading: Reading): Predicate {
  if (isNil(test)) {
    return nilCheckOf(tag, false, reading);
  }
  return {
    type: "comparison",
    left: valueRefOf(tag, reading),
    op: "eq",
    right: valueRefOf(test, reading),
  };
}

/** A clause of `switch v := x.(type)` tests whether x is each of its types. */
function typeCaseOf(clause: GoNode, reading: Reading): Predicate {
  const subject = clause.parent?.childForFieldName("value") ?? null;
  const types = clause
    .childrenForFieldName("type")
    .filter((type) => type.isNamed && type.type !== "comment");
  if (subject === null || types.length === 0) {
    return opaqueOf(clause);
  }
  return joined(
    "or",
    types.map(
      (type): Predicate =>
        type.type === "nil" ||
        (type.type === "type_identifier" && type.text === "nil")
          ? nilCheckOf(subject, false, reading)
          : {
              type: "typeCheck",
              subject: valueRefOf(subject, reading),
              expectedType: type.text,
            },
    ),
  );
}

/** A three-part loop tests its condition, and a loop without one tests nothing. */
function forClauseOf(clause: GoNode, reading: Reading): Predicate {
  const condition = clause.childForFieldName("condition");
  return condition === null ? opaqueOf(clause) : read(condition, reading);
}

type ConditionReader = (node: GoNode, reading: Reading) => Predicate;

const READERS: Record<string, ConditionReader> = {
  parenthesized_expression: (node, reading) => {
    const inner = node.namedChildren[0];
    return inner === undefined ? opaqueOf(node) : read(inner, reading);
  },
  binary_expression: binaryOf,
  unary_expression: unaryOf,
  expression_case: expressionCaseOf,
  type_case: typeCaseOf,
  for_clause: forClauseOf,
  identifier: nameOf,
  selector_expression: truthinessOf,
  index_expression: truthinessOf,
};

/** A name with a test kept in it, `ok := resp.StatusCode >= 200 && resp.StatusCode < 300`, is that test. */
function nameOf(node: GoNode, reading: Reading): Predicate {
  if (reading.inputs?.has(node.id) !== true && reading.depth < MAX_NAMES) {
    const written = writtenNodeOf(node, reading.facts);
    if (
      written !== null &&
      !isDerived(written) &&
      written.id !== node.id &&
      KEPT_TESTS.has(written.type)
    ) {
      const kept = read(written, { ...reading, depth: reading.depth + 1 });
      if (kept.type !== "opaque") {
        return kept;
      }
    }
  }
  return truthinessOf(node, reading);
}

/** A bool read on its own, `if ok` or `if cfg.Debug`. */
function truthinessOf(node: GoNode, reading: Reading): Predicate {
  return {
    type: "truthinessCheck",
    subject: valueRefOf(node, reading),
    negated: false,
  };
}

function read(node: GoNode, reading: Reading): Predicate {
  const reader = READERS[node.type];
  if (reader !== undefined) {
    return reader(node, reading);
  }
  return reading.inputs?.has(node.id) === true
    ? truthinessOf(node, reading)
    : opaqueOf(node);
}

/** A condition this does not model stays opaque, with its source text. */
export function predicateOf(
  node: GoNode,
  facts?: Database | undefined,
  inputs?: GuardInputs | undefined,
): Predicate {
  return read(node, { facts, inputs, depth: 0 });
}

/** The subjects a guard can test whose source the walk can follow. */
const SUBJECT_TYPES: ReadonlySet<string> = new Set([
  "identifier",
  "selector_expression",
  "index_expression",
]);

const OPERANDS: Record<string, (node: GoNode) => GoNode[]> = {
  parenthesized_expression: (node) => node.namedChildren.flatMap(operandsOf),
  unary_expression: (node) => {
    const operand = node.childForFieldName("operand");
    return node.childForFieldName("operator")?.text === "!" && operand !== null
      ? operandsOf(operand)
      : [];
  },
  binary_expression: (node) => {
    const operator = node.childForFieldName("operator")?.text ?? "";
    const sides = [
      node.childForFieldName("left"),
      node.childForFieldName("right"),
    ].filter((side): side is GoNode => side !== null);
    if (JOINS[operator] !== undefined) {
      return sides.flatMap(operandsOf);
    }
    return COMPARISONS[operator] === undefined ? [] : sides.flatMap(subjectOf);
  },
  expression_case: (clause) => {
    const tag = clause.parent?.childForFieldName("value") ?? null;
    const tests = clause.childForFieldName("value")?.namedChildren ?? [];
    return tag === null
      ? tests.flatMap(operandsOf)
      : [...subjectOf(tag), ...tests.flatMap(subjectOf)];
  },
  type_case: (clause) => {
    const subject = clause.parent?.childForFieldName("value") ?? null;
    return subject === null ? [] : subjectOf(subject);
  },
  for_clause: (clause) => {
    const condition = clause.childForFieldName("condition");
    return condition === null ? [] : operandsOf(condition);
  },
};

function subjectOf(node: GoNode): GoNode[] {
  const inner = unwrapped(node);
  return SUBJECT_TYPES.has(inner.type) ? [inner] : [];
}

/**
 * The values `predicateOf` reads a condition's subjects from, so a body
 * can ask where all of them came from before it builds any predicate.
 */
export function operandsOf(node: GoNode): GoNode[] {
  return OPERANDS[node.type]?.(node) ?? subjectOf(node);
}
