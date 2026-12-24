import { EnclosingNodes, IdMap, IdSet } from "@suss/extractor";

/**
 * Small helpers for reading a tree-sitter-python parse tree.
 *
 * The node-type strings here come from tree-sitter-python's grammar, at the
 * version the grammar README gives. Read a node through these helpers rather
 * than calling `childForFieldName` or `.type` inline, so that a grammar upgrade
 * that renames a field only has to be fixed in one place.
 */

import type { PyNode } from "./parser.js";

export interface Range {
  start: number;
  end: number;
}

/** Lines, counting from one, because a summary's `location.range` is lines everywhere else in the IR. */
export function rangeOf(node: PyNode): Range {
  return {
    start: node.startPosition.row + 1,
    end: node.endPosition.row + 1,
  };
}

/** Byte offsets, for keying a unit's identity. `rangeOf` gives lines, for a reader. */
export function spanOf(node: PyNode): Range {
  return { start: node.startIndex, end: node.endIndex };
}

export function field(node: PyNode, name: string): PyNode | null {
  return node.childForFieldName(name);
}

export function fields(node: PyNode, name: string): PyNode[] {
  return node.childrenForFieldName(name);
}

/** The name a call invokes: the method in `client.query(...)`, the function in `text(...)`. */
export function calledName(call: PyNode): string {
  const callee = field(call, "function");
  return callee?.type === "attribute"
    ? (field(callee, "attribute")?.text ?? "")
    : (callee?.text ?? "");
}

/** The arguments a call passes by position. */
export function positionalArguments(call: PyNode): PyNode[] {
  return children(field(call, "arguments")).filter(
    (arg) => arg.type !== "keyword_argument" && arg.type !== "comment",
  );
}

export function isType(node: PyNode, ...types: string[]): boolean {
  return types.includes(node.type);
}

/** A `def` or a `lambda`: the nodes the facts treat as a function of their own. */
export const FUNCTION_TYPES: ReadonlySet<string> = new Set([
  "function_definition",
  "lambda",
]);

export function isFunction(node: PyNode): boolean {
  return FUNCTION_TYPES.has(node.type);
}

/** A function whose call returns a coroutine, `async def`. */
export function isAsync(fn: PyNode): boolean {
  return fn.children[0]?.type === "async";
}

/**
 * Whether a function written inside another runs as part of it when the
 * outer one's summary is read. A lambda does, and a nested `def` gets a
 * summary of its own.
 */
export function runsInline(node: PyNode): boolean {
  return node.type === "lambda";
}

/**
 * The bodies the module-load walk does not enter, including a class body,
 * which Python does run at load. Keep this beside `isFunction`: it is
 * those types plus a class.
 */
export const LATER_BODY_TYPES = new Set([
  "function_definition",
  "lambda",
  "class_definition",
]);

export function isModule(node: PyNode): boolean {
  return node.type === "module";
}

/**
 * Whether the module-load walk counts a node as running while the module
 * loads. It skips a body in `LATER_BODY_TYPES`, and a decorator, which is
 * applied to a definition instead of written as a statement.
 */
export function runsAtModuleLoad(node: PyNode): boolean {
  return !LATER_BODY_TYPES.has(node.type) && node.type !== "decorator";
}

const functionsAround = new EnclosingNodes<PyNode>(FUNCTION_TYPES);

/** The nearest function a node is written inside, or null at module level. */
export function enclosingFunction(node: PyNode): PyNode | null {
  return functionsAround.of(node);
}

/**
 * The function whose names a name can be, or null for the module's.
 * Python works out a default and an annotation where the `def` is, so
 * `limit` in `def f(x=limit)` isn't a local of `f`, and neither is `f`.
 */
export function scopeOfName(
  name: PyNode,
  within: PyNode | null = enclosingFunction(name),
): PyNode | null {
  return within === null || !isBesideItsBody(name, within)
    ? within
    : scopeOfName(within);
}

/** Whether a name is in a function's first line, and isn't the name of one of its parameters. */
export function isBesideItsBody(name: PyNode, fn: PyNode): boolean {
  const body = field(fn, "body");
  if (body === null || name.startIndex >= body.startIndex) {
    return false;
  }
  const parameters = field(fn, "parameters");
  return !(parameters === null ? [] : children(parameters)).some(
    (one) => parameterIdentifier(one)?.id === name.id,
  );
}

/** What `\n`, `\t` and the other escapes of one character write, keyed by what follows the backslash. A backslash before a line break joins the two lines. */
const CHARACTER_ESCAPES: Readonly<Record<string, string>> = {
  "\\": "\\",
  "'": "'",
  '"': '"',
  a: "\x07",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
  "\n": "",
  "\r\n": "",
};

/** The character code an octal, `\x`, `\u` or `\U` escape writes, or null for any other escape. */
function escapedCode(written: string): number | null {
  const octal = /^\\([0-7]{1,3})$/.exec(written)?.[1];
  if (octal !== undefined) {
    return Number.parseInt(octal, 8);
  }
  const hex = /^\\[xuU]([0-9a-fA-F]+)$/.exec(written)?.[1];
  return hex === undefined ? null : Number.parseInt(hex, 16);
}

/**
 * The text one escape sequence writes. The grammar marks no escape in a
 * raw string, and none of `\N`, `\u` and `\U` in a bytes literal, so every
 * escape it marks is read. A `\N{...}` escape stays as written, because
 * reading it would need Unicode's list of character names.
 */
function escapeSequenceValue(sequence: PyNode): string {
  const written = sequence.text;
  const character = CHARACTER_ESCAPES[written.slice(1)];
  if (character !== undefined) {
    return character;
  }
  const code = escapedCode(written);
  return code === null || code > 0x10ffff
    ? written
    : String.fromCodePoint(code);
}

/**
 * How to read each kind of escape inside a `string_content` run. An
 * f-string writes a literal brace doubled, so `f"/v1/{{id}}"` is the string
 * `/v1/{id}`, and keeping the doubling would pair the route with a path no
 * request arrives at. A plain string has no `escape_interpolation`, so its
 * braces stay as written.
 */
const CONTENT_ESCAPES: Readonly<Record<string, (written: PyNode) => string>> = {
  escape_interpolation: (doubled) => doubled.text.slice(0, 1),
  escape_sequence: escapeSequenceValue,
};

/** The text of one `string_content` run, with each escape in it read. */
export function stringContentValue(content: PyNode): string {
  const base = content.startIndex;
  let text = "";
  let cursor = 0;
  for (const child of children(content)) {
    const read = CONTENT_ESCAPES[child.type];
    if (read === undefined) {
      continue;
    }
    text += content.text.slice(cursor, child.startIndex - base);
    text += read(child);
    cursor = child.endIndex - base;
  }
  return text + content.text.slice(cursor);
}

/**
 * The identifier a parameter declares. `loader: ApplicationLoader` is a
 * `typed_parameter`, which the grammar gives no name field, so the name is
 * the identifier it starts with. `*args` and `**kwargs` give the name after
 * the stars.
 */
export function parameterIdentifier(param: PyNode): PyNode | null {
  if (param.type === "identifier") {
    return param;
  }
  const named = field(param, "name");
  if (named !== null) {
    return named;
  }
  return children(param).find((child) => child.type === "identifier") ?? null;
}

const SPLAT_PATTERN_TYPES: ReadonlySet<string> = new Set([
  "list_splat_pattern",
  "dictionary_splat_pattern",
]);

/** The pattern of `*args` or `**kwargs`, which a type wraps, as in `*args: str`. Null for any other parameter. */
export function splatPatternOf(param: PyNode): PyNode | null {
  const patterns = [param, ...children(param)];
  return patterns.find((part) => SPLAT_PATTERN_TYPES.has(part.type)) ?? null;
}

/** The name of a function's `*args`, or null when it has none. */
export function restParameterName(fn: PyNode): string | null {
  const patterns = children(field(fn, "parameters")).map(splatPatternOf);
  const rest = patterns.find((one) => one?.type === "list_splat_pattern");
  return rest == null ? null : (parameterIdentifier(rest)?.text ?? null);
}

/** The four spellings the grammar gives a parameter that binds one plain name, which leaves out `*args` and `**kwargs`. */
const NAMED_PARAMETER_TYPES: ReadonlySet<string> = new Set([
  "identifier",
  "typed_parameter",
  "default_parameter",
  "typed_default_parameter",
]);

/** A parameter's name and the annotation written on it. `*args` and `**kwargs` return null. */
export function parameterNameAndType(
  param: PyNode,
): { name: string; typeNode: PyNode | null } | null {
  const name = NAMED_PARAMETER_TYPES.has(param.type)
    ? parameterIdentifier(param)
    : null;
  return name?.type === "identifier"
    ? { name: name.text, typeNode: field(param, "type") }
    : null;
}

/** One string's value without its prefix and quotes. An f-string with an interpolation returns null. */
function singleStringValue(node: PyNode): string | null {
  if (node.type !== "string") {
    return null;
  }
  let content = "";
  for (const child of children(node)) {
    if (child.type === "string_content") {
      content += stringContentValue(child);
      continue;
    }
    if (child.type === "interpolation") {
      return null;
    }
  }
  return content;
}

/** `"a" "b"`, which Python joins into the one string `ab`. */
function joinedStringValue(node: PyNode): string | null {
  let joined = "";
  for (const part of children(node)) {
    if (part.type === "comment") {
      continue;
    }
    const value = singleStringValue(part);
    if (value === null) {
      return null;
    }
    joined += value;
  }
  return joined;
}

const STRING_READERS: Readonly<
  Record<string, (node: PyNode) => string | null>
> = {
  string: singleStringValue,
  concatenated_string: joinedStringValue,
};

/** Whether a node is a string literal, an f-string or adjacent strings included. */
export function isStringLiteral(node: PyNode): boolean {
  return STRING_READERS[node.type] !== undefined;
}

/**
 * The value a string literal writes, without its prefix and quotes and with
 * its escapes read. A bytes literal reads as its text. Null for an f-string
 * that interpolates a value, for adjacent strings when any of them does, and
 * for any node that is not a string.
 */
export function stringLiteralValue(node: PyNode): string | null {
  const read = STRING_READERS[node.type];
  return read === undefined ? null : read(node);
}

/**
 * The number an `integer` or `float` node writes, or null when it has no
 * plain number to give. Python allows `7_500`, and a `j` suffix makes the
 * number complex.
 */
export function numberLiteralValue(node: PyNode): number | null {
  const text = node.text.replaceAll("_", "");
  const value = /[jJ]$/.test(text) ? Number.NaN : Number(text);
  return Number.isFinite(value) ? value : null;
}

export function booleanLiteralValue(node: PyNode): boolean | null {
  if (node.type === "true") {
    return true;
  }
  if (node.type === "false") {
    return false;
  }
  return null;
}

/**
 * A node's named children, and nothing for an absent node. The list is
 * the caller's own, so changing it leaves the tree alone.
 */
export function children(node: PyNode | null | undefined): PyNode[] {
  if (node === null || node === undefined) {
    return [];
  }
  return [...node.namedChildren];
}

/**
 * The bases a class statement lists, each as the class it refers to. A
 * subscripted base such as `Repository[Model]` refers to `Repository`:
 * the class subclasses it, and the brackets only fill its type parameters.
 */
export function classBases(classNode: PyNode): PyNode[] {
  return children(field(classNode, "superclasses")).map((base) =>
    base.type === "subscript" ? (field(base, "value") ?? base) : base,
  );
}

/** Every child, the unnamed ones such as an operator's token included. */
export function allChildren(node: PyNode): PyNode[] {
  return [...node.children];
}

export function bodyStatements(body: PyNode): PyNode[] {
  return children(body);
}

/**
 * Every statement written directly inside a compound statement's blocks,
 * including the ones under its `elif`, `else`, `except`, `finally` and
 * `case` clauses. A statement inside a nested compound statement is not
 * included; the caller descends into that one itself.
 */
export function nestedStatements(stmt: PyNode): PyNode[] {
  const found: PyNode[] = [];
  for (const child of children(stmt)) {
    if (child.type === "block") {
      for (const inner of children(child)) {
        if (inner.type.endsWith("_clause")) {
          found.push(...nestedStatements(inner));
          continue;
        }

        found.push(inner);
      }
      continue;
    }

    if (child.type.endsWith("_clause")) {
      found.push(...nestedStatements(child));
    }
  }
  return found;
}

export function stripDecorators(node: PyNode): {
  definition: PyNode;
  decorators: PyNode[];
} {
  if (node.type !== "decorated_definition") {
    return { definition: node, decorators: [] };
  }
  const definition = field(node, "definition");
  if (definition === null) {
    throw new Error("decorated_definition with no definition field");
  }
  const decorators = children(node).filter(
    (child) => child.type === "decorator",
  );
  return { definition, decorators };
}

const isChild =
  (fieldName: string) =>
  (parent: PyNode, child: PyNode): boolean =>
    field(parent, fieldName)?.id === child.id;

const always = (): boolean => true;
const asCondition = isChild("condition");

/** The test of `a if test else b`, which the grammar gives no field name. */
const isConditionalTest = (parent: PyNode, child: PyNode): boolean =>
  parent.namedChild(1)?.id === child.id;

/**
 * For each kind of parent, whether a child in that place has its value
 * used. A parent missing from the table, such as a statement on its own
 * line or a `return`, uses nothing the call returns.
 */
const VALUE_USED_UNDER: Record<
  string,
  (parent: PyNode, child: PyNode) => boolean
> = {
  assignment: isChild("right"),
  augmented_assignment: isChild("right"),
  named_expression: isChild("value"),
  attribute: isChild("object"),
  subscript: always,
  argument_list: always,
  keyword_argument: isChild("value"),
  pair: always,
  list: always,
  tuple: always,
  set: always,
  dictionary: always,
  interpolation: always,
  comparison_operator: always,
  binary_operator: always,
  unary_operator: always,
  not_operator: always,
  if_statement: asCondition,
  elif_clause: asCondition,
  while_statement: asCondition,
  conditional_expression: isConditionalTest,
  assert_statement: always,
  for_statement: isChild("right"),
  for_in_clause: isChild("right"),
  with_item: always,
  as_pattern: always,
};

/**
 * Parents that pass a value on to their own parent unchanged, so whether
 * it is used depends on where they sit. `a() or b()` is used when the
 * whole expression is, and an arm of `a if test else b` likewise.
 */
const PASSES_VALUE_ON: Record<
  string,
  (parent: PyNode, child: PyNode) => boolean
> = {
  parenthesized_expression: always,
  await: always,
  boolean_operator: always,
  conditional_expression: (parent, child) => !isConditionalTest(parent, child),
};

/**
 * Whether the code uses what a call returns: assigns it, compares or
 * tests it, passes it, or reads an attribute off it. A call written as a
 * statement or returned does not count, since that is where a function
 * can hand back a response.
 */
export function resultUsedAsValue(node: PyNode): boolean {
  let child = node;
  let parent = node.parent;
  while (
    parent !== null &&
    PASSES_VALUE_ON[parent.type]?.(parent, child) === true
  ) {
    child = parent;
    parent = parent.parent;
  }
  const used = parent === null ? undefined : VALUE_USED_UNDER[parent.type];
  return parent !== null && used !== undefined && used(parent, child);
}

/** A set of nodes keyed on the node id. */
export class NodeSet extends IdSet<PyNode> {}

/** A map keyed on the node id. */
export class NodeMap<V> extends IdMap<PyNode, V> {}
