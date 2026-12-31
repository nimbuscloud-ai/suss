/**
 * Finds the calls in a Ruby body that read or write the database.
 *
 * A call is database work when the pack lists its method as a read or a
 * write, the class behind its receiver reaches a base class the pack
 * lists, and the project does not declare that method itself. A chain
 * counts once, at the outermost call the library defines. Every other
 * call is left to the reach walk.
 *
 * The receiver's class comes from the constant bindings when the chain
 * starts at a constant, and from the resolution rules otherwise. Loader
 * calls and raw SQL calls are reported through here as well.
 */

import { packRecognizers, runPackRecognizer } from "@suss/extractor";
import { storageBinding } from "@suss/ir-core";
import { factCallOps, SlotsHeard } from "@suss/recognize/ops";
import {
  askResolution,
  byFileAndPlace,
  classMemberName,
} from "@suss/resolution";

import {
  children,
  field,
  hashKeyName,
  namedPairs,
  rangeOf,
  readCallArgs,
} from "./ast.js";
import {
  bodiesInRunOrder,
  classBehind,
  classSettledOn,
  declaredName,
  enclosingClassKey,
  reachesBase,
} from "./baseClass.js";
import { callSitesUnder, claimedIn } from "./claims.js";
import { rubyFactSource } from "./factSource.js";
import { RUBY_PROGRAM } from "./facts/resolve.js";
import { nodeId, readKey } from "./facts/values.js";
import { loaderPick } from "./loaders.js";
import { isBareMethodCall, localNamesIn } from "./paths/bareCalls.js";
import {
  NOWHERE,
  rawSqlEffects,
  statementAt,
  statementEffects,
} from "./rawSql.js";
import { compoundName } from "./scope.js";
import {
  evaluatedValue,
  evaluationScope,
  resolutionKeyOf,
  stringValueOf,
} from "./values/evaluator.js";

import type { Effect } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { PackRecognizer, PackTally } from "@suss/extractor";
import type { HeardSlot } from "@suss/recognize/ops";
import type {
  RbArgumentPlace,
  RbLoaderPattern,
  RbRawSqlPattern,
  RbStoragePattern,
  RubyPack,
} from "./pack.js";
import type { RbNode } from "./parser.js";
import type { EffectAt } from "./paths/effects.js";

function receiverOf(node: RbNode): RbNode | null {
  return node.type === "call" ? field(node, "receiver") : null;
}

/** The method name of a call, `where` in `Order.where(id: 1)`, or the name of one written alone, `save`. */
function methodOf(node: RbNode): string {
  if (node.type === "identifier") {
    return node.text;
  }
  return field(node, "method")?.text ?? "";
}

/** The constant a chain of receivers starts at, `Order` in `Order.where(x).first`. */
function rootConstant(node: RbNode): RbNode | null {
  const receiver = receiverOf(node);
  if (receiver === null) {
    return null;
  }
  if (receiver.type === "constant" || receiver.type === "scope_resolution") {
    return receiver;
  }
  return rootConstant(receiver);
}

export interface RbStorageOptions {
  readonly facts: Database;
  readonly patterns: readonly RbStoragePattern[];
  readonly loaders?: readonly RbLoaderPattern[];
  /** The pack declarations for calls that take SQL the project wrote itself. */
  readonly rawSql?: readonly RbRawSqlPattern[];
  /** Told the value each effect's columns are given, when somebody listens. */
  readonly statesSlots?: (effect: Effect, slots: readonly HeardSlot[]) => void;
  /** The hooks packs declared with `@suss/recognize`, run over every call in a method. */
  readonly declared?: readonly PackRecognizer[];
}

/**
 * What every pack in a run says about the database, pooled, or null when
 * no pack says anything and the storage pass can be skipped. A declared
 * hook that throws goes on its pack's entry in `tallies`.
 */
export function pooledStorage(
  packs: readonly RubyPack[],
  tallies?: ReadonlyMap<string, PackTally>,
): Omit<RbStorageOptions, "facts"> | null {
  const pooled = {
    patterns: packs.flatMap((pack) => pack.storage ?? []),
    loaders: packs.flatMap((pack) => pack.loaders ?? []),
    rawSql: packs.flatMap((pack) => pack.rawSql ?? []),
    declared: packRecognizers(packs, tallies),
  };
  return pooled.patterns.length > 0 ||
    pooled.rawSql.length > 0 ||
    pooled.declared.length > 0
    ? pooled
    : null;
}

function isConstant(node: RbNode): boolean {
  return node.type === "constant" || node.type === "scope_resolution";
}

/** The constant's name, without the leading `::` of a top-level reference like `::Order`. */
function constantName(constant: RbNode): string {
  return constant.type === "constant" ? constant.text : compoundName(constant);
}

/** The pattern whose base class the constant's class reaches, or undefined when the constant is not a model. */
function modelPattern(
  constant: RbNode,
  file: string,
  options: RbStorageOptions,
): RbStoragePattern | undefined {
  const classKey = classBehind(options.facts, file, constant);
  if (classKey === undefined) {
    return undefined;
  }
  return options.patterns.find((candidate) =>
    reachesBase(options.facts, classKey, candidate.baseClasses),
  );
}

type StorageKind = "read" | "write";

/**
 * The calls in a chain, from the outermost call to the one the chain
 * starts at. A call written as a name alone is a chain of one.
 */
function chainLinks(call: RbNode): RbNode[] {
  if (call.type === "identifier") {
    return [call];
  }
  const links: RbNode[] = [];
  let current: RbNode | null = call;
  while (current !== null && current.type === "call") {
    links.push(current);
    current = receiverOf(current);
  }
  return links;
}

function kindOfCall(
  pattern: RbStoragePattern,
  method: string,
): StorageKind | undefined {
  if (pattern.writes.includes(method)) {
    return "write";
  }
  if (pattern.reads.includes(method)) {
    return "read";
  }
  return undefined;
}

/** A library method either runs a statement the project wrote, or reads or writes rows of the model's own container. */
type LibraryCall =
  | { readonly how: "statement"; readonly place: RbArgumentPlace }
  | { readonly how: "rows"; readonly kind: StorageKind };

/** What the pattern declares this method does, or undefined when its library does not define it. */
function libraryCallOf(
  pattern: RbStoragePattern,
  method: string,
): LibraryCall | undefined {
  const place = pattern.statements?.[method];
  if (place !== undefined) {
    return { how: "statement", place };
  }
  const kind = kindOfCall(pattern, method);
  return kind === undefined ? undefined : { how: "rows", kind };
}

/** Whether any pattern in the run declares this method as one its library defines. */
function someLibraryDefines(
  options: RbStorageOptions,
  method: string,
): boolean {
  return options.patterns.some(
    (pattern) => libraryCallOf(pattern, method) !== undefined,
  );
}

function argumentsOf(call: RbNode): RbNode[] {
  const args = field(call, "arguments");
  return args === null ? [] : children(args);
}

/** The keys of the hash an argument evaluates to, or none when it does not evaluate to a hash. */
function recordFieldsOf(argument: RbNode, facts: Database): string[] {
  const value = evaluatedValue(argument, facts);
  return value.kind === "record" ? [...value.fields.keys()] : [];
}

/** The keys a call is passed, `id` in `find_by(id: 1)`, `find_by({ id: 1 })` and `find_by(CONDITIONS)`. */
function keywordKeys(call: RbNode, facts: Database): string[] {
  const keys: string[] = [];
  for (const argument of argumentsOf(call)) {
    if (argument.type !== "pair") {
      keys.push(...recordFieldsOf(argument, facts));
      continue;
    }
    const key = field(argument, "key");
    const name = key === null ? null : hashKeyName(key);
    if (name !== null) {
      keys.push(name);
    }
  }
  return keys;
}

/**
 * The value a chain passes for each column it picks rows by or writes,
 * where the call writes the column as a key: the pairs the reads along
 * the chain are passed, the id a lookup by primary key is passed, and
 * the pairs a write is passed.
 */
function slotsOf(
  call: RbNode,
  pattern: RbStoragePattern,
  kind: StorageKind,
  facts: Database,
): SlotValue[] {
  const slots: SlotValue[] = [];
  for (const link of chainLinks(call)) {
    const id = primaryKeySelector(link, pattern, facts)[0];
    const passed = argumentsOf(link).find((one) => one.type !== "pair");
    if (id !== undefined && passed !== undefined) {
      slots.push({ slot: "selector", name: id, value: passed });
    }
    if (pattern.reads.includes(methodOf(link))) {
      slots.push(
        ...namedPairs(link).map((one) => ({
          slot: "selector" as const,
          ...one,
        })),
      );
    }
  }
  if (kind === "write") {
    slots.push(
      ...namedPairs(call).map((one) => ({ slot: "field" as const, ...one })),
    );
  }
  return slots;
}

/** A column a storage effect writes or picks rows by, and the value passed for it. */
export interface SlotValue {
  slot: "field" | "selector";
  name: string;
  value: RbNode;
}

/**
 * The slot with its value given as the key the rules read it at. A
 * source walk starts from the key, and a declared hook's slots come
 * with keys only.
 */
function keyedSlot(one: SlotValue): HeardSlot {
  return { slot: one.slot, name: one.name, key: resolutionKeyOf(one.value) };
}

/** Whether the call is passed something other than keys, such as the `1` in `find(1)`. */
function hasPositionalArgument(call: RbNode, facts: Database): boolean {
  return argumentsOf(call).some(
    (argument) =>
      argument.type !== "pair" && recordFieldsOf(argument, facts).length === 0,
  );
}

/** The columns a read asks for by name, `name` and `email` in `pluck(:name, :email)`. */
function columnsAskedFor(
  call: RbNode,
  pattern: RbStoragePattern,
  facts: Database,
): string[] {
  if (!(pattern.columnArguments ?? []).includes(methodOf(call))) {
    return [];
  }
  return argumentsOf(call)
    .map((argument) => stringValueOf(argument, facts))
    .filter((column): column is string => column !== null);
}

/** The primary key column, when this call looks rows up by primary key and is passed one. */
function primaryKeySelector(
  call: RbNode,
  pattern: RbStoragePattern,
  facts: Database,
): string[] {
  const byPrimaryKey = pattern.byPrimaryKey;
  if (byPrimaryKey === undefined) {
    return [];
  }
  const picks =
    byPrimaryKey.methods.includes(methodOf(call)) &&
    hasPositionalArgument(call, facts);
  return picks ? [byPrimaryKey.column] : [];
}

/**
 * What the chain picks rows by: the keys passed to every read along it,
 * plus the primary key when a lookup by primary key is passed one
 * positionally.
 */
function selectorOf(
  call: RbNode,
  pattern: RbStoragePattern,
  facts: Database,
): string[] {
  const picked: string[] = [];
  for (const link of chainLinks(call)) {
    picked.push(...primaryKeySelector(link, pattern, facts));
    if (pattern.reads.includes(methodOf(link))) {
      picked.push(...keywordKeys(link, facts));
    }
  }
  return [...new Set(picked)];
}

/**
 * The columns a call mentions. For a write they are the keys of the data it
 * is passed. For a read they are the columns a `columnArguments` call asks
 * for by name; a read that returns rows without narrowing them asks for
 * every column (`["*"]`). An argument written as a variable gives no
 * columns, and the adapter does not guess at them.
 */
function fieldsOf(
  call: RbNode,
  pattern: RbStoragePattern,
  kind: StorageKind,
  facts: Database,
): string[] {
  if (kind === "write") {
    return [...new Set(keywordKeys(call, facts))];
  }
  const links = chainLinks(call);
  const columnMethods = pattern.columnArguments ?? [];
  const asked = [
    ...new Set(links.flatMap((link) => columnsAskedFor(link, pattern, facts))),
  ];
  if (asked.length > 0) {
    return asked;
  }
  const narrowed = links.some((link) => columnMethods.includes(methodOf(link)));
  if (narrowed || (pattern.nonRowReads ?? []).includes(methodOf(call))) {
    return [];
  }
  return ["*"];
}

function storageEffect(
  call: RbNode,
  container: string,
  pattern: RbStoragePattern,
  kind: StorageKind,
  selector: string[],
  fields: string[],
): Effect {
  const operation = methodOf(call);
  return {
    type: "interaction",
    binding: storageBinding({
      recognition: "ruby-storage",
      storageSystem: pattern.storageSystem,
      scope: "default",
      container,
    }),
    callee: call.text,
    interaction: {
      class: "storage-access",
      kind,
      fields,
      operation,
      ...(selector.length > 0 ? { selector } : {}),
    },
    location: rangeOf(call),
  };
}

/**
 * Whether the project defines this method somewhere in the class's
 * ancestry, as a class method or an instance method. The reach walk steps
 * into that body and reports its database work, so recording the call
 * here too would count the work twice.
 * `reachesBase` has already asked `wantedAncestry` about the class, which
 * derives the facts this reads.
 */
function projectDeclares(
  facts: Database,
  classKey: string,
  method: string,
): boolean {
  const spellings = new Set([method, classMemberName(method)]);
  return facts
    .lookup("wantedDeclaredName", 0, classKey)
    .some((row) => spellings.has(String(row[1])));
}

/** The class a call was made on, and the container name to report the work under. */
interface CallReceiver {
  readonly classKey: string;
  readonly container: string;
}

/** The class a constant refers to, reported under the constant's name as written. */
function constantReceiver(
  constant: RbNode,
  file: string,
  facts: Database,
): CallReceiver | undefined {
  const classKey = classBehind(facts, file, constant);
  return classKey === undefined
    ? undefined
    : { classKey, container: constantName(constant) };
}

/** The class the rules settle a receiver on, reported under the name the class is declared with. */
function settledReceiver(
  receiver: RbNode,
  file: string,
  facts: Database,
  enclosing: RbNode | null,
): CallReceiver | undefined {
  const classKey = classSettledOn(facts, readKey(file, receiver, enclosing));
  if (classKey === undefined) {
    return undefined;
  }
  const container = declaredName(facts, classKey);
  return container === undefined ? undefined : { classKey, container };
}

/**
 * Whether a chain starts at a call written with no receiver, and every
 * call between that one and `call` gives back the model, as `where(x)`
 * does in `where(x).update_all(y)`. Ruby sends such a chain to `self`.
 */
function startsAtSelf(call: RbNode, options: RbStorageOptions): boolean {
  const links = chainLinks(call);
  const first = links.at(-1);
  if (first === undefined || receiverOf(first) !== null) {
    return false;
  }
  return links
    .slice(1)
    .every((link) =>
      options.patterns.some((pattern) =>
        pattern.givesBack.includes(methodOf(link)),
      ),
    );
}

/** The class a call on `self` runs on, the one it is written inside, reported under the name that class is declared with. */
function ownClassReceiver(
  call: RbNode,
  file: string,
  facts: Database,
): CallReceiver | undefined {
  const classKey = enclosingClassKey(call, file);
  const container =
    classKey === null ? undefined : declaredName(facts, classKey);
  return classKey === null || container === undefined
    ? undefined
    : { classKey, container };
}

/**
 * The class a chain was called on. When the chain starts at a constant,
 * the constant bindings give the class, and when it starts on `self`,
 * the class it is written in does. Any other receiver goes to the rules.
 */
function receiverClass(
  call: RbNode,
  file: string,
  options: RbStorageOptions,
  enclosing: RbNode | null,
): CallReceiver | undefined {
  const constant = rootConstant(call);
  if (constant !== null) {
    return constantReceiver(constant, file, options.facts);
  }
  if (startsAtSelf(call, options)) {
    return ownClassReceiver(call, file, options.facts);
  }
  const receiver = receiverOf(call);
  if (receiver === null) {
    return undefined;
  }
  return settledReceiver(receiver, file, options.facts, enclosing);
}

/**
 * The call in a chain that does the database work: the outermost one
 * whose method the library defines. Anything after it is a method on the
 * result, which the reach walk follows, so for `Order.find(id)&.summary`
 * this returns the `find`. Null when the library defines none of them.
 * A name written alone counts only as a write.
 */
function libraryCallIn(call: RbNode, options: RbStorageOptions): RbNode | null {
  if (call.type === "identifier") {
    return writesWhenAlone(call, options) ? call : null;
  }
  return (
    chainLinks(call).find((link) =>
      someLibraryDefines(options, methodOf(link)),
    ) ?? null
  );
}

/** The work a statement passed to a model does. The tables come from the statement instead of the model's container, and there can be several. */
function modelStatementEffects(
  call: RbNode,
  place: RbArgumentPlace,
  pattern: RbStoragePattern,
  options: RbStorageOptions,
): Effect[] {
  const args = readCallArgs(field(call, "arguments"));
  return statementEffects(
    call,
    statementAt(args, place, options.facts, pattern.bindPlaceholder),
    NOWHERE,
    { storageSystem: pattern.storageSystem, dialect: pattern.storageSystem },
  );
}

/** A method the library runs by itself when a write happens. */
export interface RunCallback {
  /** The method name the class body registered. The invocation is recorded under it. */
  readonly name: string;
  /** The key of the `def` behind it, the same key the reach walk uses for methods. */
  readonly key: string;
}

/**
 * The callbacks a write on this class runs, in the order the library runs
 * them. The pack declares which events a write method fires and which
 * class-body calls register a callback. The shared rules follow both
 * through the ancestry, so a callback registered on a base class counts
 * for every model below it. One that runs at two steps is listed once.
 */
function callbacksRunBy(
  facts: Database,
  classKey: string,
  pattern: RbStoragePattern,
  writeMethod: string,
): RunCallback[] {
  const events = pattern.callbacks?.eventOf[writeMethod] ?? [];
  if (events.length === 0) {
    return [];
  }

  askResolution(facts, [classKey], "wantedAncestry", RUBY_PROGRAM);
  const rows = facts
    .lookup("wantedCallbackMethod", 0, classKey)
    .filter((row) => events.includes(String(row[1])));
  if (rows.length === 0) {
    return [];
  }

  const bodies = bodiesInRunOrder(facts, classKey);
  const registered = rows
    .map(([, , name, key, body, step, turn]) => ({
      name: String(name),
      key: String(key),
      body: bodies.indexOf(String(body)),
      step: Number(step),
      turn: Number(turn),
    }))
    .sort(byWhenItRuns);
  const found = new Map<string, RunCallback>();
  for (const { name, key } of registered) {
    if (!found.has(key)) {
      found.set(key, { name, key });
    }
  }
  return [...found.values()];
}

/** A callback with where it's registered: which class body, by its place in the order they run in, and the turn in that body. */
interface RegisteredCallback extends RunCallback {
  readonly step: number;
  readonly body: number;
  readonly turn: number;
}

/**
 * The steps of an event come first, then the order of registration. Rails
 * before 7.1 runs `after_commit` callbacks last to first, and from 7.1 on
 * a setting decides. They stay in the order they're written here.
 */
function byWhenItRuns(a: RegisteredCallback, b: RegisteredCallback): number {
  const inFront = a.turn < 0;
  if (a.step !== b.step || inFront !== b.turn < 0) {
    return a.step - b.step || (inFront ? -1 : 1);
  }
  // Of those put in front, the last one registered runs first.
  const bodies = inFront ? b.body - a.body : a.body - b.body;
  return bodies || a.turn - b.turn || byFileAndPlace(a.key, b.key);
}

/**
 * An invocation of a callback, which the body never calls by name but the
 * walk still follows. It is placed at the write that makes the library
 * run it.
 */
function callbackEffect(callback: RunCallback, write: RbNode): Effect {
  return {
    type: "invocation",
    callee: callback.name,
    args: [],
    async: false,
    location: rangeOf(write),
  };
}

/**
 * The database work one chain does, whether it starts at the model or at
 * a record. A method the project declares on the class gives nothing
 * here, because the reach walk steps into that body and reports its work.
 */
function modelCallEffects(
  call: RbNode,
  file: string,
  options: RbStorageOptions,
  enclosing: RbNode | null,
): Effect[] {
  const worked = libraryCallIn(call, options);
  if (worked === null) {
    return [];
  }
  const method = methodOf(worked);
  const target = receiverClass(worked, file, options, enclosing);
  if (target === undefined) {
    return [];
  }

  for (const pattern of options.patterns) {
    const library = libraryCallOf(pattern, method);
    if (
      library === undefined ||
      !reachesBase(options.facts, target.classKey, pattern.baseClasses)
    ) {
      continue;
    }
    if (projectDeclares(options.facts, target.classKey, method)) {
      return [];
    }
    if (library.how === "statement") {
      return modelStatementEffects(worked, library.place, pattern, options);
    }
    const ran =
      library.kind === "write"
        ? callbacksRunBy(options.facts, target.classKey, pattern, method)
        : [];
    const access = storageEffect(
      worked,
      target.container,
      pattern,
      library.kind,
      selectorOf(worked, pattern, options.facts),
      fieldsOf(worked, pattern, library.kind, options.facts),
    );
    if (options.statesSlots !== undefined) {
      const slots = slotsOf(worked, pattern, library.kind, options.facts);
      if (slots.length > 0) {
        options.statesSlots(access, slots.map(keyedSlot));
      }
    }
    return [access, ...ran.map((callback) => callbackEffect(callback, worked))];
  }
  return [];
}

/**
 * The callbacks a chain's write makes the library run, for the walk to
 * follow. Empty unless the chain is a write the recognizer records on a
 * class whose ancestry registers callbacks.
 */
export function callbacksReached(
  call: RbNode,
  file: string,
  options: RbStorageOptions,
  enclosing: RbNode | null = null,
): RunCallback[] {
  const worked = libraryCallIn(call, options);
  const target =
    worked === null
      ? undefined
      : receiverClass(worked, file, options, enclosing);
  if (worked === null || target === undefined) {
    return [];
  }

  const method = methodOf(worked);
  for (const pattern of options.patterns) {
    if (
      libraryCallOf(pattern, method)?.how !== "rows" ||
      kindOfCall(pattern, method) !== "write" ||
      !reachesBase(options.facts, target.classKey, pattern.baseClasses) ||
      projectDeclares(options.facts, target.classKey, method)
    ) {
      continue;
    }
    return callbacksRunBy(options.facts, target.classKey, pattern, method);
  }
  return [];
}

/** One read per model passed to a loader call. The source class passed with it does not reach a model base, so it is skipped. */
function loaderCallEffects(
  call: RbNode,
  file: string,
  options: RbStorageOptions,
): Effect[] {
  const effects: Effect[] = [];
  for (const loader of options.loaders ?? []) {
    const pick = loaderPick(call, loader);
    if (pick === null) {
      continue;
    }
    const args = field(pick, "arguments");
    for (const argument of args === null ? [] : children(args)) {
      if (!isConstant(argument)) {
        continue;
      }
      const pattern = modelPattern(argument, file, options);
      if (pattern !== undefined) {
        effects.push(
          storageEffect(call, constantName(argument), pattern, "read", [], []),
        );
      }
    }
  }
  return effects;
}

function effectsOfCall(
  call: RbNode,
  file: string,
  options: RbStorageOptions,
  enclosing: RbNode | null,
): Effect[] {
  const onModel = modelCallEffects(call, file, options, enclosing);
  if (onModel.length > 0) {
    return onModel;
  }

  const throughLoader = loaderCallEffects(call, file, options);
  if (throughLoader.length > 0) {
    return throughLoader;
  }

  return rawSqlEffects(call, {
    facts: options.facts,
    patterns: options.rawSql ?? [],
    file,
  });
}

/**
 * Whether the recognizer records this call as database work, so a walk
 * does not need to report it as a gap. `enclosing` is the method the call
 * is written in, which keeps one method's locals apart from another's.
 */
export function storageClaims(
  call: RbNode,
  file: string,
  options: RbStorageOptions,
  enclosing: RbNode | null = null,
): boolean {
  return (
    saysAnything(options) &&
    effectsOfCall(call, file, options, enclosing).length > 0
  );
}

/** Whether any pack in the run declares a storage or raw SQL pattern. */
function saysAnything(options: RbStorageOptions): boolean {
  return options.patterns.length > 0 || (options.rawSql ?? []).length > 0;
}

/** Every receiver in the body to ask the rules about, so one question covers them all. */
function receiverKeysToAsk(
  chains: readonly RbNode[],
  file: string,
  options: RbStorageOptions,
  enclosing: RbNode | null,
): string[] {
  const keys: string[] = [];
  for (const call of chains) {
    // Ask about the receiver of the call the effect is recorded at, so
    // `@status.update(x).present?` asks about `@status`.
    const worked = libraryCallIn(call, options);
    if (worked === null || rootConstant(worked) !== null) {
      continue;
    }
    const receiver = receiverOf(worked);
    if (receiver !== null) {
      keys.push(readKey(file, receiver, enclosing));
    }
  }
  return keys;
}

/** One column of one effect, and the key the rules read its value at. */
export interface EffectSlot extends HeardSlot {
  effect: Effect;
}

/** Effects, and the value each of their columns is given. */
export interface SlottedEffects {
  effects: EffectAt[];
  slots: EffectSlot[];
}

/** Each method's storage work by its node id, for as long as one evaluator lasts. */
const storageByScope = new WeakMap<object, Map<string, SlottedEffects>>();

/**
 * The database work one method's body does, calls nested anywhere in it
 * included, with the value each column is given.
 *
 * A file asks for its methods' slot values before its units are built,
 * and each unit then reads its own body again, so the answer is kept.
 * It is kept per evaluator because a cache charge that starts evaluation
 * over has to recognize the body again to be charged for what it reads.
 * A run has one set of storage options, so the method and its file are
 * the whole key.
 */
export function methodStorage(
  method: RbNode,
  file: string,
  options: RbStorageOptions,
): SlottedEffects {
  const scope = evaluationScope(options.facts);
  if (scope === undefined) {
    return recognizeMethodStorage(method, file, options);
  }
  let kept = storageByScope.get(scope);
  if (kept === undefined) {
    kept = new Map();
    storageByScope.set(scope, kept);
  }
  const key = nodeId(file, method);
  const known = kept.get(key);
  if (known !== undefined) {
    return known;
  }
  const found = recognizeMethodStorage(method, file, options);
  kept.set(key, found);
  return found;
}

/**
 * Whether a call written as a name alone, `save` inside a model, is one
 * a storage pattern lists as a write. A read written that way is left
 * out, since a model's column reader can share its name with a query
 * method, as a column `order` would.
 */
function writesWhenAlone(
  identifier: RbNode,
  options: RbStorageOptions,
): boolean {
  return options.patterns.some((pattern) =>
    pattern.writes.includes(identifier.text),
  );
}

/** The calls under a node the storage patterns read, a write written as a name alone included. */
function storageCallsUnder(
  node: RbNode,
  method: RbNode,
  options: RbStorageOptions,
): RbNode[] {
  const locals = localNamesIn(method);
  return callSitesUnder(
    node,
    claimedIn(method, options.facts),
    (identifier) =>
      isBareMethodCall(identifier, locals) &&
      writesWhenAlone(identifier, options),
  );
}

function recognizeMethodStorage(
  method: RbNode,
  file: string,
  options: RbStorageOptions,
): SlottedEffects {
  const slots: EffectSlot[] = [];
  const effects = storageEffects(
    storageCallsUnder(method, method, options),
    file,
    {
      ...options,
      statesSlots: (effect, stated) => {
        slots.push(...stated.map((one) => ({ ...one, effect })));
      },
    },
    method,
  );
  return { effects, slots };
}

/**
 * What the hooks a pack declared with `@suss/recognize` make of each
 * call, over the ops in `@suss/recognize/ops`, telling `statesSlots` the
 * slots they state about each effect. A hook reads only the ops on its
 * context, so it runs here unchanged from TypeScript.
 */
function declaredEffects(
  calls: readonly RbNode[],
  file: string,
  options: RbStorageOptions,
): EffectAt[] {
  const hooks = options.declared ?? [];
  if (hooks.length === 0) {
    return [];
  }
  const source = rubyFactSource(options.facts);
  const { statesSlots } = options;
  return calls.flatMap((call) => {
    const ops = factCallOps(nodeId(file, call), source);
    if (ops === null) {
      return [];
    }
    const heard = new SlotsHeard();
    if (statesSlots !== undefined) {
      Object.assign(ops, { statesSlots: heard.listen });
    }
    const at = { file, line: rangeOf(call).start };
    return hooks.flatMap((hook) =>
      (runPackRecognizer(hook, at, call, { ops }) ?? []).map((effect) => {
        const located = { ...effect, location: rangeOf(call) };
        const slots = heard.of(effect);
        if (statesSlots !== undefined && slots.length > 0) {
          statesSlots(located, slots);
        }
        return { effect: located, at: call };
      }),
    );
  });
}

/**
 * The database work a block a pack claims does, and what the declared
 * hooks make of its calls, with the claims inside it left out. `method`
 * is the method the block is written in.
 */
export function claimedBlockStorage(
  block: RbNode,
  method: RbNode,
  file: string,
  options: RbStorageOptions,
): EffectAt[] {
  return storageEffects(
    storageCallsUnder(block, method, options),
    file,
    options,
    method,
  );
}

/**
 * The database work a body does, one effect per chain, so
 * `Order.where(id: 1).first` counts once, and then what the declared
 * hooks make of each call. `file` is the absolute path the calls were
 * read from, which the constant bindings are keyed on. `enclosing` is the
 * method the calls are in, or null outside one.
 */
export function storageEffects(
  calls: readonly RbNode[],
  file: string,
  options: RbStorageOptions,
  enclosing: RbNode | null = null,
): EffectAt[] {
  return [
    ...patternEffects(calls, file, options, enclosing),
    // A name written alone is here only because a storage pattern lists
    // it as a write, so the declared hooks see the calls they always did.
    ...declaredEffects(
      calls.filter((call) => call.type === "call"),
      file,
      options,
    ),
  ];
}

/** The work the storage patterns and raw SQL patterns read off a body. */
function patternEffects(
  calls: readonly RbNode[],
  file: string,
  options: RbStorageOptions,
  enclosing: RbNode | null,
): EffectAt[] {
  if (!saysAnything(options)) {
    return [];
  }

  const partOfOne = new Set<number>();
  for (const call of calls) {
    const receiver = receiverOf(call);
    if (receiver !== null) {
      partOfOne.add(receiver.id);
    }
  }

  const chains = calls.filter((call) => !partOfOne.has(call.id));
  askResolution(
    options.facts,
    receiverKeysToAsk(chains, file, options, enclosing),
    "wanted",
    RUBY_PROGRAM,
  );

  return chains.flatMap((call) =>
    effectsOfCall(call, file, options, enclosing).map((effect) => ({
      effect,
      at: call,
    })),
  );
}
