/**
 * Rust expressions as the value engine's expression kinds. A name
 * declared outside the function, a path and a call the engine can't
 * follow are read through the facts. `StatusCode::NOT_FOUND` is 404 from
 * the http crate's table when `StatusCode` is that crate's type.
 *
 * `Ok(x)`, `Err(e)` and `Some(x)` are records of their variant, and `x?`,
 * `x.unwrap()` and `x.expect(..)` read the value inside an `Ok` or a
 * `Some`, so the `Err` side of a `Result` gives `?` nothing. An `if` or a
 * `match` is a value here when its arms are plain values; one whose arms
 * run statements is written as statements, where a `let` or a `return`
 * takes its value, and is unknown anywhere else.
 */

import { writtenIn } from "@suss/values";

import { onlyValueOf, stepsOf } from "../blockSteps.js";
import { peeledValue } from "../facts/keys.js";
import { literalValue } from "../facts/literals.js";
import {
  ENDING_MACROS,
  isNoneVariant,
  isWrappingVariant,
  macroName,
  valuesIn,
} from "../facts/values.js";
import { identifierName } from "../modules.js";
import { rustLetters } from "./constantText.js";
import { httpConstant } from "./httpStatus.js";
import { listElements, textParts } from "./macros.js";
import {
  derived,
  isDerived,
  missing,
  readsOf,
  requiredField,
  requiredValue,
} from "./nodes.js";
import {
  ALWAYS,
  lowerAll,
  lowerAny,
  lowerPart,
  lowerTest,
  lowerVariantIs,
  tempName,
} from "./patterns.js";
import {
  fieldNames,
  INSIDE_FIELD,
  VARIANT_FIELD,
  variantName,
} from "./variants.js";

import type { Element, Expression, Field, Origin } from "@suss/values";
import type { RustNode } from "../parser.js";
import type { Derived, DerivedKind, RustValueNode } from "./nodes.js";
import type { Owner } from "./variants.js";

export interface ReadContext {
  /** Where a path comes from, as the facts resolve its import, or null for a path that comes from no import. */
  readonly originOf: (path: RustNode) => Origin | null;
  /** The function a call runs, or the tuple struct or variant it constructs, as the facts settle it. */
  readonly calledFunction: (call: RustNode) => RustNode | null;
}

type Lowered = Expression<RustValueNode>;

const OPAQUE: Lowered = { kind: "opaque" };

/** The operator of an expression whose value is its one operand's, such as `(x)` or `&x`. */
export const SAME = "(same)";

/** The prelude types a path can call an associated function of without importing them. */
const PRELUDE_TYPES: Readonly<Record<string, string>> = {
  String: "std::string::String",
  Vec: "std::vec::Vec",
  Box: "std::boxed::Box",
  Option: "std::option::Option",
  Result: "std::result::Result",
};

/** The path's segments as written, generic arguments left out. */
function segmentsOf(path: RustNode): string[] {
  return path.text
    .replace(/::<[^>]*>/g, "")
    .split("::")
    .map((segment) => identifierName(segment.trim()));
}

/** Where a path comes from when the facts say nothing: the path written before its last name, with a prelude type read as its own path. */
function writtenOrigin(path: RustNode): Origin | null {
  const segments = segmentsOf(path);
  const name = segments.pop();
  if (name === undefined || segments.length === 0) {
    return null;
  }
  const [only] = segments;
  const prelude =
    segments.length === 1 &&
    only !== undefined &&
    Object.hasOwn(PRELUDE_TYPES, only)
      ? PRELUDE_TYPES[only]
      : undefined;
  return { module: prelude ?? segments.join("::"), name };
}

/** Where a path comes from, through its import when the facts have one. */
export function originOf(path: RustNode, context: ReadContext): Origin | null {
  return context.originOf(path) ?? writtenOrigin(path);
}

/** `StatusCode::NOT_FOUND` as its number and `Method::PUT` as its text, or null for any other path. */
function httpConstantOf(
  path: RustNode,
  context: ReadContext,
): string | number | null {
  const origin = originOf(path, context);
  return origin === null ? null : httpConstant(origin.module, origin.name);
}

function literal(value: string | number | boolean | null): Lowered {
  return value === null ? OPAQUE : { kind: "literal", value };
}

function negativeLiteral(node: RustNode): Lowered {
  const value = literalValue(requiredValue(node));
  return typeof value === "number" ? literal(-value) : OPAQUE;
}

/** The value a block gives when it is nothing but its tail; a block that runs statements first is unknown here. */
function blockValue(block: RustNode | null): RustNode | null {
  if (block === null) {
    return null;
  }
  if (block.type !== "block") {
    return block.type === "else_clause"
      ? blockValue(requiredValue(block))
      : block;
  }
  return onlyValueOf(block);
}

/** The expressions that leave the path rather than give a value. */
const DIVERGING_TYPES: ReadonlySet<string> = new Set([
  "return_expression",
  "break_expression",
  "continue_expression",
]);

/** Whether a branch or an arm leaves instead of giving a value: it ends in `return`, `break`, `continue` or a macro that panics. */
export function diverges(written: RustNode | null): boolean {
  if (written === null) {
    return false;
  }
  if (
    written.type === "else_clause" ||
    written.type === "expression_statement"
  ) {
    return diverges(requiredValue(written));
  }

  if (written.type === "block") {
    const last = stepsOf(written)
      .filter((step) => !step.onlyInTests)
      .at(-1);
    return (
      last?.always === true &&
      last.arms.every(({ statement }) => diverges(statement))
    );
  }
  return (
    DIVERGING_TYPES.has(written.type) ||
    (written.type === "macro_invocation" &&
      ENDING_MACROS.has(macroName(written)))
  );
}

function same(node: RustValueNode): Lowered {
  return { kind: "operator", operator: SAME, operands: [node] };
}

function ifValue(node: RustNode): Lowered {
  const condition = requiredField(node, "condition");
  const consequence = requiredField(node, "consequence");
  const alternative = node.childForFieldName("alternative");
  if (condition.type === "let_condition" || condition.type === "let_chain") {
    return OPAQUE;
  }
  if (diverges(consequence) || diverges(alternative)) {
    const other = blockValue(diverges(consequence) ? alternative : consequence);
    return other === null ? OPAQUE : same(other);
  }
  const whenTrue = blockValue(consequence);
  const whenFalse = blockValue(alternative);
  return whenTrue === null || whenFalse === null
    ? OPAQUE
    : { kind: "conditional", condition, whenTrue, whenFalse };
}

/** The arms of a `match`, in order. */
export function armsOf(match: RustNode): RustNode[] {
  return valuesIn(requiredField(match, "body")).filter(
    (arm) => arm.type === "match_arm",
  );
}

/**
 * A `match`'s value from arm `index` on: that arm's value when its
 * pattern matches, and the arms after it when not. An arm that returns
 * or panics gives no value, and a `match` covers every value, so the last
 * arm that gives one needs no test. Past the last arm nothing gives one.
 */
function armValue(node: Derived): Lowered {
  const arms = armsOf(node.node);
  const arm = arms[node.index];
  if (arm === undefined) {
    return OPAQUE;
  }
  const written = requiredField(arm, "value");
  const rest = derived("armValue", node.node, { index: node.index + 1 });
  if (diverges(written)) {
    return armValue(rest);
  }
  const given = blockValue(written);
  if (given === null) {
    return OPAQUE;
  }
  const later = arms.slice(node.index + 1);
  if (later.every((one) => diverges(requiredField(one, "value")))) {
    return same(given);
  }
  return {
    kind: "conditional",
    condition: derived("test", requiredField(arm, "pattern"), {
      reads: requiredField(node.node, "value"),
    }),
    whenTrue: given,
    whenFalse: rest,
  };
}

/** A value of a variant or a struct: its name, and each field under every name it is read by. */
export function constructed(
  type: RustNode,
  owner: Owner,
  fields: readonly (readonly [string, RustValueNode])[],
): Extract<Lowered, { kind: "record" }> {
  const name = variantName(type);
  return {
    kind: "record",
    fields: [
      { kind: "field", name: VARIANT_FIELD, value: derived("variant", type) },
      ...fields.flatMap(([field, value]) =>
        fieldNames(name, field, owner).map(
          (stored): Field<RustValueNode> => ({
            kind: "field",
            name: stored,
            value,
          }),
        ),
      ),
    ],
  };
}

/** A struct literal's fields with their values, where `x` written alone is the field x given the name x. Code that doesn't parse gives none. */
const INITIALIZERS: Readonly<
  Record<string, (initializer: RustNode) => [string, RustNode][]>
> = {
  shorthand_field_initializer: (initializer) => {
    const name = requiredValue(initializer);
    return [[identifierName(name.text), name]];
  },
  field_initializer: (initializer) => [
    [
      identifierName(requiredField(initializer, "field").text),
      requiredField(initializer, "value"),
    ],
  ],
};

function structExpression(node: RustNode): Lowered {
  const fields: [string, RustNode][] = [];
  const spreads: Field<RustValueNode>[] = [];
  for (const initializer of valuesIn(requiredField(node, "body"))) {
    if (initializer.type === "base_field_initializer") {
      spreads.push({ kind: "spread", node: requiredValue(initializer) });
      continue;
    }

    fields.push(...(INITIALIZERS[initializer.type]?.(initializer) ?? []));
  }
  const record = constructed(requiredField(node, "name"), "struct", fields);
  return { kind: "record", fields: [...spreads, ...record.fields] };
}

/** The arguments of a call as the engine's elements. */
function elementsOf(args: readonly RustValueNode[]): Element<RustValueNode>[] {
  return args.map((node) => ({ kind: "value", node }));
}

/** The value a closure with no parameters gives, for `unwrap_or_else(|| d)`, which the row reads as d. */
function closureValue(argument: RustNode): RustNode {
  if (
    argument.type !== "closure_expression" ||
    valuesIn(requiredField(argument, "parameters")).length > 0
  ) {
    return argument;
  }
  return blockValue(requiredField(argument, "body")) ?? argument;
}

/** Methods whose call gives the value inside an `Ok` or a `Some`. */
const INSIDE_READS: ReadonlySet<string> = new Set(["unwrap", "expect"]);

/** Methods whose argument is a closure that gives a default, read as the value it gives. */
const DEFAULT_CLOSURES: ReadonlySet<string> = new Set(["unwrap_or_else"]);

/** Whether a function is a method that takes `self`, which a method call passes as its first argument. */
export function takesSelf(fn: RustNode | null): boolean {
  return (
    fn?.type === "function_item" &&
    valuesIn(requiredField(fn, "parameters")).some(
      (parameter) => parameter.type === "self_parameter",
    )
  );
}

/**
 * `x.m(a)`: a call of the project's method with x as its first argument,
 * when the facts settle which method runs, so its body reads x as `self`.
 * Any other method is left to the rows, with x as the receiver.
 */
function methodCall(
  call: RustNode,
  callee: RustNode,
  args: readonly RustNode[],
  context: ReadContext,
): Lowered {
  const receiver = requiredField(callee, "value");
  const name = identifierName(requiredField(callee, "field").text);
  if (INSIDE_READS.has(name)) {
    return { kind: "member", object: receiver, name: INSIDE_FIELD };
  }

  if (takesSelf(context.calledFunction(call))) {
    return {
      kind: "call",
      callee: { receiver: null, name, origin: () => null },
      args: elementsOf([receiver, ...args]),
      constructs: false,
    };
  }
  const given = DEFAULT_CLOSURES.has(name) ? args.map(closureValue) : args;
  return {
    kind: "call",
    callee: { receiver, name, origin: () => null },
    args: elementsOf(given),
    constructs: false,
  };
}

function callExpression(node: RustNode, context: ReadContext): Lowered {
  const args = valuesIn(requiredField(node, "arguments"));
  const callee = peeledValue(requiredField(node, "function"));
  if (callee.type === "field_expression") {
    return methodCall(node, callee, args, context);
  }
  const [inside, ...rest] = args;
  if (isWrappingVariant(callee) && inside !== undefined && rest.length === 0) {
    return constructed(callee, "variant", [["0", inside]]);
  }
  const segments = segmentsOf(callee);
  return {
    kind: "call",
    callee: {
      receiver: null,
      name: segments.at(-1) ?? null,
      origin: () => originOf(callee, context),
    },
    args: elementsOf(args),
    constructs: false,
  };
}

function macroExpression(node: RustNode): Lowered {
  const parts = textParts(node);
  if (parts !== null) {
    return {
      kind: "template",
      parts: parts.map((part) => {
        if ("text" in part) {
          return part;
        }
        const { value: expression, spec } = part;
        return spec === ""
          ? { expression }
          : {
              expression,
              written: (value) => writtenIn(spec, value, rustLetters),
            };
      }),
    };
  }
  const elements = listElements(node);
  return elements === null
    ? OPAQUE
    : { kind: "array", items: elementsOf(elements) };
}

function pathExpression(node: RustNode, context: ReadContext): Lowered {
  const constant = httpConstantOf(node, context);
  if (constant !== null) {
    return literal(constant);
  }
  return isNoneVariant(node)
    ? constructed(node, "variant", [])
    : { kind: "name", text: node.text };
}

/** A struct or a variant the facts give as what a path is: a unit one is its value, and a tuple one a constructor. */
function itemExpression(node: RustNode): Lowered {
  const name = requiredField(node, "name");
  const body = node.childForFieldName("body");
  if (body === null) {
    return constructed(
      name,
      node.type === "enum_variant" ? "variant" : "struct",
      [],
    );
  }
  return body.type === "ordered_field_declaration_list"
    ? { kind: "function", node }
    : OPAQUE;
}

/** A block's value when it is nothing but its tail. */
function blockExpression(block: RustNode): Lowered {
  const value = blockValue(block);
  return value === null ? OPAQUE : same(value);
}

function unary(node: RustNode): Lowered {
  const operator = (node.children[0] ?? missing(`operator in a ${node.type}`))
    .type;
  const operand = requiredValue(node);
  return operator === "*"
    ? same(operand)
    : { kind: "operator", operator, operands: [operand] };
}

function binary(node: RustNode): Lowered {
  return {
    kind: "operator",
    operator: requiredField(node, "operator").type,
    operands: [requiredField(node, "left"), requiredField(node, "right")],
  };
}

function fieldExpression(node: RustNode): Lowered {
  return {
    kind: "member",
    object: requiredField(node, "value"),
    name: identifierName(requiredField(node, "field").text),
  };
}

function indexExpression(node: RustNode): Lowered {
  return {
    kind: "element",
    object: requiredValue(node, 0),
    index: requiredValue(node, 1),
  };
}

type Lower = (node: RustNode, context: ReadContext) => Lowered;

const literalOf: Lower = (node) => literal(literalValue(node));

const floatLiteral: Lower = (node) => {
  const value = literalValue(node);
  return value === null ? OPAQUE : { kind: "literal", value, isFloat: true };
};

const EXPRESSIONS: Readonly<Record<string, Lower>> = {
  string_literal: literalOf,
  raw_string_literal: literalOf,
  char_literal: literalOf,
  integer_literal: literalOf,
  float_literal: floatLiteral,
  boolean_literal: literalOf,
  negative_literal: negativeLiteral,
  identifier: (node) =>
    isNoneVariant(node)
      ? constructed(node, "variant", [])
      : { kind: "name", text: identifierName(node.text) },
  self: () => ({ kind: "name", text: "self" }),
  // `()` is what a function that gives nothing gives.
  unit_expression: () => ({ kind: "literal", value: undefined }),
  scoped_identifier: pathExpression,
  field_expression: fieldExpression,
  call_expression: callExpression,
  macro_invocation: macroExpression,
  binary_expression: binary,
  unary_expression: unary,
  reference_expression: (node) => same(requiredField(node, "value")),
  parenthesized_expression: (node) => same(requiredValue(node)),
  type_cast_expression: (node) => same(requiredField(node, "value")),
  await_expression: (node) => same(requiredValue(node)),
  try_expression: (node) => ({
    kind: "member",
    object: requiredValue(node),
    name: INSIDE_FIELD,
  }),
  if_expression: ifValue,
  match_expression: (node) => armValue(derived("armValue", node)),
  block: blockExpression,
  unsafe_block: (node) => blockExpression(requiredValue(node)),
  closure_expression: (node) => ({ kind: "function", node }),
  tuple_expression: (node) => ({
    kind: "array",
    items: elementsOf(valuesIn(node)),
  }),
  array_expression: (node) =>
    node.children.some((child) => child.type === ";")
      ? OPAQUE
      : { kind: "array", items: elementsOf(valuesIn(node)) },
  struct_expression: structExpression,
  index_expression: indexExpression,
  enum_variant: itemExpression,
  struct_item: itemExpression,
};

/** The made-up expressions, each read from what it was made at. */
const DERIVED: Partial<Record<DerivedKind, (node: Derived) => Lowered>> = {
  armValue,
  test: (node) => lowerTest(node.node, readsOf(node)),
  all: lowerAll,
  any: lowerAny,
  variantIs: lowerVariantIs,
  part: lowerPart,
  always: () => ALWAYS,
  variant: (node) => literal(variantName(node.node)),
  tempRead: (node) => ({ kind: "name", text: tempName(node.node) }),
  argument: (node) => ({ kind: "name", text: argumentName(node.index) }),
  applied: ({ reads }) => ({
    kind: "call",
    callee: { receiver: null, name: null, origin: () => null },
    args: elementsOf(reads === null ? [] : [reads]),
    constructs: false,
  }),
  construct: (node) => {
    const count = requiredField(node.node, "body").childrenForFieldName(
      "type",
    ).length;
    return constructed(
      requiredField(node.node, "name"),
      node.node.type === "enum_variant" ? "variant" : "struct",
      Array.from({ length: count }, (_, position) => [
        String(position),
        derived("argument", node.node, { index: position }),
      ]),
    );
  },
};

/** The name a constructor's argument at a position is bound to, apart from every name Rust can write. */
export function argumentName(position: number): string {
  return `\u0002${position}`;
}

export function lowerExpression(
  node: RustValueNode,
  context: ReadContext,
): Lowered {
  if (isDerived(node)) {
    return DERIVED[node.derived]?.(node) ?? OPAQUE;
  }
  return EXPRESSIONS[node.type]?.(node, context) ?? OPAQUE;
}

/** The name a hole that replaces an expression is given: the name it reads, or the field. */
export function holeNameOf(node: RustValueNode): string {
  if (isDerived(node)) {
    return "value";
  }
  if (node.type === "identifier") {
    return identifierName(node.text);
  }
  return node.type === "field_expression"
    ? identifierName(requiredField(node, "field").text)
    : "value";
}
