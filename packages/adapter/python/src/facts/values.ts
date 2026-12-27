/**
 * Emits the value facts that the rules in @suss/resolution join, read from
 * Python source. The relations are the ones that package defines, so a
 * Python value is followed by the same rules as a TypeScript one.
 *
 * A name is keyed by the scope that binds it. A function's own names take
 * the function's key, so two handlers that both write `query` stay apart.
 * A module's names take the file's key, and another file's import matches
 * on that key. Every write to a name in one scope is collected in source
 * order, and `valueLeftByWrites` decides what the name comes down to, so a
 * reassigned name gets one value or none, never two.
 */

import { isTestFileIn } from "@suss/behavioral-ir/files";
import {
  type AddRow,
  addEntryRows,
  addNamedRestRows,
  addPackWords,
  addRestParameterRows,
  addSpreadRestRows,
  addTemplateRows,
  keyOfWrite,
  NAMED_STORE_NAME,
  RECEIVER_STORE_NAME,
  REST_ENTRIES,
  restEntryKey,
  SELF_AS_CLASS_NAME,
  SELF_AS_INSTANCE_NAME,
  type SelfForm,
  SPREAD_ENTRY,
  type StoredNames,
  startsAtName,
  type TemplatePiece,
  UNPLACED_STORE_NAME,
  VALUE_ENTRY,
  valueLeftByWrites,
  type WrittenEntry,
  writesBehindRead,
  writesRunInOrder,
} from "@suss/resolution";
import { BY_NAME_ONLY } from "@suss/values";

import { annotationTarget, typeNameOf } from "../annotations.js";
import {
  allChildren,
  children,
  classBases,
  enclosingFunction,
  FUNCTION_TYPES,
  field,
  fields,
  isBesideItsBody,
  isFunction,
  LATER_BODY_TYPES,
  parameterIdentifier,
  parameterNameAndType,
  restParameterName,
  runsInline,
  scopeOfName,
  splatPatternOf,
  stringContentValue,
  stringLiteralValue,
  stripDecorators,
} from "../ast.js";
import { namesBoundBy } from "../body/patterns.js";
import { receiverFormOf, writtenReceiver } from "../receivers.js";
import { bindModule } from "../scope.js";
import {
  ATTRIBUTE_GETTER,
  CONVERTING_BUILTINS,
  INIT_METHOD,
  MAPPING_BUILTIN,
  POSITION_COUNTER,
  SUBSCRIPT_METHOD,
} from "./languageWords.js";
import {
  type NamedRestUse,
  namedEntryRead,
  namedRestName,
  namedRestUse,
} from "./namedRest.js";
import {
  importedNamesIn,
  type RawWrite,
  type RewrittenNames,
  rewrittenNamesIn,
  stateRewrittenReads,
  type WrittenName,
} from "./rewrittenNames.js";

import type { Database } from "@suss/datalog";
import type { Splats } from "@suss/extractor";
import type { ChainReads, NameReads, NameWrite } from "@suss/resolution";
import type { Parameter, WritesBehind } from "@suss/values";
import type { PyNode } from "../parser.js";

/**
 * A node's identity across the whole run. The end is part of it because a
 * call and its callee start at the same offset.
 */
export function nodeId(
  filePath: string,
  node: Pick<PyNode, "startIndex" | "endIndex">,
): string {
  return `${filePath}:${node.startIndex}-${node.endIndex}`;
}

/**
 * The node a value key was made from, for a caller that has the key the
 * rules settled on and wants the expression back to read something the
 * facts do not record. Null when the key belongs to another file, and
 * then the caller has nothing to read and abstains.
 */
export function nodeAt(
  filePath: string,
  root: PyNode,
  key: string,
): PyNode | null {
  const prefix = `${filePath}:`;
  if (!key.startsWith(prefix)) {
    return null;
  }
  const [start, end] = key
    .slice(prefix.length)
    .split("-")
    .map((part) => Number.parseInt(part, 10));
  // Every key the rules hand back was written by `nodeId`.
  /* istanbul ignore start */
  if (start === undefined || end === undefined || Number.isNaN(start * end)) {
    return null;
  }
  /* istanbul ignore stop */

  let found: PyNode | null = root.descendantForIndex(
    start,
    Math.max(start, end - 1),
  );
  while (
    found !== null &&
    (found.startIndex !== start || found.endIndex !== end)
  ) {
    found = found.parent;
  }
  return found;
}

/** The key of a module-level name in a file. Bindings and imports match on it. */
function nameId(filePath: string, name: string): string {
  return `${filePath}#${name}`;
}

/**
 * The key a read of this expression joins on, for a caller that has an
 * expression in hand and wants to ask the rules about it. `enclosing` is
 * the function the expression is written in, or null at module level.
 */
export function readKey(
  filePath: string,
  node: PyNode,
  enclosing: PyNode | null,
): string {
  if (node.type !== "identifier") {
    return nodeId(filePath, node);
  }
  return (
    innerKey(filePath, node) ??
    rewrittenReadKey(filePath, node) ??
    nameKeyIn(filePath, scopeOfName(node, enclosing), node.text)
  );
}

/** The key every mention of one name shares, for a caller that asks whether two mentions are of the same name. */
export function sharedNameKey(filePath: string, name: PyNode): string {
  return (
    innerKey(filePath, name) ??
    ownedKey(filePath, functionBinding(name), name.text)
  );
}

/**
 * The key of a name that a loop or a class body around it has for itself,
 * or null for a name of a function or the module. Python gives a
 * function one variable per name, so two loops over `namespace` in one
 * function would otherwise each read as either loop's items.
 */
function innerKey(filePath: string, name: PyNode): string | null {
  const around = innerBinding(name);
  if (around === null) {
    return null;
  }
  // Until a class body has written a name, Python looks for it in the module,
  // even when a function around the class has one.
  return isClass(around) && isBeforeFirstWrite(around, name)
    ? nameId(filePath, name.text)
    : ownedKey(filePath, around, name.text);
}

/**
 * The nearest `for` loop in the same function whose body the name is
 * read in and whose target is the name, when that body writes the name
 * nowhere else. A write in the body would leave the reads after it
 * holding something other than the element. In a class body it's also the
 * class, when the body writes the name, or a comprehension with the name
 * as its variable.
 */
function innerBinding(name: PyNode): PyNode | null {
  let child = name;
  const comprehensions: PyNode[] = [];
  for (let parent = name.parent; parent !== null; parent = parent.parent) {
    if (FUNCTION_TYPES.has(parent.type) && !isBesideItsBody(name, parent)) {
      return null;
    }
    if (isClass(parent) && field(parent, "body")?.id === child.id) {
      const inside = comprehensions.filter(
        (one) => !isInFirstSource(name, one),
      );
      return inside.length === 0 && classWritesOf(parent).has(name.text)
        ? parent
        : (inside.find((one) => hasVariable(one, name.text)) ?? null);
    }
    if (
      loopVariable(parent) === name.text &&
      field(parent, "body")?.id === child.id &&
      !bodyWrites(parent).has(name.text)
    ) {
      return parent;
    }
    if (COMPREHENSION_TYPES.has(parent.type)) {
      comprehensions.push(parent);
    }
    child = parent;
  }
  return null;
}

const isClass = ({ type }: PyNode): boolean => type === "class_definition";

const hasVariable = (comprehension: PyNode, name: string): boolean =>
  children(comprehension)
    .filter(({ type }) => type === "for_in_clause")
    .flatMap((clause) => targetNames(field(clause, "left") ?? clause))
    .some(({ text }) => text === name);

/** Whether a name is in the first `in` of a comprehension, which Python works out before the comprehension starts. */
function isInFirstSource(name: PyNode, comprehension: PyNode): boolean {
  const first = children(comprehension).find(
    ({ type }) => type === "for_in_clause",
  );
  const source = first === undefined ? null : field(first, "right");
  return source !== null && isWithin(name, source);
}

const isWithin = (inner: PyNode, outer: PyNode): boolean =>
  inner.startIndex >= outer.startIndex && inner.endIndex <= outer.endIndex;

const classWritesByTree: RememberedByTree<
  ReadonlyMap<string, readonly RawWrite[]>
> = new WeakMap();

/** The writes a class body makes to names of its own. A comprehension in it has variables of its own. */
function classWritesOf(cls: PyNode): ReadonlyMap<string, readonly RawWrite[]> {
  return rememberedFor(classWritesByTree, cls, () => {
    const { writes, locals } = readScope(field(cls, "body"), []);
    const own = new Map<string, readonly RawWrite[]>();
    for (const [name, all] of writes) {
      const some = all.filter((write) => !isOfComprehension(write));
      if (some.length > 0 && locals.has(name)) {
        own.set(name, some);
      }
    }
    return own;
  });
}

const LOOP_STATEMENTS = new Set(["for_statement", "while_statement"]);

/** Whether a class body gets to this read before the first write of the name. In a loop the order in the source doesn't say. */
function isBeforeFirstWrite(cls: PyNode, name: PyNode): boolean {
  const [first] = classWritesOf(cls).get(name.text) ?? [];
  if (first === undefined || first.target.id === name.id) {
    return false;
  }
  const { at, target } = first;
  for (let up = at.parent; up !== null && up.id !== cls.id; up = up.parent) {
    if (LOOP_STATEMENTS.has(up.type)) {
      return false;
    }
  }
  const source = at.type === "for_statement" ? field(at, "right") : at;
  return (
    name.startIndex < target.startIndex ||
    (source !== null && isWithin(name, source))
  );
}

/** The name a `for` statement's target is, or null when it takes the element apart or the node is no `for` statement. */
function loopVariable(loop: PyNode): string | null {
  if (loop.type !== "for_statement") {
    return null;
  }
  const target = field(loop, "left");
  return target?.type === "identifier" ? target.text : null;
}

const bodyWritesByTree = new WeakMap<
  object,
  Map<number, ReadonlySet<string>>
>();

/** The names a loop's body writes, nested loops' targets among them. */
function bodyWrites(loop: PyNode): ReadonlySet<string> {
  let byLoop = bodyWritesByTree.get(loop.tree);
  if (byLoop === undefined) {
    byLoop = new Map();
    bodyWritesByTree.set(loop.tree, byLoop);
  }
  const known = byLoop.get(loop.id);
  if (known !== undefined) {
    return known;
  }
  const body = field(loop, "body");
  const names = new Set(body === null ? [] : readScope(body, []).writes.keys());
  byLoop.set(loop.id, names);
  return names;
}

/**
 * The key a name joins on, for a caller holding the name as text and the
 * function it is written in.
 */
export function nameKeyIn(
  filePath: string,
  enclosing: PyNode | null,
  name: string,
): string {
  return nameKey(filePath, scopeChainOf(filePath, enclosing), name);
}

/** Written out in the source rather than a name for something written elsewhere. */
const WRITTEN_VALUE_TYPES = new Set([
  "string",
  "integer",
  "float",
  "true",
  "false",
  "none",
  "concatenated_string",
  // Composed from other expressions, so a chain ends here and the
  // evaluator reads the expression back in the scope it is written in.
  // `a or b` and `(a)` are stated as their branches instead.
  "binary_operator",
  "boolean_operator",
  "comparison_operator",
  "not_operator",
  "unary_operator",
  "conditional_expression",
  "subscript",
  "parenthesized_expression",
  "await",
  "list_comprehension",
  "dictionary_comprehension",
  "set_comprehension",
  "generator_expression",
  // What `except E as err` writes to `err`: the exception that clause caught.
  "except_clause",
  "except_group_clause",
]);

/**
 * A sequence keeps its elements under their positions, the way TypeScript's
 * arrays do, so one property rule covers `items[0]`. `return a, b` writes a
 * tuple without parentheses, which the grammar calls an expression list.
 */
const SEQUENCE_TYPES = new Set(["list", "tuple", "set", "expression_list"]);

/** A comprehension, and where the grammar puts the element it builds each item from. */
const COMPREHENSION_TYPES = new Set([
  "list_comprehension",
  "set_comprehension",
  "generator_expression",
  "dictionary_comprehension",
]);

/** A bare `*` or `/` divides the list into positional-only, ordinary and keyword-only groups; a call never supplies an argument for either. */
const PARAMETER_DIVIDERS = new Set([
  "keyword_separator",
  "positional_separator",
]);

/** What a function calls its parameters, in order. `*args` and `**kwargs` are left out. */
export function parameterList(fn: PyNode): string[] {
  return parameterShapes(fn).map((parameter) => parameter.name);
}

/**
 * Each parameter with the expression it defaults to and the position
 * of the argument that fills it, in order. `*args`, `**kwargs` and a
 * bare `*` or `/` are left out; `skip` drops a method's leading
 * receiver from both the list and the count, since a call never
 * writes it.
 */
export function parameterShapes(fn: PyNode, skip = 0): Parameter<PyNode>[] {
  return parametersWithRest(fn, skip).filter((one) => one.rest === undefined);
}

/** The same with `*args` and `**kwargs` among them. */
export function parametersWithRest(fn: PyNode, skip = 0): Parameter<PyNode>[] {
  const declared: Parameter<PyNode>[] = [];
  let position = 0;
  // After `*args` or a bare `*`, a call can only fill a parameter by name.
  let onlyByName = false;
  for (const param of children(field(fn, "parameters"))) {
    if (PARAMETER_DIVIDERS.has(param.type)) {
      onlyByName ||= param.type === "keyword_separator";
      continue;
    }
    const splat = splatPatternOf(param);
    const at = parameterIdentifier(splat ?? param);
    const filledBy = onlyByName ? BY_NAME_ONLY : position - skip;
    if (splat !== null) {
      const isList = splat.type === "list_splat_pattern";
      onlyByName ||= isList;
      if (at !== null) {
        declared.push({
          name: at.text,
          default: null,
          position: filledBy,
          rest: isList ? "byPosition" : "byName",
          at,
        });
      }
      continue;
    }
    if (at !== null && (onlyByName || position >= skip)) {
      declared.push({
        name: at.text,
        default: field(param, "value"),
        position: filledBy,
        at,
      });
    }
    position += 1;
  }
  return declared;
}

/** Every name a parameter list binds in the body, `*args` and `**kwargs` included. */
function boundParameters(fn: PyNode): PyNode[] {
  const params = field(fn, "parameters");
  const names: PyNode[] = [];
  for (const param of params === null ? [] : children(params)) {
    const name = parameterIdentifier(splatPatternOf(param) ?? param);
    if (name !== null) {
      names.push(name);
    }
  }
  return names;
}

const boundParameterNames = (fn: PyNode): string[] =>
  boundParameters(fn).map((name) => name.text);

/**
 * The function whose `*args` a name refers to, or null for any other
 * name. Null as well when that function writes `args` again, since its
 * entries are then no longer what the callers passed.
 */
function functionWithRest(name: PyNode | null): PyNode | null {
  const fn = name?.type === "identifier" ? functionBinding(name) : null;
  const isRest = fn !== null && restParameterName(fn) === name?.text;
  return isRest && keepsItsEntries(fn, restParameterName(fn)) ? fn : null;
}

function keepsItsEntries(fn: PyNode, rest: string | null): rest is string {
  return rest !== null && !writesName(fn, rest) && !isWrittenInside(fn, rest);
}

/** The key of the `*args` a name refers to, for a name `functionWithRest` finds the function of. */
function restParameterBehind(
  emitter: Emitter,
  name: PyNode | null,
): string | null {
  const fn = functionWithRest(name);
  return fn === null || name === null
    ? null
    : restParameterKey(emitter, fn, name.text);
}

function restParameterKey(emitter: Emitter, fn: PyNode, name: string): string {
  return `${nodeId(emitter.filePath, fn)}#${name}`;
}

/** One argument of `fn` that an expression reads out of its `*args` or `**options`. */
interface RestEntry {
  readonly fn: PyNode;
  readonly rest: string;
  readonly entry: number | string;
  readonly fallback: PyNode | null;
}

/** The argument that `args[1]` or `options["url"]` is, or null for any other expression. */
export function restEntryAt(node: PyNode): RestEntry | null {
  const named = namedEntryRead(node);
  if (named !== null) {
    const { dictionary, name, fallback } = named;
    const fn = functionBinding(dictionary);
    const rest = fn === null ? null : namedRestOf(fn);
    return fn !== null && rest?.name === dictionary.text && rest.names.has(name)
      ? { fn, rest: rest.name, entry: name, fallback }
      : null;
  }

  const index = node.type === "subscript" ? singleSubscript(node) : null;
  const list = index?.type === "integer" ? field(node, "value") : null;
  const fn = functionWithRest(list);
  const entry = Number(index?.text);
  return fn === null || list === null || entry >= REST_ENTRIES
    ? null
    : { fn, rest: list.text, entry, fallback: null };
}

/** A function's `**options`: its name, and which of the arguments in it the function reads. */
interface NamedRest extends NamedRestUse {
  readonly name: string;
}

const namedRestByTree: RememberedByTree<NamedRest | null> = new WeakMap();

/** Null for a function that has no `**options` or changes it. */
function namedRestOf(fn: PyNode): NamedRest | null {
  return rememberedFor(namedRestByTree, fn, () => {
    const name = namedRestName(fn);
    if (!keepsItsEntries(fn, name)) {
      return null;
    }
    const use = namedRestUse(
      fn
        .descendantsOfType("identifier")
        .filter(
          (mention) =>
            mention.text === name && functionBinding(mention)?.id === fn.id,
        ),
    );
    if (use === null) {
      return null;
    }
    // A caller's `url=` goes to the parameter `url` when there is one.
    const declared = new Set(boundParameterNames(fn));
    const names = [...use.names].filter((one) => !declared.has(one));
    return { name, names: new Set(names), keepsAll: use.keepsAll };
  });
}

const nonlocalsByTree: RememberedByTree<ReadonlySet<string>> = new WeakMap();

/** Whether a function inside this one says `nonlocal` for the name, which lets it write it. */
function isWrittenInside(fn: PyNode, name: string): boolean {
  // Every mention of `*args` asks this, and finding the statements takes a
  // walk over the whole function.
  const shared = rememberedFor(nonlocalsByTree, fn, () => {
    const statements = fn.descendantsOfType("nonlocal_statement");
    return new Set(statements.flatMap(children).map(({ text }) => text));
  });
  return shared.has(name);
}

/** The function a name is read in, and what it binds, so two functions' `query` stay apart. */
interface FunctionScope {
  tree: PyNode["tree"];
  funcKey: string;
  /** Names this function binds. A read of one of them is keyed to this function. */
  locals: ReadonlySet<string>;
  /** Names a `global` statement here sends to the module. */
  globals: ReadonlySet<string>;
  parent: FunctionScope | null;
}

interface Emitter {
  db: Database;
  filePath: string;
  /** The names of the file whose value depends on where they are read, or null when it has none. */
  rewritten: RewrittenNames | null;
  /** The function whose body is being walked, and the functions around it. Null at module level. */
  enclosing: FunctionScope | null;
  /** Whether the body being walked runs with a receiver, so a call in it has one too. */
  insideMethod: boolean;
  /** Whether the file is test code, whose calls fill only test code's parameters. */
  inTests: boolean;
  /** Where the walk puts each write to a property of a name the body declares. */
  namedWrites: NamedWrites | null;
  /** The assignments a receiver's or a declared name's stores collected, by node key. */
  placedWrites: Set<string>;
  /** The names the module binds, so a builtin it rebinds or imports is not taken for the builtin. */
  moduleNames: () => ReadonlySet<string>;
}

/**
 * The writes one body makes to a property of a name, `job.retries = 3`,
 * grouped by the name's key and the property.
 */
interface NamedWrites {
  body: PyNode;
  /** Whether the body declares the name, which is the only case its writes are settled here. */
  declares: (name: string) => boolean;
  byProperty: Map<string, { property: string; writes: NamedWrite[] }>;
}

/** One `job.name = value`, with the key `job` has there. */
interface NamedWrite extends ReceiverWrite {
  objectKey: string;
}

/** A call of `callee`, and which side of test code the call is written on. */
function addCall(emitter: Emitter, callKey: string, callee: string): void {
  add(emitter, "call", callKey, callee);
  addSideOfTests(emitter, callKey);
}

function addSideOfTests(emitter: Emitter, callKey: string): void {
  if (!emitter.inTests) {
    add(emitter, "callOutsideTests", callKey);
  }
}

function add(emitter: Emitter, relation: string, ...tuple: string[]): void {
  emitter.db.add(relation, tuple);
}

/**
 * Where a name resolves: the innermost function that binds it, the module
 * when a `global` declaration sends it there, and the module again when
 * nothing binds it. A local that always has one value resolves to that.
 */
function nameKey(
  filePath: string,
  scope: FunctionScope | null,
  name: string,
): string {
  for (let current = scope; current !== null; current = current.parent) {
    if (current.globals.has(name)) {
      return nameId(filePath, name);
    }
    if (current.locals.has(name)) {
      return localKey(filePath, current, name);
    }
  }
  return nameId(filePath, name);
}

/** The key of a name that belongs to `owner`, a function, a loop or a class, or to the module for null. */
function ownedKey(
  filePath: string,
  owner: PyNode | null,
  name: string,
): string {
  return owner === null
    ? nameId(filePath, name)
    : `${nodeId(filePath, owner)}#${name}`;
}

/** The chain of functions a node is written inside, innermost first. */
function scopeChainOf(
  filePath: string,
  fn: PyNode | null,
): FunctionScope | null {
  if (fn === null) {
    return null;
  }
  const reading = scopeReadingOf(fn);
  return {
    tree: fn.tree,
    funcKey: nodeId(filePath, fn),
    locals: reading.locals,
    globals: reading.globals,
    parent: scopeChainOf(filePath, enclosingFunction(fn)),
  };
}

/**
 * The key of a call's callee. `call` and `bodyCalls` both state it, and
 * the rules take the two for the same value, so both read it here.
 */
function calleeKey(emitter: Emitter, call: PyNode): string | null {
  const callee = field(call, "function");
  return callee === null ? null : valueKey(emitter, callee);
}

/** The callee of a call, and the arguments it passes by position. */
function emitCall(emitter: Emitter, call: PyNode): void {
  // A call is written out in the source, so a name bound to one ends its
  // chain there. The rules decide what a factory call comes to, so it gets
  // no `comesTo` here, and `isWrittenAs` reads it back.
  if (!emitRestEntryRead(emitter, call)) {
    add(emitter, "writtenValue", nodeId(emitter.filePath, call));
  }

  const callee = calleeKey(emitter, call);
  const args = field(call, "arguments");
  // The grammar writes both fields on every call.
  /* istanbul ignore start */
  if (callee === null || args === null) {
    return;
  }
  /* istanbul ignore stop */
  const callKey = nodeId(emitter.filePath, call);
  addCall(emitter, callKey, callee);
  if (!emitter.insideMethod) {
    add(emitter, "callOutsideMethod", callKey);
  }
  add(emitter, "callArgCount", callKey, String(writtenArgumentCount(args)));

  const unpacked: Unpacked = { list: null, dictionaries: [] };
  for (const argument of callArguments(call, unpacked)) {
    if (argument.kind === "keyword") {
      add(
        emitter,
        "callKeywordArg",
        callKey,
        argument.name,
        valueKey(emitter, argument.node),
      );
      continue;
    }
    add(
      emitter,
      "callArg",
      callKey,
      String(argument.position),
      valueKey(emitter, argument.node),
    );
  }
  emitUnpacked(emitter, callKey, unpacked);
  emitConversion(emitter, call, callKey);
  emitMappedElement(emitter, call, callKey);
}

/**
 * The arguments a call unpacks. `send(*args)` passes on the ones the
 * function around it was given. Any other list and dictionary is stated
 * as unpacked, for a rule to look into.
 */
function emitUnpacked(
  emitter: Emitter,
  callKey: string,
  { list, dictionaries }: Unpacked,
): void {
  for (const dictionary of dictionaries) {
    add(emitter, "callSpreadNamed", callKey, valueKey(emitter, dictionary));
  }

  const key = list === null ? null : restParameterBehind(emitter, list.node);
  if (list !== null && key === null) {
    const listKey = valueKey(emitter, list.node);
    add(emitter, "callSpreadAt", callKey, String(list.position), listKey);
  } else if (list !== null && key !== null) {
    const { position } = list;
    addSpreadRestRows(rowsOf(emitter), callKey, { key, position });
  }
}

/**
 * `map(to_row, rows)` builds each element by calling `to_row` on one
 * element of `rows`, so every element is what `to_row` returns. Only the
 * builtin does, so a file that binds its own `map` gets no row.
 */
function emitMappedElement(
  emitter: Emitter,
  call: PyNode,
  callKey: string,
): void {
  const callee = field(call, "function");
  const [mapped, over] = callArguments(call);
  if (
    callee?.type !== "identifier" ||
    callee.text !== MAPPING_BUILTIN ||
    mapped?.kind !== "positional" ||
    over?.kind !== "positional" ||
    !isBuiltin(emitter, MAPPING_BUILTIN)
  ) {
    return;
  }
  add(emitter, "eachElement", callKey, valueKey(emitter, mapped.node));
}

/** `converts` for a call of a builtin conversion the file does not rebind. */
function emitConversion(emitter: Emitter, call: PyNode, callKey: string): void {
  const callee = field(call, "function");
  const [first] = callArguments(call);
  if (
    callee?.type !== "identifier" ||
    !CONVERTING_BUILTINS.has(callee.text) ||
    first?.kind !== "positional"
  ) {
    return;
  }
  const name = callee.text;
  if (isBuiltin(emitter, name)) {
    add(emitter, "converts", callKey, valueKey(emitter, first.node), name);
  }
}

/** One argument a call writes out, under the position or the name `passesArgument` joins it to a parameter on. */
export type CallArgument =
  | { kind: "positional"; position: number; node: PyNode }
  | { kind: "keyword"; name: string; node: PyNode };

/**
 * The arguments a call writes out, in source order. The facts are keyed
 * through this too, so a caller looking for the argument at a parameter
 * never disagrees with them about which one is at position 1.
 *
 * `*args` and `**kwargs` fill parameters the call does not identify, so
 * both go to `unpacked`. A positional argument after `*args` has no
 * position that can be counted, so it is left out. So is the `self` that
 * `BaseOrders.close(self, reason)` writes. `reason` is then at position 0,
 * where `super().close(reason)` has it.
 */
export function callArguments(
  call: PyNode,
  unpacked?: Unpacked,
): CallArgument[] {
  const args = field(call, "arguments");
  if (args === null) {
    return [];
  }
  const written: CallArgument[] = [];
  const receiver = writtenReceiver(call);
  let position: number | null = 0;
  for (const argument of children(args)) {
    if (argument.id === receiver?.id) {
      continue;
    }
    if (argument.type === "keyword_argument") {
      const name = field(argument, "name");
      const value = field(argument, "value");
      if (name !== null && value !== null) {
        written.push({ kind: "keyword", name: name.text, node: value });
      }
      continue;
    }
    if (argument.type === "list_splat") {
      const [node] = children(argument);
      if (unpacked !== undefined && position !== null && node !== undefined) {
        unpacked.list = { node, position };
      }
      position = null;
      continue;
    }
    if (argument.type === "dictionary_splat") {
      const [dictionary] = children(argument);
      const pairs = keywordsWrittenIn(dictionary);
      written.push(...(pairs ?? []));
      if (pairs === null && dictionary !== undefined) {
        unpacked?.dictionaries.push(dictionary);
      }
      continue;
    }
    if (argument.type === "comment" || position === null) {
      continue;
    }
    written.push({ kind: "positional", position, node: argument });
    position += 1;
  }
  return written;
}

/** The collections a call unpacks into arguments that the call itself doesn't show. */
interface Unpacked {
  /** The first `*items`, and the position of the first argument in it. */
  list: { readonly node: PyNode; readonly position: number } | null;
  /** Each `**options` but one written out in the call. */
  readonly dictionaries: PyNode[];
}

/** `f(**{"url": url})` passes `url=url`. Null for a dictionary with an entry whose key isn't written out. */
function keywordsWrittenIn(
  dictionary: PyNode | undefined,
): CallArgument[] | null {
  if (dictionary?.type !== "dictionary") {
    return null;
  }
  const keywords: CallArgument[] = [];
  for (const pair of children(dictionary)) {
    if (pair.type === "comment") {
      continue;
    }
    const key = pair.type === "pair" ? field(pair, "key") : null;
    const name = key === null ? null : stringLiteralValue(key);
    const value = field(pair, "value");
    if (name === null || value === null) {
      return null;
    }
    keywords.push({ kind: "keyword", name, node: value });
  }
  return keywords;
}

/**
 * Where the call unpacks a collection into its arguments: the position
 * its first `*args` takes, and whether it passes a `**kwargs`.
 */
export function callSplats(call: PyNode): Splats {
  const unpacked: Unpacked = { list: null, dictionaries: [] };
  callArguments(call, unpacked);
  return {
    positionalFrom: unpacked.list?.position ?? null,
    keywords: unpacked.dictionaries.length > 0,
  };
}

/**
 * How many arguments a call writes, whatever their kind. `f(x for x in y)`
 * passes a generator with no list around it, which is one.
 */
function writtenArgumentCount(args: PyNode): number {
  if (args.type !== "argument_list") {
    return 1;
  }
  return children(args).filter((child) => child.type !== "comment").length;
}

/**
 * The key a value joins on. A bare name joins on the name in the scope that
 * binds it; anything else joins on its own node.
 */
function valueKey(emitter: Emitter, value: PyNode): string {
  if (value.type !== "identifier") {
    return nodeId(emitter.filePath, value);
  }
  return (
    innerKey(emitter.filePath, value) ??
    rewrittenReadKey(emitter.filePath, value) ??
    nameKey(emitter.filePath, emitter.enclosing, value.text)
  );
}

/** A sequence is an object whose keys are positions. */
function emitSequence(emitter: Emitter, sequence: PyNode): void {
  const objectKey = nodeId(emitter.filePath, sequence);
  add(emitter, "objectValue", objectKey);
  let position = 0;
  const entries: WrittenEntry[] = [];
  for (const element of children(sequence)) {
    add(
      emitter,
      "holdsProperty",
      objectKey,
      String(position),
      valueKey(emitter, element),
    );
    position += 1;
    if (element.type !== "comment") {
      entries.push(writtenEntry(emitter, element));
    }
  }
  addEntryRows(rowsOf(emitter), objectKey, entries);
}

/**
 * A dictionary is an object whose string keys contain values. A key
 * written as anything else is computed, and `computedKeyAt` says which
 * expression computes it.
 */
function emitDictionary(emitter: Emitter, dictionary: PyNode): void {
  const objectKey = nodeId(emitter.filePath, dictionary);
  add(emitter, "objectValue", objectKey);
  const entries: WrittenEntry[] = [];
  for (const pair of children(dictionary)) {
    if (SPREAD_TYPES.has(pair.type)) {
      entries.push(writtenEntry(emitter, pair));
      continue;
    }
    if (pair.type !== "pair") {
      continue;
    }
    const key = field(pair, "key");
    const value = field(pair, "value");
    if (key === null || value === null) {
      continue;
    }
    const position = String(entries.length);
    entries.push(writtenEntry(emitter, value));
    const name = stringLiteralValue(key);
    if (name === null) {
      add(emitter, "holdsUnderKey", objectKey, valueKey(emitter, value));
      add(
        emitter,
        "computedKeyAt",
        objectKey,
        position,
        valueKey(emitter, key),
      );
      continue;
    }
    add(emitter, "holdsProperty", objectKey, name, valueKey(emitter, value));
  }
  addEntryRows(rowsOf(emitter), objectKey, entries);
}

/** `*items` in a list and `**options` in a dictionary unpack a collection into the one written around them. */
const SPREAD_TYPES = new Set(["list_splat", "dictionary_splat"]);

/** An entry of a sequence or a dictionary. A spread is the collection it unpacks. */
function writtenEntry(emitter: Emitter, entry: PyNode): WrittenEntry {
  const unpacked = SPREAD_TYPES.has(entry.type)
    ? children(entry)[0]
    : undefined;
  return unpacked === undefined
    ? { key: valueKey(emitter, entry), form: VALUE_ENTRY }
    : { key: valueKey(emitter, unpacked), form: SPREAD_ENTRY };
}

/** `add` in the form the shared row helpers take. */
function rowsOf(emitter: Emitter): AddRow {
  return (relation, row) => add(emitter, relation, ...row);
}

/** `a.b` read as a property of `a`. */
function emitAttribute(emitter: Emitter, attribute: PyNode): void {
  const object = field(attribute, "object");
  const property = field(attribute, "attribute");
  /* istanbul ignore start */
  if (object === null || property === null) {
    return;
  }
  /* istanbul ignore stop */
  add(
    emitter,
    "readsProperty",
    nodeId(emitter.filePath, attribute),
    valueKey(emitter, object),
    property.text,
  );
}

/**
 * The key the class an annotation writes joins on, past the wrappers
 * that do not change which class it is. A dotted class is keyed on its
 * own node, with the property reads the rules follow to its module.
 */
function statedTypeKey(emitter: Emitter, annotation: PyNode): string | null {
  const target = annotationTarget(annotation);
  if (target?.type === "attribute") {
    emitExpressionFact(emitter, target, "attribute");
    emitExpressionFacts(emitter, target);
    return nodeId(emitter.filePath, target);
  }
  return target === null ? null : classReferenceKey(emitter, target);
}

/** `name: T` on a parameter or an assignment says the name is one of T. */
function emitStatedType(
  emitter: Emitter,
  nameKey: string,
  annotation: PyNode | null,
): void {
  const typeKey =
    annotation === null ? null : statedTypeKey(emitter, annotation);
  if (typeKey !== null) {
    add(emitter, "instanceOf", nameKey, typeKey);
  }
}

/** Whether a statement is written in a class body, where a name it assigns is a field of the class. */
function writtenInClassBody(statement: PyNode): boolean {
  for (let at = statement.parent; at !== null; at = at.parent) {
    if (at.type === "class_definition") {
      return true;
    }
    if (isFunction(at)) {
      return false;
    }
  }
  return false;
}

/** `name: T = value` in a function or a module. */
function emitAssignedType(emitter: Emitter, assignment: PyNode): void {
  const left = field(assignment, "left");
  const annotation = field(assignment, "type");
  if (
    left?.type !== "identifier" ||
    annotation === null ||
    writtenInClassBody(assignment)
  ) {
    return;
  }
  emitStatedType(emitter, valueKey(emitter, left), annotation);
}

/**
 * Every expression under a node, without crossing into a nested function.
 * Each read of `type` off a tree-sitter node is a call into WASM, so the
 * walk reads it once and hands it to the visitor.
 */
function walkExpressions(
  emitter: Emitter,
  node: PyNode,
  visit: (child: PyNode, type: string) => void,
): void {
  for (const child of children(node)) {
    const type = child.type;
    if (FUNCTION_TYPES.has(type)) {
      continue;
    }
    visit(child, type);
    walkExpressions(emitter, child, visit);
  }
}

/**
 * Whether the source writes the key out whole, which `readsEntry` covers
 * for a string. `os.environ[f"{name}_KEY"]` writes a template, which the
 * program works out like any other computed key.
 */
function isWrittenKey(key: PyNode): boolean {
  return key.type === "integer" || stringLiteralValue(key) !== null;
}

/**
 * `settings[name]` and `settings.get(name)`: the container, and the
 * expression the key comes from. The rules decide which containers are
 * the environment, so this records every keyed read whatever the container.
 */
function emitKeyedRead(
  emitter: Emitter,
  site: PyNode,
  container: PyNode,
  key: PyNode,
): void {
  if (isWrittenKey(key)) {
    return;
  }
  const siteKey = nodeId(emitter.filePath, site);
  const containerKey = valueKey(emitter, container);
  add(emitter, "readsKeyed", siteKey, containerKey, valueKey(emitter, key));
  // Nothing in Python narrows a key the program works out, so the read
  // can take any entry a dict or a list is written with. A class or an
  // instance runs its own `__getitem__` or `get`, so its methods are not entries.
  add(emitter, "choosesWrittenEntry", siteKey, containerKey);
}

/**
 * `getattr(obj, name)`, which reads the member of `obj` that `name`
 * says. A name written out narrows the read to that member, and any
 * other can be every member `obj` has.
 */
function emitAttributeChoice(emitter: Emitter, call: PyNode): void {
  const callee = field(call, "function");
  const [target, name] = callArguments(call);
  if (
    callee?.type !== "identifier" ||
    callee.text !== ATTRIBUTE_GETTER ||
    !isBuiltin(emitter, callee.text) ||
    target?.kind !== "positional" ||
    name?.kind !== "positional"
  ) {
    return;
  }
  const siteKey = nodeId(emitter.filePath, call);
  const targetKey = valueKey(emitter, target.node);
  const written = stringLiteralValue(name.node);
  if (written !== null) {
    add(emitter, "choosesNamedEntry", siteKey, targetKey, written);
    return;
  }
  const ends = writtenEnds(name.node);
  if (ends === null) {
    add(emitter, "choosesEntry", siteKey, targetKey);
    return;
  }
  add(emitter, "choosesEntryLike", siteKey, targetKey, ends.start, ends.end);
}

/**
 * What an f-string writes before and after what it interpolates:
 * `f"on_{event}"` starts with `on_` and ends with nothing. Null for
 * anything else, and for one that writes neither.
 */
function writtenEnds(node: PyNode): { start: string; end: string } | null {
  if (node.type !== "string") {
    return null;
  }
  const parts = children(node).filter(
    (part) => part.type !== "string_start" && part.type !== "string_end",
  );
  const written = (part: PyNode): boolean => part.type === "string_content";
  const firstComputed = parts.findIndex((part) => !written(part));
  if (firstComputed === -1) {
    return null;
  }
  const lastComputed =
    parts.length - 1 - [...parts].reverse().findIndex((part) => !written(part));
  const start = parts.slice(0, firstComputed).map(stringContentValue).join("");
  const end = parts
    .slice(lastComputed + 1)
    .map(stringContentValue)
    .join("");
  return start === "" && end === "" ? null : { start, end };
}

/** Whether a name in this file is the builtin of that name, which no scope rebinds. */
function isBuiltin(emitter: Emitter, name: string): boolean {
  return (
    nameKey(emitter.filePath, emitter.enclosing, name) ===
      nameId(emitter.filePath, name) && !emitter.moduleNames().has(name)
  );
}

/**
 * `headers["x-tenant-id"]`, an entry read at a key the source writes out.
 * It is `readsEntry` and not `readsProperty`, since a dict's entries are
 * not its attributes. The resolution DESIGN.md says what the difference
 * changes.
 */
function emitWrittenKeyRead(
  emitter: Emitter,
  site: PyNode,
  container: PyNode,
  key: PyNode,
): void {
  const name = stringLiteralValue(key);
  if (name !== null) {
    add(
      emitter,
      "readsEntry",
      nodeId(emitter.filePath, site),
      valueKey(emitter, container),
      name,
    );
  }
}

/** On an object whose class has a `__getitem__`, the subscript runs that method, unless it's assigned to. */
function emitSubscript(
  emitter: Emitter,
  site: PyNode,
  object: PyNode,
  key: PyNode,
): void {
  const { parent } = site;
  if (parent?.type === "assignment" && field(parent, "left")?.id === site.id) {
    return;
  }
  const siteKey = nodeId(emitter.filePath, site);
  add(
    emitter,
    "subscript",
    siteKey,
    valueKey(emitter, object),
    valueKey(emitter, key),
  );
  addSideOfTests(emitter, siteKey);
}

/** The subscript of `a[i]`, when the source writes exactly one. */
function singleSubscript(node: PyNode): PyNode | null {
  const written = fields(node, "subscript");
  return written.length === 1 ? (written[0] ?? null) : null;
}

/** The container and key of `d.get(name)`, the mapping read written as a call. */
function mappingGetRead(
  call: PyNode,
): { container: PyNode; key: PyNode } | null {
  const callee = field(call, "function");
  if (callee === null || callee.type !== "attribute") {
    return null;
  }
  const container = field(callee, "object");
  if (container === null || field(callee, "attribute")?.text !== "get") {
    return null;
  }
  const first = callArguments(call).find(
    (argument) => argument.kind === "positional" && argument.position === 0,
  );
  return first === undefined ? null : { container, key: first.node };
}

/**
 * The two sides of `a or b`, whose value is one of them. `a and b` stays a
 * written value, because its left side is the value only when that side is
 * falsy.
 */
function orBranches(node: PyNode): PyNode[] | null {
  if (field(node, "operator")?.text !== "or") {
    return null;
  }
  const left = field(node, "left");
  const right = field(node, "right");
  /* istanbul ignore start */
  if (left === null || right === null) {
    return null;
  }
  /* istanbul ignore stop */
  return [left, right];
}

/** `a if test else b`, whose value is `a` or `b` and never the test. */
function conditionalBranches(node: PyNode): PyNode[] | null {
  const [chosen, , otherwise] = children(node).filter(
    (child) => child.type !== "comment",
  );
  return chosen === undefined || otherwise === undefined
    ? null
    : [chosen, otherwise];
}

/** `(a)`, whose value is `a` itself. */
function parenthesizedBranch(node: PyNode): PyNode[] | null {
  const inner = children(node).filter((child) => child.type !== "comment");
  return inner.length === 1 ? inner : null;
}

/**
 * The expressions whose value an expression takes, one of them at run
 * time, or null for an expression that computes a value of its own.
 */
const FALLBACK_BRANCH_READERS: Partial<
  Record<string, (node: PyNode) => PyNode[] | null>
> = {
  boolean_operator: orBranches,
  parenthesized_expression: parenthesizedBranch,
};

function fallbackBranchesOf(node: PyNode, type: string): PyNode[] | null {
  return FALLBACK_BRANCH_READERS[type]?.(node) ?? null;
}

/**
 * Where an assignment puts its value when the target is not a plain name.
 * A property write that neither the receiver's stores nor a declared
 * name's stores collected is stated as unplaced here, so a write through
 * a parameter or a property read is still on record.
 */
const STORE_TARGETS: Partial<
  Record<
    string,
    (emitter: Emitter, target: PyNode, value: string, at: string) => void
  >
> = {
  attribute: (emitter, target, value, at) => {
    const object = field(target, "object");
    const property = field(target, "attribute");
    /* istanbul ignore start */
    if (object === null || property === null) {
      return;
    }
    /* istanbul ignore stop */
    if (emitter.placedWrites.has(at)) {
      return;
    }
    add(
      emitter,
      "storesProperty",
      valueKey(emitter, object),
      property.text,
      value,
      UNPLACED_STORE_NAME,
    );
  },
  subscript: (emitter, target, value) => {
    const container = field(target, "value");
    if (container !== null) {
      add(emitter, "holdsUnderKey", valueKey(emitter, container), value);
    }
  },
};

function emitStoreTarget(emitter: Emitter, assignment: PyNode): void {
  const left = field(assignment, "left");
  const right = field(assignment, "right");
  if (left === null || right === null) {
    return;
  }
  STORE_TARGETS[left.type]?.(
    emitter,
    left,
    valueKey(emitter, right),
    nodeId(emitter.filePath, assignment),
  );
  emitAssignedValue(emitter, left, right);
}

/** The read sites an assignment can write through, which a read chain tells apart from a read of them. */
const ASSIGNED_SITES: ReadonlySet<string> = new Set(["subscript", "attribute"]);

/**
 * `os.environ["P"] += ":x"` assigns the entry, so a read chain counts it
 * as a write and not as a read.
 */
function emitAugmentedTarget(emitter: Emitter, assignment: PyNode): void {
  const left = field(assignment, "left");
  const right = field(assignment, "right");
  if (left !== null && right !== null) {
    emitAssignedValue(emitter, left, right);
  }
}

/**
 * `del os.environ["Z"]` and `del a[x], b[y]` remove the entry without
 * reading it.
 */
function isDeleted(subscript: PyNode): boolean {
  const parent = subscript.parent;
  const statement = parent?.type === "expression_list" ? parent.parent : parent;
  return statement?.type === "delete_statement";
}

/** `os.environ["W"] = v`: the value assigned to an entry or an attribute. */
function emitAssignedValue(
  emitter: Emitter,
  left: PyNode,
  right: PyNode,
): void {
  if (ASSIGNED_SITES.has(left.type)) {
    add(
      emitter,
      "assigns",
      nodeId(emitter.filePath, left),
      valueKey(emitter, right),
    );
  }
}

/**
 * The writes to one property that its settled stores leave out, stated as
 * unplaced so a question about where a value goes still finds them.
 */
function emitUnplacedWrites(
  emitter: Emitter,
  objectKey: string,
  property: string,
  writes: readonly NameWrite[],
  isStated: (write: NameWrite) => boolean,
): void {
  for (const write of writes) {
    if (write.value !== null && !isStated(write)) {
      add(
        emitter,
        "storesProperty",
        objectKey,
        property,
        write.value,
        UNPLACED_STORE_NAME,
      );
    }
  }
}

/** The value a `with` item enters, with or without an `as` name after it. */
function emitEnteredValue(emitter: Emitter, item: PyNode): void {
  const value = field(item, "value");
  const entered =
    value?.type === "as_pattern" ? (children(value)[0] ?? null) : value;
  if (entered !== null) {
    add(emitter, "entersValue", valueKey(emitter, entered));
  }
}

/**
 * A comprehension's result contains its element under keys the loop
 * computes. For a dictionary comprehension the element is a pair, and the
 * result contains the pair's value. Every other comprehension builds a
 * collection of elements, each one built as the body is.
 */
function emitComprehensionElement(
  emitter: Emitter,
  comprehension: PyNode,
  type: string,
): void {
  const body = field(comprehension, "body");
  const element = body?.type === "pair" ? field(body, "value") : body;
  if (element != null) {
    const comprehensionKey = nodeId(emitter.filePath, comprehension);
    const elementKey = valueKey(emitter, element);
    add(emitter, "holdsUnderKey", comprehensionKey, elementKey);
    if (type !== DICTIONARY_COMPREHENSION) {
      add(emitter, "eachElement", comprehensionKey, elementKey);
    }
  }
}

/** The comprehension that builds a dictionary, whose entries are under keys rather than in order. */
const DICTIONARY_COMPREHENSION = "dictionary_comprehension";

/** A `for` statement and a comprehension's `for`, which give their target each element in turn. */
const LOOP_TYPES = new Set(["for_statement", "for_in_clause"]);

/** `for at, item in ...` and `for (at, item) in ...`, which take each element apart into two names. */
const PAIR_TARGET_TYPES = new Set(["pattern_list", "tuple_pattern"]);

/**
 * `for item in items`, as a statement or in a comprehension, gives `item`
 * one element of `items` each time round, and `for name, kind in pairs`
 * gives each name a part of one. `for at, item in enumerate(items)` gives
 * `at` the position as well, whichever way the element is taken.
 */
function emitElementVariables(emitter: Emitter, clause: PyNode): void {
  const target = field(clause, "left");
  const over = field(clause, "right");
  if (target === null || over === null) {
    return;
  }
  const names = PAIR_TARGET_TYPES.has(target.type) ? children(target) : [];
  const [position, element] = names;
  const counted = countedCollection(emitter, over);
  if (
    counted !== null &&
    names.length === 2 &&
    position?.type === "identifier" &&
    element !== undefined
  ) {
    emitElementTaken(emitter, element, valueKey(emitter, counted), position);
    return;
  }
  emitElementTaken(emitter, target, valueKey(emitter, over), null);
  const name = loopVariable(clause);
  if (name !== null && !bodyWrites(clause).has(name)) {
    // The loop writes the variable with no value of its own, as it does
    // the function's name for it, so a call on an item nothing settles
    // is still reported as a value the rules could not settle.
    const key = ownedKey(emitter.filePath, clause, name);
    add(emitter, "elementOf", key, valueKey(emitter, over));
    add(emitter, "writesUnstated", key);
  }
}

/**
 * `elementOf` for a target that is one name, and `elementPartOf` for each
 * name a target takes the element apart into. The count enumerate gives
 * is tied to whichever of those names comes first.
 */
function emitElementTaken(
  emitter: Emitter,
  target: PyNode,
  overKey: string,
  position: PyNode | null,
): void {
  const variables =
    target.type === "identifier"
      ? [{ node: target, part: null }]
      : partsTakenApart(target);
  for (const variable of variables) {
    for (const key of targetKeys(emitter, variable.node)) {
      if (variable.part === null) {
        add(emitter, "elementOf", key, overKey);
        continue;
      }
      add(emitter, "elementPartOf", key, overKey, variable.part);
    }
  }
  const [first] = variables;
  if (position !== null && first !== undefined) {
    for (const at of targetKeys(emitter, position)) {
      for (const element of targetKeys(emitter, first.node)) {
        add(emitter, "positionOf", at, element);
      }
    }
  }
}

/** The key of a name a loop writes, and for a rewritten one the key of this write too, which its reads lead to. */
function targetKeys(emitter: Emitter, target: PyNode): string[] {
  const name = valueKey(emitter, target);
  return emitter.rewritten?.names.has(name) === true
    ? [name, keyOfWrite(nodeId(emitter.filePath, target))]
    : [name];
}

/**
 * The names a tuple target takes an element apart into, each with its
 * position. A nested target takes more than one part, so it is left out,
 * and a starred name takes what is left, so the names after it have no
 * fixed position.
 */
function partsTakenApart(
  target: PyNode,
): { node: PyNode; part: string | null }[] {
  const parts: { node: PyNode; part: string | null }[] = [];
  if (!PAIR_TARGET_TYPES.has(target.type)) {
    return parts;
  }
  for (const [position, part] of children(target).entries()) {
    if (part.type === "list_splat_pattern") {
      break;
    }
    if (part.type === "identifier") {
      parts.push({ node: part, part: String(position) });
    }
  }
  return parts;
}

/**
 * The collection `enumerate(items)` counts through. Null for any other
 * call, and for one given a start, which shifts every position.
 */
function countedCollection(emitter: Emitter, over: PyNode): PyNode | null {
  const callee = over.type === "call" ? field(over, "function") : null;
  const args = field(over, "arguments");
  const [first] = callArguments(over);
  if (
    callee?.type !== "identifier" ||
    callee.text !== POSITION_COUNTER ||
    !isBuiltin(emitter, POSITION_COUNTER) ||
    args === null ||
    writtenArgumentCount(args) !== 1 ||
    first?.kind !== "positional"
  ) {
    return null;
  }
  return first.node;
}

/**
 * An f-string's text and the values it interpolates, in source order.
 * Empty for a string with nothing interpolated, which is written out
 * whole and needs no pieces.
 */
function interpolatedPieces(emitter: Emitter, string: PyNode): TemplatePiece[] {
  const parts = children(string);
  if (!parts.some((part) => part.type === "interpolation")) {
    return [];
  }
  return parts.flatMap((part): TemplatePiece[] => {
    if (part.type === "string_content") {
      return [{ text: stringContentValue(part) }];
    }
    const expression =
      part.type === "interpolation"
        ? (field(part, "expression") ?? children(part)[0])
        : undefined;
    return expression === undefined
      ? []
      : [{ hole: valueKey(emitter, expression) }];
  });
}

/** `"a" f"{b}"`, whose strings are joined into one, each a hole of the whole. */
function adjacentPieces(emitter: Emitter, joined: PyNode): TemplatePiece[] {
  return children(joined)
    .filter((part) => part.type !== "comment")
    .map((part) => ({ hole: valueKey(emitter, part) }));
}

/** The pieces of a string built from others, by the string's node type. */
const TEMPLATE_PIECES: Partial<
  Record<string, (emitter: Emitter, node: PyNode) => TemplatePiece[]>
> = {
  string: interpolatedPieces,
  concatenated_string: adjacentPieces,
};

/**
 * `User.id == user_id`, which SQLAlchemy reads as a condition on the
 * column. `a < b < c` compares each operand with the next one.
 */
function emitComparison(emitter: Emitter, comparison: PyNode): void {
  const operands = children(comparison).filter(
    (child) => child.type !== "comment",
  );
  const comparisonKey = nodeId(emitter.filePath, comparison);
  for (const [at, left] of operands.entries()) {
    const right = operands[at + 1];
    if (right !== undefined) {
      const leftKey = valueKey(emitter, left);
      const rightKey = valueKey(emitter, right);
      add(emitter, "compares", comparisonKey, leftKey, rightKey);
      add(
        emitter,
        "comparesWith",
        comparisonKey,
        leftKey,
        operatorBetween(comparison, left, right),
        rightKey,
      );
    }
  }
}

/** The operator written between two operands, `not in` with its spaces collapsed. */
function operatorBetween(
  comparison: PyNode,
  left: PyNode,
  right: PyNode,
): string {
  return comparison.text
    .slice(
      left.endIndex - comparison.startIndex,
      right.startIndex - comparison.startIndex,
    )
    .trim()
    .split(/\s+/)
    .join(" ");
}

/**
 * `args[1]` and `options["url"]` are names for an argument, where a read
 * of another list or dictionary is a value of its own. False for those.
 */
function emitRestEntryRead(emitter: Emitter, node: PyNode): boolean {
  const read = restEntryAt(node);
  if (read === null) {
    return false;
  }
  const entryKey = restEntryKey(
    restParameterKey(emitter, read.fn, read.rest),
    read.entry,
  );
  add(emitter, "binds", nodeId(emitter.filePath, node), entryKey);
  if (read.fallback !== null) {
    add(emitter, "paramDefault", entryKey, valueKey(emitter, read.fallback));
  }
  return true;
}

/** What one expression says about itself, whichever walk reached it. */
function emitExpressionFact(
  emitter: Emitter,
  child: PyNode,
  type: string,
): void {
  if (type === "call") {
    emitCall(emitter, child);
    const mapping = mappingGetRead(child);
    if (mapping !== null) {
      emitKeyedRead(emitter, child, mapping.container, mapping.key);
    }
    emitAttributeChoice(emitter, child);
  }
  if (type === "subscript" && !isDeleted(child)) {
    const index = singleSubscript(child);
    const container = field(child, "value");
    if (index !== null && container !== null) {
      emitKeyedRead(emitter, child, container, index);
      emitWrittenKeyRead(emitter, child, container, index);
      emitSubscript(emitter, child, container, index);
    }
  }
  if (type === "dictionary") {
    emitDictionary(emitter, child);
  }
  if (SEQUENCE_TYPES.has(type)) {
    emitSequence(emitter, child);
  }
  if (type === "attribute") {
    emitAttribute(emitter, child);
  }
  if (type === "assignment") {
    emitAssignedType(emitter, child);
    collectNamedWrite(emitter, child);
    emitStoreTarget(emitter, child);
  }
  if (type === "augmented_assignment") {
    emitAugmentedTarget(emitter, child);
  }
  if (type === "with_item") {
    emitEnteredValue(emitter, child);
  }
  if (COMPREHENSION_TYPES.has(type)) {
    emitComprehensionElement(emitter, child, type);
  }
  if (LOOP_TYPES.has(type)) {
    emitElementVariables(emitter, child);
  }
  if (type === "comparison_operator") {
    emitComparison(emitter, child);
  }
  const pieces = TEMPLATE_PIECES[type]?.(emitter, child) ?? [];
  if (pieces.length > 0) {
    addTemplateRows(rowsOf(emitter), nodeId(emitter.filePath, child), pieces);
  }
  const branches = fallbackBranchesOf(child, type);
  if (branches !== null) {
    for (const branch of branches) {
      add(
        emitter,
        "fallbackBranch",
        nodeId(emitter.filePath, child),
        valueKey(emitter, branch),
      );
    }
  } else if (
    WRITTEN_VALUE_TYPES.has(type) &&
    !(type === "subscript" && emitRestEntryRead(emitter, child))
  ) {
    add(emitter, "writtenValue", nodeId(emitter.filePath, child));
  }
  const conditional =
    type === "conditional_expression" ? conditionalBranches(child) : null;
  for (const branch of conditional ?? []) {
    add(
      emitter,
      "conditionalBranch",
      nodeId(emitter.filePath, child),
      valueKey(emitter, branch),
    );
  }
  if (type === "none") {
    add(emitter, "placeholderValue", nodeId(emitter.filePath, child));
  }
}

function emitExpressionFacts(emitter: Emitter, node: PyNode): void {
  walkExpressions(emitter, node, (child, type) => {
    emitExpressionFact(emitter, child, type);
  });
}

function emitExpressionTree(emitter: Emitter, node: PyNode): void {
  const type = node.type;
  if (FUNCTION_TYPES.has(type)) {
    return;
  }
  emitExpressionFact(emitter, node, type);
  emitExpressionFacts(emitter, node);
}

/**
 * Calls written inside a parameter's annotation, such as `Depends(f)` in
 * `Annotated[User, Depends(f)]`, without reading generic subscripts like
 * `list[int]` as container reads.
 */
function emitAnnotationCalls(emitter: Emitter, node: PyNode): void {
  const type = node.type;
  if (FUNCTION_TYPES.has(type)) {
    return;
  }
  if (type === "call") {
    emitExpressionFact(emitter, node, type);
    emitExpressionFacts(emitter, node);
    return;
  }
  for (const child of children(node)) {
    emitAnnotationCalls(emitter, child);
  }
}

/**
 * The value `yield x` hands out. `yield from xs` hands out each item of
 * `xs`, and no expression in the source is one of those items, so it
 * gives null.
 */
function yieldedValue(node: PyNode): PyNode | null {
  if (allChildren(node).some((child) => child.type === "from")) {
    return null;
  }
  return children(node).find((child) => child?.type !== "comment") ?? null;
}

/**
 * A method's first parameter. A method's is an instance of the class, so
 * a value one method stores on it reaches a read in another method. A
 * classmethod's is the class itself, or a subclass it was called on.
 */
function emitReceiver(
  emitter: Emitter,
  funcKey: string,
  form: SelfForm,
  paramKey: string,
  classKey: string,
): void {
  const relation = form === SELF_AS_CLASS_NAME ? "binds" : "instanceOf";
  add(emitter, relation, paramKey, classKey);
  add(emitter, "selfReceiver", funcKey, paramKey, form);
}

/** The class a method belongs to, and what that method calls its receiver. */
interface MethodReceiver {
  classKey: string;
  name: string;
}

/** `*args` as the list of the arguments from `position` on. A method's `*args` with nothing before it has the receiver first, and gets no rows. */
function emitRestParameter(
  emitter: Emitter,
  fn: PyNode,
  position: number,
): void {
  const name = restParameterName(fn);
  if (position >= 0 && keepsItsEntries(fn, name)) {
    addRestParameterRows(rowsOf(emitter), nodeId(emitter.filePath, fn), {
      key: restParameterKey(emitter, fn, name),
      position,
    });
  }
}

/** `**options` as the dictionary of the keyword arguments that no other parameter takes. */
function emitNamedRest(emitter: Emitter, fn: PyNode): void {
  const rest = namedRestOf(fn);
  if (rest === null) {
    return;
  }
  const func = nodeId(emitter.filePath, fn);
  const key = restParameterKey(emitter, fn, rest.name);
  addNamedRestRows(rowsOf(emitter), func, key, rest.names);
  if (rest.keepsAll) {
    add(emitter, "paramRestNamed", func, key);
  }
}

/** The key of one entry of the list, when it's a rest parameter. */
function restEntryRead(
  emitter: Emitter,
  list: PyNode | null,
  entry: number,
): string | null {
  const rest = restParameterBehind(emitter, list);
  return rest === null || entry >= REST_ENTRIES
    ? null
    : restEntryKey(rest, entry);
}

/**
 * A function's parameters by position, its returns, and the calls its body
 * makes. The caller records where the function's name is bound, because a
 * method belongs to its class and a def belongs to its module.
 */
function emitFunctionFacts(
  emitter: Emitter,
  fn: PyNode,
  classKey?: string,
): string {
  const funcKey = nodeId(emitter.filePath, fn);
  add(emitter, "func", funcKey);
  if (emitter.inTests) {
    add(emitter, "functionInTests", funcKey);
  }

  const params = field(fn, "parameters");
  if (params !== null) {
    emitNestedDefinitions(emitter, params);
  }
  // A method's first parameter is the receiver, which the caller does not
  // write, so counting it would put the first written argument in it.
  const form = classKey === undefined ? null : receiverFormOf(fn);
  let position = form === null ? 0 : -1;
  let byPosition = true;
  let receiver: MethodReceiver | null = null;
  for (const param of params === null ? [] : children(params)) {
    const splat = splatPatternOf(param);
    if (splat !== null || param.type === "keyword_separator") {
      // What follows a `*` can only be passed by name.
      byPosition = false;
      if (splat?.type === "list_splat_pattern") {
        emitRestParameter(emitter, fn, position);
      } else if (splat !== null) {
        emitNamedRest(emitter, fn);
      }
      continue;
    }
    if (param.type === "positional_separator") {
      continue;
    }
    const paramName = parameterIdentifier(param);
    if (paramName !== null) {
      const paramKey = `${funcKey}#${paramName.text}`;
      if (byPosition && position >= 0) {
        add(emitter, "paramOf", funcKey, String(position), paramKey);
      }
      if (classKey !== undefined && form !== null && position === -1) {
        receiver = { classKey, name: paramName.text };
        emitReceiver(emitter, funcKey, form, paramKey, classKey);
      }
      add(emitter, "paramNamed", funcKey, paramName.text, paramKey);
      // A default is evaluated once, where the def is written.
      const fallback = field(param, "value");
      if (fallback !== null) {
        add(emitter, "paramDefault", paramKey, valueKey(emitter, fallback));
        emitExpressionTree(emitter, fallback);
      }
      // The annotation is read in the scope around the function.
      const typeNode = parameterNameAndType(param)?.typeNode ?? null;
      emitStatedType(emitter, paramKey, typeNode);
      if (typeNode !== null) {
        emitAnnotationCalls(emitter, typeNode);
      }
    }
    position += 1;
  }

  const body = field(fn, "body");
  const reading = scopeReadingOf(fn, body);
  const parameters = new Set(boundParameterNames(fn));
  const inside: Emitter = {
    ...emitter,
    // A def written in a class takes a receiver or it does not, and a
    // def nested in a method runs as part of the method around it.
    insideMethod:
      classKey === undefined ? emitter.insideMethod : receiver !== null,
    enclosing: {
      tree: fn.tree,
      funcKey,
      locals: reading.locals,
      globals: reading.globals,
      parent: emitter.enclosing,
    },
    // A parameter leads to no object the rules can find, so a write
    // through one is left out along with a write through an outer name.
    namedWrites:
      body === null
        ? null
        : {
            body,
            declares: (name) =>
              reading.locals.has(name) && !parameters.has(name),
            byProperty: new Map(),
          },
    placedWrites: new Set(),
  };
  emitScopeWrites(inside, reading, false);

  /* istanbul ignore start */
  if (body === null) {
    return funcKey;
  }
  /* istanbul ignore stop */

  emitNestedDefinitions(inside, body);

  // One walk for both, since this function's own facts and the expression
  // facts want the same nodes and the walk is the expensive part.
  let statesReturn = false;
  const stores = new Map<string, ReceiverWrite[]>();
  const visit = (child: PyNode, type: string): void => {
    if (type === "return_statement") {
      const returned = child.namedChild(0);
      if (returned != null) {
        add(inside, "returnsValue", funcKey, valueKey(inside, returned));
        statesReturn = true;
      }
    }
    const yielded = type === "yield" ? yieldedValue(child) : null;
    if (yielded !== null) {
      add(inside, "yieldsValue", funcKey, valueKey(inside, yielded));
    }
    const callee = type === "call" ? calleeKey(inside, child) : null;
    if (callee !== null) {
      add(inside, "bodyCalls", funcKey, callee);
      add(inside, "makesCall", funcKey, nodeId(inside.filePath, child));
    }
    if (type === "assignment" && receiver !== null) {
      collectReceiverProperty(inside, child, receiver, body, stores);
    }
    emitExpressionFact(inside, child, type);
  };
  // A lambda's body is one expression rather than a block, and the walk
  // below reaches only that expression's children. That expression is
  // what the lambda returns.
  if (fn.type === "lambda") {
    add(inside, "returnsValue", funcKey, valueKey(inside, body));
    statesReturn = true;
    visit(body, body.type);
  }
  walkExpressions(inside, body, visit);
  emitReceiverStores(inside, funcKey, body, stores);
  emitNamedStores(inside);

  if (!statesReturn) {
    emitReturnAnnotation(emitter, fn, funcKey);
  }
  emitReturnName(emitter, fn, funcKey);
  if (fn.type !== "lambda") {
    emitBodyCallPositions(emitter, funcKey, children(body));
  }

  return funcKey;
}

/** The statements that run what is written under them in place, one branch or another. */
const BRANCHING_STATEMENTS: ReadonlySet<string> = new Set([
  "if_statement",
  "elif_clause",
  "else_clause",
  "try_statement",
  "except_clause",
  "except_group_clause",
  "finally_clause",
  "with_statement",
]);

/** A call written as a statement, and whether it is written inside another statement of the body. */
interface StatementCall {
  readonly call: PyNode;
  readonly nested: boolean;
}

/**
 * The calls written as statements among `statements`, in order, through
 * the branches of an `if`, a `try` or a `with` and not into a nested
 * function or class. A call reached through one of those is nested.
 */
function callStatementsIn(
  statements: readonly PyNode[],
  nested = false,
): StatementCall[] {
  return statements.flatMap((statement) => {
    const [only, ...more] = children(statement);
    if (statement.type === "expression_statement") {
      return only?.type === "call" && more.length === 0
        ? [{ call: only, nested }]
        : [];
    }
    if (!BRANCHING_STATEMENTS.has(statement.type)) {
      return [];
    }
    return children(statement).flatMap((part) => {
      if (part.type === "block") {
        return callStatementsIn(children(part), true);
      }
      return BRANCHING_STATEMENTS.has(part.type)
        ? callStatementsIn([part], true)
        : [];
    });
  });
}

/**
 * `bodyCallAt` for each call written as a statement among `statements`,
 * which the function, class or module at `ownerKey` runs in that order,
 * and `nestedBodyCall` for each one written inside another statement.
 */
function emitBodyCallPositions(
  emitter: Emitter,
  ownerKey: string,
  statements: readonly PyNode[],
): void {
  callStatementsIn(statements).forEach(({ call, nested }, position) => {
    const callKey = nodeId(emitter.filePath, call);
    add(emitter, "bodyCallAt", ownerKey, String(position), callKey);
    if (nested) {
      add(emitter, "nestedBodyCall", callKey);
    }
  });
}

/**
 * What a function's signature says it gives back, read only when its
 * body stated nothing, so a caller never gets two different results for
 * one function. The name is bound in the scope around the function.
 */
function emitReturnAnnotation(
  emitter: Emitter,
  fn: PyNode,
  funcKey: string,
): void {
  const annotated = returnedClass(field(fn, "return_type") ?? undefined);
  if (annotated === null) {
    return;
  }
  const classKey = classReferenceKey(emitter, annotated);
  if (classKey !== null) {
    add(emitter, "returnsClass", funcKey, classKey);
  }
}

/**
 * The name a function's return annotation is written under, whatever its
 * body returns. A method that says it returns `Query` and builds one
 * itself is how a pack finds a query that starts in the project.
 */
function emitReturnName(emitter: Emitter, fn: PyNode, funcKey: string): void {
  const annotation = field(fn, "return_type");
  const written = annotation === null ? null : typeNameOf(annotation);
  if (written !== null) {
    add(emitter, "returnsNamed", funcKey, written);
  }
}

/** One `self.name = value` or `job.name = value`, with what orders it against the others in the body. */
interface ReceiverWrite {
  write: NameWrite;
  /** The property as the source writes it, `self.name`, so reads of it can be matched against it. */
  spelling: string;
  at: PyNode;
  /** Whether the write is a direct statement of the method's own statement list. */
  direct: boolean;
}

/**
 * `self.name = value` inside a method, kept until the body has been read
 * so two writes to one name settle against each other.
 */
function collectReceiverProperty(
  emitter: Emitter,
  assignment: PyNode,
  receiver: MethodReceiver,
  body: PyNode,
  stores: Map<string, ReceiverWrite[]>,
): void {
  const left = field(assignment, "left");
  const right = field(assignment, "right");
  if (left === null || right === null || left.type !== "attribute") {
    return;
  }

  const object = field(left, "object");
  const property = field(left, "attribute");
  if (
    object?.type !== "identifier" ||
    object.text !== receiver.name ||
    property === null
  ) {
    return;
  }
  emitter.placedWrites.add(nodeId(emitter.filePath, assignment));
  const written = stores.get(property.text) ?? [];
  written.push({
    write: describeWrite(emitter, { value: right, given: null }, property.text),
    spelling: left.text,
    at: left,
    direct: isDirectStatement(assignment, body),
  });
  stores.set(property.text, written);
}

/**
 * What each property a method writes ends up with. Writes the body runs
 * one after another settle on the last; anything a branch or a loop
 * decides gives one value per write, and a reader that needs a single
 * answer sees more than one source.
 */
function emitReceiverStores(
  emitter: Emitter,
  funcKey: string,
  body: PyNode,
  stores: ReadonlyMap<string, ReceiverWrite[]>,
): void {
  for (const [name, writes] of stores) {
    const spelling = writes[0]?.spelling ?? name;
    const described = writes.map((written) => written.write);
    const settled = valueLeftByWrites(
      described,
      writesRunInOrder(body, spelling, writes, ATTRIBUTE_READS),
    );
    const isStated = (write: NameWrite): boolean =>
      settled === null ? !write.narrowsName : write.value === settled;
    const stated =
      settled === null
        ? described.flatMap((write) =>
            write.value !== null && isStated(write) ? [write.value] : [],
          )
        : [settled];
    for (const value of stated) {
      add(emitter, "storesProperty", funcKey, name, value, RECEIVER_STORE_NAME);
    }
    const object =
      writes[0] === undefined ? null : field(writes[0].at, "object");
    if (object !== null) {
      emitUnplacedWrites(
        emitter,
        valueKey(emitter, object),
        name,
        described,
        isStated,
      );
    }
  }
}

/**
 * `job.retries = 3`, in a body that declares `job`, noted for
 * `emitNamedStores`. A write through `self` is the method's own store.
 */
function collectNamedWrite(emitter: Emitter, assignment: PyNode): void {
  const collected = emitter.namedWrites;
  const left = field(assignment, "left");
  const right = field(assignment, "right");
  if (collected === null || left?.type !== "attribute" || right === null) {
    return;
  }
  const object = field(left, "object");
  const property = field(left, "attribute");
  if (
    object?.type !== "identifier" ||
    property === null ||
    !collected.declares(object.text)
  ) {
    return;
  }
  emitter.placedWrites.add(nodeId(emitter.filePath, assignment));
  const { filePath, enclosing } = emitter;
  const key = `${nameKey(filePath, enclosing, object.text)} ${property.text}`;
  const group = collected.byProperty.get(key) ?? {
    property: property.text,
    writes: [],
  };
  group.writes.push({
    objectKey: valueKey(emitter, object),
    write: describeWrite(emitter, { value: right, given: null }, property.text),
    spelling: left.text,
    at: left,
    direct: isDirectStatement(assignment, collected.body),
  });
  collected.byProperty.set(key, group);
}

/**
 * What each property a body writes through a name ends up with. It is
 * stated only when the writes settle the way a reassigned name's do,
 * since a rule cannot tell a read before the write from one after it.
 */
function emitNamedStores(emitter: Emitter): void {
  const collected = emitter.namedWrites;
  if (collected === null) {
    return;
  }
  for (const group of collected.byProperty.values()) {
    const spelling = group.writes[0]?.spelling ?? group.property;
    const described = group.writes.map((written) => written.write);
    const settled = valueLeftByWrites(
      described,
      writesRunInOrder(collected.body, spelling, group.writes, ATTRIBUTE_READS),
    );
    for (const { write, objectKey } of group.writes) {
      if (write.value !== null) {
        add(
          emitter,
          "storesProperty",
          objectKey,
          group.property,
          write.value,
          write.value === settled ? NAMED_STORE_NAME : UNPLACED_STORE_NAME,
        );
      }
    }
  }
}

/**
 * What an assignment gives its name. `Annotated[T, ...]` is `T` with
 * metadata beside it, so `SessionDep = Annotated[Session, Depends(get_db)]`
 * gives the name `Session`, and a handler declared `db: SessionDep` is
 * read as one declared `db: Session`.
 */
function assignedValue(right: PyNode): PyNode {
  if (right.type !== "subscript") {
    return right;
  }
  const outer = field(right, "value");
  const first = fields(right, "subscript")[0];
  return outer?.text === "Annotated" && first !== undefined ? first : right;
}

/** The side of `Item | None` that is not None, or null when neither side is None. */
function sideBesidesNone(node: PyNode): PyNode | null {
  const left = field(node, "left");
  const right = field(node, "right");
  if (right?.type === "none") {
    return left;
  }
  if (left?.type === "none") {
    return right;
  }
  return null;
}

/**
 * The class an annotation is about, with the wrappers an ORM writes a
 * relationship inside taken off: `list[Item]`, `Optional[Item]`,
 * `Mapped[list["Item"]]` and `Item | None` are each about Item. A
 * forward reference comes back as the string it is written as.
 */
function annotatedClass(node: PyNode | undefined): PyNode | null {
  if (node === undefined) {
    return null;
  }
  if (node.type === "identifier" || node.type === "string") {
    return node;
  }
  if (node.type === "type") {
    return annotatedClass(children(node)[0]);
  }
  if (node.type === "generic_type") {
    const parameter = children(node).find(
      (child) => child.type === "type_parameter",
    );
    return annotatedClass(
      parameter === undefined ? undefined : children(parameter)[0],
    );
  }
  if (node.type === "binary_operator") {
    return annotatedClass(sideBesidesNone(node) ?? undefined);
  }
  return null;
}

/**
 * The generics a return annotation is read through. Everything else,
 * `list[Item]` included, hands the caller the container rather than the
 * Item, so the annotation says nothing about what a method call on the
 * result would find.
 */
const RETURN_WRAPPERS = new Set(["Optional", "Awaitable"]);

/**
 * The class a return annotation is about, or null when the annotation is
 * about no single class. A dotted name comes back as the attribute so
 * the caller can read its text, and a forward reference as the string.
 */
function returnedClass(node: PyNode | undefined): PyNode | null {
  if (node === undefined) {
    return null;
  }
  if (
    node.type === "identifier" ||
    node.type === "attribute" ||
    node.type === "string"
  ) {
    return node;
  }
  if (node.type === "type") {
    return returnedClass(children(node)[0]);
  }
  if (node.type === "generic_type") {
    return returnedClass(unwrappedReturnParameter(node));
  }
  if (node.type === "binary_operator") {
    return returnedClass(sideBesidesNone(node) ?? undefined);
  }
  return null;
}

/** What `Optional[Item]` and `Awaitable[Item]` are about; nothing for any other generic. */
function unwrappedReturnParameter(generic: PyNode): PyNode | undefined {
  const base = children(generic)[0];
  if (base === undefined || !RETURN_WRAPPERS.has(base.text)) {
    return undefined;
  }
  const parameter = children(generic).find(
    (child) => child.type === "type_parameter",
  );
  return parameter === undefined ? undefined : children(parameter)[0];
}

/**
 * The key a reference to a class joins on. A forward reference in quotes
 * gets the key the same name written bare would have, so the imports
 * behind it settle it the same way.
 */
function classReferenceKey(emitter: Emitter, node: PyNode): string | null {
  if (node.type === "identifier") {
    return valueKey(emitter, node);
  }
  const written = stringLiteralValue(node);
  if (written === null) {
    return null;
  }
  return nameKey(emitter.filePath, emitter.enclosing, written);
}

/** The first argument a call is given by position, or null when everything it is given is a keyword. */
function firstPositional(call: PyNode): PyNode | null {
  const args = field(call, "arguments");
  for (const argument of args === null ? [] : children(args)) {
    if (argument.type !== "keyword_argument") {
      return argument;
    }
  }
  return null;
}

/** The class a field is about: its annotation, or the class the call is given. */
function fieldClassKey(
  emitter: Emitter,
  assignment: PyNode,
  call: PyNode,
): string | null {
  const annotation = field(assignment, "type");
  const annotated = annotation === null ? null : annotatedClass(annotation);
  if (annotated !== null) {
    return classReferenceKey(emitter, annotated);
  }
  const first = firstPositional(call);
  return first === null ? null : classReferenceKey(emitter, first);
}

/**
 * A class-body field assigned from a call, with the callee and the class
 * the field refers to. A pack declares which callees make a field an
 * association and the rules do the matching, so this records every one.
 */
function emitFieldCall(
  emitter: Emitter,
  classKey: string,
  name: string,
  assignment: PyNode,
  value: PyNode,
): void {
  if (value.type !== "call") {
    return;
  }
  const callee = field(value, "function");
  const target =
    callee === null ? null : fieldClassKey(emitter, assignment, value);
  if (callee === null || target === null) {
    return;
  }
  add(emitter, "fieldCall", classKey, name, valueKey(emitter, callee), target);
}

/** The declaration a class-body statement makes, under whatever the grammar wraps it in. */
function declaredBy(statement: PyNode): PyNode {
  if (statement.type === "decorated_definition") {
    return field(statement, "definition") ?? statement;
  }
  if (statement.type === "expression_statement") {
    return children(statement)[0] ?? statement;
  }
  return statement;
}

/**
 * What a class body declares under a name: a method, or a class declared
 * inside another class. Null for anything else, which the class puts no
 * property under.
 */
function declaredMemberKey(
  emitter: Emitter,
  member: PyNode,
  classKey: string,
): string | null {
  if (member.type === "class_definition") {
    return emitClassFacts(emitter, member);
  }
  if (isFunction(member)) {
    return emitFunctionFacts(emitter, member, classKey);
  }
  return null;
}

/**
 * The name a base is written as, for the ones a pack can match on: a
 * plain name and a dotted one. A class list can also contain
 * `table=True` or a generic's subscript, which nobody extends.
 */
function writtenBaseName(base: PyNode): string | null {
  return base.type === "identifier" || base.type === "attribute"
    ? base.text
    : null;
}

/**
 * How a class-body assignment is recorded. `TABLE = "orders"` is one
 * value every instance shares. `name: str = "x"` is a field default in
 * a dataclass, a pydantic model or an attrs class, and the constructor
 * those libraries generate lets each construction give its own. On a
 * plain class it is shared like `TABLE`, and the rules read it that way
 * once `plainClass` and `extendsOnly` show the class is plain.
 */
function classBodyValueRelation(assignment: PyNode): string {
  return field(assignment, "type") === null || isNeverAField(assignment)
    ? "holdsProperty"
    : "declaresDefault";
}

/** Whether an annotated assignment is shared all the same: a `ClassVar`, or a name such as `__tablename__`. */
function isNeverAField(assignment: PyNode): boolean {
  const annotation = field(assignment, "type");
  const name = field(assignment, "left")?.text ?? "";
  return (
    (annotation !== null && typeNameOf(annotation) === "ClassVar") ||
    (name.startsWith("__") && name.endsWith("__"))
  );
}

/** The base Python gives a class written without one. */
const IMPLICIT_BASE = "object";

/**
 * Records a class that nothing can generate a constructor for, when its
 * own statement shows that. Any decorator could be `@dataclass` under
 * another name, and a keyword such as `metaclass=` or a second base
 * could come from a library that builds one, so each of those leaves the
 * class unrecorded. A single base is left to the rules, which can tell
 * whether it is a plain class of the project's own.
 */
function emitPlainness(emitter: Emitter, cls: PyNode, classKey: string): void {
  if (cls.parent?.type === "decorated_definition") {
    return;
  }

  const written = classBases(cls).filter((base) => base.type !== "comment");
  const [only] = written;
  if (only === undefined) {
    add(emitter, "plainClass", classKey);
    return;
  }

  if (written.length > 1 || writtenBaseName(only) === null) {
    return;
  }

  if (only.type === "identifier" && only.text === IMPLICIT_BASE) {
    add(emitter, "plainClass", classKey);
    return;
  }

  add(emitter, "extendsOnly", classKey, valueKey(emitter, only));
}

/**
 * A class is recorded as an object containing its methods, the same as an
 * object literal, so a method read off an instance resolves to the one the
 * class declares.
 */
function emitClassFacts(emitter: Emitter, cls: PyNode): string {
  const classKey = nodeId(emitter.filePath, cls);
  add(emitter, "objectValue", classKey);

  for (const base of classBases(cls)) {
    add(emitter, "extends", classKey, valueKey(emitter, base));
    const written = writtenBaseName(base);
    if (written !== null) {
      add(emitter, "extendsNamed", classKey, written);
    }
  }
  emitPlainness(emitter, cls, classKey);

  const body = field(cls, "body");
  const statements = body === null ? [] : children(body);
  const accessed = accessorNames(statements);
  for (const statement of statements) {
    const member = declaredBy(statement);
    if (member.type === "assignment") {
      const left = field(member, "left");
      const right = field(member, "right");
      if (left !== null && right !== null && left.type === "identifier") {
        add(
          emitter,
          classBodyValueRelation(member),
          classKey,
          left.text,
          valueKey(emitter, right),
        );
        emitDispatchedName(emitter, left.text);
        emitFieldCall(emitter, classKey, left.text, member, right);
      }
      continue;
    }
    const memberKey = declaredMemberKey(emitter, member, classKey);
    if (memberKey !== null) {
      emitDecoratedWith(emitter, statement, memberKey);
    }
    const name = field(member, "name");
    if (memberKey !== null && name !== null) {
      const part = accessorPart(statement, accessed);
      for (const held of readUnderName(emitter, part, memberKey)) {
        add(emitter, "holdsProperty", classKey, name.text, held);
      }
      emitDispatchedName(emitter, name.text);
      // A read of the name gives what the getter returns, so the getter
      // itself is not under the name, and its writes to the receiver
      // reach the class through this instead.
      if (part === "getter") {
        add(emitter, "getterOf", classKey, name.text, memberKey);
      }
      if (name.text === INIT_METHOD) {
        add(emitter, "initializes", classKey, memberKey);
      }
    }
  }
  emitBodyCallPositions(emitter, classKey, statements);
  emitClassNames(emitter, cls);

  return classKey;
}

/**
 * What the rest of a class body gets when it reads a name the body wrote.
 * A name written twice has every value, since nothing here knows which
 * write a read comes after. Most names of a class have no such read.
 */
function emitClassNames(emitter: Emitter, cls: PyNode): void {
  const all = classWritesOf(cls);
  const targets = [...all.values()].flat().map(({ target }) => target.id);
  const mentioned = namesOutsideFunctions(cls, new Set(targets));
  for (const [name, writes] of all) {
    if (!mentioned.has(name)) {
      continue;
    }
    const key = ownedKey(emitter.filePath, cls, name);
    const [first] = writes;
    const value =
      first?.direct === true && writes.length === 1
        ? describeWrite(emitter, first, name).value
        : null;
    if (value !== null) {
      add(emitter, "binds", key, value);
      continue;
    }
    emitCandidates(emitter, key, name, writes);
    const isAlwaysWritten = writes.some(({ direct }) => direct);
    if (!isAlwaysWritten && emitter.moduleNames().has(name)) {
      add(emitter, "mayHold", key, nameId(emitter.filePath, name));
    }
  }
}

/** The names a class body has in it, apart from these nodes and what a function or a class in it runs later. */
function namesOutsideFunctions(
  cls: PyNode,
  apartFrom: ReadonlySet<number>,
): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: PyNode): void => {
    if (node.type === "identifier" && !apartFrom.has(node.id)) {
      names.add(node.text);
    }
    const opensScope = FUNCTION_TYPES.has(node.type) || isClass(node);
    const body = opensScope ? field(node, "body") : null;
    for (const child of children(node)) {
      if (child.id !== body?.id) {
        visit(child);
      }
    }
  };
  children(field(cls, "body")).forEach(visit);
  return names;
}

/**
 * Python renames a `__name` written in a class body to one only that
 * class has, so a subclass's `__name` never overrides it. A dunder such
 * as `__init__` keeps its name.
 */
function emitDispatchedName(emitter: Emitter, name: string): void {
  if (!name.startsWith("__") || name.endsWith("__")) {
    add(emitter, "dispatchedName", name);
  }
}

/** The decorators that make a def a property, as the source spells them. */
const PROPERTY_DECORATORS = new Set([
  "@property",
  "@cached_property",
  "@functools.cached_property",
]);

/** `@name.setter` and its siblings, on the def that replaces one part of a property. */
const ACCESSOR_PART = /^@(\w+)\.(setter|deleter|getter)$/;

function decoratorsOf(statement: PyNode): string[] {
  return statement.type === "decorated_definition"
    ? children(statement)
        .filter((child) => child.type === "decorator")
        .map((child) => child.text)
    : [];
}

/**
 * Each name a def in the class body writes a setter, deleter or getter
 * for. A getter under a decorator the adapter does not know, such as a
 * library's own kind of property, is still a getter when a setter for
 * its name follows it.
 */
function accessorNames(statements: readonly PyNode[]): Set<string> {
  const names = new Set<string>();
  for (const statement of statements) {
    for (const decorator of decoratorsOf(statement)) {
      const part = ACCESSOR_PART.exec(decorator);
      if (part?.[1] !== undefined) {
        names.add(part[1]);
      }
    }
  }
  return names;
}

/** Which part of a property a def in the class body is, or null for a plain method. */
function accessorPart(
  statement: PyNode,
  accessed: ReadonlySet<string>,
): "getter" | "setter" | "deleter" | null {
  const decorators = decoratorsOf(statement);
  const part = decorators
    .map((decorator) => ACCESSOR_PART.exec(decorator)?.[2])
    .find((found) => found !== undefined);
  if (part === "setter" || part === "deleter") {
    return part;
  }
  const name = field(declaredBy(statement), "name")?.text ?? "";
  const getter =
    part === "getter" ||
    accessed.has(name) ||
    decorators.some((decorator) => PROPERTY_DECORATORS.has(decorator));
  return getter ? "getter" : null;
}

/**
 * What a read of a def's name finds on the class. For a plain method that
 * is the function. Reading a property runs its getter, so a read finds
 * what the getter returns, and never the setter or the deleter.
 */
function readUnderName(
  emitter: Emitter,
  part: ReturnType<typeof accessorPart>,
  funcKey: string,
): string[] {
  if (part === null) {
    return [funcKey];
  }
  if (part !== "getter") {
    return [];
  }
  return emitter.db
    .lookup("returnsValue", 0, funcKey)
    .map((row) => String(row[1]));
}

/**
 * Every definition written in a scope, each emitted in its own right. The
 * walk stops at one rather than descending, so what is written inside it
 * belongs to it.
 */
function emitNestedDefinitions(emitter: Emitter, node: PyNode): void {
  for (const child of children(node)) {
    const type = child.type;
    if (type === "decorated_definition") {
      emitDecoratorCalls(emitter, child);
    }
    if (FUNCTION_TYPES.has(type)) {
      emitFunctionFacts(emitter, child);
      if (emitter.enclosing !== null) {
        emitContainedFunction(emitter, emitter.enclosing.funcKey, child);
      }
      continue;
    }
    if (type === "class_definition") {
      emitClassFacts(emitter, child);
      continue;
    }
    emitNestedDefinitions(emitter, child);
  }
}

/**
 * A function written in another one's body. A lambda's calls count as
 * the outer body's in its summary, so it says it runs inline.
 */
function emitContainedFunction(
  emitter: Emitter,
  outerKey: string,
  fn: PyNode,
): void {
  const fnKey = nodeId(emitter.filePath, fn);
  add(emitter, "containsFn", outerKey, fnKey);
  if (runsInline(fn)) {
    add(emitter, "inlineFn", fnKey);
  }
}

/**
 * A decorator calls its expression with the definition under it, so
 * `@register("created")` over `def on_created` is
 * `register("created")(on_created)`, and a registry the decorator fills
 * finds the function the way it finds one passed by name. Decorators
 * apply from the bottom up, each to what the one below it gave back.
 */
function emitDecoratorCalls(emitter: Emitter, decorated: PyNode): void {
  const { definition, decorators } = stripDecorators(decorated);
  let applied = nodeId(emitter.filePath, definition);
  emitDecoratedWith(emitter, decorated, applied);
  for (const decorator of [...decorators].reverse()) {
    const [expression] = children(decorator);
    if (expression === undefined) {
      continue;
    }
    const callKey = nodeId(emitter.filePath, decorator);
    addCall(emitter, callKey, valueKey(emitter, expression));
    add(emitter, "callArg", callKey, "0", applied);
    applied = callKey;
  }
}

/**
 * Each decorator a definition is written under, by its expression. The
 * calls above nest one decorator inside the next, so they cannot say
 * which definition a decorator is over.
 */
function emitDecoratedWith(
  emitter: Emitter,
  statement: PyNode,
  definitionKey: string,
): void {
  for (const decorator of stripDecorators(statement).decorators) {
    const [expression] = children(decorator);
    if (expression !== undefined) {
      add(
        emitter,
        "decoratedWith",
        definitionKey,
        valueKey(emitter, expression),
      );
    }
  }
}

/** What a write gives, for a write to a property as well as one to a name. */
type WrittenValue = Pick<RawWrite, "value" | "given" | "taken">;

/** What a scope's own statements write, and which names are local to it. */
interface ScopeReading {
  /** The statement list the writes were read from, or null for a scope with no block. */
  bodyOwner: PyNode | null;
  /** The writes to each name, in source order. */
  writes: Map<string, RawWrite[]>;
  /** Names bound in this scope. A read of one of them is keyed to this scope. */
  locals: Set<string>;
  /** Names a `global` statement sends to the module scope. */
  globals: Set<string>;
  /** Names an import in this scope sets, which `writes` leaves out. */
  imports: ReadonlySet<string>;
  /** `cache[key] = value` writes through `cache`: the names written through, each with where. */
  writesThrough: Map<string, PyNode[]>;
}

/** Reading a function costs a walk of its body, and every caller asking for a key inside it wants the same answer. */
const readingsByTree: RememberedByTree<ScopeReading> = new WeakMap();

/** The function whose scope a name read here belongs to, or null for the module's and for one of a class body. */
export function functionBinding(name: PyNode): PyNode | null {
  return classBinding(name) === null
    ? functionOwning(name.text, scopeOfName(name))
    : null;
}

/** The class whose body has the name read here for itself, or the comprehension in that body, or null. */
function classBinding(name: PyNode): PyNode | null {
  const around = innerBinding(name);
  return around?.type === "for_statement" ? null : around;
}

/** The nearest function that has the name for its own, from `scope` outwards, or null for the module. */
function functionOwning(name: string, scope: PyNode | null): PyNode | null {
  for (let fn = scope; fn !== null; fn = scopeOfName(fn)) {
    const reading = scopeReadingOf(fn);
    if (reading.globals.has(name)) {
      return null;
    }
    if (reading.locals.has(name)) {
      return fn;
    }
  }
  return null;
}

/** Whether a name read in this function is its own or the module's, rather than one a function around it binds. */
export function bindsName(fn: PyNode, name: string): boolean {
  const reading = scopeReadingOf(fn);
  return reading.locals.has(name) || reading.globals.has(name);
}

/** Whether a function writes a name, its own or, through `nonlocal`, one a function around it binds. */
export function writesName(fn: PyNode, name: string): boolean {
  return scopeReadingOf(fn).writes.has(name);
}

/** Whether a function writes through a name, as `cache[key] = value` does. */
export function writesThroughName(fn: PyNode, name: string): boolean {
  return scopeReadingOf(fn).writesThrough.has(name);
}

/** The names a function sets to the value of another, as `box = cache` sets `box`. */
export function namesSetTo(fn: PyNode, name: string): string[] {
  const reading = scopeReadingOf(fn);
  return [...reading.writes]
    .filter(
      ([local, writes]) =>
        local !== name &&
        reading.locals.has(local) &&
        writes.some(
          (write) =>
            write.value?.type === "identifier" && write.value.text === name,
        ),
    )
    .map(([local]) => local);
}

/** The values a function's own statements set a name to, each null where the write states none, as a loop's target does. */
export function valuesSetTo(fn: PyNode, name: string): (PyNode | null)[] {
  return (scopeReadingOf(fn).writes.get(name) ?? []).map(
    (write) => write.value,
  );
}

/**
 * What a local read here was set to, when one statement of its function
 * sets it. Null for a parameter, which starts with the caller's value,
 * and for a name a `global` or `nonlocal` lets other functions set.
 */
export function onlyValueSetTo(name: PyNode): PyNode | null {
  const fn = enclosingFunction(name);
  if (fn === null || functionBinding(name)?.id !== fn.id) {
    return null;
  }
  const values = valuesSetTo(fn, name.text);
  const [only] = values;
  if (only === undefined || only === null || values.length > 1) {
    return null;
  }
  return isWrittenInside(fn, name.text) ? null : only;
}

/**
 * `body` is the function's body when the caller has already read it. The
 * caller's walks then reuse the children this reading fetched off the tree.
 */
function scopeReadingOf(fn: PyNode, given?: PyNode | null): ScopeReading {
  return rememberedFor(readingsByTree, fn, () => {
    const body = given === undefined ? field(fn, "body") : given;
    return readScope(
      body !== null && body.type === "block" ? body : null,
      boundParameterNames(fn),
    );
  });
}

/** What was read about each function, for as long as its file's tree is kept. */
type RememberedByTree<Read> = WeakMap<object, Map<number, Read>>;

function rememberedFor<Read>(
  byTree: RememberedByTree<Read>,
  fn: PyNode,
  read: () => Read,
): Read {
  const tree: object = fn.tree;
  const byNode = byTree.get(tree) ?? new Map<number, Read>();
  byTree.set(tree, byNode);
  const remembered = byNode.get(fn.id);
  if (remembered !== undefined) {
    return remembered;
  }
  const found = read();
  byNode.set(fn.id, found);
  return found;
}

const moduleReadings = new WeakMap<object, ScopeReading>();

/** What the statements of a module write, outside any function or class. */
function moduleReadingOf(root: PyNode): ScopeReading {
  let reading = moduleReadings.get(root.tree);
  if (reading === undefined) {
    reading = readScope(root, []);
    moduleReadings.set(root.tree, reading);
  }
  return reading;
}

/** What the names of a file have. */
interface NamesOfTree {
  /** Every name the file writes, by its key. */
  readonly written: ReadonlyMap<string, WrittenName>;
  readonly rewritten: RewrittenNames | null;
  /** The key of the value of each local whose reads have that one, by the local's own key. */
  readonly keyOfValue: ReadonlyMap<string, string>;
  /** What those locals are called, by the key of the value. */
  readonly localWithValue: ReadonlyMap<string, string>;
}

/** Kept for each file of a tree, since the key of every name asks. */
const namesByTree = new WeakMap<object, Map<string, NamesOfTree>>();

function namesOf(filePath: string, { rootNode }: PyNode["tree"]): NamesOfTree {
  let byPath = namesByTree.get(rootNode.tree);
  if (byPath === undefined) {
    byPath = new Map();
    namesByTree.set(rootNode.tree, byPath);
  }
  let found = byPath.get(filePath);
  if (found === undefined) {
    const [functions, imports] = functionsAndImportsIn(rootNode);
    const written = writtenNamesIn(filePath, rootNode, functions);
    const rewritten = rewrittenNamesIn(rootNode, {
      path: filePath,
      imports,
      written: [...written.values()],
      keyAt: (at) => nodeId(filePath, at),
      keepsEveryRead: treesWithEveryName.has(rootNode.tree),
      stored: storedNames.get(rootNode.tree) ?? null,
    });
    const importedInside = importedNamesIn(
      imports.filter((one) => enclosingFunction(one) !== null),
    );
    const keyOfValue = new Map<string, string>();
    const localWithValue = new Map<string, string>();
    for (const name of written.values()) {
      const value = importedInside.has(name.name) ? null : valueInPlaceOf(name);
      if (value !== null) {
        const key = nodeId(filePath, value);
        keyOfValue.set(name.key, key);
        localWithValue.set(key, name.name);
      }
    }
    found = { written, rewritten, keyOfValue, localWithValue };
    byPath.set(filePath, found);
  }
  return found;
}

const FUNCTIONS_AND_IMPORTS = [
  ...FUNCTION_TYPES,
  "import_statement",
  "import_from_statement",
];

/** Every function and every import of a file, found in one look at its nodes. */
function functionsAndImportsIn(root: PyNode): [PyNode[], PyNode[]] {
  const functions: PyNode[] = [];
  const imports: PyNode[] = [];
  for (const node of root.descendantsOfType(FUNCTIONS_AND_IMPORTS)) {
    (isFunction(node) ? functions : imports).push(node);
  }
  return [functions, imports];
}

export const rewrittenNamesOf = (
  filePath: string,
  tree: PyNode["tree"],
): RewrittenNames | null => namesOf(filePath, tree).rewritten;

const storedNames = new WeakMap<object, StoredNames | null>();

/** Gives a tree what the cache has from an earlier run over the same text. */
export function useStoredNames(
  { rootNode }: PyNode["tree"],
  names: StoredNames | null,
): void {
  storedNames.set(rootNode.tree, names);
}

/** What `useStoredNames` takes in the next run, or null for a file where no name is written more than once. */
export const namesToStore = (
  filePath: string,
  tree: PyNode["tree"],
): StoredNames | null =>
  rewrittenNamesOf(filePath, tree)?.reads.toStore() ?? null;

const treesWithEveryName = new WeakSet<object>();

/** Gives every local of a tree its own key and a `binds`, for a reader that wants to show the step through the name. */
export function keepEveryName({ rootNode }: PyNode["tree"]): void {
  treesWithEveryName.add(rootNode.tree);
}

/** The write that gives a local its value, when nothing else gives the name one. */
function onlyWriteOf({
  owner,
  parameter,
  writes,
  inComprehensions,
}: WrittenName): RawWrite | null {
  const [write = null, ...more] = [...writes, ...inComprehensions];
  return owner === null || parameter !== null || more.length > 0 ? null : write;
}

/**
 * The value whose key the reads of a local have, as in `case = get(id)`, or
 * null for a local that keeps a key of its own. One with a type keeps it
 * because the type is a fact about the name, and `kept = case` keeps it so
 * that a reader can still say `kept`.
 */
function valueInPlaceOf(name: WrittenName): PyNode | null {
  const write = onlyWriteOf(name);
  const statement = write?.target.parent ?? null;
  const value = write?.value ?? null;
  return value === null ||
    value.type === "identifier" ||
    statement?.type !== "assignment" ||
    field(statement, "type") !== null ||
    field(statement, "right")?.id !== value.id ||
    treesWithEveryName.has(value.tree.rootNode.tree)
    ? null
    : value;
}

/** The key of a name in the function that binds it, which is the key of its value when it never has another one. */
function localKey(
  filePath: string,
  { funcKey, tree }: FunctionScope,
  name: string,
): string {
  const own = `${funcKey}#${name}`;
  return namesOf(filePath, tree).keyOfValue.get(own) ?? own;
}

/** What the local is called whose reads have this key, `app` for the key of the call in `app = FastAPI()`. */
export function localWithValue(
  filePath: string,
  tree: PyNode["tree"],
  key: string,
): string | null {
  return namesOf(filePath, tree).localWithValue.get(key) ?? null;
}

/** The key of each local that one write gives this value. */
export function localsGiven(filePath: string, value: PyNode): string[] {
  const { written, keyOfValue } = namesOf(filePath, value.tree);
  return [...written.values()]
    .filter((name) => onlyWriteOf(name)?.value?.id === value.id)
    .map(({ key }) => keyOfValue.get(key) ?? key);
}

/** The key of what a rewritten name has where this reads it, or null for any other node. */
function rewrittenReadKey(filePath: string, name: PyNode): string | null {
  const rewritten = rewrittenNamesOf(filePath, name.tree);
  return rewritten?.texts.has(name.text) === true
    ? rewritten.reads.keyOf(nodeId(filePath, name))
    : null;
}

/**
 * Where a read may have got its value, for a name written more than once,
 * as `Lowering.writesBehind` asks. A write that no run goes through is
 * given as the read itself, such as the one a comprehension makes.
 */
export function writesBehind(
  filePath: string,
  name: PyNode,
): WritesBehind<PyNode> | null {
  // No run goes through the statements of a class, or through an import.
  if (classBinding(name) !== null || isImportOverVariable(name)) {
    return { writes: [name], parameter: null };
  }
  const rewritten = rewrittenNamesOf(filePath, name.tree);
  if (rewritten?.texts.has(name.text) !== true) {
    return null;
  }
  const read = nodeId(filePath, name);
  const { names, reads } = rewritten;
  const found = names.get(reads.nameOf(read) ?? "");
  const points = writesBehindRead(reads.points, read) ?? [];
  if (found === undefined || points.length === 0) {
    return null;
  }

  const targets = new Map(
    found.writes.map(({ target }) => [nodeId(filePath, target), target]),
  );
  // What a caller passes is a write with the name's own key.
  const { key, parameter } = found;
  return {
    writes: points
      .filter((point) => point !== key)
      .map((point) => targets.get(point) ?? name),
    parameter: points.includes(key) ? parameter : null,
  };
}

/**
 * Whether a name is one that a function around it imports, over a variable
 * of the module with the same text. The facts have one key for both, so
 * they can't say which of the two a read gets. A name that the function
 * assigns as well, as in a `try` around the import, isn't counted.
 */
export function isImportOverVariable(name: PyNode): boolean {
  if (
    name.type !== "identifier" ||
    !moduleReadingOf(name.tree.rootNode).writes.has(name.text)
  ) {
    return false;
  }
  for (let fn = scopeOfName(name); fn !== null; fn = scopeOfName(fn)) {
    const { globals, imports, locals } = scopeReadingOf(fn);
    if (globals.has(name.text) || locals.has(name.text)) {
      return false;
    }
    if (imports.has(name.text)) {
      return true;
    }
  }
  return false;
}

/** The class, the function or the module that a name belongs to. */
export const ownerOfName = (name: PyNode): PyNode =>
  classBinding(name) ?? functionBinding(name) ?? name.tree.rootNode;

const isOfComprehension = ({ at }: RawWrite): boolean =>
  at.type === "for_in_clause";

/** Every name a file writes, whichever functions the writes are in, by its key. */
function writtenNamesIn(
  filePath: string,
  root: PyNode,
  functions: readonly PyNode[],
): ReadonlyMap<string, WrittenName> {
  const found = new Map<string, WrittenName>();
  const note = (scope: PyNode | null, reading: ScopeReading): void => {
    for (const [name, all] of reading.writes) {
      const owner = scope === null ? null : functionOwning(name, scope);
      const key = ownedKey(filePath, owner, name);
      const known = found.get(key);
      const inComprehensions = all.filter(isOfComprehension);
      const writes = all.filter(
        (write) => write.given === null && !isOfComprehension(write),
      );
      found.set(key, {
        key,
        name,
        owner,
        parameter:
          (owner === null ? [] : boundParameters(owner)).find(
            (one) => one.text === name,
          ) ?? null,
        writes: [...(known?.writes ?? []), ...writes],
        inComprehensions: [
          ...(known?.inComprehensions ?? []),
          ...inComprehensions,
        ],
      });
    }
  };
  note(null, moduleReadingOf(root));
  for (const fn of functions) {
    note(fn, scopeReadingOf(fn));
  }
  return found;
}

/** The node types of an unpacked target, as in `a, b = ...` and `for k, v in ...`. */
const TARGET_PATTERN_TYPES = new Set([
  "pattern_list",
  "tuple_pattern",
  "list_pattern",
  // `*rest`, which is written inside one of the others.
  "list_splat_pattern",
]);

/** The same for `with pool() as (conn, cursor)`, where the grammar has expressions for the parts. */
const PARTS_OF_TARGET = new Set([
  ...TARGET_PATTERN_TYPES,
  "as_pattern_target",
  "tuple",
  "list",
  "list_splat",
  "parenthesized_expression",
]);

/** Every name a target writes. */
function targetNames(target: PyNode, found: PyNode[] = []): PyNode[] {
  if (target.type === "identifier") {
    found.push(target);
    return found;
  }
  if (PARTS_OF_TARGET.has(target.type)) {
    for (const child of children(target)) {
      targetNames(child, found);
    }
  }
  return found;
}

/** Where a write reader puts what it finds. */
interface WriteSink {
  bodyOwner: PyNode | null;
  record: (name: string, write: RawWrite) => void;
  recordThrough: (target: PyNode, at: PyNode) => void;
  globals: Set<string>;
  nonlocals: Set<string>;
  imports: Set<string>;
}

function readImport(node: PyNode, sink: WriteSink): void {
  for (const one of fields(node, "name")) {
    const name = field(one, "alias") ?? children(one)[0];
    if (name !== undefined) {
      sink.imports.add(name.text);
    }
  }
}

function readAssignment(node: PyNode, sink: WriteSink): void {
  const left = field(node, "left");
  const right = field(node, "right");
  /* istanbul ignore start */
  if (left === null) {
    return;
  }
  /* istanbul ignore stop */
  sink.recordThrough(left, node);
  const written = right === null ? null : assignedValue(right);
  const names = targetNames(left);
  for (const name of names) {
    sink.record(name.text, {
      // An unpacked target takes one piece of the value, and which piece
      // is not something the assignment says.
      value: names.length === 1 ? written : null,
      given: null,
      at: node,
      target: name,
      direct: isDirectStatement(node, sink.bodyOwner),
      ...(right === null ? {} : entryTaken(left, name, right)),
    });
  }
}

/** Which entry of `args` a name in `method, url = args` gets. A name after a starred one has no entry that can be counted. */
function entryTaken(
  target: PyNode,
  name: PyNode,
  list: PyNode,
): Pick<RawWrite, "taken"> {
  if (!TARGET_PATTERN_TYPES.has(target.type)) {
    return {};
  }
  const parts = children(target);
  const starred = parts.findIndex((part) => part.type === "list_splat_pattern");
  const counted = starred === -1 ? parts : parts.slice(0, starred);
  const entry = counted.findIndex((part) => part.id === name.id);
  return entry === -1 ? {} : { taken: { list, entry } };
}

function readAugmentedAssignment(node: PyNode, sink: WriteSink): void {
  const left = field(node, "left");
  if (left !== null) {
    sink.recordThrough(left, node);
  }
  if (left === null || left.type !== "identifier") {
    return;
  }
  sink.record(left.text, {
    value: null,
    given: null,
    at: node,
    target: left,
    direct: isDirectStatement(node, sink.bodyOwner),
  });
}

/** A loop target takes one element per turn, and the element is written nowhere. */
function readIterationTarget(node: PyNode, sink: WriteSink): void {
  const left = field(node, "left");
  /* istanbul ignore start */
  if (left === null) {
    return;
  }
  /* istanbul ignore stop */
  for (const name of targetNames(left)) {
    sink.record(name.text, {
      value: null,
      given: null,
      at: node,
      target: name,
      direct: false,
    });
  }
}

/** The names a `case` takes the subject apart into. No expression is one of those parts. */
function readCaseNames(node: PyNode, sink: WriteSink): void {
  const patterns = children(node).filter((one) => one.type === "case_pattern");
  for (const name of patterns.flatMap(namesBoundBy)) {
    sink.record(name.text, {
      value: null,
      given: null,
      at: node,
      target: name,
      direct: false,
    });
  }
}

/**
 * `with open(p) as fh` and `except E as err`: the construct decides what
 * the name gets. Only a pack knows whether `__enter__` returns the call's
 * own object, so this records the call and leaves that to the pack. An
 * `except` writes the clause to the name, meaning what the clause caught.
 */
function readAsPattern(node: PyNode, sink: WriteSink): void {
  // `case Point() as found` has no such field, and `readCaseNames` reads it.
  const target = field(node, "alias");
  if (target === null) {
    return;
  }
  const opened = children(node)[0];
  const handler = EXCEPT_CLAUSES.has(node.parent?.type ?? "")
    ? node.parent
    : null;
  for (const name of targetNames(target)) {
    const isWhole = target.text === name.text;
    sink.record(name.text, {
      value: handler,
      given: null,
      at: node,
      target: name,
      direct: false,
      ...(isWhole && opened?.type === "call" ? { entered: opened } : {}),
    });
  }
}

const EXCEPT_CLAUSES = new Set(["except_clause", "except_group_clause"]);

/** A walrus is written inside an expression, and a condition or a loop decides how often that expression runs. */
function readWalrus(node: PyNode, sink: WriteSink): void {
  const name = field(node, "name");
  if (name === null || name.type !== "identifier") {
    return;
  }
  sink.record(name.text, {
    value: field(node, "value"),
    given: null,
    at: node,
    target: name,
    direct: false,
  });
}

function readGlobalStatement(node: PyNode, sink: WriteSink): void {
  for (const child of children(node)) {
    if (child.type === "identifier") {
      sink.globals.add(child.text);
    }
  }
}

function readNonlocalStatement(node: PyNode, sink: WriteSink): void {
  for (const child of children(node)) {
    if (child.type === "identifier") {
      sink.nonlocals.add(child.text);
    }
  }
}

const WRITE_READERS: Record<string, (node: PyNode, sink: WriteSink) => void> = {
  assignment: readAssignment,
  augmented_assignment: readAugmentedAssignment,
  for_statement: readIterationTarget,
  for_in_clause: readIterationTarget,
  case_clause: readCaseNames,
  as_pattern: readAsPattern,
  named_expression: readWalrus,
  global_statement: readGlobalStatement,
  nonlocal_statement: readNonlocalStatement,
  import_statement: readImport,
  import_from_statement: readImport,
};

/**
 * Every write a scope's own statements make, in source order. An import is
 * left out on purpose: import facts key a name to the file wherever it is
 * written, so keying a function's import to the function would leave a
 * chain through it with nothing to join on.
 */
function readScope(
  bodyOwner: PyNode | null,
  parameterNames: readonly string[],
): ScopeReading {
  const writes = new Map<string, RawWrite[]>();
  const globals = new Set<string>();
  const nonlocals = new Set<string>();
  const imports = new Set<string>();

  const record = (name: string, write: RawWrite): void => {
    const existing = writes.get(name);
    if (existing === undefined) {
      writes.set(name, [write]);
      return;
    }
    existing.push(write);
  };
  const writesThrough = new Map<string, PyNode[]>();
  const recordThrough = (target: PyNode, at: PyNode): void => {
    for (const name of namesWrittenThrough(target)) {
      writesThrough.set(name, [...(writesThrough.get(name) ?? []), at]);
    }
  };
  const sink: WriteSink = {
    bodyOwner,
    globals,
    nonlocals,
    imports,
    record,
    recordThrough,
  };

  const visit = (node: PyNode): void => {
    const type = node.type;
    if (FUNCTION_TYPES.has(type) || type === "class_definition") {
      const name = field(node, "name");
      if (name !== null) {
        record(name.text, {
          value: node,
          given: null,
          at: node,
          target: name,
          direct: isDirectStatement(node, bodyOwner),
        });
      }
      return;
    }
    WRITE_READERS[type]?.(node, sink);
    for (const child of children(node)) {
      visit(child);
    }
  };

  for (const statement of bodyOwner === null ? [] : children(bodyOwner)) {
    visit(statement);
  }

  // A `global` or `nonlocal` name is still written here, but the write goes
  // to an outer scope. Leaving the name out of `locals` sends it there.
  const locals = new Set(writes.keys());
  for (const name of [...globals, ...nonlocals]) {
    locals.delete(name);
  }
  for (const name of parameterNames) {
    locals.add(name);
    addParameterWrite(writes.get(name), name);
  }

  return { bodyOwner, writes, locals, globals, imports, writesThrough };
}

/** The name a target writes through: `cache` in `cache[key].hits = 1`, and each one in a pattern. */
function namesWrittenThrough(target: PyNode): string[] {
  if (TARGET_PATTERN_TYPES.has(target.type)) {
    return children(target).flatMap(namesWrittenThrough);
  }
  if (MEMBER_WRITES[target.type] === undefined) {
    return [];
  }
  const through = memberStart(target);
  return through === null ? [] : [through.text];
}

/** The part of a member write that it writes into. */
const MEMBER_WRITES: Record<string, string> = {
  attribute: "object",
  subscript: "value",
};

/** The name a chain of attributes and subscripts starts at: `cache` in `cache[key].hits`. */
export function memberStart(member: PyNode): PyNode | null {
  const part = MEMBER_WRITES[member.type];
  if (part === undefined) {
    return member.type === "identifier" ? member : null;
  }
  const inner = field(member, part);
  return inner === null ? null : memberStart(inner);
}

/** A parameter starts with whatever the caller passed, so a later write to the name in the body settles against that. */
function addParameterWrite(later: RawWrite[] | undefined, name: string): void {
  const first = later?.[0];
  if (later === undefined || first === undefined) {
    return;
  }
  const { at, target } = first;
  later.unshift({ value: null, given: name, at, target, direct: false });
}

/** The statement a node is written in, which is a child of a block or of the module. */
function statementOf(node: PyNode): PyNode | null {
  let current: PyNode | null = node;
  while (current !== null) {
    const parent: PyNode | null = current.parent;
    if (parent === null) {
      return null;
    }
    if (parent.type === "block" || parent.type === "module") {
      return current;
    }
    current = parent;
  }
  return null;
}

function isDirectStatement(node: PyNode, bodyOwner: PyNode | null): boolean {
  if (bodyOwner === null) {
    return false;
  }
  const statement = statementOf(node);
  return statement !== null && statement.parent?.id === bodyOwner.id;
}

/** Parents that make every name under them something other than a read of it. */
const UNREAD_PARENTS = new Set([
  "as_pattern_target",
  "global_statement",
  "nonlocal_statement",
  "pattern_list",
  "tuple_pattern",
  "list_pattern",
  "dotted_name",
]);

/**
 * The field of its parent a name has to be to be written, declared, or
 * spelled as somebody else's property, rather than read.
 */
const UNREAD_FIELDS: Record<string, string> = {
  assignment: "left",
  augmented_assignment: "left",
  for_statement: "left",
  for_in_clause: "left",
  named_expression: "name",
  function_definition: "name",
  class_definition: "name",
  attribute: "attribute",
  keyword_argument: "name",
};

function isNameRead(name: PyNode): boolean {
  const parent = name.parent;
  if (parent === null) {
    return true;
  }
  if (UNREAD_PARENTS.has(parent.type)) {
    return false;
  }
  const fieldName = UNREAD_FIELDS[parent.type];
  return fieldName === undefined || field(parent, fieldName)?.id !== name.id;
}

/** The part of an expression that is read first, for the two ways a chain is written. */
const READ_FIRST: Record<string, string> = {
  call: "function",
  attribute: "object",
};

function readFirst(node: PyNode): PyNode | null {
  if (node.type === "parenthesized_expression") {
    return children(node)[0] ?? null;
  }
  const fieldName = READ_FIRST[node.type];
  return fieldName === undefined ? null : field(node, fieldName);
}

/** What the shared name walks need to know about Python's grammar. */
const NAME_READS: NameReads<PyNode> & ChainReads<PyNode> = {
  nameTypes: new Set(["identifier"]),
  laterBodies: LATER_BODY_TYPES,
  childrenOf: children,
  isRead: isNameRead,
  readFirst,
};

/** The same walk over `self.name` or `job.name`, which is an attribute rather than a name. */
const ATTRIBUTE_READS: NameReads<PyNode> = {
  ...NAME_READS,
  nameTypes: new Set(["attribute"]),
};

/** A value built where it is written. Two writes of one name that build different values can be told apart. */
const CONSTRUCTION_TYPES = new Set([
  "call",
  "list",
  "dictionary",
  "set",
  "tuple",
  "list_comprehension",
  "dictionary_comprehension",
  "set_comprehension",
  "generator_expression",
]);

/** The key of a value that a write gets without the source writing it out: an argument, also one taken out of `args`. */
function givenKey(emitter: Emitter, write: WrittenValue): string | null {
  return keyTakenBy(emitter, write) ?? write.given;
}

/** The key of the argument that `url` gets in `method, url = args`, or null for any other write. */
function keyTakenBy(
  emitter: Emitter,
  { taken }: Pick<RawWrite, "taken">,
): string | null {
  return taken === undefined
    ? null
    : restEntryRead(emitter, taken.list, taken.entry);
}

/** The text of a value built where it is written, or null for a name of something else. */
function constructionOf(value: PyNode): string | null {
  return CONSTRUCTION_TYPES.has(value.type)
    ? value.text.replace(/\s+/g, " ").trim()
    : null;
}

function describeWrite(
  emitter: Emitter,
  write: WrittenValue,
  name: string,
): NameWrite {
  const given = givenKey(emitter, write);
  if (write.value === null || given !== null) {
    return {
      value: given,
      placeholder: false,
      construction: null,
      narrowsName: false,
    };
  }
  return {
    value: valueKey(emitter, write.value),
    placeholder: write.value.type === "none",
    construction: constructionOf(write.value),
    narrowsName:
      write.value.type === "call" &&
      startsAtName(write.value, name, NAME_READS),
  };
}

/**
 * What a name comes down to, or null when the writes leave it undecided. A
 * name written more than once goes to the shared policy in @suss/resolution,
 * so every adapter settles it the same way.
 */
function settledValue(
  emitter: Emitter,
  reading: ScopeReading,
  name: string,
  writes: readonly RawWrite[],
): string | null {
  const only = writes.length === 1 ? writes[0] : undefined;
  if (only !== undefined) {
    return describeWrite(emitter, only, name).value;
  }
  return valueLeftByWrites(
    writes.map((write) => describeWrite(emitter, write, name)),
    writesRunInOrder(reading.bodyOwner, name, writes, NAME_READS),
  );
}

/**
 * One fact per name: `binds` for a name written once, and `endsHolding` for
 * a reassigned name the policy settles. A local whose reads have the key of
 * its value needs neither. A module-level name also gets `exportsAs`, since
 * another file can import it.
 *
 * For a name the policy leaves undecided, each write's value is recorded
 * instead, so a reader can tell two sources from none.
 */
function emitScopeWrites(
  emitter: Emitter,
  reading: ScopeReading,
  atModule: boolean,
): void {
  for (const [name, writes] of reading.writes) {
    const key = nameKey(emitter.filePath, emitter.enclosing, name);
    // A read before the first write leads to a parameter's key, so the
    // key has what callers pass and nothing else.
    if (emitter.rewritten?.names.get(key)?.parameter != null) {
      continue;
    }
    const settled = settledValue(emitter, reading, name, writes);
    if (settled === null) {
      emitCandidates(emitter, key, name, writes);
      continue;
    }
    if (key !== settled) {
      add(emitter, writes.length === 1 ? "binds" : "endsHolding", key, settled);
    }
    if (atModule) {
      add(emitter, "exportsAs", emitter.filePath, name, settled);
    }
  }
}

/**
 * Each value a write put in an unsettled name. A write that narrows the
 * name is left out. A write with no value of its own, such as a loop target
 * or an `except ... as`, is recorded as `writesUnstated`. `writesAllStated`
 * records the opposite case, where every write had a value the run read.
 */
function emitCandidates(
  emitter: Emitter,
  key: string,
  name: string,
  writes: readonly RawWrite[],
): void {
  let unstated = false;
  let stated = 0;
  for (const write of writes) {
    const given = givenKey(emitter, write);
    if (write.value === null || given !== null) {
      // The name a `with` opens is the call's `__enter__`, which is a
      // value the source states rather than one it left out.
      if (write.entered !== undefined) {
        add(emitter, "entersAs", key, valueKey(emitter, write.entered));
        continue;
      }
      // A parameter's value comes from the caller, and no fact here
      // says whether a later write always replaces it, so the writes
      // the run did read are not the whole set.
      unstated = true;
      if (given === null) {
        add(emitter, "writesUnstated", key);
      }
      continue;
    }
    if (!describeWrite(emitter, write, name).narrowsName) {
      add(emitter, "mayHold", key, valueKey(emitter, write.value));
      stated += 1;
    }
  }
  if (!unstated && stated > 0) {
    add(emitter, "writesAllStated", key);
  }
}

/**
 * Walk a module and emit the value facts. A nested function is walked in its
 * own right, so a body's returns and calls belong to the function that wrote
 * them.
 */
export function emitValueFacts(
  db: Database,
  filePath: string,
  root: PyNode,
): void {
  let moduleNames: ReadonlySet<string> | null = null;
  const rewritten = rewrittenNamesOf(filePath, root.tree);
  const emitter: Emitter = {
    db,
    filePath,
    rewritten,
    enclosing: null,
    insideMethod: false,
    inTests: isTestFileIn(db, filePath),
    // Every name read at the top of a module belongs to the module.
    namedWrites: { body: root, declares: () => true, byProperty: new Map() },
    placedWrites: new Set(),
    // Binding the module is a walk of its own, so only a file that calls
    // a conversion pays for it.
    moduleNames: () => {
      moduleNames ??= new Set(bindModule(root).moduleScope.bindings.keys());
      return moduleNames;
    },
  };
  emitNestedDefinitions(emitter, root);
  emitScopeWrites(emitter, moduleReadingOf(root), true);
  emitExpressionFacts(emitter, root);
  emitBodyCallPositions(emitter, filePath, children(root));
  emitNamedStores(emitter);
  if (rewritten !== null) {
    stateRewrittenReads(db, rewritten, {
      keyOfNode: (node) => nodeId(filePath, node),
      keyOfValue: (value) => readKey(filePath, value, enclosingFunction(value)),
      constructionOf,
      keyTakenBy: (write) => keyTakenBy(emitter, write),
    });
  }
  // A second file adds nothing, and a why session reads one file alone.
  addPackWords(db, {
    runsForSubscript: [{ method: SUBSCRIPT_METHOD, on: SELF_AS_INSTANCE_NAME }],
  });
}
