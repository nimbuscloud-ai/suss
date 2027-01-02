/**
 * The resolution store, and the questions callers ask it.
 *
 * `resolveCallable` says which function a value comes down to, through
 * any depth of aliasing, imports, re-export barrels, wrapper factories
 * and `.bind`. `resolveWrittenValue` says which expression a value is
 * written as, for callers chasing something that is neither a function
 * nor an object. `argumentsPassedTo` and `callsPassing` go from a
 * parameter to the calls that filled it, or the ones it hands to.
 * `filesImportingTransitively` says which of a set of files reach any
 * of a set of packages, which a per-file import check misses whenever a
 * local barrel re-exports the SDK.
 */

import { createHash } from "node:crypto";

import { Node } from "ts-morph";

import {
  Database,
  type Demand,
  evaluate,
  type OnDemandRules,
  proofOf,
  tupleKey,
  tupleKeyParts,
  witnesses,
} from "@suss/datalog";
import { argumentsLeftAloneBy, pooledWords } from "@suss/extractor";
import { readsFilledIn } from "@suss/recognize";
import {
  ARRIVALS_QUESTION,
  ASKING_RELATIONS,
  addPackWords,
  allocationSitesOf,
  answersFor,
  askResolutionUnder,
  boundByImport,
  CALLEE_CHECK_QUESTION,
  CALLERS_QUESTION,
  CALLS_LEADING_TO_QUESTION,
  CALLS_RUN_QUESTION,
  type CallArrivals,
  type CalleeCheck,
  type Caller,
  CLASS_BODY_QUESTION,
  DEFAULT_IMPORT_NAME,
  DISPATCH_QUESTION,
  ELEMENTS_RUN_QUESTION,
  type ExplainStats,
  earlierBuildsOf,
  evaluatedValueOf,
  fallbackAroundOneUnder,
  fileOfKey,
  type HandedInAt,
  type HeldUses,
  HOLDERS_QUESTION,
  isTakenFromCaller,
  mayHaveUnreadCallers,
  NAMESPACE_IMPORT_NAME,
  OVERRIDDEN_QUESTION,
  once,
  PASSED_CALLEE_QUESTION,
  PASSED_THROUGH_ANSWER,
  PASSED_THROUGH_QUESTION,
  type PassedCallee,
  type PassedQuestion,
  passedQuestionRow,
  proofRules,
  RESOLUTION_QUESTIONS,
  readArrivals,
  readCalleeCheck,
  readCallersOf,
  readCallsLeadingTo,
  readCallsRun,
  readClassBodyCalls,
  readDispatchOutcomes,
  readElementsRun,
  readHeldUses,
  readOverridden,
  readPassedCallee,
  readUses,
  resolutionProgram,
  RESOLUTION_RULES as SHARED_RULES,
  type SourceLeaf,
  type SourceQuestion,
  SPREAD_ENTRY,
  settledByKey,
  sourceLeavesOf,
  sourceMembersOf,
  stateHandedIn,
  type ValueUses,
  WHOLE_EXPORT_NAME,
  writtenAnswersFor,
  writtenStepOf,
  writtenValueOf,
  writtenValuesByKey,
  writtenValuesOf,
  writtenValueUnder,
} from "@suss/resolution";

import {
  checkerReads,
  copyReadInstead,
  sourceFileFor,
} from "../bootstrap/sourceFileLookup.js";
import { symbolOf } from "../checkerMemo.js";
import {
  recordCallerSearch,
  recordFileDependency,
  recordNothingHandedIn,
  recordReads,
  withReadsNoted,
} from "../depTracking.js";
import { isFunctionRoot } from "../discovery/shared.js";
import { fileMentions } from "../fileMentions.js";
import { askedOnce } from "../readOnce.js";
import { NO_READS, Reads } from "../reads.js";
import { inTestFile } from "../testCode.js";
import { evaluatorFor } from "../values/evaluator.js";
import { copesWithMissing } from "../walk/defaulted.js";
import { declaresALocal, readsMayDiffer } from "./assignments.js";
import { declarationsBehind, emitContainerWrites } from "./containerWrites.js";
import { exportTableOf } from "./exportTable.js";
import {
  createNodeTable,
  dottedPathOf,
  emitAssignedValue,
  emitBindingElementFacts,
  emitClassFacts,
  emitFunctionDeclaration,
  emitReferenceFacts,
  emitValue,
  environmentObjectsIn,
  extractCallFacts,
  extractExportFacts,
  extractFileFacts,
  factKeyOf,
  keyExpressionAt,
  loadsProjectFile,
  NO_RUNTIME_SPELLINGS,
  type NodeTable,
  nodeId,
  nodeIdAt,
  packagesDeclaring,
  type RuntimeSpellings,
  spelledStreamPath,
  stateRewrittenReadsIn,
  streamObjectsIn,
  writesBehind,
} from "./extract.js";
import { folderLoadsIn } from "./folderLoads.js";
import {
  type GeneratedModules,
  generatedModulesOf,
  NO_GENERATOR,
} from "./generatedModules.js";
import { stateElementsWritten } from "./jsxWrites.js";
import {
  FUNCTION_METHODS,
  LANGUAGE_RECEIVER_RETURNS,
  LANGUAGE_WRAPPERS,
  NUMBER_GLOBALS,
} from "./languageWords.js";
import { emitLocalUses, localBuiltOnce } from "./localUses.js";
import { MemberReferences } from "./memberReferences.js";
import {
  type FileSetQuery,
  ModuleGraph,
  namesAnyPackage,
} from "./moduleGraph.js";
import {
  isModuleItself,
  loadedFileOf,
  loadsBehind,
  type ModuleLoad,
} from "./moduleLoads.js";
import { exportRowsInOrder, OpenQuestion } from "./openQuestion.js";
import { unsetReadsOf } from "./rewrittenNames.js";

import type { UnreadReason } from "@suss/behavioral-ir";
import type { Atom, Proof, Tuple } from "@suss/datalog";
import type {
  CallLeavingArgumentsAlone,
  PackTally,
  PackWords,
  ParameterSupplier,
  PatternPack,
  ReadFilledIn,
  RequestRecognizer,
  TransparentWrapper,
} from "@suss/extractor";
import type { Blank, FoundByCallers } from "@suss/recognize";
import type { WritesBehind } from "@suss/values";
import type {
  ClassDeclaration,
  Project,
  PropertyAccessExpression,
  SourceFile,
  VariableDeclaration,
} from "ts-morph";

/** The facts that say what a name refers to. For a member read they take the type checker; see `MemberReferences`. */
const STATED_LATE: readonly string[] = ["binds", "imports"];

const RESOLUTION_PROGRAM: OnDemandRules = resolutionProgram(
  undefined,
  STATED_LATE,
);

/**
 * What a why-question re-evaluates: the rules as written, with no
 * demand transform. Witnesses must record the original rules, and
 * `deriveOnDemand` refuses algebras, so the proof pass is exhaustive
 * over the base facts the demand walk extracted.
 */
const witnessRules = once(() => proofRules(SHARED_RULES));

/**
 * Every relation the rules derive or a question is asked with. The rest
 * are facts read from source, which are only ever added, so their count
 * changes exactly when the facts do.
 */
const notBaseFacts = once(
  () =>
    new Set([
      ...[...SHARED_RULES, ...RESOLUTION_QUESTIONS].map((r) => r.head.relation),
      ...RESOLUTION_PROGRAM.rules.map((r) => r.head.relation),
      ...ASKING_RELATIONS,
    ]),
);

type Question =
  | "wanted"
  | "wantedWritten"
  | "wantedOrigin"
  | "wantedCallOrigin"
  | "wantedAnchor"
  | "wantedSites"
  | "wantedEnvObject"
  | "wantedStreamObject"
  | "wantedHandedObject"
  | "wantedExitSink"
  | typeof CALLERS_QUESTION
  | typeof CALLEE_CHECK_QUESTION
  | typeof PASSED_CALLEE_QUESTION
  | typeof DISPATCH_QUESTION
  | typeof CALLS_RUN_QUESTION
  | typeof CALLS_LEADING_TO_QUESTION
  | typeof CLASS_BODY_QUESTION
  | typeof ELEMENTS_RUN_QUESTION
  | typeof PASSED_THROUGH_QUESTION
  | typeof OVERRIDDEN_QUESTION
  | "wantedSubject"
  | "wantedUses"
  | "wantedExportsOf"
  | typeof HOLDERS_QUESTION
  | typeof ARRIVALS_QUESTION
  | SourceQuestion;

/** One place a value's walk ended, with the nodes the store keyed it by. */
export interface SourceFound {
  leaf: SourceLeaf;
  /** The node the walk ended at, or null when the store keyed none. */
  node: Node | null;
  /** The read at a computed key on the way, when there was one. */
  computedAt: Node | null;
  /** The function a parameter the walk ended at belongs to. */
  parameterOf: Node | null;
}

/** Every demand the rules make in one of these ways. */
const demandsLike = (isLike: (one: Demand) => boolean): (() => string[]) =>
  once(() =>
    RESOLUTION_PROGRAM.demands.filter(isLike).map((one) => one.demand),
  );

/**
 * A rule consults another module through its export table, so a demand
 * on `moduleExport` or `moduleForwards` with the module column bound is
 * the rules saying which file they need next. The module is the first
 * column of the relation, so it is the first column of the demand row.
 */
const moduleDemands = demandsLike(
  (one) =>
    (one.relation === "moduleExport" || one.relation === "moduleForwards") &&
    one.bound[0] === true,
);

/**
 * A rule asking which calls run a function, with the function known and
 * the call not, is the rules saying they need its callers. A parameter
 * steps to what its callers passed this way. The function is the second
 * column of the relation and the only one bound, so it is the demand row.
 */
const callerDemands = demandsLike(
  (one) =>
    one.relation === "callsFunction" &&
    one.bound[0] === false &&
    one.bound[1] === true,
);

/**
 * A rule asking what a subclass of a class declares under a name is the
 * rules saying they need the class's subclasses. Those import the class's
 * file, the way its callers do, so the same files are read. The class is
 * the first column of the relation, so it is the first of the demand row.
 */
const subclassDemands = demandsLike(
  (one) => one.relation === "overriddenIn" && one.bound[0] === true,
);

/** For either one the store reads the files that import the function's or the class's own file. */
const calleeDemands = once(() => [...callerDemands(), ...subclassDemands()]);

export interface GivenApp {
  /** What makes the app, or the parameter of a plugin that gets one of its own. */
  node: Node;
  /** The import that made the app it comes from, so one pattern of a pack reads it. */
  importModule: string;
  importName: string;
}

export interface ExplainCallableOptions {
  /** A second file to walk out from; see `resolveCallable`. */
  alsoFrom?: SourceFile;
  /** How many derived nodes deep the proof walk goes; see `proofOf`. */
  maxDepth?: number;
}

export interface ExplainedResolution {
  /** The node the value comes down to. */
  target: Node;
  proof: Proof;
  /** The source node behind a proof atom, when the atom is a node id. */
  nodeFor: (atom: Atom) => Node | undefined;
  stats: ExplainStats;
}

/** One call of a function, and what it wrote at one parameter. */
export interface PassedArgument {
  call: Node;
  argument: Node;
}

/** A function in a class or an object, with the key it's written under. */
export interface NamedMember {
  readonly fn: Node;
  readonly name: string;
}

/** What a call that takes its function out of a table may run. */
export interface DispatchedCall {
  /** Every function it may run. */
  functions: readonly Node[];
  /** True when the source narrows the call to one entry that is one function. */
  certain: boolean;
  /** How many entries came to no function this run read. */
  unresolved: number;
}

/** What a memo keeps beside its answer, for `stillTrue` to weigh. */
interface KeptAnswer {
  walked: Reads;
  extractedAt: number;
  /** Whether the question never read a function's callers. See `settledSince`. */
  settled: boolean;
}

/** What one value is written as, kept per declaration. */
interface WrittenAnswer extends KeptAnswer {
  /** Undefined for a call that comes to another call, until somebody asks for it to be followed. */
  written: Node | null | undefined;
  /** What `resolveWrittenStep` gives. */
  step: Node | null;
  /** What a value reader evaluates, which `resolveEvaluatedValue` says. */
  evaluated: Node | null;
  /** Whether the value came through a parameter, so that it is what some call passes. */
  fromCaller: boolean;
  /** The class the value refers to, which `written` leaves out. */
  writtenClass: Node | null;
}

const NO_STREAMS: ReadonlySet<string> = new Set();

const NO_ENVIRONMENTS: ReadonlySet<string> = new Set();

const NOTHING_FILLED_IN: Pick<
  EnvironmentAnswers,
  "filledAt" | "unreadCallers"
> = { filledAt: new Map(), unreadCallers: new Map() };

/** Note that the environment at `path` reaches the value at `key`, when the path is one a pack declares. */
function addReached(
  reached: Map<string, Set<string>>,
  key: string,
  path: string | null,
): void {
  if (path === null) {
    return;
  }
  const paths = reached.get(key) ?? new Set<string>();
  paths.add(path);
  reached.set(key, paths);
}

/** What the store works out once about where the environment goes. */
interface EnvironmentAnswers {
  /** The environment reads whose variable's name each call decides, by the call's fact key. */
  filledAt: ReadonlyMap<string, readonly ReadFilledIn[]>;
  /** Why one of those reads may have more callers than these, by the read's fact key. */
  unreadCallers: ReadonlyMap<string, UnreadReason>;
  /** Parameters some caller hands the environment object to, by fact key. */
  receivers: ReadonlySet<string>;
  /** The environment objects each value the rules followed one into is, as a pack spells them, by fact key. */
  reached: ReadonlyMap<string, ReadonlySet<string>>;
}

/** One round of the environment question, before it settles. */
interface EnvironmentAsked {
  /** Each read whose variable's name isn't written out, with the expression it comes from. */
  keys: Blank<Node>[];
  receivers: Set<string>;
  /** Calls that hand the environment object to something, by fact key. */
  passingCalls: string[];
  reached: Map<string, Set<string>>;
}

/** A write to a watched path: the member read it is made through, and the file it is in. */
interface WatchedWrite {
  read: string;
  file: string;
}

/**
 * What the packs say about the process: the streams it writes to, the
 * calls that end it, and where its exit code is assigned. An exit call
 * is whatever an exit terminal a pack declares matches by name. Beside
 * those, the default base URL each client library keeps, whose writes
 * the walk notes.
 */
export function runtimeSpellingsOf(
  packs: readonly PatternPack[],
): RuntimeSpellings {
  const defaultBases = new Map<string, readonly string[]>();
  const baseResets = new Map<string, readonly string[]>();
  for (const { defaultBase, baseReset } of packs.flatMap(
    (pack) => pack.requestRecognizers ?? [],
  )) {
    if (defaultBase !== undefined) {
      defaultBases.set(defaultBase.join("."), defaultBase);
    }
    if (baseReset !== undefined) {
      defaultBases.set(baseReset.join("."), baseReset);
      baseResets.set(baseReset.join("."), baseReset);
    }
  }
  return {
    streamObjects: packs.flatMap((pack) => pack.streamObjects ?? []),
    exitCalls: packs.flatMap((pack) =>
      pack.terminals.flatMap((pattern) =>
        pattern.kind === "exit" && pattern.match.type === "functionCall"
          ? [pattern.match.functionName]
          : [],
      ),
    ),
    exitCodeWrites: packs.flatMap((pack) => pack.exitCodeWrites ?? []),
    watchedWrites: [...defaultBases.values()],
    watchedCalls: [...baseResets.values()],
  };
}

/** Shared empty results so misses do not allocate per-call arrays or entries. */
const NO_ORIGINS = Object.freeze([]) as unknown as Array<{
  module: string;
  path: string[];
}>;
const NO_NAMES = Object.freeze([]) as unknown as string[];

interface ImportOriginsEntry extends KeptAnswer {
  readonly origins: Array<{ module: string; path: string[] }>;
}

const EMPTY_SETTLED_ORIGINS: ImportOriginsEntry = {
  origins: NO_ORIGINS,
  walked: NO_READS,
  extractedAt: 0,
  settled: true,
};

export class ResolutionStore {
  private readonly db = new Database();
  private readonly question = new OpenQuestion(this.db, RESOLUTION_PROGRAM);
  private readonly table: NodeTable;
  private readonly fullyExtracted = new Map<string, SourceFile>();
  /** Files whose export statements alone are stated, for `declarationExportedAs`. */
  private readonly exportsStated = new Set<string>();
  private readonly seededValues = new Set<string>();
  private readonly importedNames = new Map<
    string,
    Map<string, { names: string[]; walked: Reads }>
  >();
  private readonly writtenValues = new Map<string, WrittenAnswer>();
  /** Keyed by `modules.join(",")` then `nodeId`, so long module lists are stored once. */
  private readonly importOrigins = new Map<
    string,
    Map<string, ImportOriginsEntry>
  >();
  private readonly subjectConstructions = new Map<
    string,
    KeptAnswer & {
      construction: Node | null;
      /**
       * How many constructions the walk reached. Two or more is why
       * `construction` is null, and the caller says so rather than
       * dropping the registration without a word.
       */
      candidates: number;
    }
  >();
  /**
   * A file's table depends only on its re-export closure, which
   * `collectExports` extracts whole before answering, so later
   * extraction elsewhere cannot change an entry.
   */
  private readonly exportTables = new Map<string, () => Map<string, Node[]>>();
  /** Keyed by value and site both, since one value differs per site. */
  private readonly evaluatedUnderSite = new Map<string, () => Node | null>();
  private readonly constructionSites = new Map<string, () => string[]>();
  /** See `isOverridden`, by the method's fact key. */
  private readonly overridden = new Map<string, () => boolean>();
  /** What each local's reads do with it, by its declaration. A local's function is walked whole, so an answer stays true. */
  private readonly localUses = new Map<string, ValueUses>();
  /** See `callsRunBy`. */
  private readonly callsRunByKey = new Map<string, () => Node[]>();
  /** See `remembered`. */
  private readonly answers = new Map<
    string,
    {
      answer: unknown;
      walked: Reads;
      /** See `sourceFactCount`. */
      facts: number;
      settled: boolean;
    }
  >();
  /**
   * What the most recent query recorded, whether it was asked or `remembered`,
   * for its memo entries to record again on a hit. They can share it, since
   * the next query starts a new one.
   */
  private lastQueryWalked = NO_READS;
  /** See `environmentSiteFiles`; null until the first env question. */
  private envSiteFiles: readonly SourceFile[] | null = null;
  /** See `environmentAnswers`; null until the first env question. */
  private envAnswers: EnvironmentAnswers | null = null;
  /** See `streamAnswers`: the declared streams each expression reaches. */
  private streamsReached: ReadonlyMap<string, ReadonlySet<string>> | null =
    null;
  /** See `handedAnswers`: what each handed-in parameter reaches, and how many parameters that was asked from. */
  private handedReached: {
    seeds: number;
    reached: ReadonlyMap<string, ReadonlySet<string>>;
  } | null = null;
  private readonly declarations = new Map<Node, Node>();
  /** See `mayBeUnset`. */
  private readonly unsetReads = new Map<Node, ReadonlySet<string>>();
  private readonly graph = new ModuleGraph();
  /** See `notePossibleCallers`. */
  private readonly possibleCallers = new Set<SourceFile>();
  private readonly givenRoutables = new Set<SourceFile>();
  /** See `noteGivenApp`, by the id of the call or the parameter. */
  private readonly givenApps = new Map<string, readonly GivenApp[]>();
  private readonly givenAppsByFile = new Map<string, Set<string>>();
  /** See `readPossibleCallersOf`, by the path of the file the function is in. */
  private readonly callerFiles = new Map<string, readonly SourceFile[]>();
  /** How many times any question has read some function's callers, or used an answer that did. See `settledSince`. */
  private callerReads = 0;
  /** Files whose every call `extractCallFacts` has stated. */
  private readonly callsStated = new Set<string>();
  /** Containers whose writes `dispatchedFunctions` has already stated, with what stating them recorded. */
  private readonly containersRead = new Map<string, Reads>();
  /** See `typesBehindKeysIn`, and how many `typesKeysOf` facts there were then. */
  private readonly keyTypes = new Map<
    string,
    { stated: number; reads: Reads }
  >();
  /** See `readWatchedWrites`, by the path written with dots. */
  private watched: ReadonlyMap<string, readonly WatchedWrite[]> | null = null;

  private stale = true;

  /** The functions the run's packs say leave their arguments alone. */
  readonly callsLeavingArgumentsAlone: readonly CallLeavingArgumentsAlone[];
  /** The methods the packs say return the object they are called on. */
  private readonly returnReceiver: ReadonlySet<string>;

  constructor(
    wrappers: TransparentWrapper[] = [],
    environmentObjects: readonly string[] = [],
    runtime: RuntimeSpellings = NO_RUNTIME_SPELLINGS,
    parameterSuppliers: readonly ParameterSupplier[] = [],
    readonly generatedModules: GeneratedModules = NO_GENERATOR,
    words: PackWords = {},
    /** The request recognizers whose packs mark some calls as leaving their arguments alone. */
    readonly argumentsLeftAloneBy: readonly RequestRecognizer[] = [],
    /** Whether callers need per-query file dependencies (true for cached runs, false for `--no-cache`). */
    private readonly trackReads = true,
  ) {
    this.table = createNodeTable(environmentObjects, runtime, generatedModules);
    this.stateMemberReadsLate(new MemberReferences());
    this.callsLeavingArgumentsAlone = words.leavesArgumentsAlone ?? [];
    this.returnReceiver = new Set(words.returnsReceiver);
    addPackWords(this.db, {
      ...words,
      unwrapsByName: [...LANGUAGE_WRAPPERS, ...wrappers],
      returnsReceiver: [...LANGUAGE_RECEIVER_RETURNS, ...this.returnReceiver],
      suppliesParameter: parameterSuppliers,
    });
    for (const [method, use] of Object.entries(FUNCTION_METHODS)) {
      if (use.runs) {
        this.db.add("runsReceiver", [method]);
      } else {
        this.db.add("bindsArgumentsFrom", [method, String(use.argumentsFrom)]);
      }
    }
  }

  /** A store with the wrappers, runtime objects and generated modules these packs declare, as an extraction over them starts from. */
  static forPacks(
    packs: readonly PatternPack[],
    tallies?: ReadonlyMap<string, PackTally>,
    trackReads = true,
  ): ResolutionStore {
    return new ResolutionStore(
      packs.flatMap((pack) => pack.transparentWrappers ?? []),
      packs.flatMap((pack) => pack.environmentObjects ?? []),
      runtimeSpellingsOf(packs),
      packs.flatMap((pack) => pack.parameterSuppliers ?? []),
      generatedModulesOf(packs, tallies),
      pooledWords(packs),
      argumentsLeftAloneBy(packs),
      trackReads,
    );
  }

  /**
   * `alsoFrom` is a second file to walk out from, for a caller that
   * knows where the value it is asking about was set up. The walk
   * follows imports outward from the value's own file, so a file that
   * imports it, and passed something to the constructor, is somewhere
   * the walk never reaches on its own.
   */
  resolveCallable(value: Node, alsoFrom?: SourceFile): Node | null {
    return onlySource(this.resolveCallableSources(value, alsoFrom));
  }

  /**
   * Every function the value comes down to. One is the answer
   * `resolveCallable` gives; several is a value with more than one
   * possible source, which a caller says at the site rather than
   * folding into the same nothing as a chain that went nowhere.
   */
  resolveCallableSources(value: Node, alsoFrom?: SourceFile): Node[] {
    const target = factKeyOf(value);
    const key = `sources|${nodeId(target)}|${alsoFrom?.getFilePath() ?? ""}`;
    return [
      ...this.remembered(key, () =>
        this.askAbout(
          target,
          "wanted",
          () => this.lookupSources(target),
          alsoFrom,
        ),
      ),
    ];
  }

  /**
   * `resolveCallable` for several values, asked as one question. A file
   * with a receiver at every call would otherwise derive and clear the
   * rules once per receiver.
   */
  resolveCallables(values: readonly Node[]): Map<Node, Node | null> {
    const found = new Map<Node, Node | null>();
    if (values.length === 0) {
      return found;
    }
    const targets = values.map((value) => factKeyOf(value));
    return this.askAboutAll(targets, "wanted", () => {
      values.forEach((value, i) => {
        found.set(value, onlySource(this.lookupSources(targets[i] ?? value)));
      });
      return found;
    });
  }

  /**
   * The witness proof behind `resolveCallable`'s answer. Resolves the
   * value first, which extracts the files the question demands, then
   * re-evaluates the rules over those base facts under the witness
   * algebra and rebuilds the proof of the answer. Null when the value
   * does not resolve at all.
   */
  explainCallable(
    value: Node,
    options: ExplainCallableOptions = {},
  ): ExplainedResolution | null {
    const resolved = this.resolveCallable(value, options.alsoFrom);
    if (resolved === null) {
      return null;
    }

    const proofDb = new Database();
    let baseFacts = 0;
    for (const relation of this.db.relationNames()) {
      if (notBaseFacts().has(relation)) {
        continue;
      }
      for (const tuple of this.db.facts(relation)) {
        proofDb.add(relation, tuple);
        baseFacts++;
      }
    }

    const started = performance.now();
    evaluate(proofDb, witnessRules(), witnesses);
    const evaluateMs = performance.now() - started;
    const derivedFacts =
      proofDb
        .relationNames()
        .reduce((count, relation) => count + proofDb.size(relation), 0) -
      baseFacts;

    const proof = proofOf(
      proofDb,
      "resolves",
      [nodeId(factKeyOf(value)), nodeId(resolved)],
      options.maxDepth === undefined ? {} : { maxDepth: options.maxDepth },
    );
    return {
      target: resolved,
      proof,
      nodeFor: (atom) => this.table.byId.get(String(atom)),
      stats: { baseFacts, derivedFacts, evaluateMs },
    };
  }

  resolveObject(value: Node): Node | null {
    const target = factKeyOf(value);
    return this.remembered(`object|${nodeId(target)}`, () =>
      this.askAbout(target, "wanted", () => this.lookupObject(target)),
    );
  }

  /**
   * Every function and object a value comes to, the answers
   * `resolveObject` picks its one object from. The value ops pick their
   * own, so each language applies the same choice.
   */
  resolveComesTo(value: Node): Node[] {
    const target = factKeyOf(value);
    return this.remembered(`comesTo|${nodeId(target)}`, () =>
      this.askAbout(target, "wanted", () => this.lookupComesTo(target)),
    );
  }

  /**
   * A question asked again, when no fact has arrived since, reads the same
   * files and derives the same answer, so the store gives back the one it
   * found before. The files that answer read still count as read. A
   * settled answer stays true for the run.
   */
  private remembered<T>(key: string, ask: () => T, factsBefore?: number): T {
    const known = this.answers.get(key);
    if (
      known !== undefined &&
      (known.settled || known.facts === this.sourceFactCount())
    ) {
      recordReads(known.walked);
      this.lastQueryWalked = known.walked;
      // Whoever asked may keep what it makes of this answer, which lasts
      // no longer than the answer does.
      if (!known.settled) {
        this.callerReads += 1;
      }
      return known.answer as T;
    }
    const callerReads = this.callerReads;
    const value = ask();
    this.answers.set(key, {
      answer: value,
      walked: this.lastQueryWalked,
      facts: factsBefore ?? this.sourceFactCount(),
      settled: this.settledSince(callerReads),
    });
    return value;
  }

  /**
   * What `work` makes of the answers to several questions, kept for as
   * long as all of them stay true. An answer that isn't settled saw only
   * the facts from before the work, and a later question in the same work
   * can bring in more, so the count from before is what has to match.
   */
  rememberedWork<T>(key: string, work: () => T): T {
    const readThenKept = () => {
      if (!this.trackReads) {
        this.lastQueryWalked = NO_READS;
        return work();
      }
      const { value, reads } = withReadsNoted(work);
      this.lastQueryWalked = reads;
      return value;
    };
    return this.remembered(`work|${key}`, readThenKept, this.sourceFactCount());
  }

  /**
   * Whether what the questions asked since `callerReads` was counted found
   * stays true for the rest of the run. A question reads every file its
   * rules ask for before it returns, so files read after it change nothing
   * it read. Reading a function's callers is the exception: a later
   * question can bring in a caller whose argument changes the result, so
   * that result is settled only for the files the store had extracted.
   */
  private settledSince(callerReads: number): boolean {
    return this.callerReads === callerReads;
  }

  /**
   * Whether a memo's entry can be used again, noting the files it read
   * when it can, since whoever is collecting file dependencies read them
   * through the memo. An entry that found something stays true as facts
   * accumulate, and so does a settled one. A miss that read callers was
   * true of a smaller fact set, so it is asked again once the store has
   * extracted more files than it had then.
   */
  private stillTrue<T extends KeptAnswer>(
    kept: T | undefined,
    found: (kept: T) => boolean,
  ): kept is T {
    if (
      kept === undefined ||
      !(
        found(kept) ||
        kept.settled ||
        kept.extractedAt === this.fullyExtracted.size
      )
    ) {
      return false;
    }
    if (kept.walked !== NO_READS) {
      recordReads(kept.walked);
    }
    return true;
  }

  /**
   * How many facts the store has read from source. They are only ever
   * added, so work that asked the store questions and found this number
   * unchanged afterwards would get the same answers asking again.
   */
  sourceFactCount(): number {
    let count = 0;
    for (const relation of this.db.relationNames()) {
      if (!notBaseFacts().has(relation)) {
        count += this.db.size(relation);
      }
    }
    return count;
  }

  /**
   * The function a call returns: `app.use(requireCaller(config))`
   * registers what the factory gives back. A separate question from
   * `resolveCallable`, which keeps a call unresolved on purpose so an
   * unwrapping answer wins; this one is asked only after that has
   * declined. Two returned functions give null, like every other
   * single-answer question here.
   */
  resolveReturnedCallable(call: Node): Node | null {
    const target = factKeyOf(call);
    return this.remembered(`returned|${nodeId(target)}`, () =>
      this.askAbout(target, "wanted", () => this.lookupReturned(target)),
    );
  }

  /**
   * The function a call through this value runs: the one it comes down
   * to, and failing that the one it gives back, so a name written as
   * `useNavigator()` runs what that factory returned. Both answers come
   * from the same derivation, so asking them together costs one query.
   */
  resolveCalledFunction(value: Node): Node | null {
    return this.resolveCalledFunctions([value]).get(value) ?? null;
  }

  /**
   * The batched form, for a caller with a body's worth of callees: one
   * demand set and one derivation shared by all of them, where asking
   * each alone re-derives once per value.
   */
  resolveCalledFunctions(values: readonly Node[]): Map<Node, Node | null> {
    const targets = values.map((value) => ({
      value,
      target: factKeyOf(value),
    }));
    return this.askAboutAll(
      targets.map(({ target }) => target),
      "wanted",
      () => {
        const found = new Map<Node, Node | null>();
        for (const { value, target } of targets) {
          found.set(value, this.calledFunctionOf(target));
        }
        return found;
      },
    );
  }

  /**
   * For each value the rules follow through a `require` of a project file,
   * every name and value on the way. The rules skip a write they can't
   * follow, so a caller checks these for a name with another write.
   */
  passedThroughRequire(values: readonly Node[]): Map<Node, Node[]> {
    const found = new Map<Node, Node[]>();
    // Only a `require` states an import under this name.
    if (
      values.length === 0 ||
      this.db.lookup("imports", 2, WHOLE_EXPORT_NAME).length === 0
    ) {
      return found;
    }
    const targets = values.map((value) => factKeyOf(value));
    return this.askAboutAll(targets, PASSED_THROUGH_QUESTION, () => {
      this.derive();
      values.forEach((value, i) => {
        const key = nodeId(targets[i] ?? value);
        const passed = this.answersFor(PASSED_THROUGH_ANSWER, key).flatMap(
          (one) => this.table.byId.get(one) ?? [],
        );
        if (passed.some(loadsProjectFile)) {
          found.set(value, passed);
        }
      });
      return found;
    });
  }

  private calledFunctionOf(target: Node): Node | null {
    return (
      onlySource(this.lookupSources(target)) ?? this.lookupReturned(target)
    );
  }

  /**
   * For a value that is neither a function nor an object, such as a
   * GraphQL document kept in a constant in another file. A name set to a
   * call comes to the call, which a pack may recognize or read arguments
   * off. A call to a project function comes to what it returns, through
   * as many functions as return one another's calls.
   */
  resolveWrittenValue(value: Node): Node | null {
    return this.resolveWrittenValues([value]).get(value) ?? null;
  }

  /**
   * `resolveWrittenValue`, one function at a time. A call to a function
   * that returns `build()` comes to `build()`, for a caller that asks
   * which calls made a value.
   */
  resolveWrittenStep(value: Node): Node | null {
    return this.writtenAnswers([value], "step").get(value) ?? null;
  }

  /**
   * Where each value came from, asked as one question, with the node each walk ended at.
   * `wantedInputRead` stops at a call, and `endsAt` at a node the caller knows.
   */
  sourcesOf(
    values: readonly Node[],
    question: SourceQuestion = "wantedSource",
    endsAt: (node: Node) => boolean = () => false,
  ): Map<Node, SourceFound[]> {
    const found = new Map<Node, SourceFound[]>();
    if (values.length === 0) {
      return found;
    }
    const targets = new Map(values.map((value) => [value, factKeyOf(value)]));
    const endsAtKey = (member: string): boolean => {
      const node = this.table.byId.get(member);
      return node !== undefined && endsAt(node);
    };
    this.askAboutAll([...new Set(targets.values())], question, () => {
      this.derive();
      for (const [value, target] of targets) {
        found.set(
          value,
          sourceLeavesOf(this.db, nodeId(target), endsAtKey).map((leaf) => ({
            leaf,
            node: this.table.byId.get(leaf.key) ?? null,
            computedAt:
              leaf.computedAt === null
                ? null
                : (this.table.byId.get(leaf.computedAt) ?? null),
            parameterOf:
              leaf.end.is === "parameter"
                ? (this.table.byId.get(leaf.end.of) ?? null)
                : null,
          })),
        );
      }
    });
    return found;
  }

  /** Every node the walk `sourcesOf` takes from a value steps on, the value first: the names, the calls it goes through, and the places it ends. */
  sourceMembersOf(value: Node): Node[] {
    const target = factKeyOf(value);
    return this.askAboutAll([target], "wantedSource", () => {
      this.derive();
      return sourceMembersOf(this.db, nodeId(target)).flatMap(
        (member) => this.table.byId.get(member) ?? [],
      );
    });
  }

  /**
   * `resolveWrittenValue` for several values, asked as one question.
   * Values that share a declaration share one answer, as they do when
   * asked one at a time.
   */
  resolveWrittenValues(values: readonly Node[]): Map<Node, Node | null> {
    return this.writtenAnswers(values, "written");
  }

  /** Every expression a value can be written as, where `resolveWrittenValue` gives null for more than one. */
  resolveEachWritten(value: Node): Node[] {
    const target = factKeyOf(value);
    const key = nodeId(target);
    return this.remembered(`eachWritten|${key}`, () =>
      this.askAbout(target, "wantedWritten", () => {
        this.derive();
        const ask = this.askingFurther("wantedWritten");
        return writtenValuesOf(this.db, key, ask)
          .filter(this.mayBeWrittenAs(target))
          .flatMap((one) => this.table.byId.get(one) ?? []);
      }),
    );
  }

  /** The expressions `resolveWrittenValue` leaves out because a later write of the name builds the same thing. */
  builtEarlier(value: Node): Node[] {
    const target = factKeyOf(value);
    const key = nodeId(target);
    return this.remembered(`builtEarlier|${key}`, () =>
      this.askAbout(target, "wantedWritten", () => {
        this.derive();
        return earlierBuildsOf(this.db, key).flatMap(
          (one) => this.table.byId.get(one) ?? [],
        );
      }),
    );
  }

  /**
   * The class a name refers to, asked the same narrow way. A class is
   * not an expression, so `resolveWrittenValue` never gives one back.
   */
  resolveWrittenClass(value: Node): Node | null {
    return this.writtenAnswers([value], "writtenClass").get(value) ?? null;
  }

  /**
   * What a value reader evaluates for a value: the expression
   * `resolveWrittenStep` gives, so a call runs with its own arguments, or
   * the fallback that expression is a branch of when the other branch
   * came to nothing the rules could find, as `process.env.API_URL` does
   * in `process.env.API_URL || ""`. The reader's own `||` then takes the
   * default and marks it as taken over a value that did not read.
   */
  resolveEvaluatedValue(value: Node): Node | null {
    return this.writtenAnswers([value], "evaluated").get(value) ?? null;
  }

  /** Where a read may have got its value, for a local written more than once, as `Lowering.writesBehind` asks. */
  writesBehind(read: Node): WritesBehind<Node> | null {
    return Node.isIdentifier(read)
      ? writesBehind(this.db, this.table, read)
      : null;
  }

  /** Whether `resolveEvaluatedValue` gives what some call passes to a parameter. */
  isTakenFromCaller(value: Node): boolean {
    this.resolveEvaluatedValue(value);
    const key = nodeId(this.sharedAcrossReads(factKeyOf(value)));
    return this.writtenValues.get(key)?.fromCaller === true;
  }

  private writtenAnswers(
    values: readonly Node[],
    wanted: "written" | "step" | "evaluated" | "writtenClass",
  ): Map<Node, Node | null> {
    const found = new Map<Node, Node | null>();
    const asked = new Map<string, Node>();
    const keyOf = new Map<Node, string>();
    for (const value of values) {
      const target = factKeyOf(value);
      const key = nodeId(this.sharedAcrossReads(target));
      const cached = this.writtenValues.get(key);
      const known = cached?.[wanted];
      if (
        known !== undefined &&
        this.stillTrue(cached, (one) => one[wanted] !== null)
      ) {
        found.set(value, known);
        continue;
      }
      if (!asked.has(key)) {
        asked.set(key, target);
      }
      keyOf.set(value, key);
    }
    if (asked.size === 0) {
      return found;
    }

    const callerReads = this.callerReads;
    const answers = this.askAboutAll(
      [...asked.values()],
      "wantedWritten",
      () => {
        const read = new Map<string, Omit<WrittenAnswer, keyof KeptAnswer>>();
        if (wanted === "written") {
          this.followCalls([...asked.values()].filter(Node.isCallExpression));
        }
        for (const [key, target] of asked) {
          read.set(key, this.lookupWritten(target, wanted === "written"));
        }
        return read;
      },
    );
    const kept: KeptAnswer = {
      walked: this.lastQueryWalked,
      extractedAt: this.fullyExtracted.size,
      settled: this.settledSince(callerReads),
    };
    for (const [key, answer] of answers) {
      this.writtenValues.set(key, { ...answer, ...kept });
    }
    for (const [value, key] of keyOf) {
      found.set(value, this.writtenValues.get(key)?.[wanted] ?? null);
    }
    return found;
  }

  /**
   * `resolveEvaluatedValue` under one construction site: what the value
   * is when the receiver behind it is the instance that site made. A
   * field two constructions fill differently settles here and not
   * context free, where two answers are ambiguity.
   */
  resolveEvaluatedValueUnder(value: Node, site: string): Node | null {
    const target = factKeyOf(value);
    return askedOnce(this.evaluatedUnderSite, `${nodeId(target)}|${site}`, () =>
      this.evaluateUnder(target, site),
    );
  }

  private evaluateUnder(target: Node, site: string): Node | null {
    const key = nodeId(target);
    // The value's own file has to be read before the question, the way
    // `askAbout` reads it. A question under a site runs over everything
    // the store already has rather than following its own demand.
    this.askAbout(target, "wanted", () => undefined);
    const outcome = askResolutionUnder(
      this.db,
      [[key, site]],
      RESOLUTION_PROGRAM,
    );
    // A question nobody could finish is cached as no answer, so a second
    // caller asking about the same pair does not start the walk again.
    if (outcome === "abandoned") {
      return null;
    }

    const ask = (pairs: ReadonlyArray<readonly [string, string]>): void => {
      askResolutionUnder(this.db, pairs, RESOLUTION_PROGRAM);
    };
    const answer = writtenValueUnder(this.db, key, site, ask);
    const written = this.expressionAt(answer, target);
    return written === null
      ? null
      : (this.expressionAt(
          fallbackAroundOneUnder(this.db, key, site, ask),
          target,
        ) ?? written);
  }

  /** The expression at a fact key, unless it is the value asked about. */
  private expressionAt(key: string | null, asked: Node): Node | null {
    const node = key === null ? null : (this.table.byId.get(key) ?? null);
    return node === null || node === asked || !Node.isExpression(node)
      ? null
      : node;
  }

  /**
   * Every construction of this class the run can see, as fact keys, for
   * a caller about to ask a value question under each. A class nothing
   * constructs has none.
   */
  constructionSitesOf(cls: Node): string[] {
    const key = nodeId(cls);
    return askedOnce(this.constructionSites, key, () => {
      this.readPossibleCallersOf(cls.getSourceFile());
      return this.askAbout(cls, "wantedSites", () => {
        this.derive();
        return allocationSitesOf(this.db, key);
      });
    });
  }

  /** Whether a call that finds this method may run a subclass's own instead. */
  isOverridden({ fn, name }: NamedMember): boolean {
    const key = nodeId(fn);
    return askedOnce(this.overridden, key, () => {
      this.readFilesNaming(name, fn.getSourceFile());
      return this.askAbout(fn, OVERRIDDEN_QUESTION, () => {
        this.derive();
        return readOverridden(this.db, key);
      });
    });
  }

  /** Whether a call that finds this member may run something else that a write puts in its place, in any file that imports the member's. */
  isReplaced({ fn, name }: NamedMember, call: Node): boolean {
    this.readFilesNaming(name, fn.getSourceFile());
    const key = nodeId(call);
    return this.calleeChecksAt([key]).get(key)?.runsSeveral === true;
  }

  /**
   * States every loaded file that mentions a name and reaches `target`
   * through its imports. Unlike the search for callers, this reads the
   * files no pack walks too, since one of those may declare a class's
   * method again or write another function into a member.
   */
  private readFilesNaming(name: string, target: SourceFile): void {
    this.callerReads += 1;
    recordCallerSearch(target.getFilePath());
    const naming = target
      .getProject()
      .getSourceFiles()
      .filter((one) => !one.isInNodeModules() && fileMentions(one, name));
    const [reaching = []] = this.graph.filesReachingFile([
      { sourceFiles: new Set(naming), target },
    ]);
    for (const sourceFile of [target, ...reaching]) {
      this.stateCallsIn(sourceFile);
    }
  }

  /**
   * Every call of the function this parameter belongs to, with the
   * argument that call wrote at it, as the caller wrote it. The reading
   * is left to the asker, who knows what kind of value it is after.
   *
   * The callers are in files that import the parameter's own, so they
   * are read into the store first; no query starting at the parameter
   * arrives at them.
   */
  argumentsPassedTo(parameter: Node): PassedArgument[] {
    this.readPossibleCallersOf(parameter.getSourceFile());
    return this.askAbout(parameter, "wanted", () => {
      this.derive();
      const found: PassedArgument[] = [];
      for (const pair of this.answerPairsFor(
        "wantedPassesArgument",
        nodeId(parameter),
      )) {
        const [callId = "", argumentId = ""] = tupleKeyParts(pair);
        const call = this.table.byId.get(callId);
        const argument = this.table.byId.get(argumentId);
        if (call !== undefined && argument !== undefined) {
          found.push({ call, argument });
        }
      }
      return found;
    });
  }

  /**
   * What each call may run when it takes its function out of a table or
   * a map. The writes into each table are read before the answer is,
   * since a registry fills one from a body no question passes through.
   * A call that takes no function from a table is left out.
   */
  dispatchedFunctions(calls: readonly Node[]): Map<Node, DispatchedCall> {
    if (calls.length === 0) {
      return new Map();
    }
    const first = this.askDispatch(calls);
    const containers = [...first.values()].flatMap(
      (outcome) => outcome.containers,
    );
    if (!this.readContainerWrites(containers)) {
      return first;
    }
    return this.askDispatch(calls);
  }

  private askDispatch(
    calls: readonly Node[],
  ): Map<Node, DispatchedCall & { containers: readonly string[] }> {
    return this.askAboutAll(calls, DISPATCH_QUESTION, () => {
      this.derive();
      const outcomes = readDispatchOutcomes(
        this.db,
        calls.map((call) => nodeId(call)),
      );
      const found = new Map<
        Node,
        DispatchedCall & { containers: readonly string[] }
      >();
      for (const call of calls) {
        const outcome = outcomes.get(nodeId(call));
        if (outcome !== undefined) {
          found.set(call, {
            functions: this.nodesFor(outcome.functions),
            certain: outcome.certain,
            unresolved: outcome.unresolved,
            containers: outcome.containers,
          });
        }
      }
      return found;
    });
  }

  /**
   * The calls a function's body runs, inline functions included, in source
   * order. The facts behind it are all in its own file, so it is asked once.
   */
  callsRunBy(func: Node): Node[] {
    const key = nodeId(func);
    return askedOnce(this.callsRunByKey, key, () =>
      this.askAbout(func, CALLS_RUN_QUESTION, () => {
        this.derive();
        return this.nodesFor(readCallsRun(this.db, key));
      }),
    );
  }

  /**
   * The call and every call that runs it: the call of the function it is
   * written in, the call of that caller's function, and so on out. Two
   * registrations written in different functions run in the order of
   * the two calls of theirs written in one function.
   */
  callsLeadingTo(call: Node): Node[] {
    const key = nodeId(call);
    return [
      ...this.remembered(`leadingTo|${key}`, () =>
        this.askAbout(call, CALLS_LEADING_TO_QUESTION, () => {
          this.derive();
          return this.nodesFor(readCallsLeadingTo(this.db, key));
        }),
      ),
    ];
  }

  /** The calls a class's static blocks make, in source order, as `classBodyCall` lists them. */
  classBodyCallsOf(cls: Node): string[] {
    const key = nodeId(cls);
    return this.askAbout(cls, CLASS_BODY_QUESTION, () => {
      this.derive();
      return readClassBodyCalls(this.db, key);
    });
  }

  /**
   * The JSX elements a function renders, in source order: its own, and
   * those of a function written inside it that runs inline, as the
   * summary walk reads them. A nested declaration's are its own.
   */
  elementsRunBy(func: Node): Node[] {
    return this.askAbout(func, ELEMENTS_RUN_QUESTION, () => {
      this.derive();
      return this.nodesFor(readElementsRun(this.db, nodeId(func)));
    });
  }

  private nodesFor(keys: readonly string[]): Node[] {
    return keys.flatMap((key) => {
      const node = this.table.byId.get(key);
      return node === undefined ? [] : [node];
    });
  }

  /**
   * States the writes into each container not read before, and reads the
   * files that may write one or call a function that does. A container
   * with no entry yet gets the same search, so the cache knows which file
   * could give it one.
   */
  private readContainerWrites(containers: readonly string[]): boolean {
    let wrote = false;
    for (const key of containers) {
      const readBefore = this.containersRead.get(key);
      if (readBefore !== undefined) {
        recordReads(readBefore);
        continue;
      }
      const { value: found, reads } = withReadsNoted(() =>
        this.readWritesInto(key),
      );
      this.containersRead.set(key, reads);
      wrote ||= found;
    }
    return wrote;
  }

  private readWritesInto(container: string): boolean {
    const node = this.table.byId.get(container);
    if (node === undefined) {
      return false;
    }
    emitContainerWrites(this.db, this.table, node);
    const files = new Set(
      declarationsBehind(node).map((one) => one.getSourceFile()),
    );
    for (const file of files) {
      this.readPossibleCallersOf(file);
    }
    this.stale ||= files.size > 0;
    return files.size > 0;
  }

  /**
   * The other direction from `argumentsPassedTo`: every call in this
   * parameter's own function, or a closure nested inside it, that hands
   * the parameter to something else. `callArg` keeps the argument as a
   * bare reference, so the join is against `binds` rather than the
   * parameter's own key; a reference only binds to a parameter in scope
   * where it is written, which already keeps the answer inside the
   * parameter's own function with no join against `bodyCalls` needed.
   */
  callsPassing(parameter: Node): PassedArgument[] {
    this.extractFile(parameter.getSourceFile());
    const found: PassedArgument[] = [];
    for (const [referenceId] of this.db.lookup("binds", 1, nodeId(parameter))) {
      const reference = String(referenceId);
      for (const passed of this.db.lookup("callArg", 2, reference)) {
        const call = this.table.byId.get(String(passed[0]));
        const argument = this.table.byId.get(reference);
        if (call !== undefined && argument !== undefined) {
          found.push({ call, argument });
        }
      }
    }
    return found;
  }

  /**
   * Whether this expression's value is the environment object: the way
   * a pack spells it, a name declared as that, or a parameter some
   * caller hands one to, however many calls deep.
   *
   * A parameter's answer depends on its callers, so it comes from the
   * parameters the environment reaches, worked out once per run.
   */
  isEnvironmentValue(value: Node): boolean {
    const target = factKeyOf(value);
    const first = this.askAbout(target, "wanted", () => {
      this.derive();
      return {
        environment: this.hasAnswer("wantedEnvironmentValue", target),
        parameters: this.answersFor("wantedRefersToParam", nodeId(target)),
      };
    });
    if (first.environment || first.parameters.length === 0) {
      return first.environment;
    }
    const { receivers } = this.environmentAnswers(target.getProject());
    return first.parameters.some((parameter) => receivers.has(parameter));
  }

  /** The environment object an expression is spelled as, the way a pack declares it, or null. */
  spelledEnvironmentPath(value: Node): string | null {
    const path = dottedPathOf(value);
    return path !== null && this.table.environmentObjects.includes(path)
      ? path
      : null;
  }

  /** Whether a pack in this run declares an environment object at all. */
  get hasEnvironment(): boolean {
    return this.table.environmentObjects.length > 0;
  }

  /**
   * Whether a value is text read off the environment, or the environment
   * itself, by way of names, members, destructuring and imports, or may
   * be where a branch picks it. A parameter counts when a caller hands it
   * the environment. A variable read as a number is no longer text.
   */
  comesFromEnvironment(value: Node): boolean {
    const isSpelled = (node: Node): boolean =>
      this.spelledEnvironmentPath(node) !== null;
    const endsOf = (question: SourceQuestion): SourceFound[] =>
      this.sourcesOf([value], question, isSpelled).get(value) ?? [];

    // The first question stays in this file and stops at a call, which
    // settles all but the imported names. Those need the slower one.
    const here = endsOf("wantedInputRead");
    const isImported = here.some(({ leaf }) => leaf.end.is === "import");
    return (isImported ? endsOf("wantedSource") : here).some(
      ({ node, leaf }) =>
        node !== null &&
        !leaf.conversions.some((name) => NUMBER_GLOBALS.has(name)) &&
        (isSpelled(node) ||
          (leaf.end.is === "parameter" && this.isEnvironmentValue(node))),
    );
  }

  /**
   * The environment object a read off `object` reads: the one it is
   * spelled as, or for an object the rules followed an environment into,
   * the first one the packs declare. Node declares `process.env` first.
   */
  environmentReadOff(object: Node | null): string {
    const spelled =
      object === null ? null : this.spelledEnvironmentPath(object);
    return spelled ?? this.table.environmentObjects[0] ?? "";
  }

  private hasAnswer(relation: string, target: Node): boolean {
    return this.answersFor(relation, nodeId(target)).length > 0;
  }

  /**
   * The environment reads down the callee whose variable's name this call
   * decides. They're worked out once for the whole project, since a
   * project has a handful of environment reads and thousands of calls.
   * The facts README says which files that reads.
   */
  environmentReadsFilledIn(call: Node): readonly ReadFilledIn[] {
    const { filledAt } = this.environmentAnswers(call.getProject());
    return filledAt.get(nodeId(call)) ?? [];
  }

  /** Why the environment read may have callers that weren't found, or null when nothing says that it has. */
  unreadCallersOf(read: Node): UnreadReason | null {
    const { unreadCallers } = this.environmentAnswers(read.getProject());
    return unreadCallers.get(nodeId(read)) ?? null;
  }

  private environmentAnswers(project: Project): EnvironmentAnswers {
    if (this.envAnswers !== null) {
      return this.envAnswers;
    }
    const siteFiles = this.environmentSiteFiles(project);
    if (siteFiles.length === 0) {
      this.envAnswers = {
        ...NOTHING_FILLED_IN,
        receivers: new Set(),
        reached: new Map(),
      };
      return this.envAnswers;
    }

    // No file's walk is under way, so the caller searches aren't recorded.
    // The next run compares `reachedByFile` instead. Evaluating a name can
    // ask where the environment goes, which the first round already says.
    const first = this.followEnvironment(siteFiles);
    this.envAnswers = { ...first, ...NOTHING_FILLED_IN };
    const filledFirst = this.environmentFilledIn(first.keys);

    // The callers' files may hand the environment to a helper as well.
    const { keys, receivers, reached } = this.followEnvironment(siteFiles);
    const { byCall, unreadCallers } =
      keys.length === first.keys.length
        ? filledFirst
        : this.environmentFilledIn(keys);
    this.envAnswers = { filledAt: byCall, unreadCallers, receivers, reached };
    return this.envAnswers;
  }

  private environmentFilledIn(
    keys: readonly Blank<Node>[],
  ): FoundByCallers<ReadFilledIn> {
    const functions = new Map<string, Node>();
    return readsFilledIn(keys, {
      evaluatorFor: (node) => evaluatorFor(node, this),
      nodeOf: (key) => this.table.byId.get(key) ?? null,
      keyOf: (fn) => {
        const key = nodeId(fn);
        functions.set(key, fn);
        return key;
      },
      callersOf: (asked) =>
        this.callersOf(asked.flatMap((key) => functions.get(key) ?? [])),
      mayHaveUnreadCallers: (key) => {
        const fn = functions.get(key);
        return fn !== undefined && this.mayHaveUnreadCallers(fn);
      },
      calleeChecksAt: (calls) => this.calleeChecksAt(calls),
      calleesPassedAt: (questions) => this.calleesPassedAt(questions),
    });
  }

  /**
   * The environment objects the rules followed into a name, for a reader
   * at `env.PORT`: each as the path a pack declared, such as
   * `process.env`. The name is looked up as written, and as the
   * declaration it refers to, which is where a parameter the environment
   * is handed or defaults to is keyed. Only a bare name is looked up.
   */
  environmentsReaching(value: Node): ReadonlySet<string> {
    const name = factKeyOf(value);
    if (!Node.isIdentifier(name)) {
      return NO_ENVIRONMENTS;
    }
    const { reached } = this.environmentAnswers(value.getProject());
    const declared = symbolOf(name)?.getValueDeclaration();
    return (
      reached.get(nodeId(name)) ??
      (declared === undefined ? undefined : reached.get(nodeId(declared))) ??
      NO_ENVIRONMENTS
    );
  }

  private followEnvironment(seeds: readonly SourceFile[]): EnvironmentAsked {
    const stated = new Set<SourceFile>();
    const stateReadsIn = (files: Iterable<SourceFile>): boolean => {
      let hasRewritten = false;
      for (const file of files) {
        if (stated.has(file)) {
          continue;
        }
        stated.add(file);
        hasRewritten =
          stateRewrittenReadsIn(this.db, this.table, file) || hasRewritten;
      }
      return hasRewritten;
    };
    stateReadsIn(seeds);
    return this.followPassingCalls(() => {
      const asked = this.askEnvironment(seeds);
      // A parameter is given the environment in a file that may not spell it.
      return stateReadsIn(this.filesOf(asked.receivers))
        ? this.askEnvironment(seeds)
        : asked;
    });
  }

  /**
   * Ask until every call handing a runtime object on has had its callee
   * read, one hop a round, so the answer covers each parameter it lands
   * in. The environment, the streams and a handed-in parameter are each
   * followed this way.
   */
  private followPassingCalls<T extends { passingCalls: readonly string[] }>(
    ask: () => T,
  ): T {
    const followed = new Set<string>();
    for (;;) {
      const asked = ask();
      const next = asked.passingCalls.filter((call) => !followed.has(call));
      if (next.length === 0) {
        return asked;
      }
      for (const callId of next) {
        followed.add(callId);
        this.readCalleeOf(callId);
      }
    }
  }

  private readCalleeOf(callId: string): void {
    const call = this.table.byId.get(callId);
    if (
      call !== undefined &&
      (Node.isCallExpression(call) || Node.isNewExpression(call))
    ) {
      this.resolveCallableSources(call.getExpression());
    }
  }

  /** The files the parameters an answer is keyed by are declared in. */
  private filesOf(parameters: Iterable<string>): Set<SourceFile> {
    const files = new Set<SourceFile>();
    for (const parameterId of parameters) {
      const parameter = this.table.byId.get(parameterId);
      if (parameter !== undefined) {
        files.add(parameter.getSourceFile());
      }
    }
    return files;
  }

  /**
   * Seed every expression that spells the environment, derive, and take
   * back the reads whose key is worked out and the parameters the object
   * is handed to. The question is dropped afterwards, so a later ask over
   * a larger fact set derives it again.
   *
   * The reads themselves cannot be the seed: one written through a
   * parameter is off an object a scan of the source has no way to pick
   * out, and the whole point of asking is to find those.
   */
  private askEnvironment(seeds: readonly SourceFile[]): EnvironmentAsked {
    const keys: Blank<Node>[] = [];
    const receivers = new Set<string>();
    const passingCalls: string[] = [];
    const reached = new Map<string, Set<string>>();
    try {
      for (const [object] of this.db.facts("environmentObject")) {
        this.wantKey("wantedEnvObject", String(object));
      }
      this.extractDemanded(seeds);
      this.derive();
      for (const [site] of this.db.facts("wantedEnvKey")) {
        const node = this.table.byId.get(String(site));
        const expression = node === undefined ? null : keyExpressionAt(node);
        if (expression !== null) {
          keys.push({ site: String(site), expression });
        }
      }
      for (const [parameter] of this.db.facts("wantedEnvParameter")) {
        receivers.add(String(parameter));
      }
      for (const [call] of this.db.facts("wantedEnvPassingCall")) {
        passingCalls.push(String(call));
      }
      for (const [value, object] of this.db.facts("wantedEnvValue")) {
        addReached(reached, String(value), this.environmentPathOf(object));
      }
    } finally {
      this.forgetQuery();
    }
    return { keys, receivers, passingCalls, reached };
  }

  /** The path a pack declares the environment object at this key as, or null. */
  private environmentPathOf(object: unknown): string | null {
    const spelling = this.table.byId.get(String(object));
    return spelling === undefined
      ? null
      : this.spelledEnvironmentPath(spelling);
  }

  /**
   * The project's files that hand the environment object somewhere,
   * read into the store. Which files those are cannot depend on what a
   * reader happened to ask about first, so the scan is over the
   * project's own sources and it happens once.
   */
  private environmentSiteFiles(project: Project): readonly SourceFile[] {
    if (this.envSiteFiles !== null) {
      return this.envSiteFiles;
    }
    const found = project
      .getSourceFiles()
      .filter(
        (one) =>
          !one.isInNodeModules() &&
          environmentObjectsIn(this.table, one).length > 0,
      );
    this.envSiteFiles = found;
    // A helper that its file doesn't export is only stated with the calls.
    for (const file of found) {
      this.stateCallsIn(file);
    }
    return found;
  }

  /**
   * The output streams the rules followed into a value, for a writer
   * standing at `out.write(...)`: each one as the path a pack declared,
   * such as `process.stdout`. Empty when no stream reaches it.
   *
   * The value is looked up in one answer worked out for the whole run,
   * so a question is never asked per call.
   */
  streamsReaching(value: Node): ReadonlySet<string> {
    return (
      this.streamAnswers(value.getProject()).get(nodeId(factKeyOf(value))) ??
      NO_STREAMS
    );
  }

  /** Whether the program still works when this read gives nothing. */
  copesWithout(read: Node): boolean {
    return copesWithMissing(read, this.table.exitCalls);
  }

  /**
   * What the environment and the output streams reach in each file, as
   * text to compare with an earlier run's. Both are followed once for the
   * whole run, so a new caller elsewhere can change what a file's
   * parameters are given with nothing in the file or its imports changed.
   * A file neither reaches isn't listed.
   */
  reachedByFile(project: Project): Map<string, string> {
    const { filledAt, unreadCallers, receivers, reached } =
      this.environmentAnswers(project);
    const lines = new Map<string, string[]>();
    const add = (key: string, what: Iterable<string>) => {
      const node = this.table.byId.get(key);
      if (node === undefined) {
        return;
      }
      const filePath = node.getSourceFile().getFilePath();
      const found = lines.get(filePath) ?? [];
      found.push(
        `${node.getStart()}-${node.getEnd()} ${[...what].sort().join(",")}`,
      );
      lines.set(filePath, found);
    };
    for (const parameter of receivers) {
      add(parameter, ["environment"]);
    }
    for (const [call, reads] of filledAt) {
      add(
        call,
        reads.map(({ site, entries, unread }) => {
          const read = this.table.byId.get(site);
          const copes = read !== undefined && this.copesWithout(read);
          return `fills in ${entries?.join("|") ?? `? ${unread}`} ${read?.getText()}${copes ? "!" : ""}`;
        }),
      );
    }
    for (const [read, reason] of unreadCallers) {
      add(read, [`unread callers ${reason}`]);
    }
    for (const answers of [reached, this.streamAnswers(project)]) {
      for (const [key, paths] of answers) {
        add(key, paths);
      }
    }
    return new Map(
      [...lines].map(([filePath, found]) => [
        filePath,
        createHash("sha256")
          .update(found.sort().join("\n"))
          .digest("hex")
          .slice(0, 16),
      ]),
    );
  }

  private streamAnswers(
    project: Project,
  ): ReadonlyMap<string, ReadonlySet<string>> {
    if (this.streamsReached !== null) {
      return this.streamsReached;
    }
    const siteFiles = project
      .getSourceFiles()
      .filter(
        (one) =>
          !one.isInNodeModules() && streamObjectsIn(this.table, one).length > 0,
      );
    this.extractFiles(siteFiles);
    this.streamsReached =
      siteFiles.length === 0 ? new Map() : this.followStreams(siteFiles);
    return this.streamsReached;
  }

  private followStreams(
    seeds: readonly SourceFile[],
  ): Map<string, Set<string>> {
    return this.followPassingCalls(() => this.askStreams(seeds)).reached;
  }

  private askStreams(seeds: readonly SourceFile[]): {
    reached: Map<string, Set<string>>;
    passingCalls: string[];
  } {
    const reached = new Map<string, Set<string>>();
    const passingCalls: string[] = [];
    try {
      for (const [object] of this.db.facts("streamObject")) {
        this.wantKey("wantedStreamObject", String(object));
      }
      this.extractDemanded(seeds);
      this.derive();
      for (const [value, object] of this.db.facts("wantedStreamValue")) {
        const spelling = this.table.byId.get(String(object));
        const path =
          spelling === undefined
            ? null
            : spelledStreamPath(this.table, spelling);
        if (path === null) {
          continue;
        }
        const paths = reached.get(String(value)) ?? new Set<string>();
        paths.add(path);
        reached.set(String(value), paths);
      }
      for (const [call] of this.db.facts("wantedStreamPassingCall")) {
        passingCalls.push(String(call));
      }
    } finally {
      this.forgetQuery();
    }
    return { reached, passingCalls };
  }

  /**
   * The functions whose return becomes the process's exit code, asked
   * once from the files that end the process or set its exit code. Each
   * value that ends up as the code seeds the walk; DESIGN.md in the
   * resolution package says how it gets from there to a function.
   */
  exitCodeFunctions(project: Project): readonly Node[] {
    const spellings = [...this.table.exitCalls, ...this.table.exitCodeWrites];
    if (spellings.length === 0) {
      return [];
    }
    const siteFiles = project.getSourceFiles().filter((one) => {
      if (one.isInNodeModules()) {
        return false;
      }
      const text = one.getFullText();
      return spellings.some((spelling) => text.includes(spelling));
    });
    if (siteFiles.length === 0) {
      return [];
    }
    this.extractFiles(siteFiles);
    const found = new Map<string, Node>();
    try {
      for (const sink of this.exitSinks()) {
        this.wantKey("wantedExitSink", sink);
      }
      this.extractDemanded(siteFiles);
      this.derive();
      for (const [, fn] of this.db.facts("wantedExitCodeFrom")) {
        const node = this.table.byId.get(String(fn));
        if (node !== undefined) {
          found.set(String(fn), node);
        }
      }
    } finally {
      this.forgetQuery();
    }
    return [...found.values()];
  }

  /**
   * Find every write to a path the packs watch, once per run and before
   * the walk asks about one. Only a file whose text spells one of the
   * paths is read, and every call in it is stated, so a write inside a
   * function or a callback is found as well as one at the top level. A
   * test's setup writes for the test alone, so test files are left out.
   */
  readWatchedWrites(sourceFiles: readonly SourceFile[]): void {
    if (this.watched !== null) {
      return;
    }
    const found = new Map<string, WatchedWrite[]>();
    this.watched = found;
    const spellings = this.table.watchedWrites.map((path) => path.join("."));
    if (spellings.length === 0) {
      return;
    }
    const siteFiles = new Set(
      sourceFiles.filter((one) => {
        const production = !one.isInNodeModules() && !inTestFile(one);
        const text = production ? one.getFullText() : "";
        return spellings.some((spelling) => text.includes(spelling));
      }),
    );
    for (const sourceFile of siteFiles) {
      this.stateCallsIn(sourceFile);
    }
    for (const [read, path] of this.db.facts("writesThrough")) {
      const sourceFile = this.table.byId.get(String(read))?.getSourceFile();
      if (sourceFile === undefined || !siteFiles.has(sourceFile)) {
        continue;
      }
      const writes = found.get(String(path)) ?? [];
      writes.push({ read: String(read), file: sourceFile.getFilePath() });
      found.set(String(path), writes);
    }
  }

  /**
   * The keys of the member reads the program writes `path` through. A
   * walk that asks depends on each file that writes it, so a change to
   * one reads the walk again.
   */
  watchedWritesThrough(path: readonly string[]): readonly string[] {
    const writes = this.watched?.get(path.join(".")) ?? [];
    for (const write of writes) {
      recordFileDependency(write.file);
    }
    return writes.map((write) => write.read);
  }

  /** The files that write a path the packs watch. */
  filesWritingWatched(): ReadonlySet<string> {
    return new Set(
      [...(this.watched?.values() ?? [])].flatMap((writes) =>
        writes.map((write) => write.file),
      ),
    );
  }

  /** The values that end up as the exit code: an exit call's first argument, or what is assigned to the code. */
  private exitSinks(): string[] {
    const sinks = this.db
      .facts("exitCodeWrite")
      .map(([value]) => String(value));
    for (const [call] of this.db.facts("exitCall")) {
      for (const row of this.db.lookup("callArg", 0, String(call))) {
        if (String(row[1]) === "0") {
          sinks.push(String(row[2]));
        }
      }
    }
    return sinks;
  }

  /**
   * Whether the parameter a name refers to is annotated as one of these
   * types, written as the source writes them, such as `NodeJS.WriteStream`.
   */
  parameterAnnotatedAs(reference: Node, typeNames: readonly string[]): boolean {
    if (typeNames.length === 0 || !Node.isIdentifier(reference)) {
      return false;
    }
    // A name's binds are stated with its own facts, which nothing may
    // have asked for yet.
    this.factAccess().state(reference);
    return this.db.lookup("binds", 0, nodeId(reference)).some((row) => {
      const declared = this.table.byId.get(String(row[1]));
      if (declared === undefined || !Node.isParameterDeclaration(declared)) {
        return false;
      }
      const written = declared.getTypeNode()?.getText();
      return written !== undefined && typeNames.includes(written);
    });
  }

  /**
   * Records which of a unit's parameters the platform fills, as
   * `handedIn(p, name)` on the parameter at each position. A unit is
   * claimed before its body is read, so a read chain off the parameter
   * finds the fact at every read in the body.
   */
  stateHandedIn(func: Node, handedIn: readonly HandedInAt[]): void {
    this.factAccess().state(func);
    // The runtimeObject rule reads the fact, so a new row is new work.
    if (stateHandedIn(this.db, nodeId(func), handedIn)) {
      this.stale = true;
    }
  }

  /** Whether a unit stated so far has a parameter the platform fills. */
  anythingHandedIn(): boolean {
    return this.db.facts("handedIn").length > 0;
  }

  /**
   * The names of the handed-in parameters the rules followed into a
   * value: a local set to one, or a helper's parameter a unit passes its
   * bindings to. The value is asked about on its own, with its facts
   * stated first, the way `isEnvironmentValue` asks. A parameter's
   * answer depends on its callers, so it comes from what the handed-in
   * parameters reach, worked out once for each set of claimed units.
   */
  handedReaching(value: Node): ReadonlySet<string> {
    if (!this.anythingHandedIn()) {
      recordNothingHandedIn();
      return new Set();
    }

    const target = factKeyOf(value);
    const asked = this.askAbout(target, "wanted", () => {
      this.derive();
      return {
        names: this.answersFor("wantedHandedName", nodeId(target)),
        parameters: this.answersFor("wantedRefersToParam", nodeId(target)),
      };
    });
    const names = new Set(asked.names);
    if (asked.parameters.length > 0) {
      // `handedAnswers` never looks for callers, so nothing else records
      // them. A unit in a new file can be the first to pass one here.
      recordCallerSearch(target.getSourceFile().getFilePath());
      const reached = this.handedAnswers();
      for (const parameter of asked.parameters) {
        for (const name of reached.get(parameter) ?? []) {
          names.add(name);
        }
      }
    }
    return names;
  }

  /**
   * Worked out again whenever a claim has stated another parameter,
   * since each claimed unit is one more place the walk starts from.
   */
  private handedAnswers(): ReadonlyMap<string, ReadonlySet<string>> {
    const seeds = this.db.facts("handedIn");
    if (this.handedReached?.seeds === seeds.length) {
      return this.handedReached.reached;
    }
    const files = new Set<SourceFile>();
    for (const [parameter] of seeds) {
      const node = this.table.byId.get(String(parameter));
      if (node !== undefined) {
        files.add(node.getSourceFile());
      }
    }
    const { reached } = this.followPassingCalls(() =>
      this.askHanded([...files]),
    );
    this.handedReached = { seeds: seeds.length, reached };
    return reached;
  }

  private askHanded(seeds: readonly SourceFile[]): {
    reached: Map<string, Set<string>>;
    passingCalls: string[];
  } {
    const reached = new Map<string, Set<string>>();
    const passingCalls: string[] = [];
    try {
      for (const [parameter] of this.db.facts("handedIn")) {
        this.wantKey("wantedHandedObject", String(parameter));
      }
      this.extractDemanded(seeds);
      this.derive();
      for (const [value, parameter] of this.db.facts("wantedHandedValue")) {
        for (const [, name] of this.db.lookup(
          "handedIn",
          0,
          String(parameter),
        )) {
          addReached(reached, String(value), String(name));
        }
      }
      for (const [call] of this.db.facts("wantedHandedPassingCall")) {
        passingCalls.push(String(call));
      }
    } finally {
      this.forgetQuery();
    }
    return { reached, passingCalls };
  }

  /** Whether a name refers to a parameter the platform fills under `name`. */
  refersToHandedIn(reference: Node, name: string): boolean {
    if (this.db.lookup("handedIn", 1, name).length === 0) {
      return false;
    }
    // A name's binds are stated with its own facts.
    this.factAccess().state(reference);
    return this.db
      .lookup("binds", 0, nodeId(reference))
      .some((row) => this.db.has("handedIn", [String(row[1]), name]));
  }

  /**
   * Whether running this function hands back that call: returned
   * outright, written into a name and returned, or a shorthand body.
   * A call whose own callee the rules cannot follow is not, which is
   * what keeps a wrapper's own result apart from the library's.
   */
  returnsCall(func: Node, call: Node): boolean {
    const target = factKeyOf(func);
    const handedBack = nodeId(factKeyOf(call));
    return this.askAbout(target, "wanted", () => {
      this.derive();
      return this.answersFor("wantedReturnsCall", nodeId(target)).includes(
        handedBack,
      );
    });
  }

  /**
   * For each copy of that call's result the function hands back, an
   * object written with a spread of the result, the properties it writes
   * in place: `{ ...result, data }` gives `["data"]`. A property whose
   * name the program computes comes back as null.
   */
  copiesReturned(func: Node, call: Node): (string | null)[][] {
    const target = factKeyOf(func);
    const handedBack = nodeId(factKeyOf(call));
    return this.askAbout(target, "wanted", () => {
      this.derive();
      this.stateSpreadsOf(this.answersFor("wantedReturnsCall", nodeId(target)));
      this.derive();
      return this.db
        .lookup("wantedReturnsCopy", 0, nodeId(target))
        .filter((row) => String(row[1]) === handedBack)
        .map((row) => this.namesWrittenIn(String(row[2])));
    });
  }

  /** A spread's key comes with no facts, so the spreads of these objects get theirs here, where a question reached them. */
  private stateSpreadsOf(objects: readonly string[]): void {
    for (const object of objects) {
      for (const row of this.db.lookup("writtenEntryAt", 0, object)) {
        const spread =
          String(row[3]) === SPREAD_ENTRY
            ? this.table.byId.get(String(row[2]))
            : undefined;
        if (spread !== undefined) {
          this.seedValue(spread);
        }
      }
    }
  }

  /** The names an object is written with in place, a computed one as null. */
  private namesWrittenIn(object: string): (string | null)[] {
    return [
      ...this.db
        .lookup("holdsProperty", 0, object)
        .map((row) => String(row[1])),
      ...this.db.lookup("holdsUnderKey", 0, object).map(() => null),
    ];
  }

  /**
   * The JSX elements a function or a file writes, in source order, with
   * the rows for each one stated. No rule reads them, so nothing derives.
   */
  elementsWrittenIn(root: Node): string[] {
    return stateElementsWritten(this.db, this.table, root);
  }

  /**
   * Each expression a function's returns hand back, as written. Unlike
   * `returnsCall`, a call into a library comes back too, since a caller
   * asking this wants to see where the project's own code stops.
   */
  returnedValuesOf(func: Node): Node[] {
    this.extractFile(func.getSourceFile());
    const found = new Set<Node>();
    for (const [, valueId] of this.db.lookup("returnsValue", 0, nodeId(func))) {
      const value = this.table.byId.get(String(valueId));
      if (value !== undefined) {
        found.add(value);
      }
    }
    return [...found];
  }

  /**
   * Every call made through this parameter, in its own function or in
   * a closure written inside it, which is how a wrapper runs the
   * handler it was given.
   */
  callsThrough(parameter: Node): Node[] {
    const found: Node[] = [];
    for (const reference of this.referencesTo(parameter)) {
      for (const [callId] of this.db.lookup("call", 1, nodeId(reference))) {
        const call = this.table.byId.get(String(callId));
        if (call !== undefined) {
          found.push(call);
        }
      }
    }
    return found;
  }

  /** Every name the facts record as referring to this declaration. */
  referencesTo(declaration: Node): Node[] {
    this.extractFile(declaration.getSourceFile());
    return this.db
      .lookup("binds", 1, nodeId(declaration))
      .flatMap(([referenceId]) => {
        const reference = this.table.byId.get(String(referenceId));
        return reference === undefined ? [] : [reference];
      });
  }

  /**
   * What the reads of a local do with it, when `receiver` is a local a
   * function declares once as `construction`. Null for anything else,
   * such as a module-level value, which some other file may serve.
   */
  usesOfLocal(receiver: Node, construction: Node): ValueUses | null {
    const declaration = localBuiltOnce(receiver, construction);
    if (declaration === null) {
      return null;
    }
    const id = nodeId(declaration);
    const known = this.localUses.get(id);
    if (known !== undefined) {
      return known;
    }
    const uses = this.askLocalUses(declaration);
    this.localUses.set(id, uses);
    return uses;
  }

  /**
   * Where the value built at each key goes, through the project code it is
   * passed to. This reads every file that can reach the value itself, since
   * a run that serves most files from the cache has read few of them.
   */
  heldUsesOf(keys: readonly string[]): Map<string, HeldUses> {
    const files = new Set(keys.flatMap((key) => this.fileBehind(key) ?? []));
    try {
      for (const key of keys) {
        this.wantKey(HOLDERS_QUESTION, key);
      }
      this.extractDemanded(
        [...files].flatMap((file) => this.readPossibleCallersOf(file)),
      );
      return new Map(keys.map((key) => [key, readHeldUses(this.db, key)]));
    } finally {
      this.forgetQuery();
    }
  }

  /** No fact may mention a node yet, as with an app whose only use is a call inside a loop, so a file already read counts too. */
  private fileBehind(key: string): SourceFile | undefined {
    return (
      this.table.byId.get(key)?.getSourceFile() ??
      this.fullyExtracted.get(fileOfKey(key))
    );
  }

  /**
   * The calls outside test code that run each of these functions, by the
   * function's fact key. Every file that may call one is read first, and
   * so is every file the rules need to follow a callee.
   */
  callersOf(functions: readonly Node[]): ReadonlyMap<string, Caller[]> {
    const files = new Set(functions.map((fn) => fn.getSourceFile()));
    try {
      for (const fn of functions) {
        this.wantKey(CALLERS_QUESTION, calledKeyOf(fn));
      }
      this.extractDemanded(
        [...files].flatMap((file) => this.readPossibleCallersOf(file)),
        (sourceFile) => this.stateCallsIn(sourceFile),
      );
      return new Map(
        functions.map((fn) => [
          nodeId(fn),
          readCallersOf(this.db, calledKeyOf(fn)),
        ]),
      );
    } finally {
      this.forgetQuery();
    }
  }

  /** Whether a function that `callersOf` was asked about may have callers beside the ones it gave. */
  mayHaveUnreadCallers(fn: Node): boolean {
    let read: ReadonlySet<string> | null = null;
    return mayHaveUnreadCallers(this.db, calledKeyOf(fn), (file) => {
      read ??= new Set(
        this.readPossibleCallersOf(fn.getSourceFile()).map((one) =>
          one.getFilePath(),
        ),
      );
      return read.has(file);
    });
  }

  /** What each of these calls runs, and what it passes there. */
  arrivalsAt(calls: readonly string[]): Map<string, CallArrivals> {
    return this.askAboutCalls(ARRIVALS_QUESTION, calls, readArrivals);
  }

  /** How sure it is what each of these calls runs. */
  calleeChecksAt(calls: readonly string[]): Map<string, CalleeCheck> {
    return this.askAboutCalls(CALLEE_CHECK_QUESTION, calls, readCalleeCheck);
  }

  /** Which function each of these calls passes, in the order of the questions. */
  calleesPassedAt(questions: readonly PassedQuestion[]): PassedCallee[] {
    return this.askWithCalls(
      PASSED_CALLEE_QUESTION,
      questions.map(passedQuestionRow),
      () => questions.map((one) => readPassedCallee(this.db, one)),
    );
  }

  private askAboutCalls<Answer>(
    question: Question,
    calls: readonly string[],
    read: (db: Database, call: string) => Answer,
  ): Map<string, Answer> {
    return this.askWithCalls(
      question,
      calls.map((call) => [call]),
      () => new Map(calls.map((call) => [call, read(this.db, call)])),
    );
  }

  /** Asks with rows that have a call in their first column. */
  private askWithCalls<Answers>(
    question: Question,
    rows: readonly (readonly [string, ...string[]])[],
    read: () => Answers,
  ): Answers {
    try {
      for (const row of rows) {
        this.wantRow(question, row);
      }
      const files = rows.flatMap(([call]) => this.fileBehind(call) ?? []);
      this.extractDemanded([...new Set(files)]);
      return read();
    } finally {
      this.forgetQuery();
    }
  }

  private askLocalUses(declaration: VariableDeclaration): ValueUses {
    const keys = emitLocalUses(this.db, this.table, declaration);
    this.stale = true;
    try {
      for (const key of keys) {
        this.wantKey("wantedUses", key);
      }
      this.derive();
      const uses = keys.map((key) => readUses(this.db, key));
      return {
        passedOn: uses.some((one) => one.passedOn),
        methodsCalled: [...new Set(uses.flatMap((one) => one.methodsCalled))],
      };
    } finally {
      this.forgetQuery();
    }
  }

  /**
   * Files a later question about a parameter may find a caller in.
   * Without this the search falls back to every file the project has
   * loaded, which reads more of the import graph than a run needs.
   */
  notePossibleCallers(sourceFiles: Iterable<SourceFile>): void {
    for (const sourceFile of sourceFiles) {
      this.possibleCallers.add(sourceFile);
    }
  }

  /** Record that a file registers on an app or router made in another file. */
  noteGivenRoutable(sourceFile: SourceFile): void {
    this.givenRoutables.add(sourceFile);
  }

  isGivenRoutable(sourceFile: SourceFile): boolean {
    return this.givenRoutables.has(sourceFile);
  }

  /** Record that a call in a plugin is made on `app`, or that a plugin's parameter is it. */
  noteGivenApp(at: Node, app: GivenApp): void {
    const id = nodeId(at);
    const file = at.getSourceFile().getFilePath();
    const known = this.givenApps.get(id) ?? [];
    if (!known.some((one) => one.node === app.node)) {
      this.givenApps.set(id, [...known, app]);
    }

    const here = this.givenAppsByFile.get(file) ?? new Set<string>();
    here.add(id);
    this.givenAppsByFile.set(file, here);
  }

  /** The apps a call in a plugin may be on, for its receiver, or those a plugin's parameter may be. */
  givenAppsAt(value: Node): readonly GivenApp[] {
    if (this.givenApps.size === 0) {
      return [];
    }

    const call = value.getParent()?.getParent();
    const called =
      Node.isCallExpression(call) && call.getExpression() === value.getParent()
        ? this.givenApps.get(nodeId(call))
        : undefined;
    return (
      called ??
      (Node.isIdentifier(value)
        ? this.givenApps.get(nodeId(this.declarationFor(value)))
        : undefined) ??
      []
    );
  }

  givenAppsIn(file: string): { at: string; apps: readonly GivenApp[] }[] {
    return [...(this.givenAppsByFile.get(file) ?? [])].map((at) => ({
      at,
      apps: this.givenApps.get(at) ?? [],
    }));
  }

  /**
   * The files that may call a function written in `target`, with every
   * call each of them makes stated: the file itself, and every file that
   * reaches it through its imports. A question about a parameter reads
   * the calls of its function, and a caller's call is stated by nothing
   * else unless some other question happened to reach it, so reading
   * them all is what keeps the answer the same whatever was asked first.
   * Every search for callers comes through here, and this records it.
   */
  readPossibleCallersOf(target: SourceFile): readonly SourceFile[] {
    this.callerReads += 1;
    const targetPath = target.getFilePath();
    recordCallerSearch(targetPath);
    const known = this.callerFiles.get(targetPath);
    if (known !== undefined) {
      return known;
    }
    const files = this.callerFilesOf(target);
    this.callerFiles.set(targetPath, files);
    for (const sourceFile of files) {
      this.stateCallsIn(sourceFile);
    }
    return files;
  }

  /** A library's declarations have no callers the run states, and every file of a project can reach them. */
  private callerFilesOf(target: SourceFile): SourceFile[] {
    if (target.isInNodeModules() || target.isDeclarationFile()) {
      return [];
    }
    const [reaching = []] = this.graph.filesReachingFile([
      { sourceFiles: this.callerCandidates(target), target },
    ]);
    return [target, ...reaching.filter((one) => one !== target)];
  }

  private stateCallsIn(sourceFile: SourceFile): void {
    const filePath = sourceFile.getFilePath();
    if (this.callsStated.has(filePath)) {
      return;
    }
    this.callsStated.add(filePath);
    this.extractFile(sourceFile);
    if (!checkerReads(sourceFile.getProject(), filePath)) {
      return;
    }
    // A file whose calls earlier questions already stated adds nothing,
    // and deriving again over nothing new costs a whole evaluation.
    const before = this.sourceFactCount();
    extractCallFacts(this.db, this.table, sourceFile);
    if (this.sourceFactCount() !== before) {
      this.stale = true;
    }
  }

  private callerCandidates(target: SourceFile): ReadonlySet<SourceFile> {
    if (this.possibleCallers.size > 0) {
      return this.possibleCallers;
    }
    return new Set(
      target
        .getProject()
        .getSourceFiles()
        .filter((one) => !one.isInNodeModules()),
    );
  }

  /**
   * The construction behind a registration subject: the call or `new`
   * this value is written as, kept only when its callee comes from
   * `importModule` under `importName`. A value written as two
   * different things comes back null, since keying a route on the
   * wrong app is worse than not keying it.
   */
  subjectConstructionOf(
    value: Node,
    importModule: string,
    importName: string,
  ): Node | null {
    const target = factKeyOf(value);
    const shared = nodeId(this.sharedAcrossReads(target));
    const key = `subject|${shared}|${importModule}|${importName}`;
    const cached = this.subjectConstructions.get(key);
    if (this.stillTrue(cached, (one) => one.construction !== null)) {
      return cached.construction;
    }

    const callerReads = this.callerReads;
    const { value: resolved, reads: walked } = withReadsNoted(() =>
      this.askSubjectConstruction(target, importModule, importName),
    );
    this.subjectConstructions.set(key, {
      construction: resolved.construction,
      candidates: resolved.candidates,
      walked,
      extractedAt: this.fullyExtracted.size,
      settled: this.settledSince(callerReads),
    });
    return resolved.construction;
  }

  private askSubjectConstruction(
    target: Node,
    importModule: string,
    importName: string,
  ): ReturnType<ResolutionStore["constructionFrom"]> {
    const written = this.constructionsBehind(target, "asWritten");
    const first = this.constructionFrom(written, importModule, importName);
    if (first.construction !== null) {
      return first;
    }

    // Most subjects are the library's own call, so what a project
    // function's call returns is a question of its own.
    const runsProjectCode = (candidate: Node): boolean =>
      Node.isCallExpression(candidate) &&
      this.resolveCallable(candidate.getExpression()) !== null;
    return [...written.candidates].some(runsProjectCode)
      ? this.constructionFrom(
          this.constructionsBehind(target, "callsFollowed"),
          importModule,
          importName,
        )
      : first;
  }

  /**
   * How many constructions this value was written as, which is what
   * `subjectConstructionOf` weighed before it declined. Ask it after
   * that call, so the walk it needs has already been paid for.
   */
  subjectCandidateCountOf(
    value: Node,
    importModule: string,
    importName: string,
  ): number {
    const shared = nodeId(this.sharedAcrossReads(factKeyOf(value)));
    return (
      this.subjectConstructions.get(
        `subject|${shared}|${importModule}|${importName}`,
      )?.candidates ?? 0
    );
  }

  private constructionsBehind(
    value: Node,
    reading: "asWritten" | "callsFollowed",
  ): ConstructionsBehind {
    const key = nodeId(value);
    const relation = "wantedSubjectWritten";
    // A call that returns its receiver built nothing. What it was called
    // on is an answer of its own.
    const keep = (answer: string): boolean => {
      const node = this.table.byId.get(answer);
      return (
        node !== undefined &&
        Node.isExpression(node) &&
        !this.returnsItsReceiver(node)
      );
    };
    return this.remembered(`constructions|${reading}|${key}`, () =>
      this.askAbout(value, "wantedSubject", () => {
        this.derive();
        const written =
          reading === "asWritten"
            ? writtenAnswersFor(this.db, relation, key).filter(keep)
            : (settledByKey(
                this.db,
                [key],
                this.askingFurther("wantedSubject"),
                {
                  relation,
                  keep,
                },
              ).get(key) ?? []);
        return {
          candidates: new Set(this.nodesFor(written)),
          // The rows of the calls asked about on the way count as well.
          imported: this.db.facts("wantedSubjectConstruction").map((row) => ({
            constructionId: String(row[1]),
            module: String(row[2]),
            name: String(row[3]),
          })),
        };
      }),
    );
  }

  /**
   * The single-answer policy over the written-value chain, then the
   * origin check on the one candidate.
   */
  private constructionFrom(
    { candidates, imported }: ConstructionsBehind,
    importModule: string,
    importName: string,
  ): { construction: Node | null; candidates: number } {
    // Counting only the ones this pack's own import built keeps a
    // parameter two callers hand two unrelated objects out of the
    // report, since neither of those is a routable.
    if (candidates.size > 1) {
      return {
        construction: null,
        candidates: [...candidates].filter((one) =>
          this.constructionComesFrom(imported, one, importModule, importName),
        ).length,
      };
    }
    const single = [...candidates][0];
    if (single === undefined) {
      return { construction: null, candidates: 0 };
    }

    return {
      construction: this.constructionComesFrom(
        imported,
        single,
        importModule,
        importName,
      )
        ? single
        : null,
      candidates: 1,
    };
  }

  /** Whether a node calls a method a pack says returns the object it is called on, as `app.withTypeProvider()` does. */
  returnsItsReceiver(node: Node): boolean {
    const callee = Node.isCallExpression(node)
      ? node.getExpression()
      : undefined;
    return (
      Node.isPropertyAccessExpression(callee) &&
      this.returnReceiver.has(callee.getName())
    );
  }

  /**
   * Whether the construction's callee was imported from this module
   * under this name. A default import records its name as "default",
   * and a pack declares a default export by the local name people
   * give it, so "default" counts when the callee is spelled with the
   * declared name.
   */
  private constructionComesFrom(
    imported: ConstructionsBehind["imported"],
    construction: Node,
    importModule: string,
    importName: string,
  ): boolean {
    const constructionId = nodeId(construction);
    for (const { constructionId: built, module, name } of imported) {
      if (built !== constructionId) {
        continue;
      }

      if (module !== importModule && !namesPackage(module, [importModule])) {
        continue;
      }
      // Calling a whole module, as `require("p")()` does, calls its default.
      if (
        name === importName ||
        (name === NAMESPACE_IMPORT_NAME && importName === DEFAULT_IMPORT_NAME)
      ) {
        return true;
      }
      if (
        name === "default" &&
        this.calleeTextOf(constructionId) === importName
      ) {
        return true;
      }
    }
    return false;
  }

  /** The callee of a call, as written. */
  private calleeTextOf(callId: string): string | null {
    const first = this.db.lookup("call", 0, callId)[0];
    const callee =
      first === undefined ? undefined : this.table.byId.get(String(first[1]));
    return callee === undefined ? null : callee.getText();
  }

  /**
   * Which names from `modules` this value comes down to, either by being
   * one of them under a local name or by calling into one. Getting
   * several back is normal, since a wrapper can compose two library
   * decorators.
   */
  importedNamesOf(value: Node, modules: string[]): string[] {
    return this.namesReached(value, modules, "importedOrCalled");
  }

  /** Whether the value reaches an import of the module, as a recognizer's origin check asks. */
  originatesFrom(value: Node, module: string): boolean {
    return this.importOriginsOf(value, [module]).length > 0;
  }

  /**
   * The key of every module this value was imported from, or was made by
   * calling into: the specifier the import writes, and the file's path
   * when it resolved to one.
   */
  modulesBehind(value: Node): string[] {
    const target = factKeyOf(value);
    return this.askAbout(target, "wantedCallOrigin", () => {
      this.derive();
      const pairs = this.answerPairsFor("wantedCallOriginPair", nodeId(target));
      return [...new Set(pairs.map((pair) => pairHalves(pair).module))];
    });
  }

  /**
   * The names from `modules` this value was imported under, as those
   * modules export them, through an alias or a project barrel. A value
   * that only calls into one of them is left out.
   *
   * For a name an import binds, the import and what a barrel forwards
   * are the whole answer, and the call-origin question reads exactly
   * those. The README's section on what a decorator means says why it
   * is not asked as a value walk.
   */
  importedAsOf(value: Node, modules: string[]): string[] {
    if (!this.boundByImport(value)) {
      return this.namesReached(value, modules, "imported");
    }
    return exportNamesOf(this.importOriginsOf(value, modules));
  }

  /**
   * Whether an import binds this name, read from the facts about it
   * without asking a question. The fact ops read the same facts, so both
   * kinds of ops skip the same names.
   */
  boundByImport(value: Node): boolean {
    const target = factKeyOf(value);
    this.extractFile(target.getSourceFile());
    this.seedValue(target);
    return boundByImport(this.db, nodeId(target));
  }

  /**
   * The exports of these modules that the file's own import statements
   * bind this name to, read off the statements, so nothing is stated and
   * no question is asked. A project module that re-exports the name is
   * not followed, and a default or namespace import binds no export.
   */
  importedUnder(value: Node, modules: readonly string[]): string[] {
    const name = factKeyOf(value);
    // A request hook asks every bare call, and with no module to match
    // the checker need not look the name up.
    if (modules.length === 0 || !Node.isIdentifier(name)) {
      return [];
    }
    return (symbolOf(name)?.getDeclarations() ?? [])
      .flatMap(loadsBehind)
      .filter(
        ({ load, name: loaded }) =>
          (!isModuleItself(loaded.canonical) ||
            Node.isImportSpecifier(loaded.declaration)) &&
          (modules.includes(load.specifier) ||
            loadsGeneratedCopy(load, modules, this.generatedModules)),
      )
      .map((one) => one.name.canonical);
  }

  /**
   * What `importedUnder` gives, with a default import as `default` and a
   * namespace import as `*`, the way the `imports` rows name them. A
   * question about whether a receiver is a module's default export reads
   * these, and one about which export a callee is reads `importedUnder`.
   */
  importNamesUnder(value: Node, modules: readonly string[]): string[] {
    const name = factKeyOf(value);
    if (!Node.isIdentifier(name)) {
      return [];
    }
    return (symbolOf(name)?.getDeclarations() ?? [])
      .flatMap(loadsBehind)
      .filter(({ load }) => loadsOneOf(load, modules, this.generatedModules))
      .map((one) => one.name.canonical);
  }

  private namesReached(
    value: Node,
    modules: string[],
    reach: NameReach,
  ): string[] {
    const shared = Node.isIdentifier(value)
      ? this.sharedAcrossReads(value)
      : this.declarationFor(value);
    const bucketKey = `${modules.join(",")}|${reach}`;
    const id = nodeId(shared);
    let bucket = this.importedNames.get(bucketKey);
    const cached = bucket?.get(id);
    if (cached !== undefined) {
      // A memo hit walks nothing, but whoever is collecting file
      // dependencies still read those files through it.
      if (cached.walked !== NO_READS) {
        recordReads(cached.walked);
      }
      return cached.names;
    }
    const target = factKeyOf(value);
    const { imported, called } = this.remembered(
      `origin|${nodeId(target)}`,
      () =>
        this.askAbout(target, "wantedOrigin", () =>
          this.lookupNamesBehind(target),
        ),
    );
    const rawFound = namesFrom(
      reach === "imported" ? imported : [...imported, ...called],
      modules,
    );
    const found = rawFound.length === 0 ? NO_NAMES : rawFound;
    if (bucket === undefined) {
      bucket = new Map();
      this.importedNames.set(bucketKey, bucket);
    }
    bucket.set(id, {
      names: found,
      walked: this.trackReads ? this.lastQueryWalked : NO_READS,
    });
    return found;
  }

  /**
   * Which module export this value comes down to, with what made it
   * included: a value written as `createClient()` is made from the
   * module exporting `createClient`, and a member destructured off
   * that result is one path segment further. The module half is the
   * specifier as the source wrote it, so a subpath import keeps its
   * subpath.
   */
  importOriginsOf(
    value: Node,
    modules: string[],
  ): Array<{ module: string; path: string[] }> {
    return this.importOriginsOfMany([value], modules).get(value) ?? [];
  }

  /**
   * The batched form: one demand set, one derivation, one round of
   * extraction shared by every value. A discovery pass asks about every
   * callee in a file, and per-value queries would re-pay demand
   * clearing and re-derivation once per call site.
   */
  importOriginsOfMany(
    values: readonly Node[],
    modules: string[],
  ): Map<Node, Array<{ module: string; path: string[] }>> {
    const results = new Map<Node, Array<{ module: string; path: string[] }>>();
    const modulesKey = modules.join(",");
    let bucket = this.importOrigins.get(modulesKey);
    const pending: Array<{ value: Node; target: Node; id: string }> = [];
    for (const value of values) {
      const target = factKeyOf(value);
      const id = nodeId(this.sharedAcrossReads(target));
      const cached = bucket?.get(id);
      if (this.stillTrue(cached, (one) => one.origins.length > 0)) {
        results.set(value, cached.origins);
        continue;
      }
      pending.push({ value, target, id });
    }
    if (pending.length === 0) {
      return results;
    }

    const callerReads = this.callerReads;
    const walked = this.askAboutAll(
      pending.map((one) => one.target),
      "wantedCallOrigin",
      () => {
        for (const one of pending) {
          results.set(one.value, this.lookupImportOrigins(one.target, modules));
        }
        return this.trackReads ? this.lastQueryWalked : NO_READS;
      },
    );
    const settled = this.settledSince(callerReads);
    const extractedAt = this.fullyExtracted.size;
    if (bucket === undefined) {
      bucket = new Map();
      this.importOrigins.set(modulesKey, bucket);
    }
    const emptyEntry: ImportOriginsEntry =
      !this.trackReads && settled
        ? EMPTY_SETTLED_ORIGINS
        : {
            origins: NO_ORIGINS,
            walked,
            extractedAt,
            settled,
          };
    for (const one of pending) {
      const origins = results.get(one.value) ?? NO_ORIGINS;
      bucket.set(
        one.id,
        origins.length === 0
          ? emptyEntry
          : {
              origins,
              walked,
              extractedAt,
              settled,
            },
      );
    }
    return results;
  }

  /**
   * The node a memo shares across references: a plain name's
   * declaration, so a hundred call sites of one import pay one walk.
   * Anything else keys as itself, since `a.foo` and `b.foo` share a
   * declared `foo` without sharing a value. So does a local that has
   * another value from one read to the next.
   */
  private sharedAcrossReads(target: Node): Node {
    if (!Node.isIdentifier(target)) {
      return target;
    }
    const declaration = this.declarationFor(target);
    return declaresALocal(declaration) && readsMayDiffer(declaration)
      ? target
      : declaration;
  }

  private declarationFor(name: Node): Node {
    let refersTo = this.declarations.get(name);
    if (refersTo === undefined) {
      refersTo = declarationOf(name);
      this.declarations.set(name, refersTo);
    }
    return refersTo;
  }

  /**
   * The expression a local has at one read of it, for a local written
   * more than once, or null when several writes can reach the read.
   */
  valueAtRead(read: Node): Node | null {
    const [only, ...others] = this.db.lookup("binds", 0, nodeId(read));
    const value =
      only === undefined || others.length > 0
        ? undefined
        : this.table.byId.get(String(only[1]));
    return Node.isExpression(value) ? value : null;
  }

  /** Whether a name may read a variable that is declared without a value and still has none. */
  mayBeUnset(name: Node): boolean {
    const declaration = Node.isIdentifier(name)
      ? this.declarationFor(name)
      : undefined;
    if (
      !Node.isVariableDeclaration(declaration) ||
      declaration.getVariableStatement()?.isAmbient() === true
    ) {
      return false;
    }
    let reads = this.unsetReads.get(declaration);
    if (reads === undefined) {
      reads = unsetReadsOf(declaration, {
        exitCalls: this.table.exitCalls,
        keyAt: nodeIdAt,
      });
      this.unsetReads.set(declaration, reads);
    }
    return reads.has(nodeId(name));
  }

  private lookupImportOrigins(
    value: Node,
    modules: string[],
  ): Array<{ module: string; path: string[] }> {
    this.derive();

    // Its own demand class, without `callsInto`: a local helper that
    // calls into the package is not itself the package's export, and
    // that recursion is the expensive half of the rule set.
    const all: Array<{ module: string; path: string[] }> = [];
    for (const pair of this.answerPairsFor(
      "wantedCallOriginPair",
      nodeId(value),
    )) {
      const { module, name } = pairHalves(pair);
      all.push({ module, path: [name] });
    }
    for (const tuple of this.db.lookup(
      "wantedCallOriginMember",
      0,
      nodeId(value),
    )) {
      all.push({
        module: String(tuple[1]),
        path: [String(tuple[2]), String(tuple[3])],
      });
    }

    const matching = all.filter((one) => namesPackage(one.module, modules));
    // One import is recorded under several module keys, so origins
    // collapse per export path, and the specifier spelling wins for its
    // subpath.
    const byPath = new Map<string, { module: string; path: string[] }>();
    for (const one of matching) {
      const key = tupleKey(one.path);
      const kept = byPath.get(key);
      if (kept === undefined || spellsMoreOf(one.module, kept.module)) {
        byPath.set(key, one);
      }
    }
    if (byPath.size === 0) {
      return NO_ORIGINS;
    }
    // A member origin is the same derivation as its export pair, one
    // segment further, so the coarser reading gives way to it.
    const refined = new Set(
      [...byPath.values()]
        .filter((one) => one.path.length > 1)
        .map((one) => tupleKey(one.path.slice(0, -1))),
    );
    const out = [...byPath.values()]
      .filter((one) => !refined.has(tupleKey(one.path)))
      .sort((a, b) => a.path.join(".").localeCompare(b.path.join(".")));
    return out.length === 0 ? NO_ORIGINS : out;
  }

  private lookupNamesBehind(value: Node): NamesBehind {
    this.derive();

    return {
      imported: this.answerPairsFor("wantedComesFrom", nodeId(value)),
      called: this.answersFor("wantedComesTo", nodeId(value)).flatMap(
        (target) => this.answerPairsFor("wantedCallsInto", target),
      ),
    };
  }

  private askAbout<T>(
    value: Node,
    question: Question,
    read: () => T,
    alsoFrom?: SourceFile,
  ): T {
    return this.askAboutAll([value], question, read, alsoFrom);
  }

  /**
   * One question about several values: one demand set, one round of
   * extraction and one derivation shared by all of them. Asking each
   * alone pays the rounds, the clear and the allocation once per value.
   */
  private askAboutAll<T>(
    values: readonly Node[],
    question: Question,
    read: () => T,
    alsoFrom?: SourceFile,
  ): T {
    try {
      for (const value of values) {
        this.wantValue(question, value);
        this.seedValue(value);
      }
      const files = values.map((value) => value.getSourceFile());
      this.extractDemanded(
        alsoFrom === undefined ? files : [...files, alsoFrom],
      );
      return read();
    } finally {
      this.forgetQuery();
    }
  }

  /**
   * Extract the seed files, then every module the rules ask for and the
   * callers of every function they ask about, until they ask for nothing
   * new. The files a question reads are then fixed by the question
   * alone, so its answer does not depend on what an earlier question
   * left in the store.
   */
  private extractDemanded(
    seeds: readonly SourceFile[],
    state: (sourceFile: SourceFile) => void = (sourceFile) =>
      this.extractFile(sourceFile),
  ): void {
    if (!this.trackReads) {
      this.readDemanded(seeds, state);
      this.lastQueryWalked = NO_READS;
      return;
    }
    this.lastQueryWalked = withReadsNoted(() =>
      this.readDemanded(seeds, state),
    ).reads;
  }

  private readDemanded(
    seeds: readonly SourceFile[],
    state: (sourceFile: SourceFile) => void,
  ): void {
    const project = seeds[0]?.getProject();
    if (project === undefined) {
      return;
    }
    // Per query rather than per store: a file an earlier query read
    // still has its demand followed, or this query stops short.
    const read = new Set<string>();
    const considered = new Set<string>();
    const callersRead = new Set<string>();
    let pending: SourceFile[] = [...seeds];
    // Stating a caller's calls can leave every file it needs read already,
    // and the rules still have to run over what was stated.
    while (pending.length > 0 || this.stale) {
      for (const sourceFile of pending) {
        const filePath = sourceFile.getFilePath();
        if (read.has(filePath)) {
          continue;
        }
        read.add(filePath);
        // Even an empty answer read these files: their content decided
        // there was nothing to find, so a change to any of them can
        // change the answer.
        recordFileDependency(filePath);
        // Which files a loop loads is read once, and kept beside the folders
        // it listed. A question that uses it later has read them too.
        folderLoadsIn(sourceFile);
        state(sourceFile);
      }
      this.derive();

      pending = [];
      const { modules, callees } = this.waitedFor();
      for (const moduleKey of modules) {
        if (considered.has(moduleKey)) {
          continue;
        }
        considered.add(moduleKey);
        const sourceFile = sourceFileFor(project, moduleKey);
        if (sourceFile !== undefined && !read.has(sourceFile.getFilePath())) {
          pending.push(sourceFile);
        }
      }
      for (const target of callees) {
        const targetPath = target.getFilePath();
        if (callersRead.has(targetPath)) {
          continue;
        }
        callersRead.add(targetPath);
        pending.push(...this.readPossibleCallersOf(target));
      }
    }
  }

  /**
   * What the rules need read before they can go on with this question:
   * the modules by their keys, and the files of the functions whose
   * callers they ask about and of the classes whose subclasses they do.
   */
  private waitedFor(): { modules: string[]; callees: SourceFile[] } {
    const waiting = this.question.waitingOn([
      ...moduleDemands(),
      ...calleeDemands(),
    ]);
    const behind = (relations: readonly string[]): string[] =>
      relations.flatMap((relation) => waiting.get(relation) ?? []);
    return {
      modules: behind(moduleDemands()),
      callees: this.nodesFor(behind(calleeDemands())).map((node) =>
        node.getSourceFile(),
      ),
    };
  }

  /** Drop derived rows kept across earlier questions at a stage boundary. */
  closeGroup(): void {
    this.question.close();
    this.stale = false;
  }

  /**
   * The question is over. Its rows stay for the next one until there are
   * too many. A row or a fact that nothing was derived from yet still
   * waits for the next derivation then, unless the rows went.
   */
  private forgetQuery(): void {
    if (this.question.finish()) {
      this.stale = false;
    }
  }

  private wantValue(question: Question, value: Node): void {
    this.wantKey(question, nodeId(value));
  }

  /** For a question seeded with a fact key the store read out of the database. */
  private wantKey(question: Question, key: string): void {
    this.wantRow(question, [key]);
  }

  private wantRow(question: Question, row: readonly string[]): void {
    if (this.question.ask(question, row)) {
      this.stale = true;
    }
  }

  /** A module's export rows, once the files behind them are stated. Discovery walks the table in order. */
  private exportRowsOf(
    sourceFile: SourceFile,
    state?: (sourceFile: SourceFile) => void,
  ): readonly Tuple[] {
    const filePath = sourceFile.getFilePath();
    this.wantKey("wantedExportsOf", filePath);
    this.extractDemanded([sourceFile], state);
    return exportRowsInOrder(
      this.db,
      filePath,
      this.waitedFor().modules,
      this.table.importedFromCommonJs,
    );
  }

  /**
   * File extraction only reaches values hanging off exports, and a query
   * can be rooted anywhere, so the queried value gets its own facts. So
   * does a function or method written as a declaration, which a file
   * reaches only through an export or a name that refers to it, and not
   * through a JSX tag or a framework that discovers it some other way.
   */
  private seedValue(value: Node): void {
    const declared =
      Node.isFunctionDeclaration(value) || Node.isMethodDeclaration(value);
    const bound = Node.isBindingElement(value);
    if (!declared && !bound && !Node.isExpression(value)) {
      return;
    }
    const id = nodeId(value);
    if (this.seededValues.has(id)) {
      return;
    }
    this.seededValues.add(id);
    this.stale = true;
    if (declared) {
      emitFunctionDeclaration(this.db, this.table, value);
      return;
    }
    if (bound) {
      emitBindingElementFacts(this.db, this.table, value);
      return;
    }
    emitValue(this.db, this.table, value);
    emitAssignedValue(this.db, this.table, value);
  }

  private lookupObject(value: Node): Node | null {
    const candidates = new Set(
      this.lookupComesTo(value).filter((node) => !isFunctionRoot(node)),
    );
    if (candidates.size !== 1) {
      return null;
    }
    return [...candidates][0] as Node;
  }

  private lookupComesTo(value: Node): Node[] {
    this.derive();

    const found = new Set<Node>();
    for (const target of this.answersFor("wantedComesTo", nodeId(value))) {
      const node = this.table.byId.get(target);
      if (node !== undefined) {
        found.add(node);
      }
    }
    return [...found];
  }

  /**
   * A factory returning a wrapper's call gives back the wrapper's own
   * closure and the function it unwraps. The unwrapped one wins.
   */
  private lookupReturned(call: Node): Node | null {
    this.derive();
    return (
      this.singleFunctionIn("wantedGivesBackUnwrapped", call) ??
      this.singleFunctionIn("wantedGivesBack", call)
    );
  }

  private singleFunctionIn(relation: string, value: Node): Node | null {
    const candidates = new Set<Node>();
    for (const target of this.answersFor(relation, nodeId(value))) {
      const node = this.table.byId.get(target);
      if (node === undefined || !isFunctionRoot(node)) {
        continue;
      }
      candidates.add(node);
    }

    if (candidates.size !== 1) {
      return null;
    }
    return [...candidates][0] as Node;
  }

  /**
   * What one value is written as, for each reader `WrittenAnswer` lists.
   * Two candidates give null, since ambiguity is nothing. The value
   * itself is never a result either, or an identifier whose chain went
   * nowhere would come back as itself.
   *
   * Unless `follow` says so, a call that comes to another call leaves
   * `written` out, since following one asks the rules again.
   */
  private lookupWritten(
    value: Node,
    follow: boolean,
  ): Omit<WrittenAnswer, keyof KeptAnswer> {
    this.derive();

    const key = nodeId(value);
    const ask = this.askingFurther("wantedWritten");
    const keep = this.mayBeWrittenAs(value);
    const nodeOf = (answer: string | null): Node | null =>
      answer === null ? null : (this.table.byId.get(answer) ?? null);
    // Asking further clears the rows this reads.
    const fromCaller = isTakenFromCaller(this.db, key);
    const step = nodeOf(writtenStepOf(this.db, key, ask, keep));
    const comesToCall = writtenAnswersFor(
      this.db,
      "wantedIsWrittenAs",
      key,
    ).some((answer) => this.db.lookup("call", 0, answer).length > 0);
    const followed = (): Node | null | undefined =>
      follow
        ? nodeOf(writtenValueOf(this.db, key, ask, undefined, keep))
        : undefined;
    return {
      written: Node.isCallExpression(value) && comesToCall ? followed() : step,
      step,
      evaluated: nodeOf(evaluatedValueOf(this.db, key, ask, keep)),
      fromCaller,
      writtenClass: this.lookupWrittenClass(value),
    };
  }

  /**
   * Whether `value` can be written as the node at a key. That has to be
   * an expression, which leaves out the class a construction makes an
   * instance of. The README says why. A stand-in value a test passes
   * never decides what production code reads, the same rule pairing
   * keeps for test code.
   */
  private mayBeWrittenAs(value: Node): (key: string) => boolean {
    const fromProduction = !inTestFile(value);
    return (key) => {
      const node = this.table.byId.get(key);
      return (
        node !== undefined &&
        Node.isExpression(node) &&
        !(fromProduction && inTestFile(node))
      );
    };
  }

  /** Asks in one round about the calls all these calls return, so that reading each of them finds its own settled. */
  private followCalls(calls: readonly Node[]): void {
    if (calls.length === 0) {
      return;
    }
    this.derive();
    writtenValuesByKey(
      this.db,
      calls.map(nodeId),
      this.askingFurther("wantedWritten"),
    );
  }

  /**
   * Asks about more keys while a question is still open, and reads the
   * files the rules need for them. The answer then depends on those
   * files as well.
   */
  private askingFurther(question: Question): (keys: readonly string[]) => void {
    return (keys) => {
      for (const key of keys) {
        this.wantKey(question, key);
      }
      if (!this.stale) {
        return;
      }

      const files = keys.flatMap((key) => {
        const node = this.table.byId.get(key);
        return node === undefined ? [] : [node.getSourceFile()];
      });
      if (!this.trackReads) {
        this.extractDemanded(files);
        return;
      }
      const walked = new Reads();
      walked.again(this.lastQueryWalked);
      this.extractDemanded(files);
      walked.again(this.lastQueryWalked);
      this.lastQueryWalked = walked;
    };
  }

  /** The one class among what a value is written as, under the same policy. */
  private lookupWrittenClass(value: Node): Node | null {
    const classes = new Set<Node>();
    for (const target of writtenAnswersFor(
      this.db,
      "wantedIsWrittenAs",
      nodeId(value),
    )) {
      const node = this.table.byId.get(target);
      if (
        node !== undefined &&
        (Node.isClassDeclaration(node) || Node.isClassExpression(node))
      ) {
        classes.add(node);
      }
    }
    return classes.size === 1 ? ([...classes][0] as Node) : null;
  }

  /**
   * The store's facts, for ops that read them directly. `state` puts in
   * the facts about one node, since a file's extraction reaches only the
   * values that hang off its exports.
   */
  factAccess(): {
    db: Database;
    nodeOf(key: string): Node | undefined;
    state(node: Node): void;
    /** A class's facts, its methods' and decorators' among them, which no value a file exports may seed. */
    stateClass(declaration: ClassDeclaration): void;
  } {
    return {
      db: this.db,
      nodeOf: (key) => this.table.byId.get(key),
      state: (node) => {
        this.extractFile(node.getSourceFile());
        this.seedValue(node);
      },
      stateClass: (declaration) => {
        this.extractFile(declaration.getSourceFile());
        const before = this.sourceFactCount();
        emitClassFacts(this.db, this.table, declaration);
        if (this.sourceFactCount() !== before) {
          this.stale = true;
        }
      },
    };
  }

  /**
   * Read these files' facts now, before anything asks a question.
   *
   * A query follows the imports of the file it starts in, which is
   * where a value's definition is. What a caller passed is the other
   * direction, so a question about a parameter is answered only by
   * files the query never reaches on its own.
   */
  extractFiles(sourceFiles: Iterable<SourceFile>): void {
    for (const sourceFile of sourceFiles) {
      this.extractFile(sourceFile);
    }
  }

  /**
   * Which of these files reach any of these packages, following
   * project-local re-export chains. A barrel package that re-exports an
   * SDK defeats a per-file import check and does not defeat this.
   */
  filesImportingTransitively(
    fileSets: ReadonlyArray<FileSetQuery>,
  ): ReadonlyArray<ReadonlySet<SourceFile>> {
    return this.graph.filesReachingAnyPackage(fileSets);
  }

  /** Which of these files import `target`, directly or through other files. */
  filesReaching(
    sourceFiles: ReadonlySet<SourceFile>,
    target: SourceFile,
  ): readonly SourceFile[] {
    const [reaching = []] = this.graph.filesReachingFile([
      { sourceFiles, target },
    ]);
    return reaching;
  }

  /**
   * The calls behind a receiver that `matches` accepts. The caller
   * applies the single-answer policy to the set; the resolution
   * README's anchor section says why the rules cannot rank a nearer
   * call above a farther one.
   */
  anchorCallsOf(value: Node, matches: (call: Node) => boolean): Node[] {
    const target = factKeyOf(value);
    return this.askAbout(target, "wantedAnchor", () => {
      this.derive();
      const found: Node[] = [];
      for (const id of this.answersFor("wantedAnchorCall", nodeId(target))) {
        const node = this.table.byId.get(id);
        if (node !== undefined && matches(node)) {
          found.push(node);
        }
      }
      return found;
    });
  }

  /**
   * Every name a module exports and the values behind each, with
   * re-export chains flattened by the rules. The demand follows
   * re-export targets only, so a barrel of barrels extracts its own
   * chain and nothing beside it, to any depth.
   */
  exportsOf(sourceFile: SourceFile): Map<string, Node[]> {
    return askedOnce(this.exportTables, sourceFile.getFilePath(), () =>
      exportTableOf(sourceFile, {
        store: this,
        stated: (file) => {
          try {
            return this.collectExports(file);
          } finally {
            this.forgetQuery();
          }
        },
      }),
    );
  }

  /**
   * What a module exports under one name, through re-exports. Each file
   * the question reads is stated only as far as its export statements,
   * since where a value is declared needs nothing from the value itself.
   * Nothing in an extraction asks this, so the export rows it leaves
   * ahead of a file's values reach no other reader.
   */
  declarationExportedAs(sourceFile: SourceFile, name: string): Node[] {
    try {
      const rows = this.exportRowsOf(sourceFile, (file) =>
        this.stateExports(file),
      );
      return this.nodesFor(
        rows.filter((row) => row[1] === name).map((row) => String(row[2])),
      );
    } finally {
      this.forgetQuery();
    }
  }

  private collectExports(sourceFile: SourceFile): Map<string, Node[]> {
    const exports = new Map<string, Node[]>();
    for (const tuple of this.exportRowsOf(sourceFile)) {
      const node = this.table.byId.get(String(tuple[2]));
      if (node === undefined) {
        continue;
      }
      const name = String(tuple[1]);
      const bucket = exports.get(name);
      if (bucket === undefined) {
        exports.set(name, [node]);
      } else if (!bucket.includes(node)) {
        bucket.push(node);
      }
    }
    return exports;
  }

  /**
   * The single-answer policy stays with the callers: a value with two
   * sources is something to say at the site, not something to pick from.
   */
  private lookupSources(value: Node): Node[] {
    this.derive();

    const candidates = new Set<Node>();
    for (const target of this.answersFor("wantedResolves", nodeId(value))) {
      const resolved = this.table.byId.get(target);
      if (resolved === undefined) {
        continue;
      }
      if (resolved !== value || isFunctionRoot(value)) {
        candidates.add(resolved);
      }
    }

    return [...candidates];
  }

  private derive(): void {
    if (!this.stale) {
      return;
    }
    this.question.derive();
    this.stale = false;
  }

  /**
   * Asks the type checker about a member read once a rule or a lookup
   * looks for what it refers to, or for what refers to a declaration.
   */
  private stateMemberReadsLate(unasked: MemberReferences): void {
    this.table.unasked = unasked;
    const lookedFor = (
      relation: string,
      column: number,
      key: string,
    ): PropertyAccessExpression[] | null => {
      if (column === 0) {
        return unasked.take(key);
      }
      // A read imports a module only through a declaration that imports it,
      // which has the same row, so the rules get to the read from there.
      if (relation === "imports") {
        return [];
      }
      const declaration = this.table.byId.get(key);
      return declaration === undefined
        ? null
        : unasked.takeReferencesTo(declaration);
    };
    this.db.stateLate({
      relations: new Set(STATED_LATE),
      state: (relation, column, value) => {
        const reads = lookedFor(relation, column, String(value));
        for (const read of reads ?? []) {
          this.stale = true;
          emitReferenceFacts(this.db, this.table, read);
        }
        return reads === null ? null : reads.length > 0;
      },
    });
  }

  private answersFor(relation: string, value: string): string[] {
    return answersFor(this.db, relation, value);
  }

  /**
   * The trailing pair of a three-column relation, joined so a Set dedupes
   * on both halves. The join uses the database's own tuple encoding,
   * since a specifier or an identifier can contain any separator
   * character.
   */
  private answerPairsFor(relation: string, value: string): string[] {
    return this.db
      .lookup(relation, 0, value)
      .map((tuple) => tupleKey([String(tuple[1]), String(tuple[2])]));
  }

  private stateExports(sourceFile: SourceFile): void {
    const filePath = sourceFile.getFilePath();
    if (this.fullyExtracted.has(filePath) || this.exportsStated.has(filePath)) {
      return;
    }
    this.exportsStated.add(filePath);
    this.stateWith(extractExportFacts, sourceFile);
  }

  /** States a file's facts, or for the second copy of a package that its exports are those of the first. */
  private stateWith(
    extract: typeof extractFileFacts,
    sourceFile: SourceFile,
  ): void {
    const filePath = sourceFile.getFilePath();
    if (!checkerReads(sourceFile.getProject(), filePath)) {
      return;
    }
    this.stale = true;
    const first = copyReadInstead(sourceFile);
    if (first === null) {
      extract(this.db, this.table, sourceFile);
    } else {
      this.db.add("reExportsAll", [filePath, first]);
    }
  }

  private extractFile(sourceFile: SourceFile): void {
    const filePath = sourceFile.getFilePath();
    if (!this.fullyExtracted.has(filePath)) {
      this.stateWith(extractFileFacts, sourceFile);
    }
    this.fullyExtracted.set(filePath, sourceFile);

    // The facts are read once, and every result that uses them depends on
    // the files they came from.
    recordReads(this.typesBehindKeysIn(filePath));
  }

  /** The files that decide which keys a file reads tables with. Each question asks this of every file it reads. */
  private typesBehindKeysIn(filePath: string): Reads {
    const stated = this.db.size("typesKeysOf");
    const known = this.keyTypes.get(filePath);
    if (known?.stated === stated) {
      return known.reads;
    }

    const reads = new Reads();
    for (const [typedIn] of this.db.lookup("typesKeysOf", 1, filePath)) {
      reads.file(String(typedIn));
    }
    this.keyTypes.set(filePath, { stated, reads });
    return reads;
  }
}

/** The single-answer policy: two sources are nothing, like no source. */
function onlySource(sources: readonly Node[]): Node | null {
  const only = sources[0];
  return sources.length === 1 && only !== undefined ? only : null;
}

/**
 * Which names a value comes down to: only those it was imported under,
 * or also those it ends up calling.
 */
type NameReach = "imported" | "importedOrCalled";

/**
 * What a registration subject may be written as, and the import each of
 * those constructions calls. Kept for the same reason as `NamesBehind`.
 */
interface ConstructionsBehind {
  candidates: ReadonlySet<Node>;
  imported: ReadonlyArray<{
    constructionId: string;
    module: string;
    name: string;
  }>;
}

/**
 * Every module and name a value comes down to, as joined pairs. A caller
 * asks about one library at a time and the question is the same for all
 * of them, so this is kept and each caller picks its library's names.
 */
interface NamesBehind {
  imported: readonly string[];
  called: readonly string[];
}

/** The export each origin points at. A member read off an export is left out. */
function exportNamesOf(
  origins: ReadonlyArray<{ path: readonly string[] }>,
): string[] {
  const names = new Set<string>();
  for (const { path } of origins) {
    const [name] = path;
    if (path.length === 1 && name !== undefined) {
      names.add(name);
    }
  }
  return [...names].sort();
}

/**
 * Whether an import or a `require` loads one of the modules, as written
 * or as the project file it resolves to, which is how a module given by
 * its path from the project root is asked.
 */
function loadsOneOf(
  load: ModuleLoad,
  modules: readonly string[],
  generated: GeneratedModules,
): boolean {
  const resolved = loadedFileOf(load)?.getFilePath();
  return (
    modules.includes(load.specifier) ||
    (resolved !== undefined && modules.includes(resolved)) ||
    loadsGeneratedCopy(load, modules, generated)
  );
}

/**
 * Whether it loads a module a pack's generator wrote into the project as
 * a copy of one of these packages. The `imports` facts read such an
 * import as the package, and a question asked of the code has to read it
 * the same way.
 */
function loadsGeneratedCopy(
  load: ModuleLoad,
  modules: readonly string[],
  generated: GeneratedModules,
): boolean {
  return (
    generated.declared &&
    generated
      .packagesAt(
        load.at.getSourceFile().getFilePath(),
        load.specifier,
        load.at.getProject().getCompilerOptions(),
      )
      .some((one) => modules.includes(one))
  );
}

function namesFrom(pairs: readonly string[], packages: string[]): string[] {
  const names = new Set<string>();
  for (const pair of pairs) {
    const { module, name } = pairHalves(pair);
    if (namesPackage(module, packages)) {
      names.add(name);
    }
  }
  return [...names].sort();
}

function pairHalves(pair: string): { module: string; name: string } {
  const [module = "", name = ""] = tupleKeyParts(pair);
  return { module, name };
}

/**
 * Whether `module` says more about an import than `kept` does: a
 * specifier over a resolved path, and `pkg/esm` over `pkg`.
 */
function spellsMoreOf(module: string, kept: string): boolean {
  return (
    kept.startsWith("/") ||
    (!module.startsWith("/") && module.startsWith(`${kept}/`))
  );
}

/**
 * The key is a resolved file path when the package is installed and the
 * raw specifier when it is not, so both forms have to be looked up.
 */
function namesPackage(moduleKey: string, packages: string[]): boolean {
  return namesAnyPackage(
    [moduleKey, ...packagesDeclaring(moduleKey)],
    packages,
  );
}

/** The key that calls of a function lead to. For a constructor it's the class, which the facts use as its own constructor. */
function calledKeyOf(fn: Node): string {
  return nodeId(Node.isConstructorDeclaration(fn) ? fn.getParent() : fn);
}

/** A value that refers to nothing speaks for itself. */
function declarationOf(value: Node): Node {
  const nameNode = Node.isPropertyAccessExpression(value)
    ? value.getNameNode()
    : value;
  return symbolOf(nameNode)?.getDeclarations()[0] ?? value;
}
