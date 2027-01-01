/**
 * Runs the Ruby adapter over a project: discovers units, emits summaries
 * in the shared IR, and emits facts.
 *
 * It parses every file it is given, emits the run's facts into one
 * shared `Database`, runs discovery over each file, walks what each unit
 * reaches, and hands every unit to `assembleSummary` from
 * `@suss/extractor`. The Python and TypeScript adapters use the same
 * assembly step, so gap detection is shared across all three languages.
 * With a cache, a run after an edit replays the files and methods whose
 * inputs did not change, through the records in `reuse.ts`.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  boundaryKey,
  disambiguateSummaryIds,
  displayLabel,
  linkCallsToSummaries,
  placeArgTargets,
  placeCalleeParameters,
  placeCalls,
  placePossibleCalls,
  placeReceiverClasses,
  recordParameterGaps,
  summaryIdFromParts,
  unfollowedCallGap,
  writeOrdinals,
} from "@suss/behavioral-ir";
import { readTestFilesFrom } from "@suss/behavioral-ir/files";
import { Database } from "@suss/datalog";
import {
  argumentsLeftAloneBy,
  askedAhead,
  assembleSummary,
  composeUnits,
  copyOfSummary,
  createCacheLayer,
  createTimer,
  extractionCacheDirFor,
  extractionConfigStamp,
  handlersNotFound,
  KeptParses,
  moduleInitStructure,
  noopTimer,
  ownersWhereWritten,
  pooledWords,
  RunReads,
  runDigest,
  runPackHook,
  runRootOf,
  runtimeEnvReadMarkers,
  runUnreadOf,
  SkippedFiles,
  stampModuleImports,
  stampModules,
  storedPathsOfRun,
  withoutFailedFiles,
} from "@suss/extractor";
import { collectsFile } from "@suss/recognize";
import {
  addPackWords,
  changesBetween,
  DependencyLedger,
  FactLog,
  factsKeptFrom,
  fileOfKey,
  importedFilesByFile,
  mergeStoredDependencies,
  noDependencies,
  observeDemand,
  type PackWords,
  recordsToReplay,
  replayChanges,
  underQuestionSpend,
  walkRecordsByFile,
} from "@suss/resolution";

import { routingReadsOf } from "./actionRoutes.js";
import { rangeOf } from "./ast.js";
import { rescueTakes } from "./caughtBy.js";
import { claimsSubUnits } from "./claims.js";
import {
  askClassBodies,
  associationsOf,
  classBodiesIn,
  definedMethodsOf,
  emitClassCallbacks,
  lambdaKey,
} from "./classBodies.js";
import { declaredDiscoveryUnits, rubyModuleOps } from "./declaredDiscovery.js";
import { readDynamicNames } from "./defineMethod.js";
import {
  buildRubyExtractionReport,
  createPackTallies,
  tallyUnit,
} from "./diagnostics.js";
import { createFileCache, discoverUnits, routingGapUnit } from "./discovery.js";
import {
  emitBlankToNilFacts,
  emitDefaultReadFacts,
  emitEnvFacts,
  settleEnvironmentReads,
  type WrittenDefault,
} from "./envReads.js";
import { rubyInErbTemplate } from "./erbTemplate.js";
import { bindRunExceptions, RunExceptions } from "./exceptionClasses.js";
import { exitSites, markExitCodeFunctions } from "./exits.js";
import { factSourceOf, rubyFactSource } from "./factSource.js";
import {
  type AssociationBinder,
  collectFileConstants,
  emitConstantBindings,
  type FileConstants,
} from "./facts/constants.js";
import { RUBY_PROGRAM } from "./facts/resolve.js";
import {
  emitDefinedMethod,
  emitValueFacts,
  namesToStore,
  nodeId,
  useStoredNames,
} from "./facts/values.js";
import { emitRequireFacts } from "./facts.js";
import { filesAddedTo, type NamedFileList } from "./fileLists.js";
import { projectGemfileLock } from "./gemfileLock.js";
import { jobDeclarationsIn } from "./jobs.js";
import { loadedFilesOf, loadReaderOf } from "./loadedFiles.js";
import { moduleExportUnits, settleRubyModules } from "./moduleSurface.js";
import {
  bodyBlocksIn,
  classBodiesIn as classBodiesOfPacks,
  inflectionsIn,
} from "./pack.js";
import { parseRuby, parseRubySync } from "./parser.js";
import { bindCallsThatRaise } from "./paths/callsThatRaise.js";
import {
  EVERY_ARGLESS_CALL,
  moduleScopeInvocationEffects,
} from "./paths/effects.js";
import { bindResponseClasses } from "./paths/statusClasses.js";
import { emitPresenceMethodFacts } from "./presence.js";
import { bindRequestAccessors } from "./provenance.js";
import {
  dropPropertyReads,
  ReplayFailed,
  reachedFunctions,
} from "./reach/closure.js";
import { buildReachContext, writtenFunctions } from "./reach/context.js";
import { functionCalledAt } from "./reach/resolveCallee.js";
import {
  lookAgainIn,
  rubyEntryReuse,
  WalkReplay,
  watchDynamicNames,
  watchFileCache,
  watchReachContext,
} from "./reuse.js";
import { stampRubyServedBeside } from "./servedBeside.js";
import { stdlibReads } from "./stdlib/dispatch.js";
import {
  RUBY_ENV_RECOGNITION,
  RUBY_RUNTIME_ENV_VARS,
} from "./stdlib/environment.js";
import { pooledStorage } from "./storage.js";
import { startSubUnits, subUnitSummaries } from "./subUnits.js";
import {
  emitSuppressingCallFacts,
  lockedVersionsStamp,
} from "./suppressingCalls.js";
import {
  emitGroupFacts,
  exampleReads,
  registerTestFileNames,
  testPatternsIn,
} from "./testCases.js";
import { ClassTestIndex, testClassPatternsIn } from "./testClasses.js";
import { emitFactoryFacts, factoriesIn } from "./testFactories.js";
import {
  emitSharedGroupBinds,
  type PatternedFile,
  SharedGroupIndex,
} from "./testSharedGroups.js";
import {
  bindEvaluator,
  forgetEvaluations,
  methodDefinitionsIn,
  rubyNodeOfKey,
} from "./values/evaluator.js";
import { adapterStamp } from "./version.js";

import type {
  BehavioralSummary,
  BoundaryBinding,
  Effect,
} from "@suss/behavioral-ir";
import type {
  CacheAttribution,
  CacheDiagnostic,
  CacheInput,
  CacheLayer,
  CacheListeners,
  ClassBodyDeclaration,
  DeclaredModule,
  ExtractionReport,
  ExtractorOptions,
  ModuleOps,
  PackTally,
  PartialPlan,
  RawCodeStructure,
  RawEffect,
  RunUnread,
  Timer,
  TimingReport,
} from "@suss/extractor";
import type {
  Dependencies,
  StoredDependencies,
  StoredFacts,
  StoredNames,
} from "@suss/resolution";
import type { BodyBlocks, Range } from "./ast.js";
import type { DefinedMethod } from "./classBodies.js";
import type { ReachSeed } from "./discovery.js";
import type { FileExits } from "./exits.js";
import type { GemfileLock } from "./gemfileLock.js";
import type {
  LibraryException,
  RbInflections,
  RbTestCases,
  RubyPack,
} from "./pack.js";
import type { RbNode } from "./parser.js";
import type { ReachedUnits, Seed } from "./reach/closure.js";
import type {
  RubyEntryReuse,
  RubyFileRecord,
  StoredModule,
  StoredSeed,
  StoredUnit,
} from "./reuse.js";
import type { SubUnitReading } from "./subUnits.js";
import type { EvaluatedFile } from "./values/evaluator.js";
import type { FolderSetting } from "./values/folderRows.js";

export interface ExtractRubyOptions extends CacheListeners {
  /** Absolute paths of the files to parse and extract. */
  files: string[];
  packs: RubyPack[];
  /** When set, `location.file` on each summary is relativized against this. */
  workspaceRoot?: string;
  /** The directory a summary's id measures its file from, when that differs from `workspaceRoot`. */
  projectRoot?: string;
  /** Called once with the run's per-phase wall time, for `suss extract --timing`. */
  onTiming?: (report: TimingReport) => void;
  /** Called once with the file-by-file funnel, for `suss extract --explain`. */
  onExtractionReport?: (report: ExtractionReport) => void;
  /** Called once with what the cache decided, for `suss extract --timing`. */
  onCacheDiagnostic?: (diagnostic: CacheDiagnostic) => void;
  /** Absolute. `<projectRoot>/.suss/cache` by default, or under `SUSS_CACHE_DIR`; `null` turns it off. */
  cacheDir?: string | null;
  /** How to handle gaps. Composing a controller's filters into its actions can add one. */
  gapHandling?: ExtractorOptions["gapHandling"];
  /** The modules the project lists in `suss.json`, with absolute paths. */
  modules?: readonly DeclaredModule[];
  /** Parses an earlier run in this process left, for a file whose text is unchanged. */
  keptParses?: KeptRubyParses;
  /**
   * Goes on without a file suss throws an error on or can't open, and reports
   * it in `RunUnread.filesSkipped`. Off by default, where the error ends the run.
   */
  skipFailedFiles?: boolean;
}

export type KeptRubyParses = KeptParses<RbNode>;

/** A holder for parses between runs, which frees each tree it lets go of. */
export function keptRubyParses(): KeptRubyParses {
  return new KeptParses((root) => root.tree.delete());
}

/**
 * Parses these files into `kept` before any run needs them. A run served
 * whole from the cache parses nothing, so a process that keeps parses
 * calls this while nobody is waiting.
 */
export async function parseRubyAhead(
  files: readonly string[],
  kept: KeptRubyParses,
): Promise<void> {
  for (const file of files) {
    await kept.parse(file, fs.readFileSync(file, "utf8"), parseRubyRoot);
  }
  kept.keepOnly(files);
}

async function parseRubyRoot(source: string): Promise<RbNode> {
  return (await parseRuby(source)).rootNode;
}

export interface ExtractRubyResult {
  summaries: BehavioralSummary[];
  facts: Database;
  /** What the run could not read. A run the cache serves returns what the run that wrote the entry could not read. */
  unread: RunUnread;
}

/**
 * Every method the run's packs declare their libraries define, pooled
 * across packs. There is one pool for the run because the reach walk also
 * reads methods no pattern discovered, and has to leave these out there too.
 */
function inheritedMethodsIn(packs: readonly RubyPack[]): ReadonlySet<string> {
  const found = new Set<string>();
  for (const pack of packs) {
    for (const pattern of pack.discovery) {
      if (pattern.type !== "controllerActions") {
        continue;
      }
      for (const name of pattern.inheritedMethodNames ?? []) {
        found.add(name);
      }
    }
  }
  return found;
}

/**
 * The exceptions every controller pack in the run lists, pooled across
 * packs, for reading a raise in a method no pattern discovered. Undefined
 * when the run has no controller pack, and then such a raise is not read.
 */
function libraryExceptionsOfRun(
  packs: readonly RubyPack[],
): Record<string, LibraryException> | undefined {
  const patterns = packs.flatMap((pack) =>
    pack.discovery.flatMap((pattern) =>
      pattern.type === "controllerActions" ? [pattern] : [],
    ),
  );
  return patterns.length === 0
    ? undefined
    : Object.assign(
        {},
        ...patterns.map((pattern) => pattern.libraryExceptions ?? {}),
      );
}

/**
 * The run's pack declarations in the form `addPackWords` takes. Ruby code
 * declares no return types, so a storage pattern's `givesBack` methods are
 * the only source for knowing that `Account.find(id)` returns an Account.
 */
export function packWordsOf(packs: readonly RubyPack[]): PackWords {
  const stated = pooledWords(packs);
  return {
    givesBackOne: [
      ...packs.flatMap((pack) =>
        (pack.storage ?? []).flatMap((pattern) =>
          pattern.baseClasses.flatMap((base) =>
            pattern.givesBack.map((method) => ({ base, method })),
          ),
        ),
      ),
      ...stated.givesBackOne,
    ],
    givesBackOneOfArgument: stated.givesBackOneOfArgument,
    givesBackOneOfImport: stated.givesBackOneOfImport,
    unwrapsByName: packs.flatMap((pack) => pack.transparentWrappers ?? []),
  };
}

/**
 * The facts a run emits over its files under its packs. Each file's own
 * facts go in as the file is parsed, and `finish` adds the facts that
 * join files once every file is in. The extract run, `factsForFile` and
 * the why session all emit through this, so a summary and a why answer
 * about the same code are read from the same facts.
 */
export class RunFacts {
  readonly db: Database;
  readonly parsed: EvaluatedFile[] = [];
  readonly bodyBlocks: BodyBlocks;
  /** The class methods each class body defines from a lambda, by the class's key, for the reach walk to enter. */
  readonly definedMethods = new Map<string, DefinedMethod[]>();
  private readonly packs: readonly RubyPack[];
  private readonly testPatterns: readonly RbTestCases[];
  private readonly classBodies: readonly ClassBodyDeclaration[];
  private readonly inflections: RbInflections;
  private readonly definitions = new Map<string, RbNode>();
  private readonly constants: FileConstants[] = [];
  private readonly testFiles: PatternedFile[] = [];
  private readonly parameterDefaults: WrittenDefault[] = [];
  /** The shared groups the run's test files define, once every file is in. Undefined when no pack reads tests. */
  sharedGroups: SharedGroupIndex | undefined;
  /** The test classes the run's test files define, once every file is in. Undefined when no pack reads test classes. */
  classTests: ClassTestIndex | undefined;

  constructor(
    db: Database,
    packs: readonly RubyPack[],
    lock: GemfileLock | null = null,
    /** Which files the run goes on without. By default an error on one is thrown. */
    private readonly skipped: SkippedFiles = new SkippedFiles(false),
  ) {
    this.db = db;
    this.packs = packs;
    this.bodyBlocks = bodyBlocksIn(packs);
    this.testPatterns = testPatternsIn(packs);
    this.classBodies = classBodiesOfPacks(packs);
    this.inflections = inflectionsIn(packs);
    emitBlankToNilFacts(
      db,
      packs.flatMap((pack) => pack.blankToNil ?? []),
    );
    emitPresenceMethodFacts(
      db,
      packs.map((pack) => pack.presenceMethods ?? {}),
    );
    emitSuppressingCallFacts(
      db,
      packs.flatMap((pack) => pack.suppressingCalls ?? []),
      lock,
    );
  }

  addFile(file: string, root: RbNode): void {
    this.parsed.push({ file, root });
    const testPattern = registerTestFileNames(file, root, this.testPatterns);
    emitValueFacts(this.db, file, root, this.bodyBlocks);
    if (testPattern !== null) {
      emitGroupFacts(this.db, file, root, testPattern);
      this.testFiles.push({ file, root, pattern: testPattern });
    }
    this.parameterDefaults.push(...emitEnvFacts(this.db, file, root));
    for (const [key, method] of methodDefinitionsIn(file, root)) {
      this.definitions.set(key, method);
    }
    this.constants.push(collectFileConstants(file, root));
  }

  /** Which file defines a constant is only known once every file is in, so references are bound here. */
  finish(): void {
    const associations = emitConstantBindings(this.db, this.constants);
    const known = new Set(this.parsed.map(({ file }) => file));
    for (const { file, root } of this.parsed) {
      this.skipped.read(
        file,
        () => emitRequireFacts(this.db, file, root, known),
        undefined,
      );
    }
    bindEvaluator(
      this.db,
      { files: this.parsed, definitions: this.definitions },
      argumentsLeftAloneBy(this.packs),
      (raise, classes) => rescueTakes(raise, classes, this.db),
    );
    bindResponseClasses(this.db, this.packs);
    if (this.testPatterns.length > 0) {
      this.sharedGroups = new SharedGroupIndex(this.db, this.testFiles);
      emitSharedGroupBinds(this.db, this.sharedGroups, this.testFiles);
    }
    const factories = factoriesIn(this.packs);
    if (factories.length > 0) {
      const classTests = testClassPatternsIn(this.packs);
      const testFiles = new Set([
        ...this.testFiles.map(({ file }) => file),
        ...this.parsed
          .map(({ file }) => file)
          .filter((file) =>
            classTests.some((one) => collectsFile(one.cases, file)),
          ),
      ]);
      emitFactoryFacts(
        this.db,
        this.parsed,
        (file) => testFiles.has(file),
        factories,
        this.inflections,
      );
    }
    bindRequestAccessors(
      this.db,
      this.packs.flatMap((pack) => pack.requestAccessors ?? []),
    );
    addPackWords(this.db, packWordsOf(this.packs));
    // Whether a class reaches a pack's base is known only once every
    // constant is bound, so class bodies are read last.
    this.stateClassBodies(associations);
    // A test class's tests include the methods its class body defines.
    const classTests = testClassPatternsIn(this.packs);
    if (classTests.length > 0) {
      this.classTests = new ClassTestIndex(classTests, this.db);
    }
    // The environment chain reads a default only once `ENV` is bound.
    emitDefaultReadFacts(factSourceOf(this.db), this.parameterDefaults);
  }

  /** States what each class body declares, in file order, the way the classes' facts expect it. */
  private stateClassBodies(associations: AssociationBinder): void {
    if (this.classBodies.length === 0) {
      return;
    }
    const source = rubyFactSource(this.db);
    askedAhead(() => askClassBodies(this.db, this.parsed), undefined);
    const stateFile = ({ file, root }: EvaluatedFile): void => {
      const bodies = classBodiesIn(
        this.db,
        file,
        root,
        this.classBodies,
        source,
      );
      associations.bindAssociations(
        file,
        associationsOf(bodies, this.inflections),
      );
      for (const [classKey, methods] of definedMethodsOf(bodies)) {
        for (const method of methods) {
          emitDefinedMethod(this.db, classKey, method, lambdaKey(file, method));
        }
        // The reach walk enters a class method by name. A test block runs
        // only as its test, so the walk starts there and nothing calls it.
        this.definedMethods.set(
          classKey,
          methods.filter((method) => method.defines === "singleton"),
        );
      }
      emitClassCallbacks(this.db, bodies);
    };
    for (const one of this.parsed) {
      this.skipped.read(one.file, () => stateFile(one), undefined);
    }
  }
}

/** One parsed file and the packs a run over it would load. */
export interface FileFactsOptions {
  file: string;
  root: RbNode;
  packs: readonly RubyPack[];
  /** The project's Gemfile.lock, for a pack entry that applies from a version of a gem. */
  lock?: GemfileLock | null;
}

/**
 * The facts for a single parsed file, with the evaluator bound to them,
 * for a caller with one file and no project, such as a pack's tests. The
 * rules need facts to work out what built a receiver. A project run emits
 * the same facts for every file at once, so a name defined in another
 * file resolves there but not here.
 */
export function factsForFile(options: FileFactsOptions): Database {
  const facts = new RunFacts(
    new Database(),
    options.packs,
    options.lock ?? null,
  );
  facts.addFile(options.file, options.root);
  facts.finish();
  return facts.db;
}

/**
 * One file read on its own, as `factsForFile` states it with no pack, as
 * the module ops a declared reader asks. A pack that reads a file the
 * walk does not, such as a routes file, reads it through these. With a
 * `setting`, the ops also say which files the code loads.
 */
export function moduleOpsForFile(
  file: string,
  setting?: FolderSetting,
): ModuleOps {
  const { root, db } = readAlone(file);
  const source = rubyFactSource(db);
  return rubyModuleOps(
    root,
    file,
    db,
    setting === undefined
      ? source
      : { ...source, ...loadedFilesOf(db, loadReaderOf(db, file, setting)) },
  );
}

/** What `filesAddedTo` gives for one file read on its own. */
export function filesAddedInFile(
  file: string,
  list: NamedFileList,
  setting: FolderSetting,
): readonly string[] | null {
  const { root, db } = readAlone(file);
  return filesAddedTo(list, root, loadReaderOf(db, file, setting));
}

function readAlone(file: string): { root: RbNode; db: Database } {
  const root = parseRubySync(fs.readFileSync(file, "utf8")).rootNode;
  return { root, db: factsForFile({ file, root, packs: [] }) };
}

/** A unit's record while the run that will store it is still going. */
type UnitDraft = { -readonly [K in keyof StoredUnit]: StoredUnit[K] };

/** A file's load-time unit's record while the run is still going. */
type ModuleDraft = { -readonly [K in keyof StoredModule]: StoredModule[K] };

/**
 * An entry for the summary list, added once the walk has run: a unit
 * still to assemble, with the seed key the walk finishes its effect list
 * from; a summary that was complete when it was built; or a summary an
 * earlier run stored, already assembled and placed.
 */
type Discovered =
  | {
      /** The file whose discovery found it, which can differ from the one it is written in. */
      readonly file: string;
      /** Runs only for a unit that is reported. Few files do anything when they load, and reading what one does takes time. */
      readonly read: () => RawCodeStructure;
      readonly seedKey: string | null;
      /** Set for a unit to report only when the walk reached a project method from it. */
      readonly onlyIfItReaches?: boolean;
      /** The record to fill in with the finished summary, when a cache is recording. */
      readonly draft?: UnitDraft | ModuleDraft;
    }
  | { readonly summary: BehavioralSummary }
  | {
      readonly replayed: BehavioralSummary | null;
      readonly seedKey: string | null;
      readonly onlyIfItReaches?: boolean;
    };

/** What a file does as it loads. The calls go on the branch, as a reached method's do, so the walk can place them. */
function moduleInitUnit(options: {
  name: string;
  file: string;
  range: Range;
  effects: Effect[];
  calls: RawEffect[];
}): RawCodeStructure {
  const raw = moduleInitStructure({
    name: options.name,
    file: options.file,
    range: options.range,
    effects: options.effects,
  });
  const branch = raw.branches[0];
  if (branch !== undefined) {
    branch.effects = options.calls;
  }
  return raw;
}

/**
 * What tells a unit apart from one an earlier file's discovery already
 * reported: where the body is written, the name it is reported under,
 * and the boundary it reaches. The boundary is part of it because one
 * body can be several units: an action two controllers inherit, or a
 * client call that reaches a different route under each construction of
 * its class.
 *
 * The cache stores this, so the boundary is a hash. With its text, a token
 * in a route would be hidden in the stored one only, and no longer match.
 */
function discoveredAs(raw: RawCodeStructure): string {
  const reported = raw.identity.exportPath?.join(".") ?? raw.identity.name;
  const boundary =
    raw.boundaryBinding === null ? "" : hashOfBoundary(raw.boundaryBinding);
  return `${raw.identity.file}::${reported}::${raw.identity.range.start}::${boundary}`;
}

/** A request with no path has no key, and its label still keeps a GET and a POST one method sends apart. */
function hashOfBoundary(binding: BoundaryBinding): string {
  return createHash("sha256")
    .update(boundaryKey(binding) ?? displayLabel(binding))
    .digest("hex")
    .slice(0, 16);
}

/**
 * Whether replaying a file's stored units drops the same duplicates the
 * stored run dropped. A unit that run dropped as a duplicate and that no
 * earlier file claims this time has no stored summary, so the file is
 * discovered again instead.
 */
function replaysCleanly(
  units: readonly StoredUnit[],
  discovered: ReadonlySet<string>,
): boolean {
  const seen = new Set<string>();
  for (const unit of units) {
    const duplicate = discovered.has(unit.dedup) || seen.has(unit.dedup);
    if (!unit.kept && !duplicate) {
      return false;
    }
    if (!duplicate) {
      seen.add(unit.dedup);
    }
  }
  return true;
}

/** The cache a run reads and writes, set up once for the run. */
interface RunCache {
  readonly timer: Timer;
  readonly cacheDir: string | null;
  readonly layer: CacheLayer<RubyFileRecord>;
  readonly input: CacheInput;
}

/** An earlier run's entry, when this run can replay parts of it. */
interface Previous {
  readonly plan: PartialPlan<RubyFileRecord>;
  readonly records: ReadonlyMap<string, RubyFileRecord>;
}

/** The files a run walks: the ones it was given, then the packs' boot templates. */
interface WalkedFiles {
  readonly files: string[];
  /** The walked files read as the Ruby in their ERB tags. */
  readonly templates: ReadonlySet<string>;
}

/**
 * Adds the templates the packs say the library renders at boot to the
 * files the run walks. A boot template's tags run when the app loads, so
 * the walk reads it the way it reads a file under `config/initializers`.
 */
function walkedFilesOf(
  options: ExtractRubyOptions,
  tallies: ReadonlyMap<string, PackTally>,
): WalkedFiles {
  const given = new Set(options.files);
  const root = runRootOf(options);
  const listed = options.packs.flatMap((pack) =>
    runPackHook(
      tallies.get(pack.name),
      { pack: pack.name, hook: "bootTemplates", file: root },
      () => pack.bootTemplates?.() ?? [],
      [],
    ),
  );
  const templates = [...new Set(listed)]
    .filter((file) => !given.has(file))
    .sort();
  return {
    files: [...options.files, ...templates],
    templates: new Set(templates),
  };
}

/** The Ruby a file runs: its text, or the code in its tags for a boot template. */
function rubySourceOf(
  absPath: string,
  templates: ReadonlySet<string>,
): string | null {
  if (!fs.existsSync(absPath)) {
    return null;
  }
  const text = fs.readFileSync(absPath, "utf8");
  return templates.has(absPath) ? rubyInErbTemplate(text) : text;
}

export async function extractRubyProject(
  options: ExtractRubyOptions,
): Promise<ExtractRubyResult> {
  // The hooks that pick the walked files and build the key run before any
  // try at the run has tallies of its own, so their failures are kept here
  // and each try starts from them.
  const beforeLookup = createPackTallies(options.packs);
  const walked = walkedFilesOf(options, beforeLookup);
  const timer = options.onTiming !== undefined ? createTimer() : noopTimer();

  const cacheDir = adapterStamp.declineWhenRunFromSource(
    options.cacheDir === null
      ? null
      : (options.cacheDir ??
          (options.projectRoot !== undefined
            ? extractionCacheDirFor(options.projectRoot)
            : null)),
  );
  const layer = createCacheLayer<RubyFileRecord>(cacheDir, options);
  const lock = projectGemfileLock(summaryRootOf(options));
  const packsDigest = `${adapterStamp.packsDigest(
    options.packs.map((pack) =>
      pack.version !== undefined
        ? { name: pack.name, version: pack.version }
        : { name: pack.name },
    ),
  )}|${extractionConfigStamp({
    gapHandling: options.gapHandling,
    workspaceRoot: options.workspaceRoot,
    projectRoot: options.projectRoot,
    modules: settleRubyModules(options.modules),
  })}|${lockedVersionsStamp(options.packs, lock)}`;
  const input: CacheInput = {
    files: cacheDir === null ? [] : walked.files,
    adapterPacksDigest:
      cacheDir === null
        ? packsDigest
        : runDigest(packsDigest, options.packs, walked.files, {
            asStored: storedPathsOfRun(walked.files[0]).paths.keyText,
            tallies: beforeLookup,
            root: runRootOf(options),
          }),
  };
  const lookup = await timer.timeAsync("cache.lookup", () =>
    layer.lookup(input),
  );
  // The cache stores summaries before their wrappers are composed, so a
  // stored route stays its own, and every path composes on the way out.
  const composed = (stored: readonly BehavioralSummary[]) =>
    composeUnits(stored, {
      gapHandling: options.gapHandling ?? "permissive",
    });
  if (lookup.kind === "hit") {
    options.onCacheDiagnostic?.(lookup.diagnostic);
    options.onTiming?.(timer.report());
    return {
      summaries: composed(lookup.summaries),
      facts: new Database(),
      unread: lookup.unread,
    };
  }

  const plan =
    lookup.diagnostic.missReason === "files-changed"
      ? await timer.timeAsync("cache.plan", () => layer.plan(input))
      : null;
  if (plan !== null && plan.changed.size === 0 && plan.removed.size === 0) {
    // Stamps moved but every content hash matched: a touch, not an edit.
    // Writing the entry again lets the next run hit on stats alone.
    try {
      await layer.write(
        input,
        plan.allSummaries(),
        plan.unread,
        plan.attribution(),
      );
    } catch {
      // A failed refresh costs the next run a rehash, nothing more.
    }
    options.onCacheDiagnostic?.({ kind: "hit" });
    options.onTiming?.(timer.report());
    return {
      summaries: composed(plan.allSummaries()),
      facts: new Database(),
      unread: plan.unread,
    };
  }

  const cache: RunCache = { timer, cacheDir, layer, input };
  // A run that claims sub-units stores no records, so it is never replayed in part.
  const records =
    plan === null || claimsSubUnits(options.packs)
      ? null
      : recordsToReplay<RubyFileRecord>(plan.roots);
  const parses = options.keptParses ?? keptRubyParses();
  const readFiles = (previous: Previous | null): Promise<ExtractRubyResult> =>
    withoutFailedFiles(options.skipFailedFiles === true, (skipped) =>
      runRuby(
        { ...options, keptParses: parses },
        walked,
        cache,
        previous,
        beforeLookup,
        lock,
        skipped,
      ),
    );
  if (plan !== null && records !== null) {
    try {
      return await readFiles({ plan, records });
    } catch (error) {
      if (!(error instanceof ReplayFailed)) {
        throw error;
      }
    }
  }
  options.onCacheDiagnostic?.(lookup.diagnostic);
  return readFiles(null);
}

/** A stored seed with its node found again in this run's trees. */
function seedFromStored(
  seed: StoredSeed,
  nodeOf: (key: string) => RbNode | null,
): Seed {
  const node = nodeOf(seed.key);
  if (node === null) {
    throw new ReplayFailed(seed.key);
  }
  return {
    key: seed.key,
    file: seed.file,
    node,
    enclosingQualifiedName: seed.enclosingQualifiedName,
  };
}

function addForSeed(
  bySeed: Map<string, BehavioralSummary[]>,
  seedKey: string,
  summary: BehavioralSummary,
): void {
  bySeed.set(seedKey, [...(bySeed.get(seedKey) ?? []), summary]);
}

/**
 * The directory a summary's id measures its file from. The CLI shortens
 * `location.file` to it after the run, so an id written from the longer
 * path would not match, and which files are test code is read from it
 * too, so the facts and pairing agree on them.
 */
function summaryRootOf(options: ExtractRubyOptions): string | undefined {
  return options.projectRoot ?? options.workspaceRoot;
}

async function runRuby(
  options: ExtractRubyOptions & { keptParses: KeptRubyParses },
  walked: WalkedFiles,
  cache: RunCache,
  previous: Previous | null,
  beforeLookup: ReadonlyMap<string, PackTally>,
  lock: GemfileLock | null,
  skipped: SkippedFiles,
): Promise<ExtractRubyResult> {
  const { timer, cacheDir } = cache;
  const files = walked.files.filter((file) => !skipped.has(file));
  const db = new Database();
  const summaryRoot = summaryRootOf(options);
  if (summaryRoot !== undefined) {
    readTestFilesFrom(db, summaryRoot);
  }
  let summaries: BehavioralSummary[] = [];
  const gapHandling = options.gapHandling ?? "permissive";
  // With a cache, every question, every read of another file and every hook
  // that throws is charged to the discovery or the scan it happened in. A
  // run whose packs claim sub-units keeps only its whole result.
  const ledger =
    cacheDir === null || claimsSubUnits(options.packs)
      ? null
      : new DependencyLedger(
          files,
          storedPathsOfRun(walked.files[0]).paths.keyText,
        );
  const tallies = createPackTallies(options.packs, beforeLookup, () =>
    ledger?.hookThrew(),
  );
  const log = ledger === null ? null : new FactLog(db, ledger, RUBY_PROGRAM);
  if (ledger !== null) {
    observeDemand(db, ledger);
  }
  // One cache for the run, so a class that is both an input file and the
  // target of a wiring keyword is parsed once.
  const parses = options.keptParses;
  const trees = createFileCache(
    (source, absPath) => parses.parse(absPath, source, parseRubyRoot),
    // A class in a file left out of the run is one the run can't find.
    (absPath) =>
      skipped.has(absPath) ? null : rubySourceOf(absPath, walked.templates),
  );
  const fileCache = ledger === null ? trees : watchFileCache(trees, ledger);

  // Facts are emitted for every file before discovery starts, because the
  // storage recognizer asks during discovery which file defines a constant.
  const facts = new RunFacts(db, options.packs, lock, skipped);
  const { parsed, bodyBlocks, definedMethods } = facts;
  const stateFile = async (file: string): Promise<void> => {
    const root = await trees.get(file);
    if (root !== null) {
      if (previous?.plan.changed.has(file) === false) {
        useStoredNames(root.tree, previous.records.get(file)?.names ?? null);
      }
      log?.startFile();
      facts.addFile(file, root);
      log?.endFile(file);
    }
  };
  for (const file of files) {
    await timer.timeAsync("parse", () =>
      skipped.readAsync(file, () => stateFile(file), undefined),
    );
  }
  // A file read later in the run for its constants is parsed through the
  // same holder, so letting go of the rest now frees only last run's trees.
  parses.keepOnly(walked.files);
  skipped.startAgainIfAnyThrew();
  const rootsByFile = new Map(parsed.map(({ file, root }) => [file, root]));
  const dynamicNames = timer.time("discover", () => {
    log?.startJoined();
    facts.finish();
    skipped.startAgainIfAnyThrew();
    const names = readDynamicNames(db, rootsByFile);
    if (ledger !== null) {
      settleEnvironmentReads(factSourceOf(db));
    }
    log?.endJoined();
    return names;
  });
  const watchedNames =
    ledger === null ? dynamicNames : watchDynamicNames(dynamicNames, db);
  const subUnits = startSubUnits(db, options.packs, tallies);

  const loaderPatterns = options.packs.flatMap((pack) => pack.loaders ?? []);
  const pooled = pooledStorage(options.packs, tallies);
  const storage = pooled === null ? undefined : { facts: db, ...pooled };
  const jobDeclarations = jobDeclarationsIn(options.packs);
  const jobs =
    jobDeclarations.length > 0
      ? { facts: db, declarations: jobDeclarations }
      : undefined;
  const inheritedMethods = inheritedMethodsIn(options.packs);
  const declaredModules = settleRubyModules(options.modules);
  const plainContext = await timer.timeAsync("discover", () =>
    buildReachContext(
      parsed,
      db,
      bodyBlocks,
      watchedNames,
      loaderPatterns,
      definedMethods,
    ),
  );
  const reachContext =
    ledger === null ? plainContext : watchReachContext(plainContext);
  const libraryExceptions = libraryExceptionsOfRun(options.packs);
  const exceptions = new RunExceptions(
    reachContext.ancestries,
    Object.assign(
      {},
      ...options.packs.map((pack) => pack.libraryExceptions ?? {}),
      libraryExceptions ?? {},
    ),
  );
  bindRunExceptions(db, exceptions);
  bindCallsThatRaise(db, {
    files: parsed,
    methods: () =>
      [...reachContext.definitions.values()].map(({ node }) => node),
    calleeOf: (call, file) => functionCalledAt(call, file, reachContext),
  });
  // Facts keep the absolute path because they are joined on it. Only a
  // summary's `location.file` is shortened.
  const displayPathOf = (file: string): string =>
    options.workspaceRoot !== undefined
      ? path.relative(options.workspaceRoot, file)
      : file;

  const changesSince =
    previous === null
      ? null
      : changesBetween(previous.plan, previous.records, files);
  const reuse =
    previous === null ||
    changesSince === null ||
    log === null ||
    ledger === null
      ? null
      : timer.time("cache.plan", () => {
          const changes = replayChanges({
            files: parsed.map(({ file }) => file),
            plan: changesSince,
            records: previous.records,
            ledger,
            log,
            lookAgain: lookAgainIn(plainContext, dynamicNames, options.packs),
          });
          return rubyEntryReuse(
            previous.records,
            changesSince.changed,
            changes,
          );
        });
  const nodeOf = (key: string): RbNode | null =>
    rubyNodeOfKey(rootsByFile, key);

  const seeds: Seed[] = [];
  const seedKeys = new Set<string>();
  const summariesBySeed = new Map<string, BehavioralSummary[]>();
  const discovered = new Set<string>();
  // Units are assembled after the walk, in discovery order, because a body's
  // effect list is not final until the walk decides which of its
  // no-argument calls are property reads.
  const found: Discovered[] = [];
  const discoveries = new Map<string, FileDiscovery>();
  const charges = new Map<string, Dependencies>();
  // More of a file's own work, after other files' work has run in between.
  const charged = <T>(file: string, work: () => T): T => {
    const charge = charges.get(file);
    if (ledger === null || charge === undefined) {
      return work();
    }
    return ledger.charging(charge, () => {
      forgetEvaluations(db);
      return work();
    });
  };

  for (const { file, root } of parsed) {
    const displayPath = displayPathOf(file);
    // A file's top-level statements run when it loads, so they are a seed
    // for the walk like any method.
    const moduleKey = nodeId(file, root);
    const moduleSeed: Seed = {
      key: moduleKey,
      file,
      node: root,
      enclosingQualifiedName: null,
    };

    const record = reuse?.discoveryOf(file);
    if (record !== undefined && replaysCleanly(record.units, discovered)) {
      discoveries.set(file, record);
      for (const unit of record.units) {
        if (discovered.has(unit.dedup)) {
          continue;
        }
        discovered.add(unit.dedup);
        tallyUnit(tallies, unit.recognition);
        found.push({
          replayed: unit.summary ?? null,
          seedKey: unit.seed?.key ?? null,
        });
        if (unit.seed !== undefined && !seedKeys.has(unit.seed.key)) {
          seedKeys.add(unit.seed.key);
          seeds.push(seedFromStored(unit.seed, nodeOf));
        }
      }
      seedKeys.add(moduleKey);
      seeds.push(moduleSeed);
      found.push({
        replayed: record.module.summary,
        seedKey: moduleKey,
        onlyIfItReaches: record.module.onlyIfItReaches,
      });
      continue;
    }

    const charge = noDependencies();
    // A unit whose body is a method, such as a graphql-ruby field's
    // resolver, reports that method here as a starting point for the walk.
    const seedByRaw = new Map<RawCodeStructure, ReachSeed>();
    const onReachSeed = (raw: RawCodeStructure, seed: ReachSeed): void => {
      seedByRaw.set(raw, seed);
    };
    const discover = async (): Promise<RawCodeStructure[]> => [
      ...(await discoverUnits(root, {
        packs: options.packs,
        filePath: displayPath,
        absoluteFile: file,
        cache: fileCache,
        ...(storage === undefined ? {} : { storage }),
        ...(jobs === undefined ? {} : { jobs }),
        inheritedMethods,
        bodyBlocks,
        dynamicNames: watchedNames,
        exceptions,
        displayPathOf,
        facts: db,
        onReachSeed,
        sharedGroups: facts.sharedGroups,
        classTests: facts.classTests,
        tallies,
      })),
      ...moduleExportUnits(root, file, {
        modules: declaredModules,
        ...(storage === undefined ? {} : { storage }),
        ...(jobs === undefined ? {} : { jobs }),
        inheritedMethods,
        bodyBlocks,
        dynamicNames: watchedNames,
        exceptions,
        displayPathOf,
        facts: db,
        onReachSeed,
      }),
      ...declaredDiscoveryUnits(root, file, {
        packs: options.packs,
        ...(storage === undefined ? {} : { storage }),
        ...(jobs === undefined ? {} : { jobs }),
        inheritedMethods,
        bodyBlocks,
        dynamicNames: watchedNames,
        exceptions,
        displayPathOf,
        facts: db,
        onReachSeed,
        tallies,
      }),
    ];
    const readAtLoad = () => stdlibReads(root, db).map((one) => one.effect);
    const readUnits = async () => {
      const rawUnits = await timer.timeAsync("discover", () =>
        ledger === null
          ? discover()
          : ledger.chargingAsync(charge, () => {
              forgetEvaluations(db);
              ledger.readFile(file);
              return discover();
            }),
      );
      const loadTimeReads = timer.time("discover", () =>
        ledger === null ? readAtLoad() : ledger.charging(charge, readAtLoad),
      );
      return { rawUnits, loadTimeReads };
    };
    const read = await skipped.readAsync(file, readUnits, null);
    if (read === null) {
      // The record keeps the file's facts, so work that read them is reused.
      discoveries.set(file, {
        discovery: { files: "", values: "", checks: [] },
        units: [],
        module: { seedKey: moduleKey, summary: null, onlyIfItReaches: true },
      });
      continue;
    }

    const { rawUnits, loadTimeReads } = read;
    charges.set(file, charge);
    const units: UnitDraft[] = [];
    for (const raw of rawUnits) {
      const dedup = discoveredAs(raw);
      const duplicate = discovered.has(dedup);
      const seed = seedByRaw.get(raw);
      const seedKey = seed === undefined ? null : nodeId(seed.file, seed.node);
      const recognition = raw.boundaryBinding?.recognition;
      units.push({
        dedup,
        kept: !duplicate,
        ...(recognition === undefined ? {} : { recognition }),
        ...(seed === undefined || seedKey === null
          ? {}
          : {
              seed: {
                key: seedKey,
                file: seed.file,
                enclosingQualifiedName: seed.enclosingQualifiedName,
              },
            }),
      });
      // A filter on a base class is discovered again for every controller
      // that inherits it, but it is one method and gets one summary.
      if (duplicate) {
        continue;
      }
      discovered.add(dedup);
      tallyUnit(tallies, recognition);
      found.push({
        file,
        read: () => raw,
        seedKey,
        draft: units[units.length - 1],
      });
      if (seed !== undefined && seedKey !== null && !seedKeys.has(seedKey)) {
        seedKeys.add(seedKey);
        seeds.push({
          key: seedKey,
          file: seed.file,
          node: seed.node,
          enclosingQualifiedName: seed.enclosingQualifiedName,
        });
      }
    }

    seedKeys.add(moduleKey);
    seeds.push(moduleSeed);
    const moduleDraft: ModuleDraft = {
      seedKey: moduleKey,
      summary: null,
      onlyIfItReaches: loadTimeReads.length === 0,
    };
    found.push({
      file,
      read: () =>
        moduleInitUnit({
          name: path.basename(displayPath),
          file: displayPath,
          range: rangeOf(root),
          effects: loadTimeReads,
          calls: charged(file, () =>
            moduleScopeInvocationEffects(
              root,
              inheritedMethods,
              EVERY_ARGLESS_CALL,
              db,
            ),
          ),
        }),
      seedKey: moduleKey,
      onlyIfItReaches: moduleDraft.onlyIfItReaches,
      draft: moduleDraft,
    });
    if (ledger !== null) {
      // `charges` fills in the rest when the entry is written, since the
      // calls a file makes as it loads are charged to it after the walk.
      discoveries.set(file, {
        discovery: { files: "", values: "", checks: [] },
        units,
        module: moduleDraft,
      });
    }
  }

  // One gap unit per controllerActions pattern with routing it could not
  // read, built once here instead of once per controller.
  for (const pack of options.packs) {
    for (const pattern of pack.discovery) {
      if (pattern.type !== "controllerActions") {
        continue;
      }
      const gaps = runPackHook(
        tallies.get(pack.name),
        { pack: pack.name, hook: "routingGaps", file: pattern.routesFile },
        () => pattern.routingGaps?.() ?? [],
        [],
      );
      if (gaps.length === 0) {
        continue;
      }
      const summary = timer.time("summarize", () =>
        assembleSummary(routingGapUnit(pattern, gaps), { gapHandling }),
      );
      // This unit reports routes the adapter could not read. Its one
      // empty branch would otherwise score high.
      summary.confidence = {
        source: "inferred_static",
        level: "low",
        reason:
          "it lists routes the routes file declares in a way suss could not read",
      };
      found.push({ summary });
    }
  }

  const classTests = facts.classTests;
  const reached = await timer.timeAsync("summarize", () =>
    reachedFunctions(seeds, {
      context: reachContext,
      displayPathOf,
      ...(libraryExceptions === undefined ? {} : { libraryExceptions }),
      ...(storage === undefined ? {} : { storage }),
      ...(jobs === undefined ? {} : { jobs }),
      inheritedMethods,
      bodyBlocks,
      runFacts: db,
      dynamicNames: watchedNames,
      exceptions,
      gapHandling,
      examples: exampleReads(
        testPatternsIn(options.packs),
        db,
        facts.sharedGroups,
        classTests === undefined
          ? null
          : (node, file) => classTests.runOf(node, file),
      ),
      ...(reuse === null ? {} : { replay: new WalkReplay(reuse, rootsByFile) }),
      ...(ledger === null ? {} : { ledger }),
      ...(subUnits === null ? {} : { claimsIn: db }),
      skipped,
    }),
  );
  // A file whose load-time work is all in calls the walk could not follow
  // still gets a unit, so those calls are listed somewhere.
  const reachesOrRecordsAStop = (seedKey: string): boolean =>
    reached.followedKeys.has(seedKey) ||
    (gapHandling !== "silent" && reached.stopsByKey.has(seedKey));
  const assembledHere = new Set<BehavioralSummary>();
  const toStore: {
    summary: BehavioralSummary;
    draft: UnitDraft | ModuleDraft;
  }[] = [];
  let summariesReused = 0;
  for (const entry of found) {
    if ("summary" in entry) {
      summaries.push(entry.summary);
      continue;
    }
    const { seedKey } = entry;
    if (
      entry.onlyIfItReaches === true &&
      (seedKey === null || !reachesOrRecordsAStop(seedKey))
    ) {
      continue;
    }
    if ("replayed" in entry) {
      if (entry.replayed === null) {
        throw new ReplayFailed(seedKey ?? "");
      }
      const summary = copyOfSummary(entry.replayed);
      summariesReused += 1;
      summaries.push(summary);
      if (seedKey !== null) {
        addForSeed(summariesBySeed, seedKey, summary);
      }
      continue;
    }
    const assemble = (): BehavioralSummary => {
      const raw = entry.read();
      if (seedKey !== null) {
        dropPropertyReads(raw, reached.propertyReadsByKey.get(seedKey));
      }
      return assembleSummary(raw, { gapHandling });
    };
    const summary = timer.time("summarize", () =>
      skipped.read(entry.file, assemble, null),
    );
    if (summary === null) {
      continue;
    }

    summaries.push(summary);
    assembledHere.add(summary);
    if (entry.draft !== undefined) {
      toStore.push({ summary, draft: entry.draft });
    }
    if (seedKey !== null) {
      addForSeed(summariesBySeed, seedKey, summary);
    }
  }
  // The walk started from each claimed block, so a sub-unit's calls are
  // placed below the way a discovered unit's are.
  if (subUnits !== null) {
    const reading: SubUnitReading = {
      registry: subUnits,
      facts: db,
      exceptions,
      displayPathOf,
      storage,
      jobs,
      inheritedMethods,
      gapHandling,
      propertyReadsByKey: reached.propertyReadsByKey,
    };
    const built = timer.time("summarize", () =>
      [...summariesBySeed, ...reached.summariesByKey].flatMap((parent) =>
        skipped.read(
          fileOfKey(parent[0]),
          () => subUnitSummaries([parent], reading),
          [],
        ),
      ),
    );
    for (const { key, summary } of built) {
      summaries.push(summary);
      assembledHere.add(summary);
      addForSeed(summariesBySeed, key, summary);
    }
  }

  for (const [key, owners] of summariesBySeed) {
    for (const summary of owners) {
      // A replayed summary was placed by the run that stored it.
      if (!assembledHere.has(summary)) {
        continue;
      }
      if (gapHandling !== "silent") {
        summary.gaps.push(
          ...(reached.stopsByKey.get(key) ?? []).map(unfollowedCallGap),
        );
      }
      placeCalls(summary, reached.targetsByKey.get(key));
      placeArgTargets(summary, reached.argTargetsByKey.get(key));
      placePossibleCalls(summary, reached.possibleTargetsByKey.get(key));
      placeCalleeParameters(summary, reached.parameterCallsByKey.get(key));
      placeReceiverClasses(summary, reached.receiverClassesByKey.get(key));
    }
  }
  if (ledger !== null) {
    for (const { summary, draft } of toStore) {
      draft.summary = copyOfSummary(summary);
    }
  }
  if (gapHandling !== "silent") {
    recordParameterGaps(
      reached.parameterCallsByKey,
      summariesBySeed,
      reached.passedPositions,
    );
  }
  summaries.push(...reached.summaries);
  const exits = parsed.flatMap(({ file, root }) =>
    skipped.read<FileExits[]>(
      file,
      () => [{ file, sites: exitSites(root) }],
      [],
    ),
  );
  // Nothing after this reads one file's code, so no more files join these.
  summaries = skipped.leftFrom(summaries, displayPathOf);
  summaries.push(
    ...runtimeEnvReadMarkers(
      [
        {
          recognition: RUBY_ENV_RECOGNITION,
          names: RUBY_RUNTIME_ENV_VARS,
        },
        ...options.packs.flatMap((pack) =>
          pack.runtimeEnvVars === undefined
            ? []
            : [{ recognition: pack.name, names: pack.runtimeEnvVars }],
        ),
      ],
      [".rb"],
      summaries,
    ),
  );

  // An under-question given up on its budget depends on how much the run
  // asked before it, which a replay changes, so such a run starts over.
  const spend = underQuestionSpend(db);
  const overBudget = spend.abandoned + spend.skipped > 0;
  if (overBudget && reuse !== null) {
    throw new ReplayFailed("");
  }

  // Ruby has no import statement, so a file's dependencies are the
  // `require_relative` lines and the constants other files in the run define.
  const dependencies = importedFilesByFile(db, displayPathOf);
  stampModuleImports(summaries, (file) => dependencies.get(file) ?? []);
  stampModules(summaries, declaredModules, options.workspaceRoot);
  const readByRun = new RunReads();
  stampRubyServedBeside(
    summaries,
    options.packs,
    (name) => tallies.get(name),
    readByRun,
  );
  const routings = options.packs
    .flatMap((pack) => pack.discovery)
    .flatMap((pattern) => routingReadsOf(pattern) ?? []);
  for (const routing of routings) {
    readByRun.include(routing);
  }

  for (const summary of summaries) {
    const absoluteFile =
      options.workspaceRoot === undefined
        ? summary.location.file
        : path.resolve(options.workspaceRoot, summary.location.file);
    summary.identity.id = summaryIdFromParts({
      workspace: undefined,
      file:
        summaryRoot === undefined
          ? absoluteFile
          : path.relative(summaryRoot, absoluteFile),
      name: summary.identity.name,
      exportPath: summary.identity.exportPath,
    });
  }
  writeOrdinals(summaries, writtenFunctions(plainContext, displayPathOf));
  disambiguateSummaryIds(summaries);
  linkCallsToSummaries(summaries);
  const composed = timer.time("summarize", () => {
    // Before the cache write and over every summary, reused ones included:
    // only a run with every file unchanged serves the stored marks.
    markExitCodeFunctions(summaries, exits, db, options.workspaceRoot);
    return composeUnits(summaries, { gapHandling });
  });

  const walkedFiles = new Map(
    parsed.map(({ file }) => [displayPathOf(file), file]),
  );
  const unread = runUnreadOf({
    tallies,
    filesSkipped: skipped.list(),
    functionsUnread: routings.flatMap((one) => one.functionsUnread ?? []),
    handlersNotFound: handlersNotFound(
      options.packs.map(({ name, declaredDiscovery }) => ({
        name,
        patterns: declaredDiscovery ?? [],
      })),
      summaries,
      {
        files: options.files,
        skipped,
        extensions: [".rb"],
        root: options.workspaceRoot,
      },
    ),
  });
  await timer.timeAsync("cache.write", async () => {
    // An empty result is not cached. A cache hit skips the stages that
    // explain an empty run, so a misconfigured project would keep getting
    // "0 summaries" with no reason given.
    if (cacheDir === null || summaries.length === 0) {
      return;
    }
    try {
      await cache.layer.write(cache.input, summaries, unread, {
        ...(log === null || ledger === null || overBudget
          ? { roots: [], owners: summaries.map(() => []) }
          : rubyAttribution({
              summaries,
              walkedFileOf: (locationFile) => walkedFiles.get(locationFile),
              discoveries,
              charges,
              reached,
              reuse,
              ledger,
              facts: log.stored(
                parsed.map(({ file }) => file),
                new Map(
                  [...(previous?.records ?? [])].map(([file, record]) => [
                    file,
                    record.facts,
                  ]),
                ),
                factsKeptFrom(
                  parsed.map(({ file }) => file),
                  changesSince,
                ),
              ),
              names: new Map(
                parsed.map(({ file, root }) => [
                  file,
                  namesToStore(file, root.tree),
                ]),
              ),
            })),
        readByRun,
      });
    } catch {
      // A failed cache write must not fail the extract.
    }
  });

  if (previous !== null && reuse !== null) {
    const libraryReused = [...reached.beforeGaps].filter(
      ([key, summary]) => reuse.walkOf(key)?.summary === summary,
    ).length;
    const filesReplayed = parsed.filter(
      ({ file }) => discoveries.get(file) === reuse.records.get(file),
    ).length;
    options.onCacheDiagnostic?.({
      kind: "partial",
      partial: {
        filesChanged: previous.plan.changed.size,
        filesRemoved: 0,
        rootsReused: filesReplayed,
        rootsReextracted: parsed.length - filesReplayed,
        rootsDeclined: 0,
        summariesReused: summariesReused + libraryReused,
      },
    });
  }

  options.onExtractionReport?.(
    buildRubyExtractionReport({
      packs: options.packs,
      tallies,
      filesWalked: walked.files.length,
      summaries: composed,
    }),
  );
  options.onTiming?.(timer.report());

  return { summaries: composed, facts: db, unread };
}

/** What one file's discovery found and depended on, replayed or done in this run. */
interface FileDiscovery {
  readonly discovery: StoredDependencies;
  readonly units: readonly StoredUnit[];
  readonly module: StoredModule;
}

/** Every file's record for the entry this run writes. */
function rubyAttribution(args: {
  /** What the entry stores: every summary, before wrappers are composed. */
  summaries: readonly BehavioralSummary[];
  walkedFileOf: (locationFile: string) => string | undefined;
  discoveries: ReadonlyMap<string, FileDiscovery>;
  /** What each file discovered in this run depended on, by the end of the run. */
  charges: ReadonlyMap<string, Dependencies>;
  reached: ReachedUnits;
  reuse: RubyEntryReuse | null;
  facts: ReadonlyMap<string, StoredFacts>;
  names: ReadonlyMap<string, StoredNames | null>;
  ledger: DependencyLedger;
}): CacheAttribution<RubyFileRecord> {
  const walkedByFile = walkRecordsByFile({
    scans: args.reached.scans,
    charges: args.reached.charges,
    beforeGaps: args.reached.beforeGaps,
    replayed: (key) => args.reuse?.walkOf(key),
    store: (dependencies) => args.ledger.store(dependencies),
    merge: mergeStoredDependencies,
  });

  const roots = [...args.discoveries].map(([file, found]) => {
    const charge = args.charges.get(file);
    return {
      path: file,
      cacheable: true,
      deps: [],
      claims: [],
      packs: [],
      meta: {
        discovery:
          charge === undefined ? found.discovery : args.ledger.store(charge),
        units: found.units,
        module: found.module,
        walked: walkedByFile.get(file) ?? [],
        facts: args.facts.get(file) ?? { own: "", joined: "" },
        names: args.names.get(file) ?? null,
      },
    };
  });
  return {
    roots,
    owners: ownersWhereWritten(args.summaries, args.walkedFileOf),
  };
}

const SKIPPED_DIRECTORIES = new Set(["vendor", "node_modules", "tmp", ".git"]);

/** Every `.rb` file under `root`, sorted, skipping vendored, temporary and VCS directories. `skipped` gets the folders the system didn't let suss list. */
export function findRubyFiles(
  root: string,
  skipped: SkippedFiles = new SkippedFiles(true),
): string[] {
  return skipped.filesUnder(root, ".rb", SKIPPED_DIRECTORIES);
}
