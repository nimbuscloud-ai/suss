/**
 * Go expressions as the value engine's expression kinds. A name declared
 * in a function is read under the name `bindings.ts` gives it. A name
 * declared outside every function, and a package's name read through
 * its import, are never bound, so the engine asks the facts for them.
 * net/http's `Status*` names are numbers from the table.
 *
 * Under a const spec that repeats the one before it, `iota` counts on,
 * so the repeated expression is read again with every node under it
 * marked with that spec's count.
 */

import { stringLiteralValue } from "../facts/literals.js";
import {
  BLANK,
  enclosingFunction,
  newOfValue,
  parameterNamesIn,
  specsOf,
  typedSpecsOf,
} from "../facts/names.js";
import {
  bindingNameOf,
  declaresType,
  localDeclarationFor,
  outsideNameOf,
} from "./bindings.js";
import { httpStatusNumber, NET_HTTP } from "./httpStatus.js";
import {
  derived,
  isDerived,
  namedOf,
  parsedNodeOf,
  peelParens,
  tempName,
} from "./nodes.js";
import { importPathOf, isUniverse, originOf } from "./origin.js";
import { APPEND_ALL, RESULT_AT, RESULTS } from "./rows.js";
import { switchOfValue, tagOf } from "./switches.js";

import type { Element, Expression, Field } from "@suss/values";
import type { GoNode } from "../parser.js";
import type { Derived, DerivedKind, GoValueNode } from "./nodes.js";
import type { FileView } from "./origin.js";

export interface ReadContext {
  /** What the file a node is in can see. */
  readonly viewOf: (node: GoNode) => FileView;
  /** The types a package in the run declares, by its scope key, to tell `pkg.T(x)` from a call. */
  readonly packageTypes: (scope: string) => ReadonlySet<string> | null;
}

type Lowered = Expression<GoValueNode>;

const OPAQUE: Lowered = { kind: "opaque" };

/** How a child node is handed to the engine: as written, or marked with the count `iota` has reached. */
type Wrap = (node: GoNode) => GoValueNode;

function wrapFor(iota: number | null): Wrap {
  return iota === null ? (node) => node : (node) => derived("iota", node, iota);
}

/**
 * `v, ok := m[k]`, `x.(T)` and `<-ch`, which give their first name the
 * value itself and the second a flag no expression states.
 */
export function isCommaOk(value: GoNode): boolean {
  if (value.type === "unary_expression") {
    return value.childForFieldName("operator")?.text === "<-";
  }
  return (
    value.type === "index_expression" ||
    value.type === "type_assertion_expression"
  );
}

/** A Go integer literal: decimal, hex, octal or binary, with `_` between digits. */
function integerValue(written: string): number | null {
  const digits = written.replaceAll("_", "");
  const spelled = /^0[0-7]+$/.test(digits) ? `0o${digits.slice(1)}` : digits;
  const value = Number(spelled.replace(/^0O/, "0o"));
  return Number.isFinite(value) ? value : null;
}

function floatValue(written: string): number | null {
  if (/^0[xX]/.test(written)) {
    return null;
  }
  const value = Number(written.replaceAll("_", ""));
  return Number.isFinite(value) ? value : null;
}

/** A rune literal of one character, as the number Go gives it. A rune written as an escape is left unread. */
function runeValue(written: string): number | null {
  const inner = written.slice(1, -1);
  const point = inner.codePointAt(0);
  if (point === undefined || inner.includes("\\")) {
    return null;
  }
  return String.fromCodePoint(point) === inner ? point : null;
}

function numberLiteral(value: number | null): Lowered {
  return value === null ? OPAQUE : { kind: "literal", value };
}

/** The declaration a spec is part of. */
function declarationOfSpec(spec: GoNode): GoNode | null {
  const parent = spec.parent;
  return parent?.type.endsWith("_spec_list") === true ? parent.parent : parent;
}

/** Which spec of its const declaration a node is under, which is the count `iota` has reached there. */
export function iotaAt(node: GoNode): number | null {
  for (let at = node.parent; at !== null; at = at.parent) {
    if (at.type !== "const_spec") {
      continue;
    }
    const declaration = declarationOfSpec(at);
    const index =
      declaration === null
        ? -1
        : specsOf(declaration)
            .filter((spec) => spec.type === "const_spec")
            .indexOf(at);
    return index === -1 ? null : index;
  }
  return null;
}

/**
 * What the name at `index` of a statement or spec takes from its one
 * value on the right: the value itself or an unread flag for a comma-ok
 * read, or else the result at its position.
 */
export function partOf(value: GoNode, index: number): GoValueNode {
  if (isCommaOk(value)) {
    return index === 0 ? value : derived("unknown", null);
  }
  return derived("part", value, index);
}

/**
 * The value a name declared by a var or const spec is written as: its
 * own expression, counted again when the spec repeats the one before
 * it, its part of the one value several names share, or the zero value
 * of its type.
 */
export function specValueOf(name: GoNode): GoValueNode | null {
  const spec = name.parent;
  const declaration = spec === null ? null : declarationOfSpec(spec);
  if (spec === null || declaration === null || name.fieldName !== "name") {
    return null;
  }
  const entries = typedSpecsOf(declaration);
  const at = entries.findIndex((entry) => entry.spec === spec);
  const entry = entries[at];
  const names = spec.childrenForFieldName("name");
  const index = names.indexOf(name);
  if (entry === undefined || index === -1) {
    return null;
  }
  const own =
    entry.values.length === names.length ? entry.values[index] : undefined;
  if (own !== undefined) {
    return entry.repeated ? derived("iota", own, at) : own;
  }
  const [only] = entry.values;
  if (entry.values.length === 1 && only !== undefined) {
    return partOf(only, index);
  }
  return entry.type === null ? null : derived("zero", entry.type);
}

function identifierExpression(node: GoNode, context: ReadContext): Lowered {
  if (node.text === BLANK) {
    return OPAQUE;
  }
  const local = localDeclarationFor(node);
  if (local !== null) {
    return declaresType(local)
      ? OPAQUE
      : { kind: "name", text: bindingNameOf(local.name) };
  }

  if (enclosingFunction(node) === null && node.fieldName === "name") {
    const value = specValueOf(node);
    return value === null ? OPAQUE : lowerExpression(value, context);
  }
  if (isUniverse(node, context.viewOf(node))) {
    return OPAQUE;
  }
  return { kind: "name", text: outsideNameOf(node) };
}

/**
 * `pkg.Name` through an import is a name the facts answer, and
 * net/http's `Status*` names are their numbers. Any other selector reads
 * a field.
 */
function selectorExpression(
  node: GoNode,
  wrap: Wrap,
  context: ReadContext,
): Lowered {
  const operand = node.childForFieldName("operand");
  const field = node.childForFieldName("field");
  if (operand === null || field === null) {
    return OPAQUE;
  }
  const path = importPathOf(operand, context.viewOf(node));
  if (path === null) {
    return { kind: "member", object: wrap(operand), name: field.text };
  }
  const status = path === NET_HTTP ? httpStatusNumber(field.text) : null;
  return status === null
    ? { kind: "name", text: `${operand.text}.${field.text}` }
    : { kind: "literal", value: status };
}

/** The arguments a call writes, comments left out. */
export function argumentsOf(call: GoNode): GoNode[] {
  return namedOf(call.childForFieldName("arguments"));
}

function elementsOf(call: GoNode, wrap: Wrap): Element<GoValueNode>[] {
  return argumentsOf(call).map((argument) => {
    const inner =
      argument.type === "variadic_argument" ? namedOf(argument)[0] : undefined;
    return inner === undefined
      ? { kind: "value", node: wrap(argument) }
      : { kind: "spread", node: wrap(inner) };
  });
}

/** Whether `pkg.T` spells a type that a package of the run declares. */
function spellsImportedType(callee: GoNode, context: ReadContext): boolean {
  const view = context.viewOf(callee);
  const operand = callee.childForFieldName("operand");
  const field = callee.childForFieldName("field");
  if (operand?.type !== "identifier" || field === null) {
    return false;
  }
  const binding = view.names?.imports.get(operand.text);
  const scope = binding?.scope ?? null;
  return (
    scope !== null &&
    importPathOf(operand, view) !== null &&
    context.packageTypes(scope)?.has(field.text) === true
  );
}

/** Whether a callee spells a type declared in its function, in its package, or in a package of the run it imports. */
function spellsType(callee: GoNode, context: ReadContext): boolean {
  if (callee.type === "selector_expression") {
    return spellsImportedType(callee, context);
  }
  if (callee.type !== "identifier") {
    return false;
  }
  const local = localDeclarationFor(callee);
  if (local !== null) {
    return declaresType(local);
  }
  return (
    context.viewOf(callee).names?.package.typeNames.has(callee.text) === true
  );
}

/** The name a call's callee is read under: a function's name, or a method's. */
function calleeNameOf(callee: GoNode): string | null {
  if (callee.type === "identifier") {
    return callee.text;
  }
  if (callee.type === "selector_expression") {
    return callee.childForFieldName("field")?.text ?? null;
  }
  return null;
}

/** `append(s, t...)`, whose row needs to know the last argument is spread. */
function appendAll(call: GoNode, wrap: Wrap): Lowered | null {
  const [base, last, ...rest] = argumentsOf(call);
  const [spread] = last?.type === "variadic_argument" ? namedOf(last) : [];
  if (base === undefined || spread === undefined || rest.length > 0) {
    return null;
  }
  return {
    kind: "operator",
    operator: APPEND_ALL,
    operands: [wrap(base), wrap(spread)],
  };
}

/** `new(T)`: a zero value of a struct, whose fields nothing wrote. */
const ZERO_STRUCT: Lowered = {
  kind: "record",
  fields: [{ kind: "spread", node: derived("unknown", null) }],
};

/**
 * A conversion to a type the project declares keeps the value it
 * converts. A conversion to one of Go's own types is a call of a
 * builtin, which a row reads. `new(x)` of a value is that value.
 */
function callExpression(
  node: GoNode,
  iota: number | null,
  context: ReadContext,
): Lowered {
  const wrap = wrapFor(iota);
  const callee = node.childForFieldName("function");
  if (callee === null) {
    return OPAQUE;
  }
  const [first] = argumentsOf(node);
  if (first !== undefined && spellsType(callee, context)) {
    return expressionOf(first, iota, context);
  }

  const view = context.viewOf(node);
  if (callee.text === "new" && isUniverse(callee, view)) {
    const value = view.names === null ? null : newOfValue(view.names, node);
    return value === null ? ZERO_STRUCT : expressionOf(value, iota, context);
  }

  const spread = callee.text === "append" ? appendAll(node, wrap) : null;
  if (spread !== null && isUniverse(callee, view)) {
    return spread;
  }
  const operand =
    callee.type === "selector_expression"
      ? callee.childForFieldName("operand")
      : null;
  const qualified = operand !== null && importPathOf(operand, view) !== null;
  return {
    kind: "call",
    callee: {
      receiver: operand === null || qualified ? null : wrap(operand),
      name: calleeNameOf(callee),
      origin: () => originOf(callee, view),
    },
    args: elementsOf(node, wrap),
    constructs: false,
  };
}

/** The expression inside a `literal_element`, or the element itself. */
function elementValue(element: GoNode): GoNode {
  return element.type === "literal_element"
    ? (namedOf(element)[0] ?? element)
    : element;
}

/** Keeps a record open, since a field or key no element writes is a zero value the reader doesn't know. */
const OPEN: Field<GoValueNode> = {
  kind: "spread",
  node: derived("unknown", null),
};

/** A struct literal's fields, or a map literal's keys, as a record. */
function recordLiteral(
  elements: readonly GoNode[],
  byFieldName: boolean,
  wrap: Wrap,
): Lowered {
  const fields = elements.flatMap((element): Field<GoValueNode>[] => {
    const key = element.childForFieldName("key");
    const value = element.childForFieldName("value");
    if (element.type !== "keyed_element" || key === null || value === null) {
      return [];
    }
    const written = elementValue(key);
    if (byFieldName) {
      return written.type === "identifier"
        ? [{ kind: "field", name: written.text, value: wrap(value) }]
        : [];
    }
    return [{ kind: "computed", name: wrap(written), value: wrap(value) }];
  });
  return { kind: "record", fields: [...fields, OPEN] };
}

function arrayLiteral(elements: readonly GoNode[], wrap: Wrap): Lowered {
  if (elements.some((element) => element.type === "keyed_element")) {
    return OPAQUE;
  }
  return {
    kind: "array",
    items: elements.map((element) => ({ kind: "value", node: wrap(element) })),
  };
}

const ARRAY_TYPES = new Set([
  "slice_type",
  "array_type",
  "implicit_length_array_type",
]);

/**
 * A composite literal by what its type and its elements say it is: a
 * map's keys or a struct's fields as a record, or a slice's elements as
 * an array. A named type is read from its elements: keys that are bare
 * names are a struct's fields, other keys a map's, and no keys a slice.
 */
function compositeExpression(
  body: GoNode,
  type: GoNode | null,
  iota: number | null,
): Lowered {
  const wrap = wrapFor(iota);
  const elements = namedOf(body);
  if (type?.type === "map_type") {
    return recordLiteral(elements, false, wrap);
  }
  if (type !== null && ARRAY_TYPES.has(type.type)) {
    return arrayLiteral(elements, wrap);
  }
  const keyed = elements.filter((element) => element.type === "keyed_element");
  if (keyed.length === 0 && elements.length > 0) {
    return arrayLiteral(elements, wrap);
  }
  const byFieldName = keyed.every(
    (element) =>
      elementValue(element.childForFieldName("key") ?? element).type ===
      "identifier",
  );
  return recordLiteral(elements, byFieldName, wrap);
}

/** `&x` and `*p` read the value they point at, since Go reads a field or a method through either the same way. */
const POINTER_OPERATORS = new Set(["&", "*"]);

function unaryExpression(
  node: GoNode,
  iota: number | null,
  context: ReadContext,
): Lowered {
  const operator = node.childForFieldName("operator")?.text ?? "";
  const operand = node.childForFieldName("operand");
  if (operand === null || operator === "<-") {
    return OPAQUE;
  }
  if (POINTER_OPERATORS.has(operator)) {
    return expressionOf(operand, iota, context);
  }
  return { kind: "operator", operator, operands: [wrapFor(iota)(operand)] };
}

function binaryExpression(node: GoNode, iota: number | null): Lowered {
  const left = node.childForFieldName("left");
  const right = node.childForFieldName("right");
  const operator = node.childForFieldName("operator")?.text;
  if (left === null || right === null || operator === undefined) {
    return OPAQUE;
  }
  const wrap = wrapFor(iota);
  return { kind: "operator", operator, operands: [wrap(left), wrap(right)] };
}

/** One value as itself, several as the results a `return` gives back. */
function listExpression(
  node: GoNode,
  iota: number | null,
  context: ReadContext,
): Lowered {
  const items = namedOf(node);
  const [only] = items;
  if (items.length === 1 && only !== undefined) {
    return expressionOf(only, iota, context);
  }
  return {
    kind: "operator",
    operator: RESULTS,
    operands: items.map(wrapFor(iota)),
  };
}

function inner(
  field: string | null,
): (node: GoNode, iota: number | null, context: ReadContext) => Lowered {
  return (node, iota, context) => {
    const child =
      field === null ? namedOf(node)[0] : node.childForFieldName(field);
    return child === undefined || child === null
      ? OPAQUE
      : expressionOf(child, iota, context);
  };
}

/**
 * The conversions the grammar writes apart from a call that keep the
 * value they convert: to a generic type, a map or an interface. One to
 * a slice turns a string into its bytes or runes.
 */
const KEEPING_CONVERSIONS = new Set([
  "generic_type",
  "map_type",
  "interface_type",
]);

function literal(value: string | boolean | null): Lowered {
  return { kind: "literal", value };
}

const EXPRESSIONS: Record<
  string,
  (node: GoNode, iota: number | null, context: ReadContext) => Lowered
> = {
  interpreted_string_literal: (node) => {
    const value = stringLiteralValue(node);
    return value === null ? OPAQUE : literal(value);
  },
  raw_string_literal: (node) => {
    const value = stringLiteralValue(node);
    return value === null ? OPAQUE : literal(value);
  },
  int_literal: (node) => numberLiteral(integerValue(node.text)),
  float_literal: (node) => numberLiteral(floatValue(node.text)),
  rune_literal: (node) => numberLiteral(runeValue(node.text)),
  true: () => literal(true),
  false: () => literal(false),
  nil: () => literal(null),
  iota: (node, iota) => numberLiteral(iota ?? iotaAt(node)),
  identifier: (node, _iota, context) => identifierExpression(node, context),
  parenthesized_expression: inner(null),
  literal_element: inner(null),
  type_assertion_expression: inner("operand"),
  selector_expression: (node, iota, context) =>
    selectorExpression(node, wrapFor(iota), context),
  call_expression: callExpression,
  type_conversion_expression: (node, iota, context) => {
    const type = node.childForFieldName("type");
    const operand = node.childForFieldName("operand");
    return KEEPING_CONVERSIONS.has(type?.type ?? "") && operand !== null
      ? expressionOf(operand, iota, context)
      : OPAQUE;
  },
  composite_literal: (node, iota) => {
    const body = node.childForFieldName("body");
    return body === null
      ? OPAQUE
      : compositeExpression(body, node.childForFieldName("type"), iota);
  },
  literal_value: (node, iota) => compositeExpression(node, null, iota),
  binary_expression: (node, iota) => binaryExpression(node, iota),
  unary_expression: unaryExpression,
  index_expression: (node, iota) => {
    const object = node.childForFieldName("operand");
    const index = node.childForFieldName("index");
    const wrap = wrapFor(iota);
    return object === null || index === null
      ? OPAQUE
      : { kind: "element", object: wrap(object), index: wrap(index) };
  },
  func_literal: (node) => ({ kind: "function", node }),
  expression_list: listExpression,
};

function expressionOf(
  node: GoNode,
  iota: number | null,
  context: ReadContext,
): Lowered {
  return EXPRESSIONS[node.type]?.(node, iota, context) ?? OPAQUE;
}

/** The zero value of a type Go spells itself, or of a pointer, slice, map, channel, function or interface. */
function zeroValueOf(type: GoNode): Lowered {
  if (type.type !== "type_identifier") {
    return NIL_TYPES.has(type.type) ? literal(null) : OPAQUE;
  }
  if (localDeclarationFor(type) !== null) {
    return OPAQUE;
  }
  const zero = UNIVERSE_ZEROS[type.text];
  return zero === undefined ? OPAQUE : { kind: "literal", value: zero };
}

const NIL_TYPES = new Set([
  "pointer_type",
  "slice_type",
  "map_type",
  "channel_type",
  "function_type",
  "interface_type",
]);

const NUMBER_TYPES = [
  "int",
  "int8",
  "int16",
  "int32",
  "int64",
  "uint",
  "uint8",
  "uint16",
  "uint32",
  "uint64",
  "uintptr",
  "byte",
  "rune",
  "float32",
  "float64",
];

const UNIVERSE_ZEROS: Readonly<
  Record<string, string | number | boolean | null>
> = {
  ...Object.fromEntries(NUMBER_TYPES.map((name) => [name, 0])),
  string: "",
  bool: false,
  error: null,
  any: null,
};

/** A tagless switch's case value is the test itself; a tagged one's compares the switch's value with it. */
function caseMatch(statement: GoNode, value: GoNode): GoValueNode {
  return tagOf(statement) === null ? value : derived("caseEquals", value);
}

function resultAt(several: GoValueNode, index: number): Lowered {
  return {
    kind: "operator",
    operator: RESULT_AT,
    operands: [several, derived("number", null, index)],
  };
}

/** The named results of a function, in order. */
export function namedResultsOf(fn: GoNode): GoNode[] {
  const result = fn.childForFieldName("result");
  return result?.type === "parameter_list" ? parameterNamesIn(result) : [];
}

const DERIVED_EXPRESSIONS: Partial<
  Record<DerivedKind, (node: Derived, context: ReadContext) => Lowered>
> = {
  iota: (node, context) =>
    node.node === null ? OPAQUE : expressionOf(node.node, node.index, context),
  temp: (node) =>
    node.node === null
      ? OPAQUE
      : { kind: "name", text: tempName(node.node, node.index) },
  part: (node) =>
    node.node === null ? OPAQUE : resultAt(node.node, node.index),
  tempPart: (node) =>
    node.node === null
      ? OPAQUE
      : resultAt(derived("temp", node.node, 0), node.index),
  number: (node) => ({ kind: "literal", value: node.index }),
  oneOf: (node) => {
    const [first, second, ...rest] = node.options;
    if (first === undefined) {
      return OPAQUE;
    }
    const others =
      rest.length === 0 || second === undefined
        ? (second ?? first)
        : derived("oneOf", null, 0, [second, ...rest]);
    return {
      kind: "conditional",
      condition: derived("unknown", null),
      whenTrue: first,
      whenFalse: others,
    };
  },
  caseTest: (node, context) => {
    const [first, ...rest] = node.options;
    if (node.node === null || first === undefined) {
      return OPAQUE;
    }
    const match = caseMatch(node.node, first);
    if (rest.length === 0) {
      return lowerExpression(match, context);
    }
    return {
      kind: "operator",
      operator: "||",
      operands: [match, derived("caseTest", node.node, node.index, rest)],
    };
  },
  caseEquals: (node) => {
    const statement = node.node === null ? null : switchOfValue(node.node);
    return statement === null || node.node === null
      ? OPAQUE
      : {
          kind: "operator",
          operator: "==",
          operands: [derived("temp", statement, 0), node.node],
        };
  },
  zero: (node) => (node.node === null ? OPAQUE : zeroValueOf(node.node)),
  results: (node, context) => {
    const names = node.node === null ? [] : namedResultsOf(node.node);
    const [only] = names;
    if (names.length === 1 && only !== undefined) {
      return expressionOf(only, null, context);
    }
    return names.length === 0
      ? OPAQUE
      : { kind: "operator", operator: RESULTS, operands: names };
  },
};

/** Any node the engine is handed, as one of its expression kinds. */
export function lowerExpression(
  node: GoValueNode,
  context: ReadContext,
): Lowered {
  if (isDerived(node)) {
    return DERIVED_EXPRESSIONS[node.derived]?.(node, context) ?? OPAQUE;
  }
  return expressionOf(node, null, context);
}

/** The name to give a hole that replaces an expression: what the source calls it, where it calls it something. */
export function holeNameOf(node: GoValueNode): string {
  const written = parsedNodeOf(node);
  const bare = written === null ? null : peelParens(written);
  const pointed =
    bare?.type === "unary_expression" &&
    POINTER_OPERATORS.has(bare.childForFieldName("operator")?.text ?? "");
  const parsed = pointed ? bare.childForFieldName("operand") : bare;
  if (parsed?.type === "identifier") {
    return parsed.text;
  }
  if (parsed?.type === "selector_expression") {
    return parsed.childForFieldName("field")?.text ?? "value";
  }
  return "value";
}
