/**
 * What the environment chain needs from this adapter beyond its facts:
 * the reads whose variable the program works out, with the expression
 * each takes its name from, which parameter defaults read a variable and
 * so run at the call that leaves the argument out, and whether the
 * program copes with a read coming back empty. The chain declares the
 * spellings, and the read dispatch hands it each site.
 *
 * Every expression that passes `ENV` somewhere becomes an
 * `environmentObject` fact. One question over those facts returns the
 * reads. The seeds are found by syntax, since they are stated before any
 * constant is bound.
 */

import { SKIP_CHILDREN, walkDescendants } from "@suss/extractor";
import { EnvironmentReads, readSpellingsOf } from "@suss/recognize";
import { valueKeyOf } from "@suss/recognize/ops";
import { fileOfKey, isObserved, noteLookup } from "@suss/resolution";

import {
  children,
  enclosingDefinition,
  field,
  readCallArgs,
  stringLiteralValue,
} from "./ast.js";
import { fallbackOperandOf, isDefaultedAt } from "./defaulted.js";
import { parametersOf } from "./facts/locals.js";
import { callersIn, keysOffEnvironment } from "./facts/resolve.js";
import { nodeId, readKey } from "./facts/values.js";
import { presenceMethodsIn } from "./presence.js";
import { ENVIRONMENT } from "./stdlib/environment.js";
import { environmentReadAt } from "./stdlib/environmentRead.js";
import { STREAM_PATHS } from "./stdlib/streams.js";
import {
  evaluatorFor,
  nodeOfResolutionKey,
  resolutionKeyOf,
} from "./values/evaluator.js";

import type { Database, Tuple } from "@suss/datalog";
import type { Blank, GetterMeaning, SiteRead } from "@suss/recognize";
import type { RubyFactSource } from "./factSource.js";
import type { RbNode } from "./parser.js";

const SPELLINGS = readSpellingsOf(ENVIRONMENT.declared);

const readsByDb = new WeakMap<Database, EnvironmentReads<RbNode>>();

/** The environment reads of a run whose variable the callers of a helper decide. */
export function environmentReadsOf(
  source: RubyFactSource,
): EnvironmentReads<RbNode> {
  const { db } = source;
  let reads = readsByDb.get(db);
  if (reads === undefined) {
    const nodeOf = (key: string): RbNode | null => nodeOfResolutionKey(key, db);
    reads = new EnvironmentReads({
      nodeOf,
      keyOf: resolutionKeyOf,
      evaluatorFor: (node) => evaluatorFor(node, db),
      ...callersIn(db),
      keys: () => writtenKeys(db),
      copes: (site) => {
        const node = nodeOf(site);
        return node !== null && copingAt(node, source).defaulted;
      },
      noteLookup: (id, found) => {
        if (isObserved(db)) {
          noteLookup(db, id, found());
        }
      },
    });
    readsByDb.set(db, reads);
  }
  return reads;
}

/** Each read whose key the program works out, with the key as the source writes it. */
function writtenKeys(db: Database): Blank<RbNode>[] {
  return keysOffEnvironment(db).flatMap(({ site, key }) => {
    const node = nodeOfResolutionKey(site, db);
    const expression = keysAt(node).find((one) => resolutionKeyOf(one) === key);
    return expression === undefined ? [] : [{ site, expression }];
  });
}

/** The expressions a read may take its key from: what is between the brackets, or what the call is passed. */
function keysAt(site: RbNode | null): RbNode[] {
  if (site === null) {
    return [];
  }
  if (site.type !== "element_reference") {
    return readCallArgs(field(site, "arguments")).positional;
  }
  const object = field(site, "object");
  return children(site).filter((child) => child.id !== object?.id);
}

/**
 * Works out what the calls decide before any file's work starts, so that
 * no one file is charged for every file's reads.
 */
export function settleEnvironmentReads(source: RubyFactSource): void {
  environmentReadsOf(source).settle();
  defaultsRunIn(source.db, "");
}

/**
 * The same lookup a reader noted under `id`, made again in this run, or
 * null when `id` is not one of these.
 */
export function envLookupAgain(
  source: RubyFactSource,
  id: string,
): string | null {
  const db: Database = source.db;
  if (id.startsWith(DEFAULTS_RUN)) {
    return describeDefaultsRun(
      defaultsRunIn(db, id.slice(DEFAULTS_RUN.length)),
    );
  }
  if (id.startsWith(DEFAULT_PARAMETER)) {
    return describeDefaults(
      db.lookup(DEFAULT_READ, 0, id.slice(DEFAULT_PARAMETER.length)),
    );
  }
  return environmentReadsOf(source).lookupAgain(id);
}

const BLANK_TO_NIL = "rbBlankToNil";

/** Records the methods the run's packs say turn a blank value into nil, for the defaulted rule. */
export function emitBlankToNilFacts(
  db: Database,
  methods: readonly string[],
): void {
  for (const method of methods) {
    db.add(BLANK_TO_NIL, [method]);
  }
}

const NO_METHODS: ReadonlySet<string> = new Set();

function blankToNilIn(db: Database): ReadonlySet<string> {
  const rows = db.facts(BLANK_TO_NIL);
  return rows.length === 0
    ? NO_METHODS
    : new Set(rows.map((row) => String(row[0])));
}

/** A parameter default whose reads are stated once the constants are bound. */
export interface WrittenDefault {
  readonly file: string;
  /** The parameter, keyed as the shared facts key it. */
  readonly parameter: string;
  readonly kind: DefaultKind;
  readonly value: RbNode;
}

/**
 * Records which expressions spell `ENV` and pass it on, so the shared
 * rules can work out which parameters a caller's argument ends up
 * naming. Returns the file's parameter defaults, whose reads the chain
 * says once every file's constants are bound.
 */
export function emitEnvFacts(
  db: Database,
  file: string,
  root: RbNode,
): WrittenDefault[] {
  const defaults: WrittenDefault[] = [];
  walkDescendants<RbNode, null>(root, null, children, {
    at: (node) => {
      if (DEFAULTED_PARAMETER_HOLDERS.has(node.type)) {
        defaults.push(...defaultsOf(file, node));
      }
      if (spellsObject(node) && handsOnward(node)) {
        db.add("environmentObject", [
          readKey(file, node, enclosingDefinition(node)),
        ]);
      }
      if (spellsStream(node) && !writtenThrough(node)) {
        db.add("streamObject", [
          readKey(file, node, enclosingDefinition(node)),
        ]);
      }
    },
    into: () => null,
  });
  return defaults;
}

/**
 * Whether the node is spelled as one of the chain's paths, `ENV` or
 * `::ENV`, each a constant at the top level. The seeds are found before
 * the constants are bound, so this reads the syntax.
 */
function spellsObject(node: RbNode): boolean {
  if (node.type === "constant") {
    return SPELLINGS.paths.includes(node.text);
  }
  return (
    node.type === "scope_resolution" &&
    field(node, "scope") === null &&
    SPELLINGS.paths.includes(field(node, "name")?.text ?? "")
  );
}

/**
 * Whether the node is spelled as one of the stream chains' paths: a
 * global such as `$stdout`, or a constant at the top level, `STDOUT` or
 * `::STDOUT`. A constant inside another, `Logger::STDOUT`, is not one.
 */
function spellsStream(node: RbNode): boolean {
  if (node.type === "global_variable") {
    return STREAM_PATHS.includes(node.text);
  }
  if (node.type === "constant") {
    return (
      node.parent?.type !== "scope_resolution" &&
      STREAM_PATHS.includes(node.text)
    );
  }
  return (
    node.type === "scope_resolution" &&
    field(node, "scope") === null &&
    STREAM_PATHS.includes(field(node, "name")?.text ?? "")
  );
}

/**
 * Whether `ENV` is used for anything other than a read of a literal
 * variable name. A file whose reads all write out their variable passes
 * `ENV` nowhere, so the rules have nothing to follow.
 */
function handsOnward(node: RbNode): boolean {
  const parent = node.parent;
  if (
    parent?.type === "element_reference" &&
    field(parent, "object")?.id === node.id
  ) {
    const index = children(parent).find((child) => child.id !== node.id);
    return isAssignedTo(parent) || !writesTheKey(index);
  }
  if (parent?.type === "call" && field(parent, "receiver")?.id === node.id) {
    const getter = getterCalled(parent);
    return getter === undefined || !writesTheKey(keyArgumentOf(parent, getter));
  }
  return true;
}

/** `ENV["X"] = v` and `ENV["X"] ||= v` change the environment rather than reading it. */
function isAssignedTo(node: RbNode): boolean {
  const parent = node.parent;
  return (
    parent !== null &&
    (parent.type === "assignment" || parent.type === "operator_assignment") &&
    field(parent, "left")?.id === node.id
  );
}

/** Whether the source spells the variable at this read rather than working it out. */
const writesTheKey = (key: RbNode | undefined): boolean =>
  key !== undefined && stringLiteralValue(key) !== null;

/** The chain's getter a call sends, `fetch` in `ENV.fetch("X")`. */
function getterCalled(call: RbNode): GetterMeaning | undefined {
  const method = field(call, "method")?.text ?? "";
  return Object.hasOwn(SPELLINGS.getters, method)
    ? SPELLINGS.getters[method]
    : undefined;
}

/** The argument a getter call passes its key at. */
function keyArgumentOf(
  call: RbNode,
  getter: GetterMeaning,
): RbNode | undefined {
  return readCallArgs(field(call, "arguments")).positional[getter.key.at];
}

/** `$stdout.puts x` writes to the stream it spells, and hands the stream to nobody. */
function writtenThrough(node: RbNode): boolean {
  const parent = node.parent;
  return parent?.type === "call" && field(parent, "receiver")?.id === node.id;
}

/**
 * The reads in each parameter default of a method, keyed by the
 * parameter the shared facts give it. A default runs at the call that
 * leaves its argument out, so the call reports the read and the method
 * does not. The kind says whether a call leaves it out by passing too
 * few arguments or by not naming its keyword.
 */
const DEFAULT_READ = "rbEnvDefaultRead";

const DEFAULTED_PARAMETER_HOLDERS = new Set(["method", "singleton_method"]);

const DEFAULTS_RUN = "envDefaultsRun ";
const DEFAULT_PARAMETER = "envDefault ";

type DefaultKind = "positional" | "keyword";

const DEFAULT_KIND: Record<string, DefaultKind> = {
  optional_parameter: "positional",
  keyword_parameter: "keyword",
};

/** The methods with a default that reads the environment that each call of one file runs. */
type DefaultsRun = ReadonlyMap<string, readonly string[]>;

const defaultsRunByDb = new WeakMap<
  Database,
  ReadonlyMap<string, DefaultsRun>
>();

const NONE_RUN: DefaultsRun = new Map();

/** What the calls of this file run, from one question about every such method in the run. */
function defaultsRunIn(db: Database, file: string): DefaultsRun {
  let byFile = defaultsRunByDb.get(db);
  if (byFile === undefined) {
    byFile = callsRunningDefaults(db);
    defaultsRunByDb.set(db, byFile);
  }
  return byFile.get(file) ?? NONE_RUN;
}

function notedDefaultsRunIn(db: Database, file: string): DefaultsRun {
  const run = defaultsRunIn(db, file);
  if (isObserved(db)) {
    noteLookup(db, `${DEFAULTS_RUN}${file}`, describeDefaultsRun(run));
  }
  return run;
}

/**
 * Tells which bare names in this file are calls that read a variable. The
 * `region` in `region || "eu"` parses the same as a local, so the name on
 * its own doesn't say that it runs a method. A call has the key of the
 * place it's written at. A local can share the key of the call it was
 * given, so asking for the name's own key would find that call again.
 */
export function bareCallsReading(
  source: RubyFactSource,
  file: string,
): (node: RbNode) => boolean {
  const decided = environmentReadsOf(source).decidedIn(file);
  const defaults = notedDefaultsRunIn(source.db, file);
  if (decided.size === 0 && defaults.size === 0) {
    return () => false;
  }
  return (node) => {
    if (node.type !== "identifier") {
      return false;
    }

    const key = nodeId(file, node);
    return decided.has(key) || defaults.has(key);
  };
}

function callsRunningDefaults(
  db: Database,
): ReadonlyMap<string, ReadonlyMap<string, string[]>> {
  const byFile = new Map<string, Map<string, string[]>>();
  const parameters = db.facts(DEFAULT_READ).map((row) => String(row[0]));
  const methods = new Set(
    parameters.flatMap((parameter) =>
      ["paramOf", "paramNamed"].flatMap((relation) =>
        db.lookup(relation, 2, parameter).map((row) => String(row[0])),
      ),
    ),
  );
  for (const [method, callers] of callersIn(db).callersOf([...methods])) {
    for (const { call } of callers) {
      const file = fileOfKey(call);
      const calls = byFile.get(file) ?? new Map<string, string[]>();
      calls.set(call, [...(calls.get(call) ?? []), method]);
      byFile.set(file, calls);
    }
  }
  return byFile;
}

const describeDefaultsRun = (calls: DefaultsRun): string =>
  [...calls]
    .map(([call, methods]) => `${call} ${[...methods].sort().join(",")}`)
    .sort()
    .join("\n");

/** One parameter default's reads, noted so a later run can tell whether they changed. */
function defaultReadsOf(db: Database, paramKey: string): readonly Tuple[] {
  const rows = db.lookup(DEFAULT_READ, 0, paramKey);
  noteLookup(db, `${DEFAULT_PARAMETER}${paramKey}`, describeDefaults(rows));
  return rows;
}

const describeDefaults = (rows: readonly Tuple[]): string =>
  rows.length === 0 ? "-" : rows.map((row) => row.slice(1).join(":")).join(",");

function defaultsOf(file: string, method: RbNode): WrittenDefault[] {
  const funcKey = nodeId(file, method);
  return parametersOf(method).flatMap((param) => {
    const kind = DEFAULT_KIND[param.type];
    const name = field(param, "name");
    const value = field(param, "value");
    return kind === undefined || name === null || value === null
      ? []
      : [{ file, parameter: `${funcKey}#${name.text}`, kind, value }];
  });
}

/**
 * States the reads in each parameter default, as the environment chain
 * reads them, once the constants they read are bound. The read's text
 * goes in the row too, so a replayed caller notices a fallback edited in
 * place, which keeps the read's range.
 */
export function emitDefaultReadFacts(
  source: RubyFactSource,
  defaults: readonly WrittenDefault[],
): void {
  for (const { file, parameter, kind, value } of defaults) {
    for (const read of namedReadsUnder(value, source)) {
      source.db.add(DEFAULT_READ, [
        parameter,
        kind,
        read.name,
        read.defaulted ? 1 : 0,
        nodeId(file, read.at),
        read.at.text,
      ]);
    }
  }
}

/** A read in a parameter default that writes out its variable. */
interface DefaultRead {
  readonly name: string;
  readonly defaulted: boolean;
  readonly at: RbNode;
}

/** A method or a lambda written in a default runs when it is called, not when the default does. */
const DEFERRED_BODY_TYPES = new Set(["method", "singleton_method", "lambda"]);

/** The reads under a node that write out their variable, the node itself included. */
function namedReadsUnder(node: RbNode, source: RubyFactSource): DefaultRead[] {
  const reads: DefaultRead[] = [];
  const take = (at: RbNode): void => {
    const site = environmentReadAt(at, source);
    const name = site?.entry ?? null;
    if (site !== null && name !== null && name !== "") {
      reads.push({
        name,
        defaulted: copingWith(at, site, source).defaulted,
        at,
      });
    }
  };
  take(node);
  walkDescendants<RbNode, null>(node, null, children, {
    at: take,
    into: (inner) =>
      DEFERRED_BODY_TYPES.has(inner.type) ? SKIP_CHILDREN : null,
  });
  return reads;
}

/** Whether a node is the default of one of `root`'s own parameters, which runs at the call and not in the body. */
export function isOwnParameter(node: RbNode, root: RbNode): boolean {
  return (
    DEFAULT_KIND[node.type] !== undefined && node.parent?.parent?.id === root.id
  );
}

/** A variable the defaults a call runs read, and the first of its sites. */
export interface DefaultReadAtCall {
  readonly name: string;
  /** Whether every default that reads it copes with a missing value. */
  readonly defaulted: boolean;
  readonly site: string;
}

/**
 * The variables read in the defaults a call runs: those of the
 * parameters it passes nothing for, across every method it may run, one
 * per variable in the order they first appear. The whole file's calls are
 * noted, so a later run can tell whether what they run changed.
 */
export function defaultReadsAtCall(
  db: Database,
  call: RbNode,
): DefaultReadAtCall[] {
  const key = resolutionKeyOf(call);
  if (key === null) {
    return [];
  }
  const run = notedDefaultsRunIn(db, fileOfKey(key));
  const { positional, keyword } = readCallArgs(field(call, "arguments"));
  const omitted: Array<{ paramKey: string; kind: string }> = [];
  for (const func of run.get(key) ?? []) {
    for (const row of db.lookup("paramOf", 0, func)) {
      if (positional[Number(row[1])] === undefined) {
        omitted.push({ paramKey: String(row[2]), kind: "positional" });
      }
    }
    for (const row of db.lookup("paramNamed", 0, func)) {
      if (keyword[String(row[1])] === undefined) {
        omitted.push({ paramKey: String(row[2]), kind: "keyword" });
      }
    }
  }
  const byName = new Map<string, { defaulted: boolean; site: string }>();
  for (const { paramKey, kind } of omitted) {
    for (const row of defaultReadsOf(db, paramKey)) {
      if (row[1] !== kind) {
        continue;
      }
      const name = String(row[2]);
      const known = byName.get(name);
      byName.set(name, {
        defaulted: (known?.defaulted ?? true) && row[3] === 1,
        site: known?.site ?? String(row[4]),
      });
    }
  }
  return [...byName].map(([name, { defaulted, site }]) => ({
    name,
    defaulted,
    site,
  }));
}

/**
 * Whether a read copes with its value coming back empty, and the key of
 * the value it falls back to, decided the way the environment chain
 * reads an environment read and by the plain rule for any other read.
 */
export function copingAt(
  node: RbNode,
  source: RubyFactSource,
): { defaulted: boolean; fallback: string | null } {
  return copingWith(node, environmentReadAt(node, source), source);
}

function copingWith(
  node: RbNode,
  site: SiteRead | null,
  source: RubyFactSource,
): { defaulted: boolean; fallback: string | null } {
  const blankToNil = blankToNilIn(source.db);
  const presence = presenceMethodsIn(source.db);
  const fallback = fallbackKeyOf(node, site, blankToNil);
  if (site === null) {
    return {
      defaulted: isDefaultedAt(node, undefined, blankToNil, presence),
      fallback,
    };
  }

  return {
    defaulted:
      site.passesFallback ||
      isDefaultedAt(node, { site, source }, blankToNil, presence),
    fallback,
  };
}

/** What a getter call passes as its fallback, or else what an `||` around the read supplies. */
function fallbackKeyOf(
  node: RbNode,
  site: SiteRead | null,
  blankToNil: ReadonlySet<string>,
): string | null {
  if (site !== null && site.fallback !== null) {
    return valueKeyOf(site.fallback);
  }
  const operand = fallbackOperandOf(node, blankToNil, site?.raises === true);
  return operand === null ? null : resolutionKeyOf(operand);
}
