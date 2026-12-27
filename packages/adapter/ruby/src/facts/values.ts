/**
 * Emits the value facts that the rules in `@suss/resolution` join, for a
 * Ruby file. The relations and their columns are defined by that package.
 * The package DESIGN.md describes where Ruby differs from the other
 * adapters: names keyed on their scope, a bare name that runs a method,
 * mixins recorded as `extends`, and instance variables as class properties.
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
  classMemberName,
  memberNameFacts,
  NAMED_STORE_NAME,
  RECEIVER_STORE_NAME,
  REST_ENTRIES,
  restEntryKey,
  SELF_AS_CLASS_NAME,
  SELF_AS_INSTANCE_NAME,
  SPREAD_ENTRY,
  type StoredNames,
  startsAtName,
  type TemplatePiece,
  UNPLACED_STORE_NAME,
  VALUE_ENTRY,
  valueLeftByWrites,
  type WrittenEntry,
} from "@suss/resolution";

import {
  argumentsPassed,
  BLOCK_TYPES,
  bareCallArgumentGroups,
  bodyBlockCalls,
  bodyStatements,
  bodyStatementsRun,
  callStatementsIn,
  children,
  definesClassMethod,
  enclosingDefinition,
  field,
  INCLUDE_CALL,
  isLambdaArgument,
  LAMBDA_TYPE,
  lastStatement,
  METHOD_TYPES,
  methodsDefinedAt,
  methodsDefinedInBranches,
  methodsDefinedUnder,
  NESTING_TYPES,
  NO_BODY_BLOCKS,
  NodeSet,
  OWN_BODY_TYPES,
  PREPEND_CALL,
  pairValue,
  readAsType,
  readCallArgs,
  runStatements,
  singletonMethodsByName,
  stringLiteralValue,
  symbolValue,
} from "../ast.js";
import { spellsAName } from "../paths/bareCalls.js";
import { compoundName } from "../scope.js";
import { aliasesIn } from "./aliases.js";
import { callsAroundHandedBlockRun, handedBlockOf } from "./handedBlocks.js";
import {
  BLOCK_WRAPPERS,
  CONSTRUCTOR,
  CONVERTING_FUNCTIONS,
  CONVERTING_METHODS,
  FIRST_ENTRY_METHOD,
  INITIALIZE_METHOD,
  INVOKE_METHOD,
  MAPPING_METHODS,
  METHOD_REFERENCE,
  PROC_CLASS,
  RECEIVER_RETURNS,
  RUNS_BLOCK_IN_PLACE,
  SENDING_METHODS,
  SUBSCRIPT_METHOD,
} from "./languageWords.js";
import {
  collectWrites,
  instanceWritesRunInOrder,
  isLocalName,
  ownerOfName,
  parametersOf,
  paramNameOf,
  propertyWritesRunInOrder,
  RUBY_NAME_TYPES,
  WHOLE_VALUE_OPERATORS,
} from "./locals.js";
import {
  hashSpreadBy,
  keepsItsEntries,
  namedEntryRead,
  namedRestNameIn,
  namedRestUse,
  restNameIn,
  restParameterBehind,
  restParameterSpreadBy,
  SPREADS_LIST,
} from "./restParameters.js";
import {
  type KeysOfFile,
  type RewrittenNames,
  rewrittenNamesIn,
  startsAsParameter,
  stateRewrittenReads,
  writtenNamesIn,
} from "./rewrittenNames.js";
import {
  groupClassRead,
  groupNameOwner,
  groupNameReadsClass,
} from "./specNames.js";

import type { Database } from "@suss/datalog";
import type { ChainReads, NameWrite } from "@suss/resolution";
import type { RewrittenParameter } from "@suss/values";
import type { BodyBlocks } from "../ast.js";
import type { RbNode, RbTree } from "../parser.js";
import type { HandedBlock } from "./handedBlocks.js";
import type { LocalWrite, NameWrites } from "./locals.js";
import type { RestOwner } from "./restParameters.js";

/**
 * A node's key across the whole run. It includes the end offset because a
 * call and its receiver start at the same offset.
 */
export function nodeId(
  filePath: string,
  node: Pick<RbNode, "startIndex" | "endIndex">,
): string {
  return `${filePath}:${node.startIndex}-${node.endIndex}`;
}

function nameId(filePath: string, name: string): string {
  return `${filePath}#${name}`;
}

/**
 * Parentheses do not change a value, so every key looks through a pair
 * of parentheses around one expression. Parentheses around several
 * statements act like a `begin` block and evaluate to the last one, so
 * they keep their own key.
 */
function readThrough(node: RbNode): RbNode {
  if (node.type !== "parenthesized_statements") {
    return node;
  }
  const inner = children(node);
  return inner.length === 1 ? readThrough(inner[0] as RbNode) : node;
}

/**
 * A bare name is keyed on the scope that owns it, so `query` in one method
 * and `query` in the next are different names. `enclosing` is the method
 * the name is written in, or null outside one.
 */
function nameKey(
  filePath: string,
  node: RbNode,
  enclosing: RbNode | null,
): string {
  const owner =
    ownerOfName(node, node.text, enclosing) ?? groupOwnerOf(node, enclosing);
  return owner === null
    ? nameId(filePath, node.text)
    : `${nodeId(filePath, owner)}#${node.text}`;
}

/** The test group a bare name belongs to, when the name is no local, since a local wins over a group's value in Ruby. */
function groupOwnerOf(node: RbNode, enclosing: RbNode | null): RbNode | null {
  if (
    readAsType(node) !== "identifier" ||
    isLocalName(node, node.text, enclosing)
  ) {
    return null;
  }
  return groupNameOwner(node, node.text);
}

/**
 * The key to ask the rules about when reading this expression. `enclosing`
 * is the method the expression is written in, or null outside one.
 * `parent` is the node the expression is written in, when the caller has
 * it, since reading a node's parent off the tree costs a walk from the root.
 *
 * Some names are keyed on their node instead of on the name. The tree has
 * no node for the `receiver.method` part of a call, so the callee is keyed
 * on the method name's node. A bare name that Ruby runs as a method is the
 * call itself. A read of a rewritten local has a key that only the reads
 * with the same value share. A local that one write gives its value
 * has the key of that value.
 */
export function readKey(
  filePath: string,
  written: RbNode,
  enclosing: RbNode | null,
  parent?: RbNode | null,
): string {
  const node = readThrough(written);
  const key = sharedNameKey(filePath, written, enclosing, parent);
  if (node.type !== "identifier" && node.type !== "hash_key_symbol") {
    return key;
  }
  const { rewritten, keyOfValue } = namesOf(filePath, node.tree);
  return (
    rewrittenReadKey(filePath, node, rewritten) ?? keyOfValue.get(key) ?? key
  );
}

/** The same, with one key for every mention of a name, to ask whether two mentions are of the same one. */
export function sharedNameKey(
  filePath: string,
  written: RbNode,
  enclosing: RbNode | null,
  parent?: RbNode | null,
): string {
  const node = readThrough(written);
  const above = node === written && parent !== undefined ? parent : node.parent;
  const type = readAsType(node, above);
  if (type !== "identifier" && type !== "constant") {
    return nodeId(filePath, node);
  }
  // A test group's `described_class` reads as the class the group was given.
  const described = type === "identifier" ? groupClassRead(node) : null;
  if (described !== null) {
    return readKey(filePath, described, null);
  }
  if (
    isMethodOfReceiver(node, above) ||
    (type === "identifier" && bareNameIsCall(node, above, enclosing))
  ) {
    return nodeId(filePath, node);
  }
  return nameKey(filePath, node, enclosing);
}

/** What the names of a file have. */
interface NamesOfTree {
  readonly rewritten: RewrittenNames | null;
  /** The key of the value of each local whose reads have that one, by the key every mention of the local shares. */
  readonly keyOfValue: ReadonlyMap<string, string>;
  /** What those locals are called, by the key of the value. */
  readonly localWithValue: ReadonlyMap<string, string>;
}

/** Kept for each file of a tree, since the key of every name asks. */
const namesByTree = new WeakMap<RbTree, Map<string, NamesOfTree>>();

function namesOf(filePath: string, tree: RbTree): NamesOfTree {
  let byPath = namesByTree.get(tree);
  if (byPath === undefined) {
    byPath = new Map();
    namesByTree.set(tree, byPath);
  }
  let found = byPath.get(filePath);
  if (found === undefined) {
    const written = writtenNamesIn(tree.rootNode);
    const keepsEveryName = treesWithEveryName.has(tree);
    found = {
      rewritten: rewrittenNamesIn(tree.rootNode, {
        ...keysOfFile(filePath),
        written,
        keepsEveryRead: keepsEveryName,
        stored: storedNames.get(tree) ?? null,
      }),
      ...keysOfValues(filePath, keepsEveryName ? [] : written),
    };
    byPath.set(filePath, found);
  }
  return found;
}

/** What the reads of a file's rewritten locals have, or null when none is rewritten. */
export const rewrittenNamesOf = (
  filePath: string,
  tree: RbTree,
): RewrittenNames | null => namesOf(filePath, tree).rewritten;

const storedNames = new WeakMap<RbTree, StoredNames | null>();

/** Gives a tree what the cache has from an earlier run over the same text. */
export function useStoredNames(tree: RbTree, names: StoredNames | null): void {
  storedNames.set(tree, names);
}

/** What `useStoredNames` takes in the next run, or null for a file where no local is written more than once. */
export const namesToStore = (
  filePath: string,
  tree: RbTree,
): StoredNames | null =>
  rewrittenNamesOf(filePath, tree)?.reads.toStore() ?? null;

const treesWithEveryName = new WeakSet<RbTree>();

/** Gives every local of a tree its own key and a `binds`, for a reader that wants to show the step through the name. */
export function keepEveryName(tree: RbTree): void {
  treesWithEveryName.add(tree);
}

function keysOfValues(
  filePath: string,
  written: readonly NameWrites[],
): Pick<NamesOfTree, "keyOfValue" | "localWithValue"> {
  const keyOfValue = new Map<string, string>();
  const localWithValue = new Map<string, string>();
  const seen = new Set<string>();
  for (const group of written) {
    const own = scopedNameKey(filePath, group);
    const value = valueInPlaceOf(group);
    const other = keyOfValue.get(own);
    // A method and a lambda in it can each write the same local.
    if (other !== undefined) {
      keyOfValue.delete(own);
      localWithValue.delete(other);
    } else if (value !== null && !seen.has(own)) {
      const key = nodeId(filePath, value);
      keyOfValue.set(own, key);
      localWithValue.set(key, group.name);
    }
    seen.add(own);
  }
  return { keyOfValue, localWithValue };
}

/**
 * The value whose key the reads of a local have, as in `user = find(id)`, or
 * null for a local that keeps a key of its own. Another name for a name does,
 * as in `kept = user` or `klass = User`, so that a reader can still say `kept`.
 */
function valueInPlaceOf({ owner, writes }: NameWrites): RbNode | null {
  const [write, ...more] = writes;
  if (
    owner === null ||
    write === undefined ||
    more.length > 0 ||
    write.fromParameter ||
    write.value === null ||
    write.at.type !== "assignment"
  ) {
    return null;
  }
  const value = readThrough(write.value);
  return isAnotherName(value) ? null : value;
}

function isAnotherName(value: RbNode): boolean {
  return (
    CONSTANT_REF_TYPES.has(value.type) ||
    (value.type === "identifier" &&
      (groupClassRead(value) !== null ||
        !isBareCall(value, enclosingDefinition(value))))
  );
}

/** What the local is called whose reads have this key, `user` for the key of the call in `user = find(id)`. */
export function localWithValue(
  filePath: string,
  tree: RbTree,
  key: string,
): string | null {
  return namesOf(filePath, tree).localWithValue.get(key) ?? null;
}

const keysOfFile = (path: string): KeysOfFile => ({
  path,
  keyOfNode: (node) => nodeId(path, node),
  keyOfName: (group) => scopedNameKey(path, group),
});

/** The key of what a rewritten name has where this reads it, or null for any other name. */
function rewrittenReadKey(
  filePath: string,
  node: RbNode,
  rewritten: RewrittenNames | null,
): string | null {
  return rewritten?.texts.has(node.text) === true
    ? rewritten.reads.keyOf(nodeId(filePath, node))
    : null;
}

/**
 * The parameter a name reads and where its method or block writes it
 * again, or null for a name that isn't one of those. Two blocks can share
 * a name's facts, and then nothing says which one's parameter it is.
 */
export function parameterWrittenAgain(
  filePath: string,
  name: RbNode,
): RewrittenParameter<RbNode> | null {
  const rewritten = rewrittenNamesOf(filePath, name.tree);
  if (rewritten?.texts.has(name.text) !== true) {
    return null;
  }
  const key = rewritten.reads.nameOf(nodeId(filePath, name));
  const found = key === null ? undefined : rewritten.names.get(key);
  const [parameter, ...others] = (found?.writes ?? []).filter(
    (write) => write.fromParameter,
  );
  if (!found?.owner || parameter === undefined || others.length > 0) {
    return null;
  }
  return {
    root: found.owner,
    parameter: parameter.target,
    writes: found.writes.flatMap((write) =>
      write.fromParameter ? [] : [write.target],
    ),
  };
}

/** Whether this name is the method of a `receiver.method` call. */
function isMethodOfReceiver(node: RbNode, parent: RbNode | null): boolean {
  return (
    parent !== null &&
    parent.type === "call" &&
    field(parent, "method")?.id === node.id &&
    field(parent, "receiver") !== null
  );
}

/** Whether this name is the receiver of a `name.method` call. */
function isReceiverOfCall(node: RbNode, parent: RbNode | null): boolean {
  return (
    parent !== null &&
    parent.type === "call" &&
    field(parent, "receiver")?.id === node.id
  );
}

/**
 * Whether Ruby runs this name as a method on `self`, because no local in
 * scope binds it. A receiver counts too: in `connection.get(url)`, where
 * `connection` is a method, the receiver is a call.
 */
export function isBareCall(node: RbNode, enclosing: RbNode | null): boolean {
  return (
    readAsType(node) === "identifier" &&
    bareNameIsCall(node, node.parent, enclosing)
  );
}

/** `isBareCall` for an identifier whose parent the caller already has. */
function bareNameIsCall(
  node: RbNode,
  parent: RbNode | null,
  enclosing: RbNode | null,
): boolean {
  if (spellsAName(node, parent) && !isReceiverOfCall(node, parent)) {
    return false;
  }
  return !isLocalName(node, node.text, enclosing);
}

const WRITTEN_VALUE_TYPES = new Set([
  "string",
  "integer",
  "float",
  "true",
  "false",
  "nil",
  "simple_symbol",
  "hash_key_symbol",
  "bare_string",
  "bare_symbol",
  // Built from other expressions. A chain stops here, and the evaluator
  // reads the expression in the scope it is written in. `a || b` is the
  // exception, stated as the branches it picks between.
  "chained_string",
  "binary",
  "unary",
  "conditional",
  "element_reference",
  "parenthesized_statements",
  // What `rescue => e` writes to `e`: the exception that clause caught.
  "rescue",
]);

/** `%w[a b]` and `%i[a b]` are arrays whose elements are bare words. */
const ARRAY_TYPES = new Set(["array", "string_array", "symbol_array"]);

/** Rows held back while a walk runs, so they can reach the database grouped by kind. */
class RowBuffer {
  private readonly rows: [string, string[]][] = [];

  add(relation: string, tuple: string[]): void {
    this.rows.push([relation, tuple]);
  }

  flushInto(db: Database): void {
    for (const [relation, tuple] of this.rows) {
      db.add(relation, tuple);
    }
  }
}

interface Emitter {
  db: Database;
  /** The buffer that collects rows instead of the database during a walk, or null. */
  heldRows: RowBuffer | null;
  filePath: string;
  /**
   * The method whose body is being walked. Its parameters and locals are
   * keyed under it, because two methods in one file can each assign a
   * `loader` with a different value.
   */
  enclosing: RbNode | null;
  /** The key of the class or module `self` refers to here, or null outside one. */
  selfKey: string | null;
  /** Whether the body being walked runs with a receiver, so a call in it has one too. */
  insideMethod: boolean;
  /** Whether the file is test code, whose calls fill only test code's parameters. */
  inTests: boolean;
  /** Which of the class's methods a call on `self` here can run. */
  selfRuns: SelfRuns;
  /** The locals in scope here that every write gives a class constant. */
  classLocals: ReadonlySet<string>;
  /**
   * Every value the body being walked assigns to each instance variable.
   * Each method gets its own map, so the facts say which method stored
   * which value, and a class body's own statements get one more.
   */
  instanceWrites: Map<string, InstanceWrite[]> | null;
  /** Where the walk puts each write to a property of a local the body declares. */
  namedWrites: NamedWrites | null;
  /** The calls whose block the run's packs declare runs as part of the surrounding body. */
  bodyBlocks: BodyBlocks;
}

/**
 * An instance method's body runs on an instance, and a class method's on
 * the class. A class body's own code runs on the class, but a block in it
 * often runs on an instance, as a `before_save do` block does, so a call
 * there could run either kind.
 */
type SelfRuns = "instanceMethods" | "classMethods" | "either";

/**
 * The setter calls one body makes on a local, `job.retries = 3`, grouped
 * by the local's key and the property.
 */
interface NamedWrites {
  body: RbNode;
  /** The method's parameters, which lead to no object the rules can find. */
  parameters: ReadonlySet<string>;
  byProperty: Map<string, { property: string; writes: NamedWrite[] }>;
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
  if (emitter.heldRows !== null) {
    emitter.heldRows.add(relation, tuple);
    return;
  }
  emitter.db.add(relation, tuple);
}

/** `add` in the form the shared row helpers take. */
function rowsOf(emitter: Emitter): AddRow {
  return (relation, row) => add(emitter, relation, ...row);
}

function valueKey(
  emitter: Emitter,
  written: RbNode,
  parent?: RbNode | null,
): string {
  return readKey(emitter.filePath, written, emitter.enclosing, parent);
}

/**
 * A pair's key as text when it is written as a symbol or a string, or
 * null otherwise. A string that interpolates a value is computed, so it
 * has no text of its own.
 */
function pairKeyText(key: RbNode): string | null {
  if (key.type === "hash_key_symbol") {
    return key.text;
  }
  if (key.type === "simple_symbol") {
    return key.text.slice(1);
  }
  if (key.type === "string" && !isInterpolated(key)) {
    return key.text.slice(1, -1);
  }
  return null;
}

function isInterpolated(string: RbNode): boolean {
  return children(string).some((part) => part.type === "interpolation");
}

/**
 * The key of the method an expression runs, or null when it runs none.
 * For `receiver.method` the key is on the method name's node. A bare name
 * that Ruby runs is keyed as a name in its scope.
 */
export function calleeKeyOf(
  filePath: string,
  node: RbNode,
  enclosing: RbNode | null,
): string | null {
  if (isBareCall(node, enclosing)) {
    return nameKey(filePath, node, enclosing);
  }
  if (node.type !== "call") {
    return null;
  }
  return sentMethodKey(
    filePath,
    field(node, "method"),
    field(node, "receiver"),
    enclosing,
  );
}

/**
 * The key of the method a `receiver.method` or bare `method(...)` call
 * sends. A bare callee is keyed as a name so it resolves to the method in
 * scope. Keyed on its node, it would find a top-level method instead.
 */
function sentMethodKey(
  filePath: string,
  method: RbNode | null,
  receiver: RbNode | null,
  enclosing: RbNode | null,
): string | null {
  if (method === null) {
    return null;
  }
  return receiver === null
    ? nameKey(filePath, method, enclosing)
    : nodeId(filePath, method);
}

/**
 * The key of the value a call invokes directly, as in `f.call(x)` or
 * `f.(x)`, or null for an ordinary method call. Ask about this key as
 * well as `calleeKeyOf`, since either one can turn out to be the function.
 */
export function invokedKeyOf(
  filePath: string,
  node: RbNode,
  enclosing: RbNode | null,
): string | null {
  const invoked = invokedValueOf(node);
  return invoked === null ? null : readKey(filePath, invoked, enclosing);
}

/**
 * What the facts say about one call, read off the tree once, since the
 * body facts and the expression facts both need it.
 */
interface CallSite {
  node: RbNode;
  key: string;
  /** For a bare name Ruby runs, the identifier is both the call and its method name. */
  method: RbNode | null;
  receiver: RbNode | null;
  /** The value `f.call(x)` or `f.(x)` runs, or null for an ordinary method call. */
  invoked: RbNode | null;
  invokedKey: string | null;
  calleeKey: string | null;
}

/**
 * The call at this node, or null when the node is not one. A call is a
 * `call` node or a bare name Ruby runs as a method.
 */
function callSiteAt(
  emitter: Emitter,
  node: RbNode,
  type: string,
  parent: RbNode,
): CallSite | null {
  const { filePath, enclosing } = emitter;
  if (type === "identifier" && bareNameIsCall(node, parent, enclosing)) {
    return {
      node,
      key: nodeId(filePath, node),
      method: node,
      receiver: null,
      invoked: null,
      invokedKey: null,
      calleeKey: nameKey(filePath, node, enclosing),
    };
  }
  if (type !== "call") {
    return null;
  }
  const method = field(node, "method");
  const receiver = field(node, "receiver");
  const invoked = invokedByCall(method, receiver);
  return {
    node,
    key: nodeId(filePath, node),
    method,
    receiver,
    invoked,
    invokedKey: invoked === null ? null : valueKey(emitter, invoked, node),
    calleeKey: sentMethodKey(filePath, method, receiver, enclosing),
  };
}

/**
 * Every key `call` gives this call's callee: the value `f.call(x)` runs
 * and the method the call sends. `bodyCalls` states the same keys, since
 * the rules take the two for the same value.
 */
function calleeKeysOf(site: CallSite): string[] {
  return [site.invokedKey, site.calleeKey].filter(
    (key): key is string => key !== null,
  );
}

function emitCall(emitter: Emitter, site: CallSite): void {
  // A name bound to a call stops its chain at the call, and `isWrittenAs`
  // reads the call's source back.
  if (!emitRestEntryRead(emitter, site.node)) {
    add(emitter, "writtenValue", site.key);
  }

  if (site.invokedKey !== null) {
    // `f.call(x)` and `f.(x)` run whatever the receiver evaluates to, so
    // the callee is that value, not a method named `call`.
    addCall(emitter, site.key, site.invokedKey);
  }
  if (!emitMessageSent(emitter, site) && site.invoked === null) {
    return;
  }
  emitCallArguments(emitter, site);
  emitConversion(emitter, site);
  emitSentChoice(emitter, site);
  emitMethodReference(emitter, site);
  emitBlockAsProc(emitter, site);
  emitMappedElement(emitter, site);
}

/**
 * The key of an entry of `*args`, when that is what the list is.
 * `args[1]` and `args.first` are names for the argument at that position,
 * where a read of another list is a value of its own.
 */
function listEntryKey(
  emitter: Emitter,
  list: RbNode | null,
  entry: number,
): string | null {
  const rest = restParameterBehind(list, emitter.enclosing);
  return rest === null || entry >= REST_ENTRIES
    ? null
    : restEntryKey(restKey(emitter, rest), entry);
}

function restKey(emitter: Emitter, { method, name }: RestOwner): string {
  return `${nodeId(emitter.filePath, method)}#${name}`;
}

/** The key of the argument that `args[1]` is, or `args.first`. */
function listEntryReadAt(emitter: Emitter, node: RbNode): string | null {
  if (node.type === "call") {
    const isFirst =
      field(node, "method")?.text === FIRST_ENTRY_METHOD &&
      field(node, "arguments") === null;
    return isFirst ? listEntryKey(emitter, field(node, "receiver"), 0) : null;
  }

  const list = field(node, "object");
  const [index, ...more] = children(node).filter(({ id }) => id !== list?.id);
  return index?.type === "integer" && more.length === 0
    ? listEntryKey(emitter, list, Number(index.text))
    : null;
}

/** Says which argument a read out of `*args` or `**options` is a name for. False for any other read. */
function emitRestEntryRead(emitter: Emitter, node: RbNode): boolean {
  const named = namedEntryRead(node, emitter.enclosing);
  const entryKey =
    named === null
      ? listEntryReadAt(emitter, node)
      : restEntryKey(restKey(emitter, named), named.entry);
  if (entryKey === null) {
    return false;
  }
  add(emitter, "binds", nodeId(emitter.filePath, node), entryKey);
  if (named != null && named.fallback !== null) {
    const fallback = valueKey(emitter, named.fallback, node);
    add(emitter, "paramDefault", entryKey, fallback);
  }
  return true;
}

/**
 * `rows.map { |row| ... }` builds an array whose every element is what
 * the block returns for one element of `rows`. A block handed over as
 * `&to_row` builds it the same way.
 */
function emitMappedElement(emitter: Emitter, site: CallSite): void {
  const { method, receiver, node } = site;
  if (
    method === null ||
    receiver === null ||
    !MAPPING_METHODS.has(method.text)
  ) {
    return;
  }
  const block = field(node, "block");
  if (block !== null) {
    add(emitter, "eachElement", site.key, nodeId(emitter.filePath, block));
    return;
  }
  const args = field(node, "arguments");
  const handing = children(args).find(
    (argument) => argument.type === "block_argument",
  );
  const [handed] = handing === undefined ? [] : children(handing);
  if (handing !== undefined && handed !== undefined) {
    add(emitter, "eachElement", site.key, valueKey(emitter, handed, handing));
  }
}

/**
 * `proc { |payload| ... }`, `lambda { ... }` and `Proc.new { ... }` hand
 * back their block, so the call is that block as a function. A hash of
 * procs then contains functions the way a hash of `->` lambdas does.
 */
function emitBlockAsProc(emitter: Emitter, site: CallSite): void {
  const { method, receiver, node } = site;
  const name = method?.text;
  const wraps =
    receiver === null
      ? name !== undefined && BLOCK_WRAPPERS.has(name)
      : name === CONSTRUCTOR && receiver.text === PROC_CLASS;
  const block = field(node, "block");
  if (!wraps || block === null) {
    return;
  }
  add(emitter, "binds", site.key, nodeId(emitter.filePath, block));
}

/**
 * `send(kind)` runs, on its receiver, the method whose name `kind` is,
 * so the call is its own entry read. A symbol or string written out
 * narrows it to that method, spelled the way the receiver reads one.
 */
function emitSentChoice(emitter: Emitter, site: CallSite): void {
  const { method, receiver, node } = site;
  if (method === null || !SENDING_METHODS.has(method.text)) {
    return;
  }
  const objectKey =
    receiver === null ? emitter.selfKey : valueKey(emitter, receiver, node);
  const [name] = readCallArgs(field(node, "arguments")).positional;
  if (objectKey === null || name === undefined) {
    return;
  }
  add(emitter, "callsChosenEntry", site.key);
  const written = symbolValue(name) ?? stringLiteralValue(name);
  if (written !== null) {
    for (const spelled of namesReadAs(emitter, receiver, written)) {
      add(emitter, "choosesNamedEntry", site.key, objectKey, spelled);
    }
    return;
  }
  const ends = writtenEnds(name);
  if (ends === null) {
    add(emitter, "choosesEntry", site.key, objectKey);
    return;
  }
  for (const start of namesReadAs(emitter, receiver, ends.start)) {
    add(emitter, "choosesEntryLike", site.key, objectKey, start, ends.end);
  }
}

/**
 * What a string or symbol writes before and after what it interpolates:
 * `"complete_#{step}"` starts with `complete_` and ends with nothing.
 * Null for anything else, and for one that writes neither.
 */
function writtenEnds(node: RbNode): { start: string; end: string } | null {
  if (node.type !== "string" && node.type !== "delimited_symbol") {
    return null;
  }
  const parts = children(node);
  const written = (part: RbNode): boolean => part.type === "string_content";
  const firstComputed = parts.findIndex((part) => !written(part));
  if (firstComputed === -1) {
    return null;
  }
  const lastComputed =
    parts.length - 1 - [...parts].reverse().findIndex((part) => !written(part));
  const start = parts
    .slice(0, firstComputed)
    .map((part) => part.text)
    .join("");
  const end = parts
    .slice(lastComputed + 1)
    .map((part) => part.text)
    .join("");
  return start === "" && end === "" ? null : { start, end };
}

/**
 * `method(:on_created)` is the method itself, read off `self`, so a hash
 * of method objects contains the methods. `Orders.method(:on_created)`
 * reads it off `Orders`.
 */
function emitMethodReference(emitter: Emitter, site: CallSite): void {
  const { method, receiver, node } = site;
  if (method?.text !== METHOD_REFERENCE) {
    return;
  }
  const [name] = readCallArgs(field(node, "arguments")).positional;
  const written =
    name === undefined ? null : (symbolValue(name) ?? stringLiteralValue(name));
  const objectKey =
    receiver === null ? emitter.selfKey : valueKey(emitter, receiver, node);
  if (written === null || objectKey === null) {
    return;
  }
  for (const spelled of namesReadAs(emitter, receiver, written)) {
    add(emitter, "readsProperty", site.key, objectKey, spelled);
  }
}

/** `converts` for `x.to_i` and the like, and for Kernel's `Integer(x)`. */
function emitConversion(emitter: Emitter, site: CallSite): void {
  const { method, receiver, node } = site;
  const name = method?.text ?? null;
  const args = method === node ? null : field(node, "arguments");
  const written = args === null ? [] : children(args);
  if (
    name !== null &&
    receiver !== null &&
    CONVERTING_METHODS.has(name) &&
    written.length === 0
  ) {
    add(emitter, "converts", site.key, valueKey(emitter, receiver, node), name);
    return;
  }
  const [first] = written;
  if (
    name !== null &&
    receiver === null &&
    CONVERTING_FUNCTIONS.has(name) &&
    args !== null &&
    first !== undefined &&
    first.type !== "pair"
  ) {
    add(emitter, "converts", site.key, valueKey(emitter, first, args), name);
  }
}

/**
 * Emits the callee of a method call and the receiver it is looked up on.
 * Returns false for a call with no method name, which is `f.(x)`.
 */
function emitMessageSent(emitter: Emitter, site: CallSite): boolean {
  const { method, receiver, calleeKey } = site;
  if (method === null || calleeKey === null) {
    return false;
  }
  addCall(emitter, site.key, calleeKey);
  if (!emitter.insideMethod) {
    add(emitter, "callOutsideMethod", site.key);
  }

  // Ruby looks up a call with no receiver on `self`, so inside a class it
  // finds a method that class declares.
  const objectKey =
    receiver === null
      ? emitter.selfKey
      : valueKey(emitter, receiver, site.node);
  if (objectKey === null) {
    return true;
  }
  for (const name of namesReadAs(emitter, receiver, method.text)) {
    add(emitter, "readsProperty", calleeKey, objectKey, name);
  }
  return true;
}

/**
 * The names a call reads its method under. A call on the class itself runs
 * a class method, a call on `self` runs whichever kind `self` runs here,
 * and a call on anything else runs an instance method.
 */
function namesReadAs(
  emitter: Emitter,
  receiver: RbNode | null,
  name: string,
): string[] {
  if (receiver === null || readThrough(receiver).type === "self") {
    return SELF_READS[emitter.selfRuns](name);
  }
  const { filePath, enclosing, classLocals } = emitter;
  return readsOffClassItself(receiver, filePath, enclosing, classLocals)
    ? [classSpelling(name)]
    : [name];
}

/**
 * Whether a call on this receiver runs a method of the class itself: the
 * receiver is a constant, or a local every write gives a constant, as in
 * `klass = Report; klass.build`. The reach resolver asks this too, so a
 * call it follows and the facts agree.
 */
export function readsOffClassItself(
  receiver: RbNode,
  filePath: string,
  enclosing: RbNode | null,
  classLocals: ReadonlySet<string>,
): boolean {
  const written = readThrough(receiver);
  if (CONSTANT_REF_TYPES.has(written.type)) {
    return true;
  }
  return (
    written.type === "identifier" &&
    (classLocals.has(sharedNameKey(filePath, written, enclosing)) ||
      groupNameReadsClass(written))
  );
}

/**
 * The locals among these writes that every write gives a class constant,
 * by the key every mention of the local shares. A parameter is left out,
 * since its caller can pass anything.
 */
export function classLocalsOf(
  filePath: string,
  groups: readonly NameWrites[],
): Set<string> {
  const found = new Set<string>();
  for (const group of groups) {
    if (group.writes.every(writesAConstant)) {
      found.add(scopedNameKey(filePath, group));
    }
  }
  return found;
}

function writesAConstant(write: LocalWrite): boolean {
  return (
    !write.fromParameter &&
    write.value !== null &&
    CONSTANT_REF_TYPES.has(readThrough(write.value).type)
  );
}

/** The key a scope's writes to one name are recorded under, which every mention of the name shares. */
function scopedNameKey(filePath: string, group: NameWrites): string {
  return group.owner === null
    ? nameId(filePath, group.name)
    : `${nodeId(filePath, group.owner)}#${group.name}`;
}

/** The locals every write gives a class constant, in a method or lambda, or at the top of the file when `method` is null. */
export function classLocalsAt(
  filePath: string,
  method: RbNode | null,
  fileRoot: RbNode,
): Set<string> {
  const body = method === null ? fileRoot : definitionBody(method);
  return body === null
    ? new Set()
    : classLocalsOf(filePath, collectWrites(method, body));
}

const SELF_READS: Record<SelfRuns, (name: string) => string[]> = {
  instanceMethods: (name) => [name],
  classMethods: (name) => [classSpelling(name)],
  either: (name) => [...new Set([name, classSpelling(name)])],
};

/** How a class's own method is spelled, which for `new` is its plain name. */
function classSpelling(name: string): string {
  return name === CONSTRUCTOR ? name : classMemberName(name);
}

/**
 * The receiver of `f.(x)` or `f.call(x)`, both of which run the receiver
 * itself, or null for any other call.
 */
function invokedValueOf(call: RbNode): RbNode | null {
  if (call.type !== "call") {
    return null;
  }
  return invokedByCall(field(call, "method"), field(call, "receiver"));
}

function invokedByCall(
  method: RbNode | null,
  receiver: RbNode | null,
): RbNode | null {
  if (receiver === null) {
    return null;
  }
  return method === null || method.text === INVOKE_METHOD ? receiver : null;
}

function emitCallArguments(emitter: Emitter, site: CallSite): void {
  const args = site.method === site.node ? null : field(site.node, "arguments");
  let position = 0;
  let isAfterSpread = false;
  for (const argument of argumentsPassed(args)) {
    if (argument.type === "pair") {
      emitPairArgument(emitter, site, argument);
      continue;
    }

    emitHashSpread(emitter, site, argument);
    // Nothing says how many arguments a spread passes, so the ones after
    // it have no position.
    if (isAfterSpread || argument.type === "hash_splat_argument") {
      continue;
    }

    isAfterSpread = SPREADS_LIST.has(argument.type);
    if (isAfterSpread && emitListSpread(emitter, site, argument, position)) {
      continue;
    }
    add(
      emitter,
      "callArg",
      site.key,
      String(position),
      valueKey(emitter, argument, args),
    );
    position += 1;
  }
}

/** `**options`, `**` and `...`, which pass the entries of a hash under their names. */
function emitHashSpread(
  emitter: Emitter,
  site: CallSite,
  argument: RbNode,
): void {
  const hash = hashSpreadBy(argument, emitter.enclosing);
  if (hash !== null) {
    const hashKey =
      "method" in hash
        ? restKey(emitter, hash)
        : valueKey(emitter, hash, argument);
    add(emitter, "callSpreadNamed", site.key, hashKey);
  }
}

/** Whether `*list` passes on the arguments that the method around the call was given. Any other list is stated as spread. */
function emitListSpread(
  emitter: Emitter,
  site: CallSite,
  argument: RbNode,
  position: number,
): boolean {
  const rest = restParameterSpreadBy(argument, emitter.enclosing);
  if (rest !== null) {
    const key = restKey(emitter, rest);
    addSpreadRestRows(rowsOf(emitter), site.key, { key, position });
    return true;
  }
  const [list = argument] = children(argument);
  add(
    emitter,
    "callSpreadAt",
    site.key,
    String(position),
    valueKey(emitter, list, argument),
  );
  return false;
}

/** The key types that make a pair a keyword: `to:` and `:to =>`. */
const KEYWORD_KEY_TYPES = new Set(["hash_key_symbol", "simple_symbol"]);

/**
 * A pair a call passes. A string key reads as a keyword too, so
 * `foo("query" => sql)` is read under `query`, and any key that is not a
 * symbol is a value of its own as well.
 */
function emitPairArgument(
  emitter: Emitter,
  site: CallSite,
  pair: RbNode,
): void {
  const key = field(pair, "key");
  const value = pairValue(pair);
  if (key === null || value === null) {
    return;
  }
  const keyText = pairKeyText(key);
  if (keyText !== null) {
    add(
      emitter,
      "callKeywordArg",
      site.key,
      keyText,
      valueKey(emitter, value, pair),
    );
  }
  if (!KEYWORD_KEY_TYPES.has(key.type)) {
    add(
      emitter,
      "callPairArg",
      site.key,
      valueKey(emitter, key, pair),
      valueKey(emitter, value, pair),
    );
  }
}

/**
 * The argument a call writes at a position or under a keyword, counted
 * the way `callArg` and `callKeywordArg` state them, or null when it
 * writes none there.
 */
export function writtenArgument(
  call: RbNode,
  at: number | { readonly keyword: string },
): RbNode | null {
  const args = call.type === "call" ? field(call, "arguments") : null;
  if (typeof at === "number") {
    return argumentsInPlace(args)[at] ?? null;
  }
  const pair = argumentsPassed(args).find((argument) => {
    const key = argument.type === "pair" ? field(argument, "key") : null;
    return key !== null && pairKeyText(key) === at.keyword;
  });
  return pair === undefined ? null : pairValue(pair);
}

/** The arguments a call passes by position, up to the first `*list`, which is the last one whose position is known. */
export function argumentsInPlace(args: RbNode | null): RbNode[] {
  const { positional } = readCallArgs(args);
  const spread = positional.findIndex((one) => SPREADS_LIST.has(one.type));
  return spread === -1 ? positional : positional.slice(0, spread + 1);
}

/** Records an array's elements under their positions, as the other adapters do. */
function emitArray(emitter: Emitter, array: RbNode): void {
  const objectKey = nodeId(emitter.filePath, array);
  add(emitter, "objectValue", objectKey);
  let position = 0;
  const entries: WrittenEntry[] = [];
  for (const element of children(array)) {
    add(
      emitter,
      "holdsProperty",
      objectKey,
      String(position),
      valueKey(emitter, element, array),
    );
    position += 1;
    entries.push(writtenEntry(emitter, element, array));
  }
  addEntryRows(rowsOf(emitter), objectKey, entries);
}

/** `*items` in an array and `**options` in a hash unpack a collection into the one written around them. */
const SPREAD_TYPES = new Set(["splat_argument", "hash_splat_argument"]);

/** An entry of an array or a hash. A spread is the collection it unpacks. */
function writtenEntry(
  emitter: Emitter,
  entry: RbNode,
  parent: RbNode,
): WrittenEntry {
  const unpacked = SPREAD_TYPES.has(entry.type)
    ? children(entry)[0]
    : undefined;
  return unpacked === undefined
    ? { key: valueKey(emitter, entry, parent), form: VALUE_ENTRY }
    : { key: valueKey(emitter, unpacked, entry), form: SPREAD_ENTRY };
}

/**
 * Records a hash's values under their keys, when a key is written as a
 * symbol or string, and under a computed key otherwise, with
 * `computedKeyAt` saying which expression computes it.
 */
function emitHash(emitter: Emitter, hash: RbNode): void {
  const objectKey = nodeId(emitter.filePath, hash);
  add(emitter, "objectValue", objectKey);
  const entries: WrittenEntry[] = [];
  for (const pair of children(hash)) {
    if (SPREAD_TYPES.has(pair.type)) {
      entries.push(writtenEntry(emitter, pair, hash));
      continue;
    }
    if (pair.type !== "pair") {
      continue;
    }
    const key = field(pair, "key");
    const value = pairValue(pair);
    if (key === null || value === null) {
      continue;
    }
    const position = String(entries.length);
    entries.push(writtenEntry(emitter, value, pair));
    const keyText = pairKeyText(key);
    if (keyText === null) {
      add(emitter, "holdsUnderKey", objectKey, valueKey(emitter, value, pair));
      add(
        emitter,
        "computedKeyAt",
        objectKey,
        position,
        valueKey(emitter, key, pair),
      );
      continue;
    }
    add(
      emitter,
      "holdsProperty",
      objectKey,
      keyText,
      valueKey(emitter, value, pair),
    );
  }
  addEntryRows(rowsOf(emitter), objectKey, entries);
}

/**
 * Iteration methods whose block runs once per element, with the element
 * given to the first variable and, for `each_with_index`, the position
 * to the second. They come from `Enumerable`, so the adapter recognizes
 * them without a pack, as it does `ENV`.
 */
const LOOP_METHODS = new Set(["each", "each_with_index", "map"]);

/** The loop method whose block takes the position after the element. */
const COUNTING_LOOP = "each_with_index";

/**
 * `elementOf` for the variable a loop block gives each element, and
 * `elementPartOf` for each variable of a block that takes the element
 * apart, as `|name, kind|` and `|(name, kind)|` do. `each_with_index`
 * gives the element and then its position, which `positionOf` ties to
 * the first variable the element went to. `call` is the node the block
 * is written in.
 */
function emitLoopVariables(
  emitter: Emitter,
  block: RbNode,
  call: RbNode,
): void {
  const receiver = call.type === "call" ? field(call, "receiver") : null;
  const method = receiver === null ? null : field(call, "method");
  if (receiver === null || method === null || !LOOP_METHODS.has(method.text)) {
    return;
  }
  const variables = children(field(block, "parameters")).filter(
    (variable) => variable.type !== "block_parameter",
  );
  const counting = method.text === COUNTING_LOOP;
  const [first, position] = variables;
  if (first === undefined || (counting && variables.length > 2)) {
    return;
  }
  const taken =
    counting || variables.length === 1
      ? elementTakenBy(first)
      : partsTakenBy(variables);
  // A block variable is keyed on the block, the way a read of it is.
  const blockKey = nodeId(emitter.filePath, block);
  const over = valueKey(emitter, receiver, call);
  for (const variable of taken) {
    const key = `${blockKey}#${variable.name}`;
    if (variable.part === null) {
      add(emitter, "elementOf", key, over);
      continue;
    }
    add(emitter, "elementPartOf", key, over, variable.part);
  }
  const [anchor] = taken;
  if (counting && position?.type === "identifier" && anchor !== undefined) {
    add(
      emitter,
      "positionOf",
      `${blockKey}#${position.text}`,
      `${blockKey}#${anchor.name}`,
    );
  }
}

/** A block variable and the part of the element it is given, or null for the whole element. */
interface TakenVariable {
  readonly name: string;
  readonly part: string | null;
}

/** What one block variable takes of the element: all of it, or its parts when it is written `(name, kind)`. */
function elementTakenBy(variable: RbNode): TakenVariable[] {
  if (variable.type === "identifier") {
    return [{ name: variable.text, part: null }];
  }
  return variable.type === "destructured_parameter"
    ? partsTakenBy(children(variable))
    : [];
}

/**
 * The variables an element is taken apart into, each with its position.
 * A nested one takes more than one part, so it is left out, and a splat
 * takes what is left, so the variables after it have no fixed position.
 */
function partsTakenBy(variables: readonly RbNode[]): TakenVariable[] {
  const parts: TakenVariable[] = [];
  for (const [position, variable] of variables.entries()) {
    if (variable.type === "splat_parameter") {
      break;
    }
    if (variable.type === "identifier") {
      parts.push({ name: variable.text, part: String(position) });
    }
  }
  return parts;
}

/** Ruby's call for defining a method at run time. Its first argument is the method's name. */
const DEFINE_METHOD_CALL = "define_method";

/**
 * Records a `define_method` call in a class body or inside a class method.
 * The method's name is whatever the argument evaluates to. The value
 * evaluator works that out later from these same facts, so this does not
 * read the argument.
 */
function emitDynamicDefinition(
  emitter: Emitter,
  call: RbNode,
  type: string,
): void {
  if (
    emitter.selfKey === null ||
    type !== "call" ||
    field(call, "method")?.text !== DEFINE_METHOD_CALL
  ) {
    return;
  }
  const receiver = field(call, "receiver");
  if (receiver !== null && receiver.type !== "self") {
    return;
  }
  const ownerKey =
    emitter.enclosing === null
      ? emitter.selfKey
      : emitter.selfRuns === "classMethods"
        ? nodeId(emitter.filePath, emitter.enclosing)
        : null;
  if (ownerKey === null) {
    return;
  }
  const args = field(call, "arguments");
  const first = args === null ? undefined : children(args)[0];
  // With no argument, the call's own key is used as the name, which settles on nothing.
  const nameKey = nodeId(emitter.filePath, first ?? call);
  add(emitter, "definesMethodFrom", ownerKey, nameKey);
}

/**
 * One expression the walk reached. Each read of `type` or `parent` off a
 * tree-sitter node is a call into WASM, so the walk reads them once and
 * hands them on.
 */
type ExpressionVisit = (child: RbNode, type: string, parent: RbNode) => void;

/**
 * The keys of the blocks a walk is inside, innermost last. A block's
 * calls are its method's calls too, so the walk states them for every
 * block it is in as it reaches each one.
 */
interface OpenBlocks {
  readonly filePath: string;
  readonly keys: string[];
}

/**
 * Visits every expression under a node once, stopping at nested
 * definitions and adding each to `nested` when the caller passes a list.
 * Given `blocks`, it keeps the blocks around the node being visited.
 */
function walkExpressions(
  node: RbNode,
  visit: ExpressionVisit,
  nested: RbNode[] | null = null,
  blocks: OpenBlocks | null = null,
): void {
  for (const child of children(node)) {
    walkExpression(child, node, visit, nested, blocks);
  }
}

/** Visits one expression written in `parent`, and every expression under it, as `walkExpressions` visits each child. */
function walkExpression(
  node: RbNode,
  parent: RbNode,
  visit: ExpressionVisit,
  nested: RbNode[] | null,
  blocks: OpenBlocks | null,
): void {
  const type = readAsType(node, parent);
  if (OWN_BODY_TYPES.has(type)) {
    nested?.push(node);
    return;
  }
  visit(node, type, parent);
  const opens = blocks !== null && isHandedBlock(type, parent);
  if (opens) {
    blocks.keys.push(nodeId(blocks.filePath, node));
  }
  walkExpressions(node, visit, nested, blocks);
  if (opens) {
    blocks.keys.pop();
  }
}

/** A block written with a call, which the call runs. */
function isHandedBlock(type: string, parent: RbNode): boolean {
  return BLOCK_TYPES.has(type) && parent.type === "call";
}

/**
 * A block is a function the call it is written with runs, and the
 * summary walk reads its statements as part of the body around it.
 */
function emitBlockFunction(
  emitter: Emitter,
  block: RbNode,
  call: RbNode,
): void {
  const blockKey = nodeId(emitter.filePath, block);
  const callKey = nodeId(emitter.filePath, call);
  add(emitter, "func", blockKey);
  add(emitter, "inlineFn", blockKey);
  add(emitter, "callBlock", callKey, blockKey);
  if (RUNS_BLOCK_IN_PLACE.has(field(call, "method")?.text ?? "")) {
    add(emitter, "runsBlockInPlace", callKey);
  }
  emitBodyCallPositions(emitter, blockKey, field(block, "body"));
  if (emitter.enclosing !== null) {
    add(
      emitter,
      "containsFn",
      nodeId(emitter.filePath, emitter.enclosing),
      blockKey,
    );
  }
}

/**
 * `bodyCallAt` for each call written as a statement of `body`, which the
 * method, block, class or file at `ownerKey` runs in that order, and
 * `nestedBodyCall` for each one written inside another statement.
 */
function emitBodyCallPositions(
  emitter: Emitter,
  ownerKey: string,
  body: RbNode | null,
): void {
  if (body !== null) {
    emitCallPositions(emitter, ownerKey, bodyStatements(body));
  }
}

/** `emitBodyCallPositions` for the statements a body runs, given as a list. */
function emitCallPositions(
  emitter: Emitter,
  ownerKey: string,
  statements: readonly RbNode[],
): void {
  const runsAsMethod = (name: RbNode) => isBareCall(name, emitter.enclosing);
  callStatementsIn(statements, runsAsMethod).forEach(
    ({ call, nested }, position) => {
      const callKey = nodeId(emitter.filePath, call);
      add(emitter, "bodyCallAt", ownerKey, String(position), callKey);
      if (nested) {
        add(emitter, "nestedBodyCall", callKey);
      }
    },
  );
}

/**
 * A call written in a block is the block's own call, and the call of
 * every block around it. DESIGN.md says why a bare name Ruby runs as a
 * method is left out.
 */
function emitBlockCalls(
  emitter: Emitter,
  blocks: OpenBlocks,
  type: string,
  site: CallSite | null,
): void {
  if (type !== "call" || site === null) {
    return;
  }
  for (const blockKey of blocks.keys) {
    add(emitter, "makesCall", blockKey, site.key);
  }
}

/** Keys written as literals. A read with one of these is a property read, which `readsProperty` covers. */
const WRITTEN_KEY_TYPES = new Set([
  "string",
  "integer",
  "simple_symbol",
  "bare_string",
  "bare_symbol",
]);

/**
 * Records `settings[name]` and `settings.fetch(name)` as a read of the
 * container under a computed key. This records every container. The
 * rules decide which containers are the environment.
 */
function emitKeyedRead(
  emitter: Emitter,
  site: RbNode,
  container: RbNode,
  key: RbNode,
  keyParent: RbNode | null,
): void {
  // `ENV["#{name}_KEY"]` writes its key as a template, which the program
  // works out like any other computed key.
  if (WRITTEN_KEY_TYPES.has(key.type) && !isInterpolated(key)) {
    return;
  }
  const siteKey = nodeId(emitter.filePath, site);
  const containerKey = valueKey(emitter, container, site);
  add(
    emitter,
    "readsKeyed",
    siteKey,
    containerKey,
    valueKey(emitter, key, keyParent),
  );
  // Nothing in Ruby narrows a key the program works out, so the read can
  // take any entry a hash or an array is written with. A class or an
  // instance runs its own `[]` or `fetch`, so its methods are not entries.
  add(emitter, "choosesWrittenEntry", siteKey, containerKey);
}

function emitKeyedElement(
  emitter: Emitter,
  node: RbNode,
  parent: RbNode,
): void {
  const object = field(node, "object");
  if (object === null) {
    return;
  }
  if (isWriteTarget(node, parent)) {
    emitAssignedValue(emitter, node, parent);
    return;
  }
  const index = children(node).find((child) => child.id !== object.id);
  if (index !== undefined) {
    emitKeyedRead(emitter, node, object, index, node);
    emitWrittenKeyRead(emitter, node, object, index);
    emitSubscript(emitter, node, object, index);
  }
}

/** On an object whose class has a `[]`, the subscript runs that method. */
function emitSubscript(
  emitter: Emitter,
  site: RbNode,
  object: RbNode,
  key: RbNode,
): void {
  const siteKey = nodeId(emitter.filePath, site);
  add(
    emitter,
    "subscript",
    siteKey,
    valueKey(emitter, object, site),
    valueKey(emitter, key, site),
  );
  addSideOfTests(emitter, siteKey);
}

/**
 * `params[:tenant_id]` and `headers["X-Tenant-Id"]`, an entry read at a
 * key the source writes out. A hash's entries are not its methods, so
 * this is `readsEntry` and not `readsProperty`.
 */
function emitWrittenKeyRead(
  emitter: Emitter,
  site: RbNode,
  container: RbNode,
  key: RbNode,
): void {
  const name = symbolValue(key) ?? stringLiteralValue(key);
  if (name !== null) {
    add(
      emitter,
      "readsEntry",
      nodeId(emitter.filePath, site),
      valueKey(emitter, container, site),
      name,
    );
  }
}

function emitKeyedFetch(emitter: Emitter, site: CallSite): void {
  const { receiver, method } = site;
  if (receiver === null || method?.text !== "fetch") {
    return;
  }
  const args = field(site.node, "arguments");
  const key = readCallArgs(args).positional[0];
  if (key !== undefined) {
    emitKeyedRead(emitter, site.node, receiver, key, args);
  }
}

/** The operators whose value is whichever side they pick. */
const FALLBACK_OPERATORS = new Set(["||", "or"]);

/**
 * The sides of `a || b` or `a or b` whose value can be the expression's,
 * or null for any other expression. A side that raises hands back no
 * value, so `find(id) || raise(NotFound)` has one branch. `x ||= y` needs
 * nothing here, since the write it makes is already recorded as a write
 * of `y`.
 */
function fallbackBranchesOf(
  node: RbNode,
  type: string,
  enclosing: RbNode | null,
): RbNode[] | null {
  if (
    type !== "binary" ||
    !FALLBACK_OPERATORS.has(field(node, "operator")?.text ?? "")
  ) {
    return null;
  }
  const left = field(node, "left");
  const right = field(node, "right");
  /* istanbul ignore start */
  if (left === null || right === null) {
    return null;
  }
  /* istanbul ignore stop */
  return [left, right].filter((side) => !raises(side, enclosing));
}

/** Kernel's methods that raise, and so never hand back a value. */
const RAISING_METHODS = new Set(["raise", "fail"]);

/** Whether an expression is a call of `raise` or `fail`, bare or off `Kernel`. */
function raises(written: RbNode, enclosing: RbNode | null): boolean {
  const node = readThrough(written);
  if (node.type === "identifier") {
    return RAISING_METHODS.has(node.text) && isBareCall(node, enclosing);
  }
  if (node.type !== "call") {
    return false;
  }
  const receiver = field(node, "receiver");
  return (
    RAISING_METHODS.has(field(node, "method")?.text ?? "") &&
    (receiver === null || receiver.text === "Kernel")
  );
}

function emitExpressionFacts(emitter: Emitter, node: RbNode): void {
  // The walk below starts at the children, so a statement that is itself
  // a `define_method` call is checked here.
  emitDynamicDefinition(emitter, node, node.type);
  const blocks: OpenBlocks = { filePath: emitter.filePath, keys: [] };
  walkExpressions(node, expressionVisit(emitter, blocks), null, blocks);
}

/**
 * The facts a statement of a class body gives, its own among them. A walk
 * over a method body or a file reaches each statement as a child, and a
 * class body's statements are walked one at a time, so a call written as
 * one, `isolate_namespace Billing` say, is visited here first.
 */
function emitStatementFacts(emitter: Emitter, statement: RbNode): void {
  const blocks: OpenBlocks = { filePath: emitter.filePath, keys: [] };
  const visit = expressionVisit(emitter, blocks);
  visit(statement, statement.type, statement.parent ?? statement);
  walkExpressions(statement, visit, null, blocks);
}

/**
 * The facts a body-block call such as `included do` gives, and those of
 * what it is passed. The class body reads the block's statements as its
 * own, so the walk leaves the block alone and states only which calls it
 * writes, for a rule that lists the calls of a class body.
 */
function emitBodyBlockCallFacts(emitter: Emitter, call: RbNode): void {
  const blocks: OpenBlocks = { filePath: emitter.filePath, keys: [] };
  const visit = expressionVisit(emitter, blocks);
  visit(call, call.type, call.parent ?? call);
  const args = field(call, "arguments");
  if (args !== null) {
    walkExpressions(args, visit, null, blocks);
  }
  const block = field(call, "block");
  if (block !== null) {
    const blockKey = nodeId(emitter.filePath, block);
    const callKey = nodeId(emitter.filePath, call);
    add(emitter, "callBlock", callKey, blockKey);
    add(emitter, "runsBlockInPlace", callKey);
    emitBodyCallPositions(emitter, blockKey, field(block, "body"));
  }
}

/** What a walk over expressions states for each one it reaches. */
function expressionVisit(
  emitter: Emitter,
  blocks: OpenBlocks,
): ExpressionVisit {
  return (child, type, parent) => {
    const site = callSiteAt(emitter, child, type, parent);
    emitExpressionFact(emitter, child, type, parent, site);
    emitBlockCalls(emitter, blocks, type, site);
  };
}

/** The facts one expression gives, with the call at it read once by the caller. */
function emitExpressionFact(
  emitter: Emitter,
  child: RbNode,
  type: string,
  parent: RbNode,
  site: CallSite | null,
): void {
  emitDynamicDefinition(emitter, child, type);
  if (site !== null) {
    emitCall(emitter, site);
    emitKeyedFetch(emitter, site);
  }
  if (type === "element_reference") {
    emitKeyedElement(emitter, child, parent);
  }
  if (ARRAY_TYPES.has(type)) {
    emitArray(emitter, child);
  }
  if (type === "hash") {
    emitHash(emitter, child);
  }
  const branches = fallbackBranchesOf(child, type, emitter.enclosing);
  if (branches !== null) {
    for (const branch of branches) {
      add(
        emitter,
        "fallbackBranch",
        nodeId(emitter.filePath, child),
        valueKey(emitter, branch, child),
      );
    }
  } else if (
    WRITTEN_VALUE_TYPES.has(type) &&
    !(type === "element_reference" && emitRestEntryRead(emitter, child))
  ) {
    add(emitter, "writtenValue", nodeId(emitter.filePath, child));
  }
  if (type === "nil") {
    add(emitter, "placeholderValue", nodeId(emitter.filePath, child));
  }
  // A builder method that returns `self` returns an instance of its own
  // class, so the next call in a chain runs a method that class declares.
  if (type === "self" && emitter.selfKey !== null) {
    add(emitter, "binds", nodeId(emitter.filePath, child), emitter.selfKey);
  }
  if (type === "instance_variable") {
    emitInstanceRead(emitter, child, parent);
  }
  if (ASSIGNMENT_TYPES.has(type) && !collectWrite(emitter, child, type)) {
    emitUnplacedWrite(emitter, child, type);
  }
  if (BLOCK_TYPES.has(type)) {
    emitBlockValue(emitter, child);
    emitLoopVariables(emitter, child, parent);
  }
  if (isHandedBlock(type, parent)) {
    emitBlockFunction(emitter, child, parent);
  }
  const pieces = TEMPLATE_PIECES[type]?.(emitter, child) ?? [];
  if (pieces.length > 0) {
    addTemplateRows(rowsOf(emitter), nodeId(emitter.filePath, child), pieces);
  }
  for (const branch of BRANCHES_OF[type]?.(child) ?? []) {
    add(
      emitter,
      "conditionalBranch",
      nodeId(emitter.filePath, child),
      valueKey(emitter, branch, child),
    );
  }
  if (type === "binary") {
    const operator = field(child, "operator")?.text;
    if (operator !== undefined) {
      BINARY_FACTS[operator]?.(emitter, child);
    }
  }
  if (type === "block_argument") {
    emitBlockArgument(emitter, child);
  }
  if (type === "optional_parameter") {
    emitParameterDefault(emitter, child);
  }
}

/**
 * A string's or a symbol's text and the values it interpolates with
 * `#{}`, in source order. Empty for one with nothing interpolated, which
 * is written out whole and needs no pieces.
 */
function interpolatedPieces(emitter: Emitter, string: RbNode): TemplatePiece[] {
  const parts = children(string);
  if (!parts.some((part) => part.type === "interpolation")) {
    return [];
  }
  return parts.flatMap((part): TemplatePiece[] => {
    if (part.type === "string_content") {
      return [{ text: part.text }];
    }
    const expression =
      part.type === "interpolation" ? children(part)[0] : undefined;
    return expression === undefined
      ? []
      : [{ hole: valueKey(emitter, expression, part) }];
  });
}

/** `"a" "#{b}"`, whose strings are joined into one, each a hole of the whole. */
function adjacentPieces(emitter: Emitter, joined: RbNode): TemplatePiece[] {
  return children(joined).map((part) => ({
    hole: valueKey(emitter, part, joined),
  }));
}

/** The pieces of a string built from others, by the string's node type. */
const TEMPLATE_PIECES: Partial<
  Record<string, (emitter: Emitter, node: RbNode) => TemplatePiece[]>
> = {
  string: interpolatedPieces,
  delimited_symbol: interpolatedPieces,
  chained_string: adjacentPieces,
};

/** `foo(&app)` hands `app` to the call as its block. */
function emitBlockArgument(emitter: Emitter, argument: RbNode): void {
  const [handed] = children(argument);
  if (handed !== undefined) {
    add(
      emitter,
      "holdsUnderKey",
      nodeId(emitter.filePath, argument),
      valueKey(emitter, handed, argument),
    );
  }
}

/** `|a = app|` or `->(a = app)`: the parameter takes `app` when nothing is passed. */
function emitParameterDefault(emitter: Emitter, param: RbNode): void {
  const name = field(param, "name");
  const value = field(param, "value");
  if (name !== null && value !== null) {
    add(
      emitter,
      "paramDefault",
      valueKey(emitter, name, param),
      valueKey(emitter, value, param),
    );
  }
}

/** Ruby's append, `apps << app`, which Array, Set and IO all define. */
const APPEND = "<<";

/**
 * Ruby runs `out << line` as the method `<<` on `out`, so it is stated as
 * that call too. No body lists it, so only a reader asking at it sees it.
 */
function emitAppend(emitter: Emitter, binary: RbNode): void {
  const left = field(binary, "left");
  const right = field(binary, "right");
  const operator = field(binary, "operator");
  if (left === null || right === null) {
    return;
  }
  const leftKey = valueKey(emitter, left, binary);
  const rightKey = valueKey(emitter, right, binary);
  add(emitter, "holdsUnderKey", leftKey, rightKey);
  if (operator === null) {
    return;
  }
  const callKey = nodeId(emitter.filePath, binary);
  const calleeKey = nodeId(emitter.filePath, operator);
  addCall(emitter, callKey, calleeKey);
  add(emitter, "readsProperty", calleeKey, leftKey, APPEND);
  add(emitter, "callArg", callKey, "0", rightKey);
}

/** `price > 100` inside Sequel's `where { }`, which reads it as a condition on the column. */
function emitComparison(emitter: Emitter, binary: RbNode): void {
  const left = field(binary, "left");
  const right = field(binary, "right");
  if (left !== null && right !== null) {
    const comparisonKey = nodeId(emitter.filePath, binary);
    const leftKey = valueKey(emitter, left, binary);
    const rightKey = valueKey(emitter, right, binary);
    add(emitter, "compares", comparisonKey, leftKey, rightKey);
    add(
      emitter,
      "comparesWith",
      comparisonKey,
      leftKey,
      field(binary, "operator")?.text ?? "",
      rightKey,
    );
  }
}

const COMPARISON_OPERATORS = ["==", "!=", "<", "<=", ">", ">=", "===", "<=>"];

/** What a binary expression states, by its operator. */
const BINARY_FACTS: Partial<
  Record<string, (emitter: Emitter, binary: RbNode) => void>
> = {
  [APPEND]: emitAppend,
  ...Object.fromEntries(
    COMPARISON_OPERATORS.map((operator) => [operator, emitComparison]),
  ),
};

/** What a block gives back to whatever runs it: its last expression. */
function emitBlockValue(emitter: Emitter, block: RbNode): void {
  const body = field(block, "body");
  const last = body === null ? null : implicitReturn(body);
  if (last !== null) {
    add(
      emitter,
      "returnsValue",
      nodeId(emitter.filePath, block),
      valueKey(emitter, last),
    );
  }
}

/** The last expression of a branch body, or nothing for an empty one. */
export function lastOf(body: RbNode | null): RbNode[] {
  const last = body === null ? null : implicitReturn(body);
  return last === null ? [] : [last];
}

/** The expressions a conditional's value can be, by the conditional's node type. */
const BRANCHES_OF: Partial<Record<string, (node: RbNode) => RbNode[]>> = {
  conditional: (node) =>
    [field(node, "consequence"), field(node, "alternative")].filter(
      (branch): branch is RbNode => branch !== null,
    ),
  if: ifBranches,
  unless: ifBranches,
  elsif: ifBranches,
  if_modifier: modifierBranch,
  unless_modifier: modifierBranch,
  binary: andBranch,
  case: caseBranches,
  case_match: caseBranches,
  begin: beginBranches,
  rescue: (node) => lastOf(field(node, "body")),
};

/** The clauses of a `case`, whose last expressions are the values it can take. */
const CASE_CLAUSES = new Set(["when", "in_clause"]);

function caseBranches(node: RbNode): RbNode[] {
  return children(node).flatMap((clause) => {
    if (CASE_CLAUSES.has(clause.type)) {
      return lastOf(field(clause, "body"));
    }
    return clause.type === "else" ? lastOf(clause) : [];
  });
}

/** The clauses of a `begin` that are not its own statements. */
const BEGIN_CLAUSES = new Set(["rescue", "else", "ensure"]);

/** A `begin` is its last statement, or its `else` clause's. Each `rescue` states its own. */
function beginBranches(node: RbNode): RbNode[] {
  const last = lastStatement(
    children(node).filter((child) => !BEGIN_CLAUSES.has(child.type)),
  );
  const otherwise = children(node).find((child) => child.type === "else");
  return [
    ...(last === undefined ? [] : [last]),
    ...(otherwise === undefined ? [] : lastOf(otherwise)),
  ];
}

/** `ready && app` is `app` whenever `ready` is true. */
function andBranch(node: RbNode): RbNode[] {
  const right = field(node, "right");
  return right !== null &&
    AND_OPERATORS.has(field(node, "operator")?.text ?? "")
    ? [right]
    : [];
}

const AND_OPERATORS = new Set(["&&", "and"]);

function ifBranches(node: RbNode): RbNode[] {
  const alternative = field(node, "alternative");
  return [
    ...lastOf(field(node, "consequence")),
    ...(alternative?.type === "elsif" ? [alternative] : lastOf(alternative)),
  ];
}

function modifierBranch(node: RbNode): RbNode[] {
  const body = field(node, "body");
  return body === null ? [] : [body];
}

const ASSIGNMENT_TYPES = new Set(["assignment", "operator_assignment"]);

/**
 * `ENV["W"] = v`: the value a plain `=` assigns to an entry. `||=` and
 * the other operators read the entry too, so only `=` is recorded.
 */
function emitAssignedValue(
  emitter: Emitter,
  target: RbNode,
  assignment: RbNode,
): void {
  const value = field(assignment, "right");
  if (assignment.type === "assignment" && value !== null) {
    add(
      emitter,
      "assigns",
      nodeId(emitter.filePath, target),
      valueKey(emitter, value, assignment),
    );
  }
}

/** Whether this node is the left side of an assignment written in `parent`. */
function isWriteTarget(node: RbNode, parent: RbNode): boolean {
  return (
    ASSIGNMENT_TYPES.has(parent.type) && field(parent, "left")?.id === node.id
  );
}

/** Whether an assignment writes this node without reading it. `@url ||= read_url` reads it first. */
function isOnlyWritten(node: RbNode, parent: RbNode): boolean {
  return parent.type === "assignment" && isWriteTarget(node, parent);
}

/**
 * An instance variable belongs to the object, so a read of one is
 * recorded as a property read off the class. `contains` already walks
 * `extends`, so a write in a base class reaches a read in a subclass.
 */
function emitInstanceRead(
  emitter: Emitter,
  node: RbNode,
  parent: RbNode,
): void {
  if (emitter.selfKey === null || isOnlyWritten(node, parent)) {
    return;
  }
  add(
    emitter,
    "readsProperty",
    nodeId(emitter.filePath, node),
    emitter.selfKey,
    node.text,
  );
}

/** One write to `@name` or through a local's setter, with the target node used to order it against the others. */
interface InstanceWrite {
  write: NameWrite;
  target: RbNode;
}

/** One `job.retries = 3`, with the key `job` has there. */
interface NamedWrite extends InstanceWrite {
  objectKey: string;
}

/**
 * Collects an assignment to `@name` or through a local's setter, for the
 * body being walked. Returns whether it collected one.
 */
function collectWrite(emitter: Emitter, node: RbNode, type: string): boolean {
  const instances = emitter.instanceWrites;
  const named = emitter.namedWrites;
  const left = field(node, "left");
  const right = field(node, "right");
  if (left === null || right === null) {
    return false;
  }
  const leftType = left.type;
  if (leftType === "instance_variable" && instances !== null) {
    collectInstanceWrite(emitter, instances, left, {
      at: node,
      value: valueWritten(node, type, right),
    });
    return true;
  }
  if (leftType === "call" && named !== null) {
    return collectNamedWrite(emitter, named, left, {
      at: node,
      value: valueWritten(node, type, right),
    });
  }
  return false;
}

/**
 * A write no store collected: through a key, `h[k] = app`, to a global
 * or a class variable, or through a setter on something other than a
 * local the body declares. Each is stated so `passedOn` can see it.
 */
function emitUnplacedWrite(emitter: Emitter, node: RbNode, type: string): void {
  const left = field(node, "left");
  const right = field(node, "right");
  const value = right === null ? null : valueWritten(node, type, right);
  if (left === null || value === null) {
    return;
  }
  const valueAt = valueKey(emitter, value, node);
  if (left.type === "element_reference") {
    const object = field(left, "object");
    if (object !== null) {
      add(emitter, "holdsUnderKey", valueKey(emitter, object, left), valueAt);
    }
    return;
  }
  const target = UNPLACED_TARGETS[left.type]?.(emitter, left) ?? null;
  if (target !== null) {
    add(
      emitter,
      "storesProperty",
      target.objectKey,
      target.property,
      valueAt,
      UNPLACED_STORE_NAME,
    );
  }
}

/** The object and the property a write goes to, for a target no store places. */
interface UnplacedTarget {
  objectKey: string;
  property: string;
}

/** By the node type of the left side. A global belongs to the program, keyed where it is written. */
const UNPLACED_TARGETS: Partial<
  Record<string, (emitter: Emitter, left: RbNode) => UnplacedTarget | null>
> = {
  global_variable: (emitter, left) => ({
    objectKey: nodeId(emitter.filePath, left),
    property: left.text,
  }),
  class_variable: (emitter, left) => ({
    objectKey: emitter.selfKey ?? nodeId(emitter.filePath, left),
    property: left.text,
  }),
  instance_variable: (emitter, left) => ({
    objectKey: emitter.selfKey ?? nodeId(emitter.filePath, left),
    property: left.text,
  }),
  call: (emitter, left) => {
    const receiver = field(left, "receiver");
    const method = field(left, "method");
    if (method === null) {
      return null;
    }
    return {
      objectKey:
        receiver === null
          ? (emitter.selfKey ?? nodeId(emitter.filePath, left))
          : valueKey(emitter, receiver, left),
      property: method.text,
    };
  },
};

/** The assignment a write happens at, and the value it writes. */
interface Assigned {
  at: RbNode;
  value: RbNode | null;
}

/**
 * The value an assignment writes. `x ||= y` writes `y` when it writes at
 * all, and `count += 1` writes a value the source never states, so it has
 * no value.
 */
function valueWritten(
  node: RbNode,
  type: string,
  right: RbNode,
): RbNode | null {
  if (type === "assignment") {
    return right;
  }
  return WHOLE_VALUE_OPERATORS.has(field(node, "operator")?.text ?? "")
    ? right
    : null;
}

function collectInstanceWrite(
  emitter: Emitter,
  collector: Map<string, InstanceWrite[]>,
  left: RbNode,
  { at, value }: Assigned,
): void {
  const written = collector.get(left.text) ?? [];
  written.push({
    write: describeWrite(emitter, {
      name: left.text,
      target: left,
      value,
      at,
      fromParameter: false,
    }),
    target: left,
  });
  collector.set(left.text, written);
}

/**
 * `job.retries = 3`, which Ruby runs as the setter `retries=`, on a local
 * the body declares. A local of another scope, such as a block's
 * parameter, is written at a time this body cannot order against its
 * reads, and `self.x =` and `Const.x =` call a method of a class.
 */
function collectNamedWrite(
  emitter: Emitter,
  collected: NamedWrites,
  left: RbNode,
  { at, value }: Assigned,
): boolean {
  const receiver = field(left, "receiver");
  const method = field(left, "method");
  if (
    receiver?.type !== "identifier" ||
    method === null ||
    !declaresLocal(emitter, collected, receiver)
  ) {
    return false;
  }
  const { filePath, enclosing } = emitter;
  const key = `${sharedNameKey(filePath, receiver, enclosing, left)} ${method.text}`;
  const group = collected.byProperty.get(key) ?? {
    property: method.text,
    writes: [],
  };
  group.writes.push({
    objectKey: valueKey(emitter, receiver, left),
    write: describeWrite(emitter, {
      name: method.text,
      target: left,
      value,
      at,
      fromParameter: false,
    }),
    target: left,
  });
  collected.byProperty.set(key, group);
  return true;
}

/** Whether a name is a local of the body being walked, and not one of its parameters. */
function declaresLocal(
  emitter: Emitter,
  collected: NamedWrites,
  name: RbNode,
): boolean {
  const owner = ownerOfName(name, name.text, emitter.enclosing);
  return (
    isLocalName(name, name.text, emitter.enclosing) &&
    owner?.id === emitter.enclosing?.id &&
    !collected.parameters.has(name.text)
  );
}

/**
 * What each property a body writes through a local ends up with. It is
 * stated only when the writes settle the way a reassigned local's do,
 * since a rule cannot tell a read before the write from one after it.
 */
function emitNamedStores(emitter: Emitter): void {
  const collected = emitter.namedWrites;
  if (collected === null) {
    return;
  }
  for (const group of collected.byProperty.values()) {
    const targets = group.writes.map((written) => written.target);
    const described = group.writes.map((written) => written.write);
    const settled = valueLeftByWrites(
      described,
      propertyWritesRunInOrder(
        collected.body,
        targets[0]?.text ?? group.property,
        targets,
      ),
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
 * The writes to one property that its stated stores leave out, stated as
 * unplaced so a question about where a value goes still finds them.
 */
function emitUnplacedWrites(
  emitter: Emitter,
  objectKey: string,
  property: string,
  writes: readonly NameWrite[],
  stated: readonly (string | null)[],
): void {
  for (const write of writes) {
    if (write.value !== null && !stated.includes(write.value)) {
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

/**
 * The values one instance variable can end up with. When the writes run
 * in order, the last one wins. When a branch or a loop decides which write
 * runs, every write's value is kept, so a reader that needs one answer
 * sees more than one source.
 */
function settledWrites(
  writes: readonly InstanceWrite[],
  ordered: boolean,
): string[] {
  const described = writes.map((written) => written.write);
  const settled = valueLeftByWrites(described, ordered);
  if (settled !== null) {
    return [settled];
  }
  const left: string[] = [];
  for (const write of described) {
    if (write.value !== null && !write.narrowsName) {
      left.push(write.value);
    }
  }
  return left;
}

/** Records the instance variables that a class body's own statements assign, outside any method. */
function emitInstanceWrites(
  emitter: Emitter,
  classKey: string,
  collected: ReadonlyMap<string, InstanceWrite[]>,
): void {
  for (const [name, writes] of collected) {
    const stated = settledWrites(writes, false);
    for (const value of stated) {
      add(emitter, "holdsProperty", classKey, name, value);
    }
    emitUnplacedWrites(
      emitter,
      classKey,
      name,
      writes.map((written) => written.write),
      stated,
    );
  }
}

/**
 * Records what one method's body stores in each instance variable. The
 * rules then attach it to the class. A write like
 * `@thing = @thing.where(a: 1)` is skipped, because its result depends on
 * a value another method assigned.
 */
function emitInstanceStores(
  emitter: Emitter,
  funcKey: string,
  body: RbNode,
  collected: ReadonlyMap<string, InstanceWrite[]>,
): void {
  for (const [name, writes] of collected) {
    const deciding = writes.filter((written) => !written.write.narrowsName);
    const stated =
      deciding.length === 0
        ? []
        : settledWrites(
            deciding,
            instanceWritesRunInOrder(
              body,
              name,
              deciding.map((written) => written.target),
            ),
          );
    for (const value of stated) {
      add(emitter, "storesProperty", funcKey, name, value, RECEIVER_STORE_NAME);
    }
    emitUnplacedWrites(
      emitter,
      emitter.selfKey ?? funcKey,
      name,
      writes.map((written) => written.write),
      stated,
    );
  }
}

/** The last expression of a body, which Ruby returns when the body ends without a `return`. */
export function implicitReturn(body: RbNode): RbNode | null {
  return implicitReturnOf(children(body));
}

/** `implicitReturn` for a body's statements given as a list. */
function implicitReturnOf(written: readonly RbNode[]): RbNode | null {
  const last = lastStatement(
    written.filter(
      (child) => child.type !== "rescue" && child.type !== "ensure",
    ),
  );
  if (last === undefined || last.type === "return") {
    return null;
  }
  // The clause after a body's rescues, whose value the body gives back.
  if (last.type === "else") {
    return implicitReturn(last);
  }
  return assignedValueOf(last) ?? last;
}

/**
 * The right side of an assignment, since an assignment evaluates to the
 * value it wrote. A method whose last line is `@filters ||= %i[...]`
 * returns that list.
 */
function assignedValueOf(node: RbNode): RbNode | null {
  const type = node.type;
  if (!ASSIGNMENT_TYPES.has(type)) {
    return null;
  }
  const right = field(node, "right");
  return right === null ? null : valueWritten(node, type, right);
}

/**
 * A lambda can be assigned to a name and called later, so it gets the
 * same facts as a method. Emitting a lambda walks its body, so this walk
 * stops at each definition.
 */
function emitLambdasIn(emitter: Emitter, body: RbNode): void {
  for (const child of children(body)) {
    if (child.type === LAMBDA_TYPE) {
      emitMethodFacts(emitter, child);
      continue;
    }
    if (OWN_BODY_TYPES.has(child.type)) {
      continue;
    }
    emitLambdasIn(emitter, child);
  }
}

/**
 * The expression an endless `def name = expr` is. It is the whole body,
 * so it runs as a statement of its own. Null for a body of statements.
 */
function endlessExpression(definition: RbNode, body: RbNode): RbNode | null {
  return METHOD_TYPES.has(definition.type) && body.type !== "body_statement"
    ? body
    : null;
}

/** A lambda's statements are inside a block, one level deeper than a method's. */
function definitionBody(definition: RbNode): RbNode | null {
  const body = field(definition, "body");
  if (body === null || definition.type !== LAMBDA_TYPE) {
    return body;
  }
  return field(body, "body");
}

/** The parameters that a call can't fill by position. */
const TAKES_KEYWORDS: ReadonlySet<string> = new Set([
  "keyword_parameter",
  "hash_splat_parameter",
]);

/** `**options` as the hash of the keyword arguments that no other parameter takes. */
function emitNamedRest(
  emitter: Emitter,
  method: RbNode,
  name: string | null,
): void {
  const use = name === null ? null : namedRestUse(method, name);
  if (name === null || use === null) {
    return;
  }
  const func = nodeId(emitter.filePath, method);
  const key = restKey(emitter, { method, name });
  addNamedRestRows(rowsOf(emitter), func, key, use.names);
  if (use.keepsAll) {
    add(emitter, "paramRestNamed", func, key);
  }
}

/**
 * Emits a method's own facts and returns its key. The caller binds the
 * method's name, because a method in a class belongs to the class and a
 * method at the top of a file belongs to the file.
 */
function emitMethodFacts(emitter: Emitter, method: RbNode): string {
  const funcKey = nodeId(emitter.filePath, method);
  add(emitter, "func", funcKey);
  if (emitter.inTests) {
    add(emitter, "functionInTests", funcKey);
  }

  let position = 0;
  let isAfterRest = false;
  for (const param of parametersOf(method)) {
    const rest = restNameIn(param);
    const paramName = paramNameOf(param);
    if (paramName !== null) {
      const paramKey = `${funcKey}#${paramName.text}`;
      // What follows `*args` gets the last arguments, however many there are.
      if (rest === null && !isAfterRest && !TAKES_KEYWORDS.has(param.type)) {
        add(emitter, "paramOf", funcKey, String(position), paramKey);
      }
      add(emitter, "paramNamed", funcKey, paramName.text, paramKey);
      // A lambda's default is read where the lambda is written, so it
      // can name a local of the method around it.
      const fallback =
        method.type === LAMBDA_TYPE && param.type === "optional_parameter"
          ? field(param, "value")
          : null;
      if (fallback !== null) {
        add(emitter, "paramDefault", paramKey, valueKey(emitter, fallback));
      }
    }
    if (rest !== null && keepsItsEntries(method, rest)) {
      const key = restKey(emitter, { method, name: rest });
      addRestParameterRows(rowsOf(emitter), funcKey, { key, position });
    }
    emitNamedRest(emitter, method, namedRestNameIn(param));
    isAfterRest ||= rest !== null;
    position += TAKES_KEYWORDS.has(param.type) ? 0 : 1;
  }

  const body = definitionBody(method);
  const writes = body === null ? [] : collectWrites(method, body);
  const inside: Emitter = {
    ...emitter,
    enclosing: method,
    classLocals: classLocalsOf(emitter.filePath, writes),
    namedWrites:
      body === null
        ? null
        : {
            body,
            parameters: new Set(
              parametersOf(method).flatMap(
                (param) => paramNameOf(param)?.text ?? [],
              ),
            ),
            byProperty: new Map(),
          },
  };

  if (body === null) {
    emitParameterDefaultFacts(inside, method);
    return funcKey;
  }

  // One walk visits the body, and its rows reach the database grouped by
  // kind: nested definitions, then calls and returns, then each expression's
  // facts. The order the database sees then does not depend on the walk.
  const nested: RbNode[] = [];
  const bodyFacts = new RowBuffer();
  const expressionFacts = new RowBuffer();
  const collecting: Emitter = { ...inside, heldRows: expressionFacts };
  const blocks: OpenBlocks = { filePath: emitter.filePath, keys: [] };
  const taking = methodTakingBlock(emitter.filePath, funcKey, method);
  const visit: ExpressionVisit = (child, type, parent) => {
    const site = callSiteAt(inside, child, type, parent);
    emitBodyFact(bodyFacts, inside, funcKey, child, type, site);
    emitExpressionFact(collecting, child, type, parent, site);
    emitBlockCalls(collecting, blocks, type, site);
    emitHandedBlockRun(bodyFacts, taking, child);
  };
  const endless = endlessExpression(method, body);
  if (endless === null) {
    walkExpressions(body, visit, nested, blocks);
  } else {
    walkExpression(endless, method, visit, nested, blocks);
  }
  const statements = endless === null ? bodyStatements(body) : [endless];

  for (const definition of nested) {
    const definitionKey = nodeId(emitter.filePath, definition);
    add(emitter, "containsFn", funcKey, definitionKey);
    // The summary walk reads such a lambda's statements as part of this
    // body, the way it reads a block's.
    if (isLambdaArgument(definition)) {
      add(emitter, "inlineFn", definitionKey);
    }
  }
  bodyFacts.flushInto(emitter.db);
  // The method's own scope, so a local or a parameter read as a statement is no call.
  emitCallPositions(inside, funcKey, statements);
  const implicit = implicitReturnOf(statements);
  if (implicit !== null) {
    add(inside, "returnsValue", funcKey, valueKey(inside, implicit));
  }
  expressionFacts.flushInto(emitter.db);
  emitNamedStores(inside);
  emitScopeWrites(inside, writes, method.tree);
  // A lambda can be assigned to a name and called later, so it gets the
  // same facts as a method.
  for (const definition of nested) {
    if (definition.type === LAMBDA_TYPE) {
      emitMethodFacts(inside, definition);
    }
  }
  emitParameterDefaultFacts(inside, method);

  return funcKey;
}

/** The parameters whose default runs when a call leaves the argument out. */
const DEFAULTED_PARAMETER_TYPES = new Set([
  "optional_parameter",
  "keyword_parameter",
]);

/**
 * The facts of what a method's parameter defaults read. A default runs
 * inside the method, so a name in it means what it means in the body.
 * The method's own calls and returns still come from its body alone.
 */
function emitParameterDefaultFacts(emitter: Emitter, method: RbNode): void {
  if (method.type === LAMBDA_TYPE) {
    return;
  }
  const visit: ExpressionVisit = (child, type, parent) =>
    emitExpressionFact(
      emitter,
      child,
      type,
      parent,
      callSiteAt(emitter, child, type, parent),
    );
  for (const param of parametersOf(method)) {
    const value = DEFAULTED_PARAMETER_TYPES.has(param.type)
      ? field(param, "value")
      : null;
    if (value !== null) {
      visit(value, readAsType(value, param), param);
      walkExpressions(value, visit);
    }
  }
}

/** What one expression in a method's body says about the method: a value it returns, or a call it makes. */
function emitBodyFact(
  rows: RowBuffer,
  emitter: Emitter,
  funcKey: string,
  child: RbNode,
  type: string,
  site: CallSite | null,
): void {
  if (type === "return") {
    // tree-sitter wraps the value of `return x` in an argument list.
    const first = children(child)[0];
    const wrapped = first?.type === "argument_list";
    const returned = wrapped ? children(first)[0] : first;
    if (returned !== undefined) {
      rows.add("returnsValue", [
        funcKey,
        valueKey(emitter, returned, wrapped ? first : child),
      ]);
    }
    // `return a, b` returns an array of both.
    const values = wrapped ? children(first) : [];
    for (const value of values.length > 1 ? values : []) {
      rows.add("holdsUnderKey", [
        nodeId(emitter.filePath, first as RbNode),
        valueKey(emitter, value, first),
      ]);
    }
  }
  if (type === "yield") {
    for (const value of children(children(child)[0] ?? child)) {
      rows.add("yieldsValue", [funcKey, valueKey(emitter, value)]);
    }
  }
  if (site !== null) {
    for (const callee of calleeKeysOf(site)) {
      rows.add("bodyCalls", [funcKey, callee]);
    }
    rows.add("makesCall", [funcKey, site.key]);
  }
}

/** A named method that can be handed a block, as the walk over its body sees it. */
interface MethodTakingBlock {
  readonly filePath: string;
  readonly funcKey: string;
  readonly method: RbNode;
  readonly name: string;
  readonly handed: HandedBlock;
}

function methodTakingBlock(
  filePath: string,
  funcKey: string,
  method: RbNode,
): MethodTakingBlock | null {
  const handed = handedBlockOf(method);
  const name = field(method, "name")?.text;
  if (handed === null || name === undefined) {
    return null;
  }
  return { filePath, funcKey, method, name, handed };
}

/**
 * States each place a method's body runs the block the method was
 * handed, with the method's name and the calls that run is under.
 */
function emitHandedBlockRun(
  rows: RowBuffer,
  taking: MethodTakingBlock | null,
  child: RbNode,
): void {
  if (taking === null) {
    return;
  }
  const under = callsAroundHandedBlockRun(child, taking.method, taking.handed);
  if (under === null) {
    return;
  }
  const runKey = nodeId(taking.filePath, child);
  rows.add("runsHandedBlock", [taking.funcKey, taking.name]);
  rows.add("runsHandedBlockAt", [taking.funcKey, runKey]);
  for (const call of under) {
    rows.add("runsHandedBlockUnder", [runKey, nodeId(taking.filePath, call)]);
  }
}

/** A call, or an array or hash literal: a value built where it is written. */
function isConstruction(value: RbNode): boolean {
  return (
    value.type === "call" ||
    ARRAY_TYPES.has(value.type) ||
    value.type === "hash"
  );
}

/** Source text with whitespace collapsed, so two constructions that differ only in formatting compare equal. */
function sourceOf(node: RbNode): string {
  return node.text.replace(/\s+/g, " ").trim();
}

/**
 * An attribute read in Ruby is also a call, so `query = query.limit` and
 * `query = query.limit(1)` both narrow `query`. The rules work out what
 * either call returns from its value key.
 */
function readFirst(node: RbNode): RbNode | null {
  const inner = readThrough(node);
  if (inner !== node) {
    return inner;
  }
  return node.type === "call" ? field(node, "receiver") : null;
}

/** The Ruby details the shared chain walk needs. Ruby has two node types for a name. */
const CHAIN_READS: ChainReads<RbNode> = {
  nameTypes: RUBY_NAME_TYPES,
  readFirst,
};

/** The key of the argument a name gets out of `*args`, as `url` does in `verb, url = args`. */
function takenKey(emitter: Emitter, { taken }: LocalWrite): string | null {
  return taken === undefined
    ? null
    : listEntryKey(emitter, taken.list, taken.entry);
}

/** The key of the value a write gives a name, read in the lambda when the write is in one. */
function writtenKey(
  emitter: Emitter,
  write: LocalWrite,
  value: RbNode,
): string {
  return readKey(emitter.filePath, value, write.lambda ?? emitter.enclosing);
}

function describeWrite(emitter: Emitter, write: LocalWrite): NameWrite {
  const value = write.value === null ? null : readThrough(write.value);
  return {
    value:
      value === null
        ? takenKey(emitter, write)
        : writtenKey(emitter, write, value),
    placeholder: value?.type === "nil",
    construction:
      value !== null && isConstruction(value) ? sourceOf(value) : null,
    narrowsName:
      value !== null &&
      value.type === "call" &&
      startsAtName(value, write.name, CHAIN_READS),
  };
}

/**
 * The value a name ends up with, or null when its writes do not settle on
 * one. A name written once has that write's value. A parameter that is
 * never reassigned returns null here, because `paramNamed` covers it.
 */
function settledValue(emitter: Emitter, group: NameWrites): string | null {
  const only = group.writes.length === 1 ? group.writes[0] : undefined;
  if (only !== undefined) {
    return only.fromParameter ? null : describeWrite(emitter, only).value;
  }
  return valueLeftByWrites(
    group.writes.map((write) => describeWrite(emitter, write)),
    group.ordered,
  );
}

/**
 * Records the value of each name a scope writes. A name written once gets
 * `binds`, unless its reads have the key of its value already. A reassigned
 * name gets `endsHolding` when its writes settle on one value, and one
 * candidate per write when control flow decides which write a reader sees.
 */
function emitScopeWrites(
  emitter: Emitter,
  groups: readonly NameWrites[],
  tree: RbTree,
): void {
  const { filePath } = emitter;
  const { rewritten, keyOfValue } = namesOf(filePath, tree);
  for (const group of groups) {
    const key = scopedNameKey(filePath, group);
    if (keyOfValue.has(key)) {
      continue;
    }
    // A read before the first write leads to a parameter's key, so the key
    // has what a caller or a loop passes and nothing else.
    if (startsAsParameter(group) && rewritten?.reads.hasName(key) === true) {
      emitCandidates(emitter, key, {
        ...group,
        writes: group.writes.filter((write) => write.fromParameter),
      });
      continue;
    }
    const settled = settledValue(emitter, group);
    if (settled === null) {
      emitCandidates(emitter, key, group);
      continue;
    }
    add(
      emitter,
      group.writes.length === 1 ? "binds" : "endsHolding",
      key,
      settled,
    );
    // Another file can read only a name written at the top of a file.
    if (group.owner === null) {
      add(emitter, "exportsAs", filePath, group.name, settled);
    }
  }
}

/** States what each read of a rewritten local in a file has. */
function emitRewrittenReads(emitter: Emitter, tree: RbTree): void {
  const { db, filePath } = emitter;
  const rewritten = rewrittenNamesOf(filePath, tree);
  if (rewritten !== null) {
    stateRewrittenReads(db, rewritten, {
      ...keysOfFile(filePath),
      keyOfValue: (value) =>
        readKey(filePath, value, enclosingDefinition(value)),
      describe: (write) =>
        describeWrite(
          { ...emitter, enclosing: enclosingDefinition(write.target) },
          write,
        ),
    });
  }
}

/**
 * Records each value a write gives a name whose writes did not settle on
 * one, as `mayHold`. A write that narrows the name is left out. A write
 * with no stated value, such as a `for` target or a block parameter, adds
 * `writesUnstated`. A method parameter adds neither, since `paramNamed`
 * covers it. `writesAllStated` means every write to the name was read.
 */
function emitCandidates(
  emitter: Emitter,
  key: string,
  group: NameWrites,
): void {
  let unstated = false;
  let stated = 0;
  for (const write of group.writes) {
    if (takenKey(emitter, write) !== null) {
      unstated = true;
      continue;
    }
    if (write.value === null) {
      add(emitter, "writesUnstated", key);
      unstated = true;
      continue;
    }
    // The caller supplies a parameter's value, and nothing here says a
    // later write always replaces it, so the writes read are not all of them.
    if (write.fromParameter) {
      unstated = true;
      continue;
    }
    if (!describeWrite(emitter, write).narrowsName) {
      add(emitter, "mayHold", key, writtenKey(emitter, write, write.value));
      stated += 1;
    }
  }
  if (!unstated && stated > 0) {
    add(emitter, "writesAllStated", key);
  }
}

/**
 * The key `self` has inside a method, its own for each method. In an
 * instance method a walk from one construction then reads that
 * construction's fields, and in a class method a subclass that inherits
 * the method can stand in for the class.
 */
export function receiverKeyOf(file: string, method: RbNode): string {
  return `${nodeId(file, method)}#self`;
}

/** A mixin argument written any other way has no name a rule can join on. */
const CONSTANT_REF_TYPES = new Set(["constant", "scope_resolution"]);

/**
 * The modules passed to one kind of mixin call, in the order Ruby's
 * `ancestors` lists them. Each call puts its modules in front of the
 * earlier calls' modules, and `include A, B` puts A in front of B, so
 * both the calls and each call's arguments are reversed.
 */
function mixedInConstants(
  body: RbNode,
  callName: string,
  statements: readonly RbNode[],
): RbNode[] {
  return bareCallArgumentGroups(body, callName, statements)
    .flatMap((group) => [...group].reverse())
    .reverse()
    .map(readThrough)
    .filter((argument) => CONSTANT_REF_TYPES.has(argument.type));
}

/**
 * Each mixin call and the relation its modules are recorded in. Ruby looks
 * a method up in prepended modules, then the class itself, then included
 * modules, then the superclass chain.
 */
const MIXIN_CALLS: readonly [string, "extends" | "prepends"][] = [
  [PREPEND_CALL, "prepends"],
  [INCLUDE_CALL, "extends"],
];

/**
 * A module mixed in with `include` or `prepend` is an ancestor in Ruby's
 * method lookup. An included module comes after the class, so it is
 * recorded as `extends`, like a superclass. A prepended module comes
 * before the class, so its methods win over the class's own, and it is
 * recorded as `prepends` so the rules can tell the two apart.
 *
 * Neither is recorded in `extendsNamed`, which gives the library base a
 * class ends up at. A module is never that base, and listing one there
 * would give a pack a second base to match.
 */
function emitMixinFacts(
  emitter: Emitter,
  classKey: string,
  body: RbNode,
): void {
  const statements = runStatements(body);
  for (const [callName, relation] of MIXIN_CALLS) {
    for (const mixin of mixedInConstants(body, callName, statements)) {
      add(emitter, relation, classKey, valueKey(emitter, mixin));
      // A pack matches a library module, `Sidekiq::Job`, by its written name.
      if (relation === "extends") {
        add(emitter, "mixesInNamed", classKey, mixin.text);
      }
    }
  }
}

/**
 * Emits a method a class body defines and records it on the class: an
 * instance method under its name, and a class method under the name a
 * read off the class uses. `offeredOnClass` lists the instance methods a
 * module also offers on itself.
 */
function emitMethodOfClass(
  within: Emitter,
  classKey: string,
  method: RbNode,
  offeredOnClass: NodeSet,
): void {
  const stored = new Map<string, InstanceWrite[]>();
  const receiverKey = receiverKeyOf(within.filePath, method);
  const onInstance = !definesClassMethod(method, within.bodyBlocks);
  if (onInstance) {
    add(within, "instanceOf", receiverKey, classKey);
  } else {
    add(within, "binds", receiverKey, classKey);
  }
  add(
    within,
    "selfReceiver",
    nodeId(within.filePath, method),
    receiverKey,
    onInstance ? SELF_AS_INSTANCE_NAME : SELF_AS_CLASS_NAME,
  );
  const funcKey = emitMethodFacts(
    {
      ...within,
      selfKey: receiverKey,
      insideMethod: onInstance,
      selfRuns: onInstance ? "instanceMethods" : "classMethods",
      instanceWrites: stored,
    },
    method,
  );
  const name = field(method, "name");
  if (name !== null) {
    emitMethodName(within, classKey, name.text, method, offeredOnClass);
    if (onInstance && name.text === INITIALIZE_METHOD) {
      add(within, "initializes", classKey, funcKey);
    }
  }
  const methodBody = field(method, "body");
  if (methodBody !== null) {
    emitInstanceStores(within, funcKey, methodBody, stored);
  }
}

/** Records a method on its class under one name, its own or an alias. */
function emitMethodName(
  within: Emitter,
  classKey: string,
  name: string,
  method: RbNode,
  offeredOnClass: NodeSet,
): void {
  const onInstance = !definesClassMethod(method, within.bodyBlocks);
  // `module_function` and `extend self` offer a module's instance method
  // on the module as well, so it is read off either.
  const onClass = !onInstance || offeredOnClass.has(method);
  const spellings = [
    ...(onInstance ? [name] : []),
    ...(onClass ? [classSpelling(name)] : []),
  ];
  for (const spelling of spellings) {
    // Ruby looks every method up on the receiver's class, a private one
    // included, so any of them can be overridden.
    add(
      within,
      "holdsProperty",
      classKey,
      spelling,
      nodeId(within.filePath, method),
    );
    for (const [relation, ...row] of memberNameFacts(spelling, {
      overridable: true,
    })) {
      add(within, relation, ...row);
    }
  }
}

/**
 * A class or module is recorded as an object whose properties are its
 * methods, the same way an array or hash is recorded. A method called on
 * an instance then resolves to the method the class declares, and a bare
 * call inside a module resolves to a method the module declares.
 */
function emitClassFacts(emitter: Emitter, cls: RbNode): string {
  const classKey = nodeId(emitter.filePath, cls);
  add(emitter, "objectValue", classKey);

  const body = field(cls, "body");
  if (body !== null) {
    emitMixinFacts(emitter, classKey, body);
  }

  const superclass = field(cls, "superclass");
  const base = superclass === null ? null : (children(superclass)[0] ?? null);
  if (base !== null) {
    add(emitter, "extends", classKey, valueKey(emitter, base));
    // A base class the project does not declare, such as `ActiveRecord::Base`,
    // has no node to bind to, so a pack matches it by the name as written.
    add(emitter, "extendsNamed", classKey, base.text);
  }

  const collected = new Map<string, InstanceWrite[]>();
  const within: Emitter = {
    ...emitter,
    selfKey: classKey,
    insideMethod: false,
    selfRuns: "either",
    instanceWrites: collected,
    namedWrites: null,
  };
  const statements =
    body === null
      ? []
      : bodyStatementsRun(body, cls.type === "module", emitter.bodyBlocks);
  const offeredOnClass = new NodeSet(
    body === null
      ? []
      : singletonMethodsByName(body, emitter.bodyBlocks).values(),
  );
  for (const call of body === null
    ? []
    : bodyBlockCalls(body, cls.type === "module", emitter.bodyBlocks)) {
    emitBodyBlockCallFacts(within, call);
  }
  // A method in a block no pack declares belongs to whatever the block
  // runs against, so it gets its body's facts and is not put on the class.
  const emitMethodsUnder = (statement: RbNode): void => {
    const onClass = new NodeSet([
      ...methodsDefinedAt(statement),
      ...methodsDefinedInBranches(statement),
    ]);
    for (const method of methodsDefinedUnder(statement)) {
      if (onClass.has(method)) {
        emitMethodOfClass(within, classKey, method, offeredOnClass);
        continue;
      }
      emitMethodFacts(emitter, method);
    }
  };
  for (const statement of statements) {
    if (statement.type === "assignment") {
      const left = field(statement, "left");
      const right = field(statement, "right");
      if (left !== null && right !== null && left.type === "constant") {
        add(
          emitter,
          "holdsProperty",
          classKey,
          left.text,
          valueKey(emitter, right),
        );
      }
      // Both sides run in the class body, `config.force_ssl = ENV[...]`
      // as much as a constant's, so a bare call in them is looked up on
      // the class.
      emitStatementFacts(within, statement);
      emitMethodsUnder(statement);
      continue;
    }
    if (NESTING_TYPES.has(statement.type)) {
      // A nested class or module gets its own object, keyed on the node
      // that collectFileConstants binds a qualified name like A::B to.
      const nested = emitClassFacts(emitter, statement);
      const name = field(statement, "name");
      if (name !== null) {
        add(emitter, "holdsProperty", classKey, name.text, nested);
      }
      continue;
    }
    if (!METHOD_TYPES.has(statement.type)) {
      // Ruby runs a class body, so a statement there such as
      // `Settings.filters.each do ... end` gets the same facts as in a method.
      emitStatementFacts(within, statement);
    }
    emitMethodsUnder(statement);
  }
  emitBodyCallPositions(within, classKey, body);
  emitInstanceWrites(within, classKey, collected);
  if (body !== null) {
    emitLambdasIn(within, body);
    for (const { name, method } of aliasesIn(body)) {
      emitMethodName(within, classKey, name, method, offeredOnClass);
    }
  }

  return classKey;
}

/**
 * The method a pack says a class body call defines from a lambda or a
 * block, stated on the class under the name a method of its kind is
 * stated under: `scope :recent, -> { ... }` defines a class method, and
 * Minitest's `test "x" do` an instance method.
 */
export function emitDefinedMethod(
  db: Database,
  classKey: string,
  method: {
    readonly name: string;
    readonly defines: "singleton" | "instance";
    readonly givesBackOne?: boolean;
  },
  bodyKey: string,
): void {
  const stated =
    method.defines === "singleton" ? classSpelling(method.name) : method.name;
  db.add("holdsProperty", [classKey, stated, bodyKey]);
  for (const [relation, ...row] of memberNameFacts(stated, {
    overridable: true,
  })) {
    db.add(relation, row);
  }

  if (method.givesBackOne) {
    // A scope runs on the class (`Order.recent`) and on a relation another
    // finder or scope returned (`Order.where(...).recent`), so state both.
    db.add("classGivesBackOne", [classKey, method.name]);
    db.add("classGivesBackOne", [classKey, classSpelling(method.name)]);
  }
}

/**
 * Walks a file and emits its value facts. Each method is walked on its
 * own, so the returns and calls in a body are recorded against the method
 * they are written in.
 */
export function emitValueFacts(
  db: Database,
  filePath: string,
  root: RbNode,
  bodyBlocks: BodyBlocks = NO_BODY_BLOCKS,
): void {
  const writes = collectWrites(null, root);
  const emitter: Emitter = {
    db,
    heldRows: null,
    filePath,
    enclosing: null,
    selfKey: null,
    insideMethod: false,
    inTests: isTestFileIn(db, filePath),
    selfRuns: "instanceMethods",
    classLocals: classLocalsOf(filePath, writes),
    instanceWrites: null,
    namedWrites: { body: root, parameters: new Set(), byProperty: new Map() },
    bodyBlocks,
  };

  const declaresName = (child: RbNode, key: string): void => {
    const name = field(child, "name");
    if (name === null) {
      return;
    }
    // `module ::Boards` declares `Boards`.
    const declared = compoundName(name);
    add(emitter, "binds", nameId(filePath, declared), key);
    // Another file can refer to a top-level declaration by name.
    add(emitter, "exportsAs", filePath, declared, key);
  };

  const walk = (node: RbNode): void => {
    for (const child of children(node)) {
      if (NESTING_TYPES.has(child.type)) {
        declaresName(child, emitClassFacts(emitter, child));
        // The class's methods belong to the class, so the walk does not
        // descend and record them as the file's.
        continue;
      }
      if (METHOD_TYPES.has(child.type)) {
        declaresName(child, emitMethodFacts(emitter, child));
      }
      walk(child);
    }
  };

  walk(root);
  emitExpressionFacts(emitter, root);
  emitBodyCallPositions(emitter, filePath, root);
  emitNamedStores(emitter);
  emitScopeWrites(emitter, writes, root.tree);
  emitRewrittenReads(emitter, root.tree);
  emitLambdasIn(emitter, root);
  // Every store holding Ruby values needs the language's words, a single
  // file's and a why session's included, and a second file adds nothing.
  addPackWords(db, {
    returnsReceiver: RECEIVER_RETURNS,
    runsForSubscript: [
      { method: SUBSCRIPT_METHOD, on: SELF_AS_INSTANCE_NAME },
      { method: classMemberName(SUBSCRIPT_METHOD), on: SELF_AS_CLASS_NAME },
    ],
  });
}
