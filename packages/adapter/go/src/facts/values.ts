/**
 * The facts about Go expressions: calls and their arguments, what each
 * `return` gives back, literals, composite literals, comparisons, type
 * assertions, indexes and receives, and `fmt.Sprintf` and `+` as
 * templates.
 *
 * A struct literal, `&Order{ID: id}`, is a call of its type with each
 * keyed field as a member, the way a construction is in every adapter.
 * A conversion, `new(T)` and `make([]T, n)` are calls of the type too.
 * A slice, array or map literal is an object with its entries under
 * their positions or written keys. A collection type is an object whose
 * members are the element types a read of it gives.
 */

import { addEntryRows, addTemplateRows, VALUE_ENTRY } from "@suss/resolution";

import { stringLiteralValue } from "./literals.js";
import {
  baseOfType,
  builtinArgument,
  ELEMENT_MEMBER,
  enclosingFunction,
  importedPackageOf,
  literalTypeOf,
  nameKey,
  newOfValue,
  nodeKey,
  RECEIVED_MEMBER,
  rangeMember,
  readName,
  typeKeyOf,
  typeObjectKeyOf,
  valueKeyOf,
} from "./names.js";

import type { AddRow, TemplatePiece, WrittenEntry } from "@suss/resolution";
import type { GoNode } from "../parser.js";
import type {
  GoFactContext,
  GoFileNames,
  LocalKind,
  NameRead,
} from "./names.js";

/** The arguments a call writes, comments left out. */
function argumentsOf(call: GoNode): GoNode[] {
  return (call.childForFieldName("arguments")?.namedChildren ?? []).filter(
    (argument) => argument.type !== "comment",
  );
}

/** Whether a node is written inside a method's body, a function literal there included. */
function insideMethod(node: GoNode): boolean {
  for (let at = node.parent; at !== null; at = at.parent) {
    if (at.type === "method_declaration") {
      return true;
    }
  }
  return false;
}

function rowsOf(ctx: GoFactContext): AddRow {
  return (relation, row) => {
    ctx.db.add(relation, row);
  };
}

/**
 * A call of `callee` at `key`: a written value, which side of test code
 * it is on, how many arguments it writes, and the arguments it passes by
 * position. `f(xs...)` passes the elements of xs, which are no value at
 * one position, so it is counted and not passed. A struct literal counts
 * its fields and passes none.
 */
function emitCallFacts(
  ctx: GoFactContext,
  node: GoNode,
  callee: string,
  passed: readonly GoNode[],
  count = passed.length,
): string {
  const { db, file } = ctx;
  const key = nodeKey(file.path, node);
  db.add("writtenValue", [key]);
  db.add("call", [key, callee]);
  if (!file.inTests) {
    db.add("callOutsideTests", [key]);
  }

  if (!insideMethod(node)) {
    db.add("callOutsideMethod", [key]);
  }
  db.add("callArgCount", [key, String(count)]);
  passed.forEach((argument, position) => {
    if (argument.type !== "variadic_argument") {
      db.add("callArg", [key, String(position), valueKeyOf(file, argument)]);
    }
  });
  return key;
}

/** `makesCall` and `bodyCalls` for the function a call is written in. */
function placeInBody(
  ctx: GoFactContext,
  node: GoNode,
  key: string,
  callee: string,
): void {
  const fn = enclosingFunction(node);
  if (fn === null) {
    return;
  }
  const fnKey = nodeKey(ctx.file.path, fn);
  ctx.db.add("makesCall", [fnKey, key]);
  ctx.db.add("bodyCalls", [fnKey, callee]);
}

/** The type `new(T)` or `make(T, n)` makes, when the call is one of those. */
function builtinConstruction(file: GoFileNames, call: GoNode): string | null {
  const made =
    builtinArgument(file, call, "new") ?? builtinArgument(file, call, "make");
  return made === null ? null : typeKeyOf(file, made);
}

/**
 * A call's callee and arguments, and the template `fmt.Sprintf` writes.
 * `new(x)` of a value is that value, so it states nothing of its own.
 */
export function emitCall(ctx: GoFactContext, call: GoNode): void {
  const { file } = ctx;
  if (newOfValue(file, call) !== null) {
    return;
  }
  const callee = call.childForFieldName("function");
  if (callee === null) {
    return;
  }
  const made = builtinConstruction(file, call);
  const calleeKey = made ?? valueKeyOf(file, callee);
  const written = argumentsOf(call);
  const key = emitCallFacts(ctx, call, calleeKey, made === null ? written : []);
  placeInBody(ctx, call, key, calleeKey);
  const pieces = sprintfPieces(file, call);
  if (pieces !== null) {
    addTemplateRows(rowsOf(ctx), key, pieces);
  }
}

/** The local declarations that are values, which an index can read into. */
const LOCAL_VALUES: ReadonlySet<LocalKind> = new Set([
  "parameter",
  "receiver",
  "result",
  "variable",
  "caseVariable",
]);

/** Whether a name refers to a variable, by the kind of declaration it refers to. */
const READS_A_VARIABLE: Record<
  NameRead["kind"],
  (read: NameRead, name: string, file: GoFileNames) => boolean
> = {
  local: (read) =>
    read.kind === "local" && LOCAL_VALUES.has(read.declaration.kind),
  package: (_read, name, file) => file.package.variableNames.has(name),
  import: () => false,
  dotImport: () => false,
  universe: () => false,
  undeclared: () => false,
};

/** The key a name written where the grammar expects a type joins on. */
function nameReadKey(file: GoFileNames, name: GoNode): string {
  const read = readName(file, name);
  return "key" in read ? read.key : nodeKey(file.path, name);
}

/**
 * `table[kind](x)`, which the grammar parses the way it parses a
 * conversion to a generic type, `Pair[int](x)`. When the base is a
 * variable and the one argument is a name, it is an entry read, and the
 * call is a call of that entry.
 */
function indexedCallee(ctx: GoFactContext, type: GoNode): string | null {
  const { file } = ctx;
  const base = type.childForFieldName("type");
  const written = type.childForFieldName("type_arguments")?.namedChildren ?? [];
  const index = written.length === 1 ? written[0]?.namedChildren : [];
  const at = index?.length === 1 ? index[0] : undefined;
  if (
    type.type !== "generic_type" ||
    base?.type !== "type_identifier" ||
    at?.type !== "type_identifier"
  ) {
    return null;
  }
  const read = readName(file, base);
  if (!READS_A_VARIABLE[read.kind](read, base.text, file)) {
    return null;
  }
  const key = nodeKey(file.path, type);
  emitEntryRead(ctx, key, nameReadKey(file, base), {
    node: at,
    key: nameReadKey(file, at),
  });
  return key;
}

/**
 * `T(x)`, written with a type the grammar can tell apart from a value:
 * `[]byte(s)`, and `Map[int](xs)`, which can also be a call of a
 * generic function. Either way it is a call of what the name refers to.
 */
export function emitConversion(ctx: GoFactContext, conversion: GoNode): void {
  const type = conversion.childForFieldName("type");
  const operand = conversion.childForFieldName("operand");
  if (type === null || operand === null) {
    return;
  }
  const callee =
    indexedCallee(ctx, type) ??
    typeKeyOf(ctx.file, type) ??
    nodeKey(ctx.file.path, type);
  const key = emitCallFacts(ctx, conversion, callee, [operand]);
  placeInBody(ctx, conversion, key, callee);
}

/** One verb of a format string, from its `%` to its letter. */
const FORMAT_VERB = /%[-+# 0]*\d*(?:\.\d*)?([a-zA-Z%])/y;

/**
 * The pieces a format string writes with `args` filling its verbs, or
 * null when a verb takes its argument by index or its width from an
 * argument, or the verbs and the arguments do not pair up.
 */
export function formatPieces(
  format: string,
  args: readonly string[],
): TemplatePiece[] | null {
  const pieces: TemplatePiece[] = [];
  let text = "";
  let used = 0;
  let at = 0;
  while (at < format.length) {
    const percent = format.indexOf("%", at);
    if (percent === -1) {
      text += format.slice(at);
      break;
    }
    text += format.slice(at, percent);
    FORMAT_VERB.lastIndex = percent;
    const verb = FORMAT_VERB.exec(format);
    if (verb === null) {
      return null;
    }
    at = FORMAT_VERB.lastIndex;
    if (verb[1] === "%") {
      text += "%";
      continue;
    }

    const hole = args[used];
    if (hole === undefined) {
      return null;
    }
    pieces.push({ text }, { hole });
    text = "";
    used += 1;
  }
  pieces.push({ text });
  return used === args.length ? pieces : null;
}

/** The pieces of `fmt.Sprintf("/orders/%s", id)`, when `fmt` is the standard library's and the format is written out. */
function sprintfPieces(
  file: GoFileNames,
  call: GoNode,
): TemplatePiece[] | null {
  const callee = call.childForFieldName("function");
  if (
    callee?.type !== "selector_expression" ||
    callee.childForFieldName("field")?.text !== "Sprintf"
  ) {
    return null;
  }
  const imported = importedPackageOf(file, callee.childForFieldName("operand"));
  if (imported?.binding.path !== "fmt") {
    return null;
  }
  const [format, ...rest] = argumentsOf(call);
  const text = format === undefined ? null : stringLiteralValue(format);
  return text === null
    ? null
    : formatPieces(
        text,
        rest.map((argument) => valueKeyOf(file, argument)),
      );
}

/** The operators that compare two values. */
const COMPARISONS: ReadonlySet<string> = new Set([
  "==",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
]);

function operatorOf(node: GoNode): string | null {
  return node.childForFieldName("operator")?.text ?? null;
}

/** `a + b + c` as its operands, left to right. */
function sumOperands(node: GoNode): GoNode[] {
  const left = node.childForFieldName("left");
  const right = node.childForFieldName("right");
  if (
    node.type !== "binary_expression" ||
    operatorOf(node) !== "+" ||
    left === null ||
    right === null
  ) {
    return [node];
  }
  return [...sumOperands(left), ...sumOperands(right)];
}

/**
 * The pieces of `"/orders/" + id + "/items"`, stated on the outermost
 * `+`. Only a sum with a string literal in it is known to join strings.
 */
function sumPieces(file: GoFileNames, sum: GoNode): TemplatePiece[] | null {
  const parent = sum.parent;
  if (parent?.type === "binary_expression" && operatorOf(parent) === "+") {
    return null;
  }
  const operands = sumOperands(sum);
  const texts = operands.map(stringLiteralValue);
  if (texts.every((text) => text === null)) {
    return null;
  }
  return operands.map((operand, index) => {
    const text = texts[index];
    return text === null || text === undefined
      ? { hole: valueKeyOf(file, operand) }
      : { text };
  });
}

/**
 * A binary expression is a written value. A comparison states what it
 * compares, so `err != nil` and `err == nil` are known to be opposites,
 * and a `+` of strings states its parts and holes.
 */
export function emitBinary(ctx: GoFactContext, binary: GoNode): void {
  const { db, file } = ctx;
  const key = nodeKey(file.path, binary);
  db.add("writtenValue", [key]);
  const operator = operatorOf(binary);
  const left = binary.childForFieldName("left");
  const right = binary.childForFieldName("right");
  if (operator === null || left === null || right === null) {
    return;
  }

  if (COMPARISONS.has(operator)) {
    const leftKey = valueKeyOf(file, left);
    const rightKey = valueKeyOf(file, right);
    db.add("compares", [key, leftKey, rightKey]);
    db.add("comparesWith", [key, leftKey, operator, rightKey]);
    return;
  }
  const pieces = operator === "+" ? sumPieces(file, binary) : null;
  if (pieces !== null) {
    addTemplateRows(rowsOf(ctx), key, pieces);
  }
}

/**
 * `-x` and `!ok` are written values. `<-ch` is too, and reads what the
 * channel receives. `&x` and `*p` are the value they wrap, so they
 * state nothing.
 */
export function emitUnary(ctx: GoFactContext, unary: GoNode): void {
  const operator = operatorOf(unary);
  if (operator === "&" || operator === "*") {
    return;
  }
  const key = nodeKey(ctx.file.path, unary);
  ctx.db.add("writtenValue", [key]);
  const operand = unary.childForFieldName("operand");
  if (operator === "<-" && operand !== null) {
    ctx.db.add("readsProperty", [
      key,
      valueKeyOf(ctx.file, operand),
      RECEIVED_MEMBER,
    ]);
  }
}

/** A key written out as a string or a decimal number, which an entry is under by that text. */
function writtenKeyOf(key: GoNode): string | null {
  const text = stringLiteralValue(key);
  if (text !== null) {
    return text;
  }
  return key.type === "int_literal" && /^\d+$/.test(key.text) ? key.text : null;
}

/**
 * A read at `key` of an entry of `container`. The read has the element
 * type of the collection, through the element member. An entry under a
 * key written out is `readsEntry`, and one under a key the program works
 * out can be any entry the collection is written with.
 */
function emitEntryRead(
  ctx: GoFactContext,
  key: string,
  container: string,
  at: { node: GoNode; key: string },
): void {
  const { db } = ctx;
  db.add("writtenValue", [key]);
  db.add("readsProperty", [key, container, ELEMENT_MEMBER]);
  const written = writtenKeyOf(at.node);
  if (written !== null) {
    db.add("readsEntry", [key, container, written]);
    return;
  }
  db.add("readsKeyed", [key, container, at.key]);
  db.add("choosesWrittenEntry", [key, container]);
}

/** `m[k]` and `xs[i]`. */
export function emitIndex(ctx: GoFactContext, index: GoNode): void {
  const { file } = ctx;
  const container = index.childForFieldName("operand");
  const at = index.childForFieldName("index");
  if (container !== null && at !== null) {
    emitEntryRead(ctx, nodeKey(file.path, index), valueKeyOf(file, container), {
      node: at,
      key: valueKeyOf(file, at),
    });
  }
}

/** `x.(*NotFound)` is one of that type. */
export function emitAssertion(ctx: GoFactContext, assertion: GoNode): void {
  const type = assertion.childForFieldName("type");
  const typeKey = type === null ? null : typeKeyOf(ctx.file, type);
  if (typeKey !== null) {
    ctx.db.add("instanceOf", [nodeKey(ctx.file.path, assertion), typeKey]);
  }
}

/** A value composed from another that the facts follow no further, `s[1:3]`. */
export function emitWrittenValue(ctx: GoFactContext, node: GoNode): void {
  ctx.db.add("writtenValue", [nodeKey(ctx.file.path, node)]);
}

/**
 * Where a string literal is part of a declaration rather than a value:
 * an import's path and a struct field's tag.
 */
function isDeclarationText(literal: GoNode): boolean {
  return (
    literal.parent?.type === "import_spec" ||
    (literal.parent?.type === "field_declaration" &&
      literal.parent.childForFieldName("tag")?.id === literal.id)
  );
}

/** A literal is a written value, and `nil` is one a later write is expected to replace. */
export function emitLiteral(ctx: GoFactContext, literal: GoNode): void {
  if (isDeclarationText(literal)) {
    return;
  }
  const key = nodeKey(ctx.file.path, literal);
  ctx.db.add("writtenValue", [key]);
  if (literal.type === "nil") {
    ctx.db.add("placeholderValue", [key]);
  }
}

/** The field of each collection type that gives its element types, by the member a read takes them under. */
const COLLECTION_MEMBERS: Record<
  string,
  readonly (readonly [string, string])[]
> = {
  slice_type: [["element", ELEMENT_MEMBER]],
  array_type: [["element", ELEMENT_MEMBER]],
  implicit_length_array_type: [["element", ELEMENT_MEMBER]],
  map_type: [
    ["key", rangeMember(0)],
    ["value", rangeMember(1)],
  ],
  channel_type: [["value", RECEIVED_MEMBER]],
};

/**
 * A slice, array, map or channel type is an object whose members are the
 * element types a read of it gives, each a value that is one of that
 * type. An element type that is not a named type gives no member.
 */
export function emitCollectionType(ctx: GoFactContext, type: GoNode): void {
  const { db, file } = ctx;
  const object = typeObjectKeyOf(file, type);
  db.add("objectValue", [object]);
  for (const [field, member] of COLLECTION_MEMBERS[type.type] ?? []) {
    const element = type.childForFieldName(field);
    const typeKey = element === null ? null : typeKeyOf(file, element);
    if (typeKey !== null) {
      const held = nameKey(nodeKey(file.path, type), member);
      db.add("holdsProperty", [object, member, held]);
      db.add("instanceOf", [held, typeKey]);
    }
  }
}

/** The composite types that are collections rather than a struct a literal constructs. */
const COLLECTION_LITERALS: ReadonlySet<string> = new Set([
  "slice_type",
  "array_type",
  "implicit_length_array_type",
  "map_type",
]);

/** A literal written out, keyed `key`, with its body and the type it is written for. */
interface WrittenLiteral {
  readonly key: string;
  readonly node: GoNode;
  readonly body: GoNode;
  readonly type: GoNode;
}

/** `Order{ID: id}` or `&Order{..}`, and `[]Order{..}` or `map[string]H{..}`. */
export function emitComposite(ctx: GoFactContext, composite: GoNode): void {
  const body = composite.childForFieldName("body");
  const type = composite.childForFieldName("type");
  if (body !== null && type !== null) {
    emitWrittenLiteral(ctx, {
      key: nodeKey(ctx.file.path, composite),
      node: composite,
      body,
      type,
    });
  }
}

/** `{Name: "x"}` inside `[]*User{..}`, whose type the literal around it gives. */
export function emitElidedComposite(ctx: GoFactContext, body: GoNode): void {
  if (body.parent?.type !== "literal_element") {
    return;
  }
  const type = literalTypeOf(body);
  if (type !== null) {
    emitWrittenLiteral(ctx, {
      key: nodeKey(ctx.file.path, body),
      node: body,
      body,
      type,
    });
  }
}

function elementsOf(body: GoNode): GoNode[] {
  return body.namedChildren.filter((child) => child.type !== "comment");
}

function emitWrittenLiteral(ctx: GoFactContext, literal: WrittenLiteral): void {
  const base = baseOfType(literal.type);
  if (COLLECTION_LITERALS.has(base.type)) {
    emitCollectionLiteral(ctx, literal);
    return;
  }
  const callee =
    typeKeyOf(ctx.file, literal.type) ?? nodeKey(ctx.file.path, literal.type);
  const elements = elementsOf(literal.body);
  emitCallFacts(ctx, literal.node, callee, [], elements.length);
  placeInBody(ctx, literal.node, literal.key, callee);
  for (const element of elements) {
    const field = element.childForFieldName("key")?.namedChildren[0];
    const value = element.childForFieldName("value");
    if (field?.type === "identifier" && value !== null) {
      ctx.db.add("holdsProperty", [
        literal.key,
        field.text,
        valueKeyOf(ctx.file, value),
      ]);
    }
  }
}

/** The key an element of a collection literal is written under, or null for one given by position. */
function elementKeyOf(element: GoNode): GoNode | null {
  if (element.type !== "keyed_element") {
    return null;
  }
  return element.childForFieldName("key")?.namedChildren[0] ?? null;
}

/**
 * A slice, array or map literal is an object with each element under its
 * position, or under the key written for it when the key is a string or a
 * number. An element under a key the program works out is given under
 * some key, and `computedKeyAt` says which expression computes it.
 */
function emitCollectionLiteral(
  ctx: GoFactContext,
  literal: WrittenLiteral,
): void {
  const { db, file } = ctx;
  db.add("objectValue", [literal.key]);
  const typeKey = typeKeyOf(file, literal.type);
  if (typeKey !== null) {
    db.add("instanceOf", [literal.key, typeKey]);
  }
  const entries: WrittenEntry[] = [];
  for (const element of elementsOf(literal.body)) {
    const value =
      element.type === "keyed_element"
        ? element.childForFieldName("value")
        : element;
    if (value === null) {
      continue;
    }
    const position = String(entries.length);
    const valueKey = valueKeyOf(file, value);
    entries.push({ key: valueKey, form: VALUE_ENTRY });
    const written = elementKeyOf(element);
    if (written === null) {
      db.add("holdsProperty", [literal.key, position, valueKey]);
      continue;
    }

    const name = writtenKeyOf(written);
    if (name !== null) {
      db.add("holdsProperty", [literal.key, name, valueKey]);
      continue;
    }
    db.add("holdsUnderKey", [literal.key, valueKey]);
    db.add("computedKeyAt", [literal.key, position, valueKeyOf(file, written)]);
  }
  addEntryRows(rowsOf(ctx), literal.key, entries);
}

/** The value list a `return` writes, if it writes one. */
function returnedValues(statement: GoNode): GoNode | null {
  return (
    statement.namedChildren.find((child) => child.type === "expression_list") ??
    null
  );
}

/** The keys a bare `return` gives back: each named result, by position, `_` as null. */
function namedResultKeys(fn: GoNode, fnKey: string): (string | null)[] {
  const result = fn.childForFieldName("result");
  if (result?.type !== "parameter_list") {
    return [];
  }
  return result.namedChildren.flatMap((declaration) =>
    declaration
      .childrenForFieldName("name")
      .map((name) => (name.text === "_" ? null : nameKey(fnKey, name.text))),
  );
}

/**
 * An object written for several values given back at once, with each
 * under its position, so position 0 of a call reaches what the function
 * returns there.
 */
function emitSequence(
  ctx: GoFactContext,
  key: string,
  values: readonly (string | null)[],
): void {
  ctx.db.add("objectValue", [key]);
  const entries: WrittenEntry[] = [];
  values.forEach((value, position) => {
    if (value !== null) {
      ctx.db.add("holdsProperty", [key, String(position), value]);
      entries.push({ key: value, form: VALUE_ENTRY });
    }
  });
  addEntryRows(rowsOf(ctx), key, entries);
}

/** The keys a `return` gives back, a bare one through the function's named results. */
function returnedKeys(
  file: GoFileNames,
  statement: GoNode,
  fn: GoNode,
  fnKey: string,
): (string | null)[] {
  const list = returnedValues(statement);
  if (list === null) {
    return namedResultKeys(fn, fnKey);
  }
  return list.namedChildren
    .filter((child) => child.type !== "comment")
    .map((value) => valueKeyOf(file, value));
}

/**
 * What a `return` gives back. Several values are a sequence. A bare
 * `return` gives back whatever the named results were last set to.
 */
export function emitReturn(ctx: GoFactContext, statement: GoNode): void {
  const fn = enclosingFunction(statement);
  if (fn === null) {
    return;
  }
  const { db, file } = ctx;
  const fnKey = nodeKey(file.path, fn);
  const keys = returnedKeys(file, statement, fn, fnKey);
  const [only] = keys;
  if (keys.length === 1) {
    if (only !== null && only !== undefined) {
      db.add("returnsValue", [fnKey, only]);
    }
    return;
  }

  if (keys.length > 1) {
    const sequence = nodeKey(file.path, returnedValues(statement) ?? statement);
    emitSequence(ctx, sequence, keys);
    db.add("returnsValue", [fnKey, sequence]);
  }
}
