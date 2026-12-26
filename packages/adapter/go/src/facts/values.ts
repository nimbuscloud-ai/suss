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
  collectionKindOf,
  ELEMENT_MEMBER,
  enclosingFunction,
  genericFunctionOf,
  importedPackageOf,
  isFunctionType,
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

/**
 * `makesCall` and `bodyCalls` for the function a call is written in, or
 * `callAtLoad` for one that sets a package variable, `var db = open()`.
 */
function placeInBody(
  ctx: GoFactContext,
  node: GoNode,
  key: string,
  callee: string,
): void {
  const fn = enclosingFunction(node);
  if (fn === null) {
    ctx.db.add("callAtLoad", [ctx.file.path, key]);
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

/** `len(handlers)` and `cap(handlers)`, which never run or keep what is in `handlers`. */
function readsSize(file: GoFileNames, call: GoNode): boolean {
  return ["len", "cap"].some(
    (name) => builtinArgument(file, call, name) !== null,
  );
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
  const passed =
    made !== null || readsSize(file, call) ? [] : argumentsOf(call);
  const key = emitCallFacts(ctx, call, calleeKey, passed);
  placeInBody(ctx, call, key, calleeKey);
  emitAppended(ctx, call);
  const pieces = sprintfPieces(file, call);
  if (pieces !== null) {
    addTemplateRows(rowsOf(ctx), key, pieces);
  }
}

/** What a call is assigned to, when `x = f()` puts its one value there. */
function assignedTo(call: GoNode): GoNode | null {
  const values = call.parent;
  const statement = values?.parent;
  return values?.type === "expression_list" &&
    statement?.type === "assignment_statement" &&
    values.namedChildren.length === 1
    ? (statement.childForFieldName("left")?.namedChildren[0] ?? null)
    : null;
}

/**
 * `jobs = append(jobs, job)` gives the list it started from more entries.
 * After `append(jobs, more...)` those are the entries of `more`.
 */
function emitAppended(ctx: GoFactContext, call: GoNode): void {
  const { db, file } = ctx;
  const list = builtinArgument(file, call, "append");
  if (list === null || assignedTo(call)?.text !== list.text) {
    return;
  }

  const listKey = valueKeyOf(file, list);
  for (const added of argumentsOf(call).slice(1)) {
    db.add("holdsUnderKey", [listKey, appendedKey(ctx, added)]);
  }
}

function appendedKey(ctx: GoFactContext, added: GoNode): string {
  const spread =
    added.type === "variadic_argument" ? added.namedChildren[0] : undefined;
  if (spread === undefined) {
    return valueKeyOf(ctx.file, added);
  }
  const key = nodeKey(ctx.file.path, added);
  emitChosenEntry(ctx, key, valueKeyOf(ctx.file, spread), ELEMENT_MEMBER);
  return key;
}

/** A read at `key` that can be any entry `container` is written with, and has the type under `member`. */
function emitChosenEntry(
  { db }: GoFactContext,
  key: string,
  container: string,
  member: string,
): void {
  db.add("writtenValue", [key]);
  db.add("readsProperty", [key, container, member]);
  db.add("choosesWrittenEntry", [key, container]);
}

/** How the grammar writes a call. A generic one with its type written out, `Map[int](xs)`, parses as a conversion. */
const CALLS: ReadonlySet<string> = new Set([
  "call_expression",
  "type_conversion_expression",
]);

/** The call a `go` statement makes starts itself as a task. Its arguments are read in place. */
export function emitGoroutine(ctx: GoFactContext, statement: GoNode): void {
  const call = statement.namedChildren.find((child) => CALLS.has(child.type));
  if (call !== undefined) {
    const key = nodeKey(ctx.file.path, call);
    ctx.db.add("startsTask", [key, key]);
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
 * `-x` and `!ok` are written values. `<-ch` is too, and reads one of the
 * values sent on the channel. `&x` and `*p` are the value they wrap, so
 * they state nothing.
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
    emitChosenEntry(ctx, key, valueKeyOf(ctx.file, operand), RECEIVED_MEMBER);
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

/** `m[k]` and `xs[i]`, but not `Map[int]`, a function with its type written out. */
export function emitIndex(ctx: GoFactContext, index: GoNode): void {
  const { file } = ctx;
  if (genericFunctionOf(file, index) !== null) {
    return;
  }
  const container = index.childForFieldName("operand");
  const at = index.childForFieldName("index");
  if (container !== null && at !== null) {
    emitEntryRead(ctx, nodeKey(file.path, index), valueKeyOf(file, container), {
      node: at,
      key: valueKeyOf(file, at),
    });
  }
}

/** `x.(*NotFound)` is one of that type. A function type has no members, so `x.(func())` is whatever `x` is. */
export function emitAssertion(ctx: GoFactContext, assertion: GoNode): void {
  const { db, file } = ctx;
  const type = assertion.childForFieldName("type");
  const operand = assertion.childForFieldName("operand");
  if (type === null || operand === null) {
    return;
  }

  const key = nodeKey(file.path, assertion);
  if (isFunctionType(file, type)) {
    db.add("binds", [key, valueKeyOf(file, operand)]);
  }
  const typeKey = typeKeyOf(file, type);
  if (typeKey !== null) {
    db.add("instanceOf", [key, typeKey]);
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

/**
 * A slice, array or map literal is an object, and any other is a call of
 * its type. `Handlers{"a": h}` is the second kind even when `Handlers` is
 * a map type, since the type may be declared in a file or a library this
 * one can't see.
 */
function emitWrittenLiteral(ctx: GoFactContext, literal: WrittenLiteral): void {
  const { db, file } = ctx;
  const typeKey = typeKeyOf(file, literal.type);
  if (!COLLECTION_LITERALS.has(baseOfType(literal.type).type)) {
    const callee = typeKey ?? nodeKey(file.path, literal.type);
    const count = elementsOf(literal.body).length;
    emitCallFacts(ctx, literal.node, callee, [], count);
    placeInBody(ctx, literal.node, literal.key, callee);
    emitElements(ctx, literal, fieldOrWrittenKeyOf);
    return;
  }

  db.add("objectValue", [literal.key]);
  if (typeKey !== null) {
    db.add("instanceOf", [literal.key, typeKey]);
  }
  emitElements(ctx, literal, writtenKeyOf);
}

/** `{Name: "x"}` writes a field, and a name can only be a constant used as a key when the type is a map. */
function fieldOrWrittenKeyOf(key: GoNode): string | null {
  return key.type === "identifier" ? key.text : writtenKeyOf(key);
}

/** The key an element of a literal is written under, or null for one given by position. */
function elementKeyOf(element: GoNode): GoNode | null {
  if (element.type !== "keyed_element") {
    return null;
  }
  return element.childForFieldName("key")?.namedChildren[0] ?? null;
}

/**
 * Each element of a literal is under its position, or under the name its
 * key is written with. An element under a key the program works out is
 * given under some key, and `computedKeyAt` says which expression
 * computes it.
 */
function emitElements(
  ctx: GoFactContext,
  literal: WrittenLiteral,
  nameOf: (key: GoNode) => string | null,
): void {
  const { db, file } = ctx;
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
    const name = written === null ? null : nameOf(written);
    if (written !== null && name === null) {
      const computed = valueKeyOf(file, written);
      db.add("holdsUnderKey", [literal.key, valueKey]);
      db.add("computedKeyAt", [literal.key, position, computed]);
      continue;
    }
    db.add("holdsProperty", [literal.key, name ?? position, valueKey]);
  }
  addEntryRows(rowsOf(ctx), literal.key, entries);
}

/**
 * What a range clause may run. The name it gives each element reads an
 * entry, the way an index at a key the program works out does. Go calls
 * the value ranged over when it is a function, `for range walk`, which
 * only the rules can tell.
 */
export function emitRange(ctx: GoFactContext, clause: GoNode): void {
  const { db, file } = ctx;
  const over = clause.childForFieldName("right");
  if (over === null) {
    return;
  }
  const overKey = valueKeyOf(file, over);
  const kind = collectionKindOf(file, over);
  const names = clause.childForFieldName("left")?.namedChildren ?? [];
  const element = names[kind === "channel" ? 0 : 1];
  if (element?.type === "identifier") {
    db.add("choosesWrittenEntry", [nodeKey(file.path, element), overKey]);
  }

  const fn = enclosingFunction(clause);
  if (kind === null && over.type !== "int_literal" && fn !== null) {
    const key = nodeKey(file.path, clause);
    db.add("loopsOver", [key, overKey]);
    db.add("makesCall", [nodeKey(file.path, fn), key]);
  }
}

/** `jobs <- job` gives the channel one of the values a receive of it reads. */
export function emitSend(ctx: GoFactContext, send: GoNode): void {
  const channel = send.childForFieldName("channel");
  const value = send.childForFieldName("value");
  if (channel !== null && value !== null) {
    ctx.db.add("holdsUnderKey", [
      valueKeyOf(ctx.file, channel),
      valueKeyOf(ctx.file, value),
    ]);
  }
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
