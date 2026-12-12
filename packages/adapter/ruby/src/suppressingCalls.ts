/**
 * The calls that rescue some classes their block raises and don't raise
 * them again, as ActiveRecord's `transaction` does with
 * `ActiveRecord::Rollback`. Packs list them, the adapter adds
 * ActiveSupport's `suppress`, and the run states the list as facts.
 *
 * A project method counts too when every place it runs the block its
 * caller hands it is under one of those calls, as a helper that wraps its
 * block in `transaction do ... end` is. A method that runs its block under
 * such a helper counts the same way. A call that settles to a project
 * method is read as that method, whatever its name, so a project's own
 * `transaction` rescues only what its body does.
 */

import { Database } from "@suss/datalog";

import { field } from "./ast.js";
import { nodeId } from "./facts/values.js";
import { versionReaches } from "./gemfileLock.js";
import {
  boundFileOf,
  calledDefinition,
  nodeOfResolutionKey,
} from "./values/evaluator.js";

import type { GemfileLock } from "./gemfileLock.js";
import type { RbSuppressingCall, RubyPack } from "./pack.js";
import type { RbNode } from "./parser.js";

// ActiveSupport arrives through other gems, and packs load from the gems an app lists itself.
const ADAPTER_SUPPRESSING_CALLS: readonly RbSuppressingCall[] = [
  { method: "suppress", classes: "arguments", withoutReceiver: true },
];

const SUPPRESSING_CALL = "rbSuppressingCall";
const SUPPRESSED_CLASS = "rbSuppressedClass";
const SUPPRESSES_LISTED = "rbSuppressesListed";

/** Classes one call around the block rescues, or several calls around one run of it. */
export interface SuppressedClasses {
  /** By their full names. */
  readonly classes: readonly string[];
  /** The calls whose arguments list more of them, as `suppress(KeyError)` does. */
  readonly listedBy: readonly RbNode[];
  /** Why the calls may not rescue them at all, as when the gem's version can't be read. */
  readonly doubt?: string;
}

/**
 * How often a call runs its block. A pack says `"always"` or
 * `"sometimes"`, and a project method may run it any number of times.
 */
export type BlockRuns =
  | NonNullable<RbSuppressingCall["runsBlock"]>
  | "anyNumberOfTimes";

/** What a call rescues from the block it runs. */
export interface Suppression {
  /**
   * What each run of the block rescues. A class is rescued when every
   * one of them rescues it, since a method may run the block in more
   * than one place.
   */
  readonly everyOf: readonly SuppressedClasses[];
  readonly runsBlock: BlockRuns;
  /** Why the call may not rescue anything, from the first run that says. */
  readonly doubt?: string;
}

/**
 * States the calls the packs list, with the adapter's own, as facts. An
 * entry for a version of a gem later than the one the project locks is
 * left out, and one whose gem's version can't be read is stated with the
 * reason the call may not rescue anything.
 */
export function emitSuppressingCallFacts(
  db: Database,
  calls: readonly RbSuppressingCall[],
  lock: GemfileLock | null,
): void {
  for (const call of [...ADAPTER_SUPPRESSING_CALLS, ...calls]) {
    const applies = appliesAt(call, lock);
    if (applies === false) {
      continue;
    }
    db.add(SUPPRESSING_CALL, [
      call.method,
      call.withoutReceiver === true ? "bare" : "any",
      applies === true ? "" : applies.doubt,
      call.runsBlock ?? "always",
    ]);
    if (call.classes === "arguments") {
      db.add(SUPPRESSES_LISTED, [call.method]);
      continue;
    }
    for (const name of call.classes) {
      db.add(SUPPRESSED_CLASS, [call.method, name]);
    }
  }
}

/**
 * The locked version of each gem an entry applies from, for the cache key,
 * since a change to one of them changes what the run reads and touches no
 * Ruby file.
 */
export function lockedVersionsStamp(
  packs: readonly RubyPack[],
  lock: GemfileLock | null,
): string {
  const gems = new Set(
    packs.flatMap((pack) =>
      (pack.suppressingCalls ?? []).flatMap((call) =>
        call.from === undefined ? [] : [call.from.gem],
      ),
    ),
  );
  return [...gems]
    .sort()
    .map((gem) => `${gem}=${lock?.versions.get(gem) ?? "?"}`)
    .join(",");
}

/** Whether an entry applies to the gem version the project locks, or why it may not. */
function appliesAt(
  call: RbSuppressingCall,
  lock: GemfileLock | null,
): boolean | { doubt: string } {
  if (call.from === undefined) {
    return true;
  }
  const { gem, version } = call.from;
  const locked = lock?.versions.get(gem);
  const reaches = locked === undefined ? null : versionReaches(locked, version);
  return reaches ?? { doubt: unknownVersion(call, gem, version) };
}

function unknownVersion(
  call: RbSuppressingCall,
  gem: string,
  version: string,
): string {
  const classes =
    call.classes === "arguments"
      ? "the classes it's given"
      : call.classes.join(" or ");
  return `suss couldn't read which version of ${gem} the project locks, and only ${version} and later stop ${classes} raised in the block of ${call.method}`;
}

/** One method's entry, pooled across the packs that list it. */
interface ListedCall {
  readonly classes: readonly string[];
  readonly listsClasses: boolean;
  readonly anyReceiver: boolean;
  readonly runsBlock: BlockRuns;
  /** Set when every entry for the method may not apply. */
  readonly doubt?: string;
}

/** What a run's readers ask about suppressing calls, read off its facts once. */
interface RunTable {
  readonly db: Database | undefined;
  readonly listed: ReadonlyMap<string, ListedCall>;
  /** The keys of the project methods whose every run of their block is under a suppressing call. */
  readonly wrappers: ReadonlySet<string>;
  /** The method names a call needs for it to suppress anything: the listed ones and the wrappers'. */
  readonly names: ReadonlySet<string>;
  /** Each call's answer and each wrapper's, by its key. */
  readonly answers: Map<string, Suppression | null>;
}

const tables = new WeakMap<Database, RunTable>();

/** A run without facts still reads the adapter's own calls. */
let adapterOnly: RunTable | null = null;

function tableOf(db: Database | undefined): RunTable {
  if (db === undefined) {
    adapterOnly ??= adapterTable();
    return adapterOnly;
  }
  let table = tables.get(db);
  if (table === undefined) {
    table = tableFrom(db);
    tables.set(db, table);
  }
  return table;
}

function adapterTable(): RunTable {
  const facts = new Database();
  emitSuppressingCallFacts(facts, [], null);
  return { ...tableFrom(facts), db: undefined };
}

function tableFrom(db: Database): RunTable {
  const listed = listedCallsIn(db);
  const wrappers = wrappersIn(db, listed);
  const names = new Set(listed.keys());
  for (const row of db.facts("runsHandedBlock")) {
    if (wrappers.has(String(row[0]))) {
      names.add(String(row[1]));
    }
  }
  return { db, listed, wrappers, names, answers: new Map() };
}

function listedCallsIn(db: Database): Map<string, ListedCall> {
  const listed = new Map<string, ListedCall>();
  for (const [method, receiver, doubt, runs] of db.facts(SUPPRESSING_CALL)) {
    const name = String(method);
    const before = listed.get(name);
    const pooledDoubt =
      before !== undefined && before.doubt === undefined ? "" : String(doubt);
    listed.set(name, {
      classes: [
        ...new Set([
          ...(before?.classes ?? []),
          ...db.lookup(SUPPRESSED_CLASS, 0, name).map((row) => String(row[1])),
        ]),
      ],
      listsClasses: db.has(SUPPRESSES_LISTED, [name]),
      // Two packs that disagree leave the call matching on any receiver,
      // and running its block sometimes.
      anyReceiver: before?.anyReceiver === true || receiver === "any",
      runsBlock:
        before?.runsBlock === "sometimes" ? "sometimes" : (runs as BlockRuns),
      ...(pooledDoubt === "" ? {} : { doubt: pooledDoubt }),
    });
  }
  return listed;
}

/**
 * The project methods whose every run of their block is under a listed
 * call, or under a call of another such method. Each pass adds the
 * methods one hop further out, and the passes stop when one doesn't add
 * any.
 */
function wrappersIn(
  db: Database,
  listed: ReadonlyMap<string, ListedCall>,
): Set<string> {
  const runs = new Map<string, RbNode[][]>();
  for (const [method, run] of db.facts("runsHandedBlockAt")) {
    const under = db
      .lookup("runsHandedBlockUnder", 0, String(run))
      .flatMap((row) => nodeOfResolutionKey(String(row[1]), db) ?? []);
    const key = String(method);
    runs.set(key, [...(runs.get(key) ?? []), under]);
  }
  const nameOf = new Map(
    db.facts("runsHandedBlock").map((row) => [String(row[0]), String(row[1])]),
  );
  const found = new Set<string>();
  const names = new Set(listed.keys());
  const suppresses = (call: RbNode) =>
    suppressesBlock(call, db, listed, names, found);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [method, each] of runs) {
      if (!found.has(method) && each.every((run) => run.some(suppresses))) {
        found.add(method);
        names.add(nameOf.get(method) ?? "");
        grew = true;
      }
    }
  }
  return found;
}

/** Whether a call suppresses, given the wrappers found so far. */
function suppressesBlock(
  call: RbNode,
  db: Database,
  listed: ReadonlyMap<string, ListedCall>,
  names: ReadonlySet<string>,
  wrappers: ReadonlySet<string>,
): boolean {
  const method = methodOf(call);
  if (method === undefined || !names.has(method)) {
    return false;
  }
  const definition = calledDefinition(call, db);
  if (definition !== null) {
    const key = keyOf(definition);
    return key !== undefined && wrappers.has(key);
  }
  return listedAt(call, method, listed) !== null;
}

/** The method names a body has to mention for one of its calls to suppress anything. */
export function suppressingNamesIn(
  db: Database | undefined,
): ReadonlySet<string> {
  return tableOf(db).names;
}

/**
 * What a call rescues from its block, or null for a call that rescues
 * nothing. The caller decides whether the call has a block at all.
 */
export function suppressionAt(
  call: RbNode,
  db: Database | undefined,
): Suppression | null {
  const table = tableOf(db);
  const method = methodOf(call);
  if (method === undefined || !table.names.has(method)) {
    return null;
  }
  const key = table.db === undefined ? undefined : keyOf(call);
  if (table.db === undefined || key === undefined) {
    return listedAt(call, method, table.listed);
  }
  const known = table.answers.get(key);
  if (known !== undefined) {
    return known;
  }
  const definition = calledDefinition(call, table.db);
  const found =
    definition === null
      ? listedAt(call, method, table.listed)
      : wrapperSuppression(definition, table);
  table.answers.set(key, found);
  return found;
}

function methodOf(call: RbNode): string | undefined {
  return call.type === "call" ? field(call, "method")?.text : undefined;
}

function keyOf(node: RbNode): string | undefined {
  const file = boundFileOf(node);
  return file === undefined ? undefined : nodeId(file, node);
}

function listedAt(
  call: RbNode,
  method: string,
  listed: ReadonlyMap<string, ListedCall>,
): Suppression | null {
  const entry = listed.get(method);
  if (
    entry === undefined ||
    (!entry.anyReceiver && field(call, "receiver") !== null)
  ) {
    return null;
  }
  const doubt = entry.doubt === undefined ? {} : { doubt: entry.doubt };
  const classes = {
    classes: entry.classes,
    listedBy: entry.listsClasses ? [call] : [],
    ...doubt,
  };
  return { everyOf: [classes], runsBlock: entry.runsBlock, ...doubt };
}

/** What a project method rescues from the block it's handed, through the calls each run of the block is under. */
function wrapperSuppression(
  definition: RbNode,
  table: RunTable,
): Suppression | null {
  const key = keyOf(definition);
  const { db } = table;
  if (key === undefined || db === undefined || !table.wrappers.has(key)) {
    return null;
  }
  const known = table.answers.get(key);
  if (known !== undefined) {
    return known;
  }
  // A method that runs its block under a call of itself adds nothing more.
  table.answers.set(key, null);
  const runs = db.lookup("runsHandedBlockAt", 0, key).map((row) =>
    db
      .lookup("runsHandedBlockUnder", 0, String(row[1]))
      .flatMap((under): Suppression[] => {
        const call = nodeOfResolutionKey(String(under[1]), db);
        const part = call === null ? null : suppressionAt(call, db);
        return part === null ? [] : [part];
      }),
  );
  const everyOf = runs.flatMap((parts) => anyOf(parts));
  const doubt = everyOf.find((one) => one.doubt !== undefined)?.doubt;
  const found = runs.some((parts) => parts.length === 0)
    ? null
    : {
        everyOf,
        runsBlock: "anyNumberOfTimes" as const,
        ...(doubt === undefined ? {} : { doubt }),
      };
  table.answers.set(key, found);
  return found;
}

/**
 * What a run under several suppressing calls rescues: whatever any one of
 * them rescues. Each of them rescues what each of its own runs does, so
 * the answer pairs one entry from each call in every way. The pair is in
 * doubt only when both are.
 */
function anyOf(parts: readonly Suppression[]): SuppressedClasses[] {
  const [first, ...rest] = parts;
  return rest.reduce<SuppressedClasses[]>(
    (sofar, part) =>
      sofar.flatMap((one) =>
        part.everyOf.map((other) => ({
          classes: [...new Set([...one.classes, ...other.classes])],
          listedBy: [...one.listedBy, ...other.listedBy],
          ...(one.doubt !== undefined && other.doubt !== undefined
            ? { doubt: one.doubt }
            : {}),
        })),
      ),
    [...(first?.everyOf ?? [])],
  );
}
