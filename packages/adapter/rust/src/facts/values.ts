/**
 * The facts about Rust expressions: calls and method calls, index reads,
 * literals, struct literals, tuples and arrays, comparisons, `if` and
 * `match` as values, the `unwrap_or` family as fallbacks, closures and
 * `async` blocks as nested functions, and what each function returns.
 *
 * Every expression is keyed on its node, and a name on the node it is
 * written as. The name facts, field reads, a function's parameters and
 * `func` for a `fn` or a closure are stated with the module facts, which
 * key on the same nodes. `x?`, `unsafe { x }` and a block are values that
 * pass on the value of what they end with, and `Ok(x)`, `Err(e)` and
 * `Some(x)` pass on the value they wrap.
 */

import { addEntryRows, SPREAD_ENTRY, VALUE_ENTRY } from "@suss/resolution";

import {
  attributesOf,
  buildsUnder,
  cfgPredicates,
  couldAllBeTrue,
  EVERY_BUILD,
  isTestAttribute,
  outerAttributeItems,
} from "../attributes.js";
import { identifierName } from "../modules.js";
import { COMMENTS } from "../parser.js";
import { nodeKey, outerOf, peeledValue, valueKeyOf } from "./keys.js";
import { LITERAL_TYPES, stringLiteralValue } from "./literals.js";
import { emitSuccessRead, variantField, writtenVariant } from "./variants.js";

import type { Database } from "@suss/datalog";
import type { AddRow, WrittenEntry } from "@suss/resolution";
import type { CfgPredicate } from "../attributes.js";
import type { MacroDeclaration } from "../macros/forms.js";
import type { RustNode } from "../parser.js";
import type { FileMacroTargets } from "./macroTargets.js";

/** One macro call or attribute, and how it was read. */
export interface MacroRead {
  readonly of: "macro" | "attribute";
  readonly key: string;
  /** Its path as written, such as `format` or `serde_json::json`. */
  readonly path: string;
  readonly form:
    | "argumentList"
    | "list"
    | "jsonBody"
    | "items"
    | "attribute"
    | "opaque";
  /** Why it was left unread, for an opaque one. */
  readonly reason?: string;
}

/** What stating the facts of one file needs. */
export interface ExpressionContext {
  readonly db: Database;
  readonly path: string;
  /** Whether the whole file is test code. A `#[cfg(test)]` module or a `#[test]` function inside it is test code too. */
  readonly inTests: boolean;
  /** The macros the packs say how to read. */
  readonly macros: readonly MacroDeclaration[];
  /** What each macro call goes to, when the name reader has the project to follow its path in. */
  readonly macroTargets?: FileMacroTargets;
  /** Each macro call and attribute, as the walk reads them. */
  readonly read: MacroRead[];
  /** Each expression or item of a macro's tokens parsed again that the walk reads, for the name walk to read too. */
  readonly reparsed: RustNode[];
}

export function rowsOf(ctx: ExpressionContext): AddRow {
  return (relation, row) => {
    ctx.db.add(relation, row);
  };
}

/** The named children of a node that are values, comments and attributes left out. */
export function valuesIn(node: RustNode | null): RustNode[] {
  return (node?.namedChildren ?? []).filter(
    (child) => !COMMENTS.has(child.type) && child.type !== "attribute_item",
  );
}

/** The block an `unsafe { .. }` runs. */
function blockOf(node: RustNode): RustNode | null {
  return node.namedChildren.find((child) => child.type === "block") ?? null;
}

/**
 * The expressions whose value is the one they end with, which a value key
 * doesn't look through: a block, and `unsafe { x }`.
 */
const PASS_THROUGH: Readonly<
  Record<string, (node: RustNode) => readonly RustNode[]>
> = {
  block: (node) => tailsOf(node),
  unsafe_block: (node) => {
    const block = blockOf(node);
    return block === null ? [] : tailsOf(block);
  },
};

/** What the value of a block or an `unsafe` block can be, one for each way it can end, or nothing for any other node. */
function passedValues(node: RustNode): readonly RustNode[] {
  return PASS_THROUGH[node.type]?.(node) ?? [];
}

/** The expression a value is written as, with every wrapper a value passes through taken off, down to a block that can end in several. */
function valueNodeOf(node: RustNode): RustNode {
  const peeled = peeledValue(node);
  const [only, ...more] = passedValues(peeled);
  return only === undefined || more.length > 0 ? peeled : valueNodeOf(only);
}

/** The node types written as a block's statements rather than as its value. */
const STATEMENT_TYPES: ReadonlySet<string> = new Set([
  "let_declaration",
  "empty_statement",
  "use_declaration",
  "extern_crate_declaration",
  "macro_definition",
  "attribute_item",
  "inner_attribute_item",
]);

/**
 * Each expression a block can end with in a normal build. One under
 * `#[cfg(feature = "mcp")]` is missing from a build without the feature,
 * which ends with the expression before it.
 */
export function tailsOf(block: RustNode): RustNode[] {
  const tails: RustNode[] = [];
  const without: CfgPredicate[] = [];
  for (const child of valuesIn(block).reverse()) {
    const cfgs = cfgPredicates(attributesOf(outerAttributeItems(child)));
    const isLast = buildsUnder([...cfgs, ...without], EVERY_BUILD).normal;
    const tail = isLast ? tailIn(child) : null;
    if (tail !== null) {
      tails.unshift(tail);
    }

    if (cfgs.length > 0) {
      without.push({ kind: "not", of: { kind: "all", of: cfgs } });
    }

    if (cfgs.length === 0 || !couldAllBeTrue(without)) {
      return tails;
    }
  }
  return tails;
}

/** The value a block gives when `last` is what it ends with, or null for a statement. */
export function tailIn(last: RustNode): RustNode | null {
  if (STATEMENT_TYPES.has(last.type) || last.type.endsWith("_item")) {
    return null;
  }

  if (last.type !== "expression_statement") {
    return last;
  }
  return last.child(last.childCount - 1)?.type === ";"
    ? null
    : (valuesIn(last)[0] ?? null);
}

/**
 * The standard library macros that never return: each one panics, which
 * ends the path it is on. A call matches on the last segment of its path,
 * the name `macroName` gives.
 */
export const ENDING_MACROS: ReadonlySet<string> = new Set([
  "panic",
  "unreachable",
  "todo",
  "unimplemented",
]);

/** The expressions that leave the path rather than give a value. */
const DIVERGING_TYPES: ReadonlySet<string> = new Set([
  "return_expression",
  "break_expression",
  "continue_expression",
]);

/**
 * The key of the value a branch, an arm or a body gives, or null when it
 * gives none: a block that ends with a statement, or a `return`, `break`,
 * `continue` or `panic!` that leaves instead. A block that can end in
 * several expressions is the value, and states each of them.
 */
export function givenValueOf(
  ctx: ExpressionContext,
  node: RustNode | null,
): string | null {
  const value = node === null ? null : valueNodeOf(node);
  if (value === null || DIVERGING_TYPES.has(value.type)) {
    return null;
  }

  if (value.type === "block" || value.type === "unsafe_block") {
    // Each way it can end may be a `return`, which leaves the block with no value.
    return passedValues(value).some((one) => givenValueOf(ctx, one) !== null)
      ? nodeKey(ctx.path, value)
      : null;
  }
  const macro = value.type === "macro_invocation" ? macroName(value) : null;
  return macro !== null && ENDING_MACROS.has(macro)
    ? null
    : valueKeyOf(ctx.path, value);
}

/** The last segment of a macro call's path, `info` for `tracing::info!`. */
export function macroName(invocation: RustNode): string {
  return (
    invocation.childForFieldName("macro")?.text.split("::").at(-1)?.trim() ?? ""
  );
}

/** The functions an expression can be written in: a `fn`, and a closure or an `async` block, which are functions nested in it. */
const FUNCTION_TYPES: ReadonlySet<string> = new Set([
  "function_item",
  "closure_expression",
  "async_block",
]);

/** The function a node is written in, a closure or an `async` block included. */
export function enclosingFunction(node: RustNode): RustNode | null {
  for (let at = outerOf(node); at !== null; at = outerOf(at)) {
    if (FUNCTION_TYPES.has(at.type)) {
      return at;
    }
  }
  return null;
}

/** A `fn`, a closure and an `async` block are each keyed on their node. */
export function functionKey(ctx: ExpressionContext, fn: RustNode): string {
  return nodeKey(ctx.path, fn);
}

/** Whether a `fn` is a method: written in an `impl` or a `trait` block. */
function isMethod(fn: RustNode): boolean {
  const owner = fn.parent?.parent?.type;
  return (
    fn.type === "function_item" &&
    fn.parent?.type === "declaration_list" &&
    (owner === "impl_item" || owner === "trait_item")
  );
}

function insideMethod(node: RustNode): boolean {
  for (let at = outerOf(node); at !== null; at = outerOf(at)) {
    if (isMethod(at)) {
      return true;
    }
  }
  return false;
}

const testOnlyItems = new WeakMap<RustNode, boolean>();

/** The attribute items on an item, and for a module written in place, the ones inside it. */
function attributeItemsOf(item: RustNode): RustNode[] {
  const inside =
    item.type === "mod_item"
      ? (item
          .childForFieldName("body")
          ?.namedChildren.filter(
            (child) => child.type === "inner_attribute_item",
          ) ?? [])
      : [];
  return [...outerAttributeItems(item), ...inside];
}

/** An item a normal build leaves out, or a `#[test]` function. */
function isTestOnlyItem(item: RustNode): boolean {
  const known = testOnlyItems.get(item);
  if (known !== undefined) {
    return known;
  }
  const attributes = attributesOf(attributeItemsOf(item));
  const testOnly =
    attributes.some(isTestAttribute) ||
    !buildsUnder(cfgPredicates(attributes), EVERY_BUILD).normal;
  testOnlyItems.set(item, testOnly);
  return testOnly;
}

/** Whether a node is test code: in a test file, or inside an item that only a test build has. */
export function inTestCode(ctx: ExpressionContext, node: RustNode): boolean {
  return ctx.inTests || inTestOnlyItem(node);
}

/** Whether a node is inside an item that only a test build has, such as a `#[cfg(test)]` module or a `#[test]` function. */
export function inTestOnlyItem(node: RustNode): boolean {
  for (let at = outerOf(node); at !== null; at = outerOf(at)) {
    if (at.type.endsWith("_item") && isTestOnlyItem(at)) {
      return true;
    }
  }
  return false;
}

/** The arguments of a call, by position and by the name a macro or an attribute writes them under. */
export interface CallArguments {
  readonly positional: readonly RustNode[];
  readonly keyword: readonly (readonly [string, RustNode])[];
}

/**
 * A call of `callee` at `key`: a written value, which side of test code
 * it is on, how many arguments it writes, the arguments by position and
 * by name, and the function it is made in.
 */
export function stateCall(
  ctx: ExpressionContext,
  node: RustNode,
  callee: string,
  args: CallArguments,
  count = args.positional.length + args.keyword.length,
): string {
  const key = stateCallFacts(ctx, node, callee, args, count);
  ctx.db.add("writtenValue", [key]);
  return key;
}

/**
 * `stateCall` without the written value, for a call whose value is one of
 * its fallback branches. A fallback stated as a written value too would be
 * one more answer for a name that reads it, and the name would never settle.
 */
function stateCallFacts(
  ctx: ExpressionContext,
  node: RustNode,
  callee: string,
  args: CallArguments,
  count: number,
): string {
  const { db } = ctx;
  const key = nodeKey(ctx.path, node);
  db.add("call", [key, callee]);
  if (!inTestCode(ctx, node)) {
    db.add("callOutsideTests", [key]);
  }

  if (!insideMethod(node)) {
    db.add("callOutsideMethod", [key]);
  }
  db.add("callArgCount", [key, String(count)]);
  args.positional.forEach((argument, position) => {
    db.add("callArg", [key, String(position), valueKeyOf(ctx.path, argument)]);
  });
  for (const [name, argument] of args.keyword) {
    db.add("callKeywordArg", [key, name, valueKeyOf(ctx.path, argument)]);
  }

  const fn = enclosingFunction(node);
  if (fn !== null) {
    const fnKey = functionKey(ctx, fn);
    db.add("makesCall", [fnKey, key]);
    db.add("bodyCalls", [fnKey, callee]);
  }
  return key;
}

/**
 * The value each method of the `unwrap_or` family falls back to, or null
 * when the source does not write it: `unwrap_or_default` gives the type's
 * default, and `unwrap_or_else(f)` what a function written elsewhere returns.
 */
const FALLBACKS: Record<
  string,
  (ctx: ExpressionContext, args: readonly RustNode[]) => string | null
> = {
  unwrap_or: (ctx, [value]) =>
    value === undefined ? null : valueKeyOf(ctx.path, value),
  unwrap_or_else: (ctx, [fn]) =>
    fn?.type === "closure_expression"
      ? givenValueOf(ctx, fn.childForFieldName("body"))
      : null,
  unwrap_or_default: () => null,
};

/** A method call on a `Result` or an `Option` that gives the value inside it: the call, its key, and the receiver's key. */
interface InsideRead {
  readonly call: RustNode;
  readonly key: string;
  readonly receiver: string;
  readonly args: readonly RustNode[];
}

/**
 * `x.unwrap_or(d)` is a fallback whose branches are the value inside x
 * and d. The first branch is a read of its own, keyed off the call, since
 * the source writes no expression for it. A fallback the source does not
 * write is the call's argument list, a written value nothing more is
 * known about, so the evaluator never settles on the inside alone.
 */
function emitFallback(
  ctx: ExpressionContext,
  read: InsideRead,
  fallback: (
    ctx: ExpressionContext,
    args: readonly RustNode[],
  ) => string | null,
): void {
  const { db } = ctx;
  const inside = `${read.key}#inside`;
  emitSuccessRead(db, inside, read.receiver);
  db.add("fallbackBranch", [read.key, inside]);
  const written = fallback(ctx, read.args);
  if (written !== null) {
    db.add("fallbackBranch", [read.key, written]);
    return;
  }
  const unknown = nodeKey(
    ctx.path,
    read.call.childForFieldName("arguments") ?? read.call,
  );
  db.add("writtenValue", [unknown]);
  db.add("fallbackBranch", [read.key, unknown]);
}

const READS_INSIDE = (ctx: ExpressionContext, read: InsideRead): void => {
  emitSuccessRead(ctx.db, read.key, read.receiver);
};

/** The methods whose call gives the value inside its receiver, or one of a fallback's branches, rather than a value of its own. */
const INSIDE_READS: Readonly<
  Record<string, (ctx: ExpressionContext, read: InsideRead) => void>
> = {
  unwrap: READS_INSIDE,
  expect: READS_INSIDE,
  ...Object.fromEntries(
    Object.entries(FALLBACKS).map(([method, fallback]) => [
      method,
      (ctx: ExpressionContext, read: InsideRead) =>
        emitFallback(ctx, read, fallback),
    ]),
  ),
};

/** States what a method call reading inside its receiver gives, and returns whether the call is one. */
function emitInsideRead(
  ctx: ExpressionContext,
  call: RustNode,
  key: string,
  callee: RustNode,
  args: readonly RustNode[],
): boolean {
  const method = identifierName(callee.childForFieldName("field")?.text ?? "");
  const emit = Object.hasOwn(INSIDE_READS, method)
    ? INSIDE_READS[method]
    : undefined;
  const receiver = callee.childForFieldName("value");
  if (
    callee.type !== "field_expression" ||
    emit === undefined ||
    receiver === null
  ) {
    return false;
  }
  emit(ctx, { call, key, receiver: valueKeyOf(ctx.path, receiver), args });
  return true;
}

/** The prelude's variants that wrap one value, each by the enum a path can write it under. */
const WRAPPING_VARIANTS: Readonly<Record<string, string>> = {
  Ok: "Result",
  Err: "Result",
  Some: "Option",
};

const NONE_VARIANT: Readonly<Record<string, string>> = { None: "Option" };

/**
 * Whether a path is one of `variants`, written bare, `Ok`, or under its
 * enum, `Result::Ok`. A file can declare its own `Ok` or import another
 * enum's variants, and the name then means that instead. The name facts
 * say which declaration a path binds, and until this reads them, every
 * `Ok` is taken as the prelude's.
 */
function isPreludeVariant(
  path: RustNode,
  variants: Readonly<Record<string, string>>,
): boolean {
  if (path.type !== "identifier" && path.type !== "scoped_identifier") {
    return false;
  }
  const segments = path.text.split("::").map((segment) => segment.trim());
  const name = segments.at(-1) ?? "";
  if (!Object.hasOwn(variants, name)) {
    return false;
  }
  return segments.length === 1 || segments.at(-2) === variants[name];
}

/** Whether a path is the prelude's `Ok`, `Err` or `Some`. */
export function isWrappingVariant(path: RustNode): boolean {
  return isPreludeVariant(path, WRAPPING_VARIANTS);
}

/** Whether a path is the prelude's `None`. */
export function isNoneVariant(path: RustNode): boolean {
  return isPreludeVariant(path, NONE_VARIANT);
}

/**
 * `Ok(x)`, `Err(e)` and `Some(x)`: an object of the variant, with the
 * value inside as the variant's field `0`. Returns whether the call is
 * one of these.
 */
function emitWrappingVariant(
  ctx: ExpressionContext,
  call: RustNode,
  callee: RustNode,
  args: readonly RustNode[],
): boolean {
  const [inside, ...rest] = args;
  if (inside === undefined || rest.length > 0 || !isWrappingVariant(callee)) {
    return false;
  }
  const key = nodeKey(ctx.path, call);
  ctx.db.add("objectValue", [key]);
  ctx.db.add("holdsProperty", [
    key,
    variantField(writtenVariant(callee) ?? "", "0"),
    valueKeyOf(ctx.path, inside),
  ]);
  return true;
}

/**
 * `f(x)`, `Client::new()`, `client.get(url)` and `Json(user)`: each a call
 * of what the callee is written as. `x.unwrap()` gives the value inside x,
 * and a call of the `unwrap_or` family one of its branches, rather than a
 * value of its own. `Ok(x)`, `Err(e)` and `Some(x)` aren't calls.
 */
export function emitCall(ctx: ExpressionContext, call: RustNode): void {
  const callee = call.childForFieldName("function");
  if (callee === null) {
    return;
  }
  const args = valuesIn(call.childForFieldName("arguments"));
  if (emitWrappingVariant(ctx, call, peeledValue(callee), args)) {
    return;
  }
  const key = stateCallFacts(
    ctx,
    call,
    valueKeyOf(ctx.path, callee),
    { positional: args, keyword: [] },
    args.length,
  );
  if (!emitInsideRead(ctx, call, key, peeledValue(callee), args)) {
    ctx.db.add("writtenValue", [key]);
  }
}

/** The parents a path is part of without being a value: a longer path, and what a `use` lists. */
const PATH_PARENTS: ReadonlySet<string> = new Set([
  "scoped_identifier",
  "use_declaration",
  "use_list",
  "use_as_clause",
  "scoped_use_list",
]);

/** The fields of a node that are never a value: a pattern, and the name a declaration gives, `enum Slot { None }` say. */
const NOT_VALUE_FIELDS: readonly string[] = ["pattern", "name"];

/** Whether a path is written as a value, rather than matched in a pattern, declared, named in a `use`, or part of a longer path. */
function isWrittenAsValue(path: RustNode): boolean {
  const { parent } = path;
  if (
    parent === null ||
    parent.type.endsWith("_pattern") ||
    PATH_PARENTS.has(parent.type)
  ) {
    return false;
  }
  return NOT_VALUE_FIELDS.every(
    (field) => parent.childForFieldName(field)?.id !== path.id,
  );
}

/**
 * `None` and `Option::None` are a written value that a later write is
 * expected to replace, the way Python's `None` and Go's `nil` are. A
 * `None` matched in a pattern isn't a value.
 */
function emitNone(ctx: ExpressionContext, path: RustNode): void {
  if (!isNoneVariant(path) || !isWrittenAsValue(path)) {
    return;
  }
  const key = nodeKey(ctx.path, path);
  ctx.db.add("writtenValue", [key]);
  ctx.db.add("placeholderValue", [key]);
}

/** The parents of a block that read its value themselves, or run it without one. */
const BLOCK_OWNERS: ReadonlySet<string> = new Set([
  "function_item",
  "closure_expression",
  "async_block",
  "unsafe_block",
  "const_block",
  "if_expression",
  "else_clause",
  "match_arm",
  "loop_expression",
  "while_expression",
  "for_expression",
]);

/**
 * `unsafe { x }` and a block written as a value, `let w = { x };`, give
 * the value of x, as a fallback with one branch and no value of its own,
 * the way Python states `(x)`. A block a function, a branch or a loop
 * runs is read where it is run, unless a `cfg` lets it end in several
 * ways, and then each value it can end with is a branch.
 */
function emitPassThrough(ctx: ExpressionContext, node: RustNode): void {
  const values = passedValues(node);
  const [only, ...more] = values;
  const key = nodeKey(ctx.path, node);
  if (more.length > 0) {
    for (const value of values) {
      const given = givenValueOf(ctx, value);
      if (given !== null) {
        ctx.db.add("fallbackBranch", [key, given]);
      }
    }
    return;
  }

  const owned =
    node.type === "block" && BLOCK_OWNERS.has(node.parent?.type ?? "");
  if (only !== undefined && !owned) {
    ctx.db.add("fallbackBranch", [key, valueKeyOf(ctx.path, only)]);
  }
}

/** `x?` gives the value inside x when x is an `Ok` or a `Some`, and leaves the function otherwise. */
function emitTry(ctx: ExpressionContext, node: RustNode): void {
  const [value] = valuesIn(node);
  if (value !== undefined) {
    emitSuccessRead(
      ctx.db,
      nodeKey(ctx.path, node),
      valueKeyOf(ctx.path, value),
    );
  }
}

/** A key written out as a string or a decimal number, which an entry is read under by that text. */
function writtenKeyOf(key: RustNode): string | null {
  const text = stringLiteralValue(key);
  if (text !== null) {
    return text;
  }
  return key.type === "integer_literal" && /^\d+$/.test(key.text)
    ? key.text
    : null;
}

/**
 * `m["k"]` and `xs[0]` read the entry under that key. An entry under a
 * key the program works out can be any entry written into the container.
 * A range, `xs[1..3]`, reads a slice rather than an entry.
 */
export function emitIndex(ctx: ExpressionContext, index: RustNode): void {
  const { db } = ctx;
  const key = nodeKey(ctx.path, index);
  db.add("writtenValue", [key]);
  const [container, at] = valuesIn(index);
  if (
    container === undefined ||
    at === undefined ||
    at.type === "range_expression"
  ) {
    return;
  }
  const containerKey = valueKeyOf(ctx.path, container);
  const written = writtenKeyOf(at);
  if (written !== null) {
    db.add("readsEntry", [key, containerKey, written]);
    return;
  }
  db.add("readsKeyed", [key, containerKey, valueKeyOf(ctx.path, at)]);
  db.add("choosesWrittenEntry", [key, containerKey]);
}

/** A literal, `()`, a cast, a range, and `-x` and `!x` are written values that no other fact describes. */
export function emitWrittenValue(ctx: ExpressionContext, node: RustNode): void {
  ctx.db.add("writtenValue", [nodeKey(ctx.path, node)]);
}

/** `*x` is keyed as x, so it states nothing of its own. */
function emitUnary(ctx: ExpressionContext, unary: RustNode): void {
  if (unary.child(0)?.text !== "*") {
    emitWrittenValue(ctx, unary);
  }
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

/** A binary expression is a written value, and a comparison states what it compares. */
export function emitBinary(ctx: ExpressionContext, binary: RustNode): void {
  const { db } = ctx;
  const key = nodeKey(ctx.path, binary);
  db.add("writtenValue", [key]);
  const left = binary.childForFieldName("left");
  const right = binary.childForFieldName("right");
  const operator = binary.childForFieldName("operator")?.text ?? "";
  if (left === null || right === null || !COMPARISONS.has(operator)) {
    return;
  }
  const leftKey = valueKeyOf(ctx.path, left);
  const rightKey = valueKeyOf(ctx.path, right);
  db.add("compares", [key, leftKey, rightKey]);
  db.add("comparesWith", [key, leftKey, operator, rightKey]);
}

/** A list or an object written with each of `values` under its position. */
export function emitSequence(
  ctx: ExpressionContext,
  key: string,
  values: readonly RustNode[],
): void {
  const { db } = ctx;
  db.add("objectValue", [key]);
  const entries: WrittenEntry[] = values.map((value, position) => {
    const valueKey = valueKeyOf(ctx.path, value);
    db.add("holdsProperty", [key, String(position), valueKey]);
    return { key: valueKey, form: VALUE_ENTRY };
  });
  addEntryRows(rowsOf(ctx), key, entries);
}

/** `(a, b)` has each part under its position. */
function emitTuple(ctx: ExpressionContext, tuple: RustNode): void {
  emitSequence(ctx, nodeKey(ctx.path, tuple), valuesIn(tuple));
}

/** `[a, b]` has each element under its position, and every element of `[x; n]` is x. */
export function emitArray(
  ctx: ExpressionContext,
  array: RustNode,
  key = nodeKey(ctx.path, array),
): void {
  const length = array.childForFieldName("length");
  const values = valuesIn(array).filter((value) => value.id !== length?.id);
  const [element] = values;
  if (length === null || element === undefined) {
    emitSequence(ctx, key, values);
    return;
  }
  ctx.db.add("objectValue", [key]);
  ctx.db.add("eachElement", [key, valueKeyOf(ctx.path, element)]);
}

/**
 * `Order { id, quantity: 1, ..base }` is a call of its type with each
 * field as a member, the way a construction is in every adapter. The
 * fields `..base` doesn't write come from base, which is stated as a
 * spread after the written fields.
 */
export function emitStruct(ctx: ExpressionContext, literal: RustNode): void {
  const name = literal.childForFieldName("name");
  const fields = valuesIn(literal.childForFieldName("body"));
  if (name === null) {
    return;
  }
  const written = fields.filter(
    (field) => field.type !== "base_field_initializer",
  );
  const key = stateCall(
    ctx,
    literal,
    valueKeyOf(ctx.path, name),
    { positional: [], keyword: [] },
    written.length,
  );
  const entries = fields.flatMap(
    (field) => FIELD_INITIALIZERS[field.type]?.(ctx, key, field) ?? [],
  );
  addEntryRows(rowsOf(ctx), key, entries);
}

/** What one field of a struct literal states, and the entry it is in the order the fields are written. */
const FIELD_INITIALIZERS: Record<
  string,
  (ctx: ExpressionContext, key: string, field: RustNode) => WrittenEntry[]
> = {
  field_initializer: (ctx, key, field) => {
    const name = field.childForFieldName("field");
    const value = field.childForFieldName("value");
    return name === null || value === null
      ? []
      : [heldField(ctx, key, name.text, value)];
  },
  shorthand_field_initializer: (ctx, key, field) => {
    const [name] = valuesIn(field);
    return name === undefined ? [] : [heldField(ctx, key, name.text, name)];
  },
  base_field_initializer: (ctx, _key, field) => {
    const [base] = valuesIn(field);
    return base === undefined
      ? []
      : [{ key: valueKeyOf(ctx.path, base), form: SPREAD_ENTRY }];
  },
};

function heldField(
  ctx: ExpressionContext,
  key: string,
  name: string,
  value: RustNode,
): WrittenEntry {
  const valueKey = valueKeyOf(ctx.path, value);
  ctx.db.add("holdsProperty", [key, identifierName(name), valueKey]);
  return { key: valueKey, form: VALUE_ENTRY };
}

/**
 * `if c { a } else { b }` is a conditional whose branches are a and b.
 * An `if` without an `else` gives no value on one path, so it states no
 * branch. A branch that returns or panics gives no value either.
 */
export function emitIf(ctx: ExpressionContext, node: RustNode): void {
  const key = nodeKey(ctx.path, node);
  ctx.db.add("writtenValue", [key]);
  const alternative = node.childForFieldName("alternative");
  if (alternative === null) {
    return;
  }
  const branches = [
    node.childForFieldName("consequence"),
    valuesIn(alternative)[0] ?? null,
  ];
  for (const branch of branches) {
    const value = givenValueOf(ctx, branch);
    if (value !== null) {
      ctx.db.add("conditionalBranch", [key, value]);
    }
  }
}

/** `match x { A => a, _ => b }` is a conditional whose branches are its arms' values. */
export function emitMatch(ctx: ExpressionContext, node: RustNode): void {
  const key = nodeKey(ctx.path, node);
  ctx.db.add("writtenValue", [key]);
  const arms = valuesIn(node.childForFieldName("body")).filter(
    (arm) => arm.type === "match_arm",
  );
  for (const arm of arms) {
    const value = givenValueOf(ctx, arm.childForFieldName("value"));
    if (value !== null) {
      ctx.db.add("conditionalBranch", [key, value]);
    }
  }
}

/**
 * A closure or an `async` block is a function written inside another, run
 * as part of it the way the summary of the outer function reads it. It
 * returns the value its body ends with. The module facts state `func`
 * and the parameters for a closure, and an `async` block has neither.
 */
export function emitNestedFunction(
  ctx: ExpressionContext,
  node: RustNode,
): void {
  const { db } = ctx;
  const key = nodeKey(ctx.path, node);
  if (node.type === "async_block") {
    db.add("func", [key]);
  }
  db.add("inlineFn", [key]);
  const outer = enclosingFunction(node);
  if (outer !== null) {
    db.add("containsFn", [functionKey(ctx, outer), key]);
  }

  const body =
    node.type === "closure_expression"
      ? node.childForFieldName("body")
      : blockOf(node);
  const value = givenValueOf(ctx, body);
  if (value !== null) {
    db.add("returnsValue", [key, value]);
  }
}

/** `return x` gives x back from the function, closure or `async` block it is written in. */
export function emitReturn(ctx: ExpressionContext, node: RustNode): void {
  const fn = enclosingFunction(node);
  const value = givenValueOf(ctx, valuesIn(node)[0] ?? null);
  if (fn !== null && value !== null) {
    ctx.db.add("returnsValue", [functionKey(ctx, fn), value]);
  }
}

/** A `fn` gives back the value its body ends with. One that declares no return type gives back `()`, whatever its body ends with. */
export function emitFunctionTail(ctx: ExpressionContext, fn: RustNode): void {
  if (fn.childForFieldName("return_type") === null) {
    return;
  }
  const value = givenValueOf(ctx, fn.childForFieldName("body"));
  if (value !== null) {
    ctx.db.add("returnsValue", [functionKey(ctx, fn), value]);
  }
}

type Visitor = (ctx: ExpressionContext, node: RustNode) => void;

/** One visitor for each node type, the literal types included. */
function visitEach(
  types: Iterable<string>,
  visit: Visitor,
): Record<string, Visitor> {
  return Object.fromEntries([...types].map((type) => [type, visit]));
}

/** What the walk states at each expression's node. */
export const VALUE_VISITORS: Readonly<Record<string, Visitor>> = {
  ...visitEach(LITERAL_TYPES, emitWrittenValue),
  call_expression: emitCall,
  identifier: emitNone,
  scoped_identifier: emitNone,
  try_expression: emitTry,
  block: emitPassThrough,
  unsafe_block: emitPassThrough,
  index_expression: emitIndex,
  binary_expression: emitBinary,
  unary_expression: emitUnary,
  type_cast_expression: emitWrittenValue,
  range_expression: emitWrittenValue,
  unit_expression: emitWrittenValue,
  tuple_expression: emitTuple,
  array_expression: (ctx, node) => emitArray(ctx, node),
  struct_expression: emitStruct,
  if_expression: emitIf,
  match_expression: emitMatch,
  closure_expression: emitNestedFunction,
  async_block: emitNestedFunction,
  return_expression: emitReturn,
  function_item: emitFunctionTail,
};
