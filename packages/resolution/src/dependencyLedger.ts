/**
 * What each piece of an adapter's work depended on, so a cache can tell
 * which pieces a later run may reuse.
 *
 * An adapter runs each piece of work, one file's discovery or one
 * function's scan, inside `charging`. Every question the work puts to the
 * rules is charged to it as the values the question demanded, derived or
 * answered. Those rows stay for the questions after it, so the charge is
 * a note of where the question starts, read once before the rows go.
 * Syntax read straight out of another file is charged as that file, and a
 * lookup in an index built over every file is charged with what it gave
 * back. `FactLog` then says whose facts changed between two runs.
 */

import { isLookup } from "@suss/datalog";

import { ANSWER_RELATIONS } from "./index.js";
import { once } from "./once.js";
import { queryFacts, resolutionProgram } from "./program.js";

import type { Database, Lead, OnDemandRules, Tuple } from "@suss/datalog";
import type { Question, QuestionGroup } from "./questionGroup.js";

/** What one piece of work depended on. */
export interface Dependencies {
  /** Files whose syntax the work read directly. */
  readonly files: Set<string>;
  /**
   * Values the rules asked about, derived or answered for the work, and
   * keys it placed on a summary. A question of a group that is still open
   * is missing until the ledger settles or stores the work.
   */
  readonly values: Set<string>;
  /** Lookups in indexes built over every file, by what was looked up, with a hash of what came back. */
  readonly checks: Map<string, number>;
  /** Whether a pack's hook threw during the work, which keeps a later run from reusing it. */
  hookThrew: boolean;
}

export function noDependencies(): Dependencies {
  return {
    files: new Set(),
    values: new Set(),
    checks: new Map(),
    hookThrew: false,
  };
}

/**
 * The most noted rows a question may lead to for its keys to be kept when
 * its group closes. Every question is followed one by one there, and for
 * a larger one that costs more than asking it again if somebody does.
 */
const REMEMBERED_ROWS = 1_000;

const NO_KEYS: readonly string[] = [];

export class DependencyLedger {
  private readonly files: ReadonlySet<string>;
  private readonly fileByValue = new Map<string, string | null>();
  private readonly listByKey = new Map<string, readonly string[]>();
  private readonly active: Dependencies[] = [];

  /** The open group, once it has a question. */
  private group: QuestionGroup | null = null;
  /** Where the notes of each question in the open group start. */
  private readonly leadByAsked = new Map<string, Lead>();
  /** The questions of the open group that each piece of work asked. */
  private readonly openLeads = new Map<Dependencies, Set<Lead>>();
  private readonly givenUp = new Set<string>();
  /** What the questions of closed groups depended on, for work that asks one of them again. */
  private readonly keysByAsked = new Map<string, readonly string[]>();

  /**
   * `asStored` writes the paths in a value the way the cache stores them,
   * relative to the checkout, so a hash taken in one worktree matches the
   * same value in another.
   */
  constructor(
    files: Iterable<string>,
    private readonly asStored: (text: string) => string = (text) => text,
  ) {
    this.files = new Set(files);
  }

  /** The file a key starts with, or is, or null for a value that is neither. */
  fileOf(value: string): string | null {
    const known = this.fileByValue.get(value);
    if (known !== undefined) {
      return known;
    }
    const file = this.findFile(value);
    this.fileByValue.set(value, file);
    return file;
  }

  private findFile(value: string): string | null {
    if (this.files.has(value)) {
      return value;
    }
    for (let at = 0; at < value.length; at++) {
      const char = value.charCodeAt(at);
      // A key puts `:` or `#` straight after the file path.
      if (char !== 58 && char !== 35) {
        continue;
      }
      const prefix = value.slice(0, at);
      if (this.files.has(prefix)) {
        return prefix;
      }
    }
    return null;
  }

  /** Run `work`, charging everything it asks and reads to `into`. */
  charging<T>(into: Dependencies, work: () => T): T {
    this.active.push(into);
    try {
      return work();
    } finally {
      this.active.pop();
    }
  }

  /** `charging` for work that awaits. Nothing else may run until it settles. */
  async chargingAsync<T>(
    into: Dependencies,
    work: () => Promise<T>,
  ): Promise<T> {
    this.active.push(into);
    try {
      return await work();
    } finally {
      this.active.pop();
    }
  }

  private readonly hashByValue = new Map<string, number>();

  /** A value's hash as a cache stores it. The same values come up in many charges, so each is hashed once. */
  hashOf(value: string): number {
    let known = this.hashByValue.get(value);
    if (known === undefined) {
      known = this.hashOfText(value);
      this.hashByValue.set(value, known);
    }
    return known;
  }

  /** The same for text seen once, which is not kept. */
  hashOfText(text: string): number {
    return hashString(this.asStored(text));
  }

  /** Dependencies as a cache stores them. */
  store(dependencies: Dependencies): StoredDependencies {
    this.settle(dependencies);
    const hash = (value: string): number => this.hashOf(value);
    return {
      files: packHashes([...dependencies.files].map(hash)),
      values: packHashes([...dependencies.values].map(hash)),
      checks: [...dependencies.checks],
      ...(dependencies.hookThrew ? { hookThrew: true } : {}),
    };
  }

  /** Mark the work that a pack's hook threw in. */
  hookThrew(): void {
    for (const charge of this.active) {
      charge.hookThrew = true;
    }
  }

  /** Charge a file whose syntax the work read directly. */
  readFile(file: string): void {
    for (const charge of this.active) {
      charge.files.add(file);
    }
  }

  /** Charge the file of a node the work read the syntax of. */
  readKey(key: string): void {
    const file = this.fileOf(key);
    if (file !== null) {
      this.readFile(file);
    }
  }

  /** Charge a key whose facts the work's result depends on without asking about it, such as a callee whose span goes on a summary. */
  touchKey(key: string): void {
    this.touchKeys([key]);
  }

  private touchKeys(keys: readonly string[]): void {
    for (const charge of this.active) {
      for (const key of keys) {
        charge.values.add(key);
      }
    }
  }

  /**
   * Charge a lookup in an index built over every file, such as methods by
   * name. `id` has to be enough for a later run to look again, and `found`
   * describes what came back.
   */
  looked(id: string, found: string): void {
    if (this.active.length === 0) {
      return;
    }
    const digest = this.hashOfText(found);
    for (const charge of this.active) {
      charge.checks.set(id, digest);
    }
  }

  /** These questions were asked in `group`, and `leads` is where the notes of each one start. */
  asked(
    group: QuestionGroup,
    asking: string,
    questions: readonly Question[],
    leads: readonly Lead[],
  ): void {
    this.group = group;
    questions.forEach(({ key }, at) => {
      this.leadByAsked.set(askedAs(asking, key), leads[at] as Lead);
    });
    this.chargeLeads(leads);
  }

  /** These questions ran out of budget, so there is only the key they asked about to depend on. */
  gaveUp(asking: string, questions: readonly Question[]): void {
    for (const { key, row } of questions) {
      this.givenUp.add(askedAs(asking, key));
      this.chargeKeysOf(row);
    }
  }

  /**
   * Charge questions that were asked before. The ones returned have to be
   * asked again, because their rows went with an earlier group and there
   * were too many of them to remember what the question depended on.
   */
  askedAgain(asking: string, questions: readonly Question[]): Question[] {
    if (this.active.length === 0) {
      return [];
    }
    const leads: Lead[] = [];
    const uncharged: Question[] = [];
    for (const question of questions) {
      const asked = askedAs(asking, question.key);
      const lead = this.leadByAsked.get(asked);
      const keys = this.keysByAsked.get(asked);
      if (lead !== undefined) {
        leads.push(lead);
      } else if (keys !== undefined) {
        this.touchKeys(keys);
      } else if (this.givenUp.has(asked)) {
        this.chargeKeysOf(question.row);
      } else {
        uncharged.push(question);
      }
    }
    this.chargeLeads(leads);
    return uncharged;
  }

  private chargeLeads(leads: readonly Lead[]): void {
    for (const charge of this.active) {
      let open = this.openLeads.get(charge);
      if (open === undefined) {
        open = new Set();
        this.openLeads.set(charge, open);
      }
      for (const lead of leads) {
        open.add(lead);
      }
    }
  }

  private chargeKeysOf(row: Tuple): void {
    this.touchKeys(this.keysIn([row]));
  }

  /** Charge the running work what `earlier` was charged, for a result of `earlier` that it uses again. */
  chargeAgain(earlier: Dependencies): void {
    for (const charge of this.active) {
      for (const file of earlier.files) {
        charge.files.add(file);
      }

      for (const [id, digest] of earlier.checks) {
        charge.checks.set(id, digest);
      }

      charge.hookThrew ||= earlier.hookThrew;
    }

    this.touchKeys([...earlier.values]);
    this.chargeLeads([...(this.openLeads.get(earlier) ?? [])]);
  }

  /** The open group is about to drop its rows, so read what each piece of work needs from them. */
  settleGroup(): void {
    for (const charge of this.openLeads.keys()) {
      this.settle(charge);
    }
    this.rememberKeys();
    this.leadByAsked.clear();
    this.group = null;
  }

  private rememberKeys(): void {
    const { group } = this;
    if (group === null) {
      return;
    }
    for (const [asked, lead] of this.leadByAsked) {
      const keys = new Set<string>();
      const complete = group.walk(
        [lead],
        (one) => {
          for (const key of this.keysBehind(group, one)) {
            keys.add(key);
          }
        },
        REMEMBERED_ROWS,
      );
      if (complete) {
        this.keysByAsked.set(asked, [...keys]);
      }
    }
  }

  /** Charge the keys in every row that this work's questions led to. */
  private settle(charge: Dependencies): void {
    const { group } = this;
    const leads = this.openLeads.get(charge);
    if (group === null || leads === undefined) {
      return;
    }
    group.walk(leads, (lead) => {
      for (const key of this.keysBehind(group, lead)) {
        charge.values.add(key);
      }
    });
    this.openLeads.delete(charge);
  }

  private keysBehind(group: QuestionGroup, lead: Lead): readonly string[] {
    const rows = group.rowsBehind(lead);
    // A fact that arrived since can have added rows behind the same note.
    if (lead.ownRows !== rows.length) {
      lead.own = this.keysIn(rows);
      lead.ownRows = rows.length;
    }
    return lead.own as readonly string[];
  }

  /** The keys in these rows. Names are left out, since only a key's facts are compared between runs. */
  private keysIn(rows: readonly Tuple[]): readonly string[] {
    const keys = new Set<string>();
    for (const row of rows) {
      for (const atom of row) {
        if (typeof atom === "string" && this.fileOf(atom) !== null) {
          keys.add(atom);
        }
      }
    }
    const [first] = keys;
    if (first === undefined) {
      return NO_KEYS;
    }
    return keys.size === 1 ? this.listOf(first) : [...keys];
  }

  /** Most rows have one key, and many of them the same one, so they share its list. */
  private listOf(key: string): readonly string[] {
    let list = this.listByKey.get(key);
    if (list === undefined) {
      list = [key];
      this.listByKey.set(key, list);
    }
    return list;
  }
}

/** What a question is remembered by, across the relations that ask one. */
function askedAs(asking: string, key: string): string {
  return `${asking} ${key}`;
}

/**
 * A map built over every file whose lookups report what was looked up
 * and what came back, so work that reads it by name is charged for it.
 */
export class WatchedMap<K, V> extends Map<K, V> {
  constructor(
    entries: Iterable<readonly [K, V]>,
    private readonly seen: (key: K, value: V | undefined) => void,
  ) {
    super(entries);
  }

  override get(key: K): V | undefined {
    const value = super.get(key);
    this.seen(key, value);
    return value;
  }

  override has(key: K): boolean {
    return this.get(key) !== undefined;
  }
}

/** A 32-bit FNV-1a hash, for storing many strings compactly where a collision only costs a re-read. */
export function hashString(text: string): number {
  return fnv(0x811c9dc5, text) >>> 0;
}

function fnv(start: number, text: string): number {
  let hash = start;
  for (let at = 0; at < text.length; at++) {
    hash ^= text.charCodeAt(at);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash;
}

/** Hashes as one string of eight hex digits each, which JSON stores in less space than a list of numbers. */
export function packHashes(hashes: Iterable<number>): string {
  let packed = "";
  for (const hash of hashes) {
    packed += hash.toString(16).padStart(8, "0");
  }
  return packed;
}

export function unpackHashes(packed: string): number[] {
  const hashes: number[] = [];
  for (let at = 0; at + 8 <= packed.length; at += 8) {
    hashes.push(Number.parseInt(packed.slice(at, at + 8), 16));
  }
  return hashes;
}

/** Dependencies as a cache stores them: files and values by hash, lookups by id. */
export interface StoredDependencies {
  readonly files: string;
  readonly values: string;
  readonly checks: readonly (readonly [string, number])[];
  readonly hookThrew?: boolean;
}

/** One stored record for work that was partly reused and partly done again. */
export function mergeStoredDependencies(
  one: StoredDependencies,
  other: StoredDependencies,
): StoredDependencies {
  const union = (a: string, b: string): string =>
    packHashes(new Set([...unpackHashes(a), ...unpackHashes(b)]));
  return {
    files: union(one.files, other.files),
    values: union(one.values, other.values),
    checks: [...new Map([...one.checks, ...other.checks])],
    ...(one.hookThrew === true || other.hookThrew === true
      ? { hookThrew: true }
      : {}),
  };
}

/** What changed between the run that stored some dependencies and this one. */
export interface Changes {
  /** Hashes of the files whose content changed. */
  readonly files: ReadonlySet<number>;
  /** Hashes of the values whose facts changed. */
  readonly values: ReadonlySet<number>;
  /** The lookup stored under `id`, made again in this run, or null when this run cannot make it. */
  lookAgain(id: string): string | null;
  /** How the ledger that stored the lookups hashed what they found. The text as it is by default. */
  hash?(text: string): number;
}

/**
 * Whether stored work can be reused: a hook did not throw in it, every
 * file and fact it read is the same, and so is every lookup.
 */
export function stillValid(
  stored: StoredDependencies,
  changes: Changes,
): boolean {
  if (stored.hookThrew === true) {
    return false;
  }
  for (const hash of unpackHashes(stored.files)) {
    if (changes.files.has(hash)) {
      return false;
    }
  }
  if (changes.values.size > 0) {
    for (const hash of unpackHashes(stored.values)) {
      if (changes.values.has(hash)) {
        return false;
      }
    }
  }
  const hash = changes.hash ?? hashString;
  return stored.checks.every(([id, digest]) => {
    const found = changes.lookAgain(id);
    return found !== null && hash(found) === digest;
  });
}

/** What one file's facts were, stored so a later run can tell whose facts changed. */
export interface StoredFacts {
  /** For each value in the rows this file emitted on its own, its hash followed by a hash of those rows. */
  readonly own: string;
  /** For each key of this file in a row that joins files, its hash followed by a hash of those rows. */
  readonly joined: string;
}

type Marks = ReadonlyMap<string, number>;

function rowMarks(db: Database): Map<string, number> {
  return new Map(
    db.relationNames().map((relation) => [relation, db.size(relation)]),
  );
}

/** The node span right after a key's file path, as in `file:12-40` or `file:12-40#name`. */
const SPAN_AT_START = /^:\d+-\d+/;

/** An atom's hashes, worked out once per run. */
interface AtomHashes {
  /** Whether the atom is a key, which gets a digest of its own. */
  readonly key: boolean;
  readonly exact: number;
  /** The same, with a node key's offsets left out. */
  readonly loose: number;
}

/** Spreads a row's hash before it is summed into a digest, so two rows' hashes do not cancel. */
function spread(hash: number): number {
  let mixed = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x45d9f3b);
  return (mixed ^ (mixed >>> 16)) >>> 0;
}

/** Hashes of rows added into one digest per value, in any order. */
class Digests {
  readonly sums = new Map<string, number>();
  readonly counts = new Map<string, number>();

  add(value: string, rowHash: number): void {
    this.sums.set(value, ((this.sums.get(value) ?? 0) + spread(rowHash)) >>> 0);
    this.counts.set(value, (this.counts.get(value) ?? 0) + 1);
  }

  digestOf(value: string): number {
    return spread(
      ((this.sums.get(value) ?? 0) ^
        Math.imul(this.counts.get(value) ?? 0, 0x9e3779b1)) >>>
        0,
    );
  }

  /** Each value's hash followed by its digest. */
  pairs(values: Iterable<string>, hash: (value: string) => number): number[] {
    const pairs: number[] = [];
    for (const value of values) {
      pairs.push(hash(value), this.digestOf(value));
    }
    return pairs;
  }
}

function pairsOf(packed: string): Map<number, number> {
  const numbers = unpackHashes(packed);
  const pairs = new Map<number, number>();
  for (let at = 0; at + 1 < numbers.length; at += 2) {
    pairs.set(numbers[at] as number, numbers[at + 1] as number);
  }
  return pairs;
}

/** Every value whose digest differs between a stored set of pairs and a fresh one, or is only in one. */
function differing(
  stored: Map<number, number>,
  fresh: Map<number, number>,
  into: Set<number>,
): void {
  for (const [hash, digest] of fresh) {
    if (stored.get(hash) !== digest) {
      into.add(hash);
    }
  }
  for (const hash of stored.keys()) {
    if (!fresh.has(hash)) {
      into.add(hash);
    }
  }
}

/**
 * The rows a run emitted file by file, and the rows that join files,
 * which an adapter adds once every file is in. A cache stores a digest of
 * the rows each key appears in, and the next run compares. A key whose
 * rows changed is one whose facts changed. That includes a key in a file
 * nobody edited, such as a constant reference that a definition in a new
 * place now binds instead. Names are left out: every way one file reaches
 * into another goes through a key, and a name like `params` is in the
 * rows of nearly every file.
 */
export class FactLog {
  private readonly ranges = new Map<string, [Marks, Marks]>();
  private readonly joinedRanges: [Marks, Marks][] = [];
  private opened: Marks = new Map();
  /** Worked out for the first digest, since a run over an unchanged project makes none. */
  private readonly filledByQuestions = once(
    (): ReadonlySet<string> =>
      new Set([...ANSWER_RELATIONS, ...queryFacts(this.program)]),
  );

  /** `program` is the one the language asks its questions with. */
  constructor(
    private readonly db: Database,
    private readonly ledger: DependencyLedger,
    private readonly program: OnDemandRules = resolutionProgram(),
  ) {}

  /** Call before a file emits its own rows. */
  startFile(): void {
    this.opened = rowMarks(this.db);
  }

  /** Call after the file emitted its own rows. */
  endFile(file: string): void {
    this.ranges.set(file, [this.opened, rowMarks(this.db)]);
  }

  /** Call before rows that join files are added. There may be several such stretches. */
  startJoined(): void {
    this.opened = rowMarks(this.db);
  }

  endJoined(): void {
    this.joinedRanges.push([this.opened, rowMarks(this.db)]);
  }

  private fileOf(atom: string): string | null {
    return this.ledger.fileOf(atom);
  }

  /** Every row added in a stretch, skipping what a question asked there added, which are not facts. */
  private *rowsIn(from: Marks, to: Marks): Generator<[string, Tuple]> {
    const filledByQuestions = this.filledByQuestions();
    for (const [relation, end] of to) {
      if (filledByQuestions.has(relation) || isLookup(relation)) {
        continue;
      }
      const rows = this.db.facts(relation);
      for (
        let at = from.get(relation) ?? 0;
        at < end && at < rows.length;
        at++
      ) {
        yield [relation, rows[at] as Tuple];
      }
    }
  }

  private readonly atomHashes = new Map<string, AtomHashes>();

  private readonly hashOfValue = (value: string): number =>
    this.ledger.hashOf(value);

  /**
   * An atom's hash as written, and with its node offsets left out, so a
   * row that mentions a key next to another hashes the same after an edit
   * shifts the other. Work that used the other key has it among its own
   * values, and is checked on it.
   */
  private hashesOf(atom: string): AtomHashes {
    let known = this.atomHashes.get(atom);
    if (known !== undefined) {
      return known;
    }
    const file = this.fileOf(atom);
    const exact = this.ledger.hashOfText(atom);
    const span =
      file === null ? null : SPAN_AT_START.exec(atom.slice(file.length));
    known = {
      key: file !== null,
      exact,
      loose:
        file === null || span === null
          ? exact
          : this.ledger.hashOfText(
              `${file}:*${atom.slice(file.length + span[0].length)}`,
            ),
    };
    this.atomHashes.set(atom, known);
    return known;
  }

  /** Each key in a row, with a hash of the row as seen from that key: the key as written, every other key loose. */
  private hashesByKey(relation: string, row: Tuple): Map<string, number> {
    const hashes = new Map<string, number>();
    const atoms = row.map((atom) => this.hashesOf(String(atom)));
    // Each column adds its own term, so swapping one key's loose term for
    // its exact one gives the row as seen from that key.
    const term = (hash: number, column: number): number =>
      spread((hash + Math.imul(column + 1, 0x9e3779b1)) >>> 0);
    let loose = hashString(relation);
    atoms.forEach((atom, column) => {
      loose = (loose + term(atom.loose, column)) >>> 0;
    });
    atoms.forEach((atom, column) => {
      const key = String(row[column]);
      if (!atom.key || hashes.has(key)) {
        return;
      }
      let hash = loose;
      atoms.forEach((other, at) => {
        if (String(row[at]) === key) {
          hash = (hash - term(other.loose, at) + term(other.exact, at)) >>> 0;
        }
      });
      hashes.set(key, hash);
    });
    return hashes;
  }

  /** Digests of one file's own rows, by each key in them. */
  private ownDigests(file: string): Digests {
    const digests = new Digests();
    const range = this.ranges.get(file);
    if (range === undefined) {
      return digests;
    }
    for (const [relation, row] of this.rowsIn(range[0], range[1])) {
      for (const [key, hash] of this.hashesByKey(relation, row)) {
        digests.add(key, hash);
      }
    }
    return digests;
  }

  /** Digests of the rows that join files, by each key in them, grouped by that key's file. */
  private joinedDigests(): {
    digests: Digests;
    keysByFile: Map<string, Set<string>>;
  } {
    const digests = new Digests();
    const keysByFile = new Map<string, Set<string>>();
    for (const [from, to] of this.joinedRanges) {
      for (const [relation, row] of this.rowsIn(from, to)) {
        for (const [key, hash] of this.hashesByKey(relation, row)) {
          digests.add(key, hash);
          const file = this.fileOf(key) as string;
          const keys = keysByFile.get(file) ?? new Set<string>();
          keys.add(key);
          keysByFile.set(file, keys);
        }
      }
    }
    return { digests, keysByFile };
  }

  /**
   * Each file's facts to store. `unchanged` lists the files whose content
   * hashed the same as when `previous` was stored, so their own rows are
   * taken from there instead of being read again.
   */
  stored(
    files: readonly string[],
    previous: ReadonlyMap<string, StoredFacts>,
    unchanged: ReadonlySet<string>,
  ): Map<string, StoredFacts> {
    const joined = this.joinedDigests();
    const out = new Map<string, StoredFacts>();
    for (const file of files) {
      const before = previous.get(file);
      let own: string;
      if (before !== undefined && unchanged.has(file)) {
        own = before.own;
      } else {
        const digests = this.ownDigests(file);
        own = packHashes(digests.pairs(digests.sums.keys(), this.hashOfValue));
      }
      out.set(file, {
        own,
        joined: packHashes(
          joined.digests.pairs(
            joined.keysByFile.get(file) ?? [],
            this.hashOfValue,
          ),
        ),
      });
    }
    return out;
  }

  /**
   * The hashes of every value whose facts changed since `previous` was
   * stored. `changed` lists the files whose own rows are compared, and
   * each of them whose own rows differ is added to `ownChanged`.
   */
  changedValues(
    changed: ReadonlySet<string>,
    previous: ReadonlyMap<string, StoredFacts>,
    ownChanged?: Set<string>,
  ): Set<number> {
    const values = new Set<number>();
    for (const file of changed) {
      const digests = this.ownDigests(file);
      const own = new Set<number>();
      differing(
        pairsOf(previous.get(file)?.own ?? ""),
        pairsOf(
          packHashes(digests.pairs(digests.sums.keys(), this.hashOfValue)),
        ),
        own,
      );
      if (own.size > 0) {
        ownChanged?.add(file);
        for (const hash of own) {
          values.add(hash);
        }
      }
    }
    const joined = this.joinedDigests();
    const files = new Set([...previous.keys(), ...joined.keysByFile.keys()]);
    for (const file of files) {
      differing(
        pairsOf(previous.get(file)?.joined ?? ""),
        pairsOf(
          packHashes(
            joined.digests.pairs(
              joined.keysByFile.get(file) ?? [],
              this.hashOfValue,
            ),
          ),
        ),
        values,
      );
    }
    return values;
  }
}
