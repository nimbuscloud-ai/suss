// reachableClosure.ts: transitive-closure library discovery
//
// After pack-based discovery produces summaries for handlers, components,
// resolvers, and consumers, this pass walks the call graph from those
// summaries into the rest of the user's code. Every function reachable
// through a chain of static calls and `new`s becomes a `library`-kind summary
// with `boundaryBinding.recognition = "reachable"`, so readers can see
// the behaviour of internal orchestrators and helpers without the pack
// author having to enumerate them.
//
// Scope:
//   * Same-project only: declarations in node_modules or `.d.ts` files
//     are skipped. Package boundaries go through `packageExports` /
//     `packageImport`, not this pass.
//   * A call that takes its function out of a table or a map reaches
//     every function it may run, recorded as possible rather than as the
//     one it runs. `fns.map(f)` where `f` is a parameter isn't resolved.
//   * A call landing on an interface the project declares goes into the
//     class the construction site passed, or the one a factory built.
//   * Function-shaped declarations: FunctionDeclaration, ArrowFunction,
//     FunctionExpression, MethodDeclaration (as a module-level export),
//     and the constructor a `new` runs, which may be a base class's.
//   * One summary per function node: dedup against pack-produced
//     summaries to avoid double-coverage.

import {
  type CallExpression,
  type NewExpression,
  Node,
  type Project,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";

import {
  type BodyPlacements,
  functionCallBinding,
  normalizeCalleeText,
  placePossibleCalls,
  sameDeclarations,
  TargetPlacements,
} from "@suss/behavioral-ir";
import { Database, evaluate, lit, rule, variable } from "@suss/datalog";
import { assembleSummary, type ExtractorOptions } from "@suss/extractor";
import { keptVariants, plainKeyOf, variantKey } from "@suss/resolution";

import { extractCodeStructure, storeLookupsOf } from "../adapter.js";
import { lazyAddSourceFile } from "../bootstrap/lazyProjectInit.js";
import {
  createSourceFileLookup,
  type SourceFileLookup,
} from "../bootstrap/sourceFileLookup.js";
import {
  createDependencySink,
  recordReads,
  withDependencySink,
} from "../depTracking.js";
import { functionNameOrAnon } from "../discovery/graphqlShared.js";
import { resolveDefaultExportName } from "../discovery/namedExport.js";
import { functionValuesOf } from "../discovery/resolveValue.js";
import { startLineOf } from "../lines.js";
import { moduleInitName } from "../moduleInit.js";
import { noteFunctionUnread } from "../readFailure.js";
import {
  forEachInUnitBodyOfKinds,
  isModuleScopeStop,
} from "../walk/descent.js";
import {
  fileOfOffsetKey,
  offsetKeyFor,
  offsetKeyOf,
  spanOfOffsetKey,
} from "../walk/nodeKeys.js";
import { propertyNameOf } from "../walk/propertyName.js";
import { climbSyntax } from "../walk/unwrap.js";
import {
  bodiesReached,
  fromScanRecord,
  type ParameterCall,
  type RecordedScan,
  recordValidFrom,
  type ScanFindings,
  type ScanRecord,
} from "./closureRecords.js";
import {
  baseConstructorCalledAt,
  calleeRunBy,
  classAmong,
  constructionCallee,
  constructorCalledAt,
  firstArgumentHanded,
  functionAmong,
  functionMethodCall,
  functionTargetOf,
  type ReachableCandidate,
  resolveDecl,
} from "./functionBehind.js";
import {
  recordParameterGaps,
  servedParameterUse,
  servedSummariesByKey,
} from "./parameterGaps.js";
import {
  candidateOnReceiver,
  subclassPlace,
  type TsSubclass,
} from "./receiverClass.js";
import {
  followedPastSeveralWrites,
  readsRequiredProjectFile,
} from "./requiredMember.js";
import {
  replacedByUnits,
  type ServedRun,
  startsLeftUndescribed,
} from "./servedUnits.js";
import { readsVaryingModule, valuesInNoOrder } from "./severalWrites.js";
import { declarationsOf } from "./typeOrigins.js";
import {
  classifyStop,
  declarationsBehind,
  hasBody,
  isDeclaredShape,
  isInExternalCode,
  parameterIndexOf,
  type UnfollowedCall,
  type UnfollowedReason,
  unfollowedCallGap,
  worthRecording,
} from "./unfollowedCall.js";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";
import type {
  AccessRecognizer,
  InvocationRecognizer,
  PatternPack,
  TerminalPattern,
  UnitRecord,
  UnreadFunction,
} from "@suss/extractor";
import type { FunctionRoot } from "../conditions.js";
import type { DiscoveredUnit } from "../discovery/index.js";
import type { EveryUnitDeclarations } from "../everyUnit.js";
import type { DispatchedCall, ResolutionStore } from "../facts/store.js";
import type { Reads } from "../reads.js";

/**
 * What the closure pass leaves behind for the passes after it: the
 * `entry` and `calls` facts, and which unit key each summary got. The
 * rethrow pass reads the callee summaries through it, and the per-file
 * cache folds a callee's files into every entry that reaches it.
 */
export interface ClosureFacts {
  db: Database;
  unitKeyBySummary: Map<BehavioralSummary, string>;
  /**
   * When present, the closure records per scanned function the other
   * files its scan read, so the per-file cache can fold them into the
   * dependencies of every entry that reaches the function.
   */
  filesByKey?: Map<string, Set<string>>;
  /** When present, the closure puts here each function a pack's hook threw in while its summary was read. */
  keysHooksThrewIn?: Set<string>;
  /**
   * What an earlier run's scans found, for bodies whose file and
   * recorded files are unchanged. A body found here is not scanned.
   */
  previousScans?: ReadonlyMap<string, UnitRecord<ScanRecord>>;
  /** For each file served from the cache, the bodies its units start at. */
  servedStarts?: ReadonlyMap<string, readonly string[]>;
  /** The closure puts here the served summaries that a unit of this run replaces. */
  replaced?: ReadonlySet<BehavioralSummary>;
  /** The closure puts here the served files it walked again, for a function no unit describes any more. */
  walkedAgain?: ReadonlyMap<string, readonly string[]>;
  /** When present, the closure puts what each body's scan found here. */
  scans?: Map<string, RecordedScan>;
}

// ---------------------------------------------------------------------------
// The "reachable" pack: terminals and input mapping for library functions
// ---------------------------------------------------------------------------

/**
 * The three terminal shapes any function has, whatever pack discovered
 * it: a `return`, a `throw`, or falling off the end. The call-accounting
 * check classifies a call against these, since it reads arbitrary
 * source with no pack in front of it.
 */
export const GENERIC_TERMINALS: TerminalPattern[] = [
  { kind: "return", match: { type: "returnStatement" }, extraction: {} },
  { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
  {
    // Implicit fall-through at the end of a function body: covers
    // void-returning orchestrators that never write `return`.
    kind: "return",
    match: { type: "functionFallthrough" },
    extraction: {},
  },
];

const reachablePack: PatternPack = {
  name: "reachable",
  languages: ["typescript"],
  protocol: "in-process",
  discovery: [],
  terminals: GENERIC_TERMINALS,
  inputMapping: { type: "allPositional" },
};

/** Whether the closure wrote the summary for a function it reached, and no pack did for a unit. */
function isReachedUnit(summary: BehavioralSummary): boolean {
  return summary.identity.boundaryBinding?.recognition === reachablePack.name;
}

/** How a pack reads the status of a throw off its class. */
export type ThrownStatuses = Extract<
  NonNullable<TerminalPattern["extraction"]["statusCode"]>,
  { from: "constructor" }
>;

/**
 * The status each framework in the run sends for a thrown class it lists,
 * such as NestJS's 404 for `NotFoundException`, merged across the packs
 * whose throws produce the response. The fields of a thrown value a
 * framework sends, such as Express's `status`, are left to composition,
 * which knows which framework's route each call is in.
 */
export function thrownStatusesOf(
  frameworks: readonly PatternPack[],
): ThrownStatuses {
  const stated = frameworks.flatMap((pack) =>
    pack.terminals.flatMap((terminal) => {
      const status = terminal.extraction.statusCode;
      return terminal.kind === "throw" &&
        terminal.producesResponse === true &&
        status?.from === "constructor"
        ? [status]
        : [];
    }),
  );
  return {
    from: "constructor",
    codes: Object.assign({}, ...stated.map((one) => one.codes)),
    statusArgument: Object.assign(
      {},
      ...stated.map((one) => one.statusArgument),
    ),
    statusConstants: stated.flatMap((one) => one.statusConstants ?? []),
  };
}

/**
 * The reachable pack, reading the status of a throw of one of these
 * classes. A reached function does not serve the request itself, so the
 * throw stays a throw, and the status is the one sent if nothing catches
 * it on the way to the route.
 */
function reachablePackFor(
  thrownStatuses: ThrownStatuses | undefined,
): PatternPack {
  if (
    thrownStatuses === undefined ||
    Object.keys(thrownStatuses.codes).length === 0
  ) {
    return reachablePack;
  }
  return {
    ...reachablePack,
    terminals: GENERIC_TERMINALS.map((terminal) =>
      terminal.kind === "throw"
        ? { ...terminal, extraction: { statusCode: thrownStatuses } }
        : terminal,
    ),
  };
}

// ---------------------------------------------------------------------------
// Function-node identity
// ---------------------------------------------------------------------------

function nodeKey(func: FunctionRoot): string {
  return offsetKeyOf(func);
}

/**
 * The key a file's module scope is tracked under, which is the extent
 * its module-init summary already reports, so the two join without
 * either side knowing about the other.
 */
function moduleScopeKey(sourceFile: SourceFile): string {
  return offsetKeyFor(sourceFile.getFilePath(), {
    start: 0,
    end: sourceFile.getEnd(),
  });
}

// ---------------------------------------------------------------------------
// Callee resolution
// ---------------------------------------------------------------------------

/**
 * A function-shaped declaration we can follow into. Records the source
 * node (for dedup + extraction) and a display name (for `summary.identity.name`).
 */

/**
 * What one call site came to: a function to walk into, or a stop the
 * closure describes rather than drops. A stop still says where the
 * checker found the callee declared, when it found anything, so the
 * call can be told apart from one nothing declares.
 */
type CallOutcome =
  | { readonly kind: "followed"; readonly candidate: ReachableCandidate }
  | {
      /** A call that takes its function out of a table and may run any of these. */
      readonly kind: "possible";
      readonly candidates: readonly ReachableCandidate[];
      /** Set when an entry came to no function, so the call may run something not followed. */
      readonly stop?: UnfollowedCall;
    }
  | {
      readonly kind: "stopped";
      readonly stop: UnfollowedCall;
      readonly declaration: Node | null;
      /** Set for a `callerSupplied` stop: the parameter's index in `scanning`. */
      readonly parameterIndex?: number;
      /** The callee the resolution store is asked about before this is final. */
      readonly askStore?: Node;
    };

/** Where a call was declared, spelled the way a summary spells its unit. */
type CallTarget = NonNullable<
  Extract<Effect, { type: "invocation" }>["declaredAt"]
>;

function targetOf(node: Node): CallTarget {
  return {
    file: node.getSourceFile().getFilePath(),
    span: { start: node.getStart(), end: node.getEnd() },
  };
}

/** Where a reached function is declared, with the subclass it runs on when it inherits it. */
function placeOfCandidate(candidate: ReachableCandidate): CallTarget {
  const place = targetOf(candidate.func);
  return candidate.receiverClass === undefined
    ? place
    : { ...place, receiverClass: subclassPlace(candidate.receiverClass) };
}

/** The walk's key for a reached function, which is a variant's own when it runs on a subclass. */
function candidateKey(candidate: ReachableCandidate): string {
  const key = nodeKey(candidate.func);
  return candidate.receiverClass === undefined
    ? key
    : variantKey(key, subclassPlace(candidate.receiverClass));
}

/**
 * What a call comes to. `fn.call(self, a)` runs `fn`, so `fn` is resolved,
 * and a stop keeps the callee the way the call writes it.
 */
function resolveCallee(
  call: Node,
  calleeName: string,
  scan: ScanContext,
): CallOutcome | null {
  if (!Node.isCallExpression(call)) {
    return null;
  }
  const callee = calleeRunBy(call);
  const runName =
    callee === call.getExpression()
      ? calleeName
      : normalizeCalleeText(callee.getText());
  return resolveCalleeExpression(callee, { calleeName, runName }, scan);
}

/** The callee as the call writes it, which a stop records, and the text of the function it runs, which a followed summary takes when it has no name of its own. */
interface CalleeNames {
  calleeName: string;
  runName: string;
}

function resolveCalleeExpression(
  callee: Node,
  { calleeName, runName }: CalleeNames,
  scan: ScanContext,
): CallOutcome | null {
  if (Node.isSuperExpression(callee)) {
    const base = baseConstructorCalledAt(callee);
    return base === null ? null : { kind: "followed", candidate: base };
  }

  if (readsVaryingModule(callee)) {
    return {
      kind: "stopped",
      stop: { callee: calleeName, reason: "multipleSources" },
      declaration: null,
    };
  }
  // The stop classifier reads these too, so a call the walk refuses and a
  // call it describes as unfollowed are the same call.
  const declarations = declarationsOf(callee);
  if (
    declarations.length === 0 &&
    readsRequiredProjectFile(callee, scan.resolution)
  ) {
    const stop = { callee: calleeName, reason: "unsettledValue" } as const;
    return stopFor(callee, [], stop, scan);
  }
  const direct = functionAmong(declarations, runName);
  const onReceiver = candidateOnReceiver(callee, direct, {
    scanning: scan.scanning,
    runsOn: scan.receiverClass,
    resolution: scan.resolution,
  });
  if (onReceiver !== null) {
    return { kind: "followed", candidate: onReceiver };
  }
  if (direct !== null) {
    return { kind: "followed", candidate: direct };
  }

  // A call landing on an interface the project declares has no body to
  // walk into: the field was handed a class, or a factory built one.
  // Resolution says which, for the price of a module-graph walk.
  const resolveSources = scan.resolveCallableSources;
  if (
    resolveSources !== undefined &&
    Node.isPropertyAccessExpression(callee) &&
    declarations.some(isDeclaredShape)
  ) {
    if (scan.sourcesAsked !== undefined) {
      scan.sourcesAsked.asked = true;
    }
    const sources = resolveSources(callee, scan.reachedFrom);
    const only = sources.length === 1 ? sources[0] : undefined;
    const resolved = only === undefined ? null : resolveDecl(only, runName);
    if (resolved !== null) {
      return { kind: "followed", candidate: resolved };
    }
    if (sources.length > 1) {
      return {
        kind: "stopped",
        stop: { callee: calleeName, reason: "multipleSources" },
        declaration: declarationToReport(declarations, runName, scan),
      };
    }
  }

  const stopped = classifyStop(declarations, scan.scanning);
  const reason =
    stopped === "unsettledValue" && valuesInNoOrder(declarations).length > 0
      ? "multipleSources"
      : stopped;
  const parameterIndex =
    reason === "callerSupplied"
      ? parameterIndexOf(declarations, scan.scanning)
      : undefined;
  return stopFor(
    callee,
    declarations,
    { callee: calleeName, reason },
    scan,
    parameterIndex,
  );
}

/**
 * What `new Client()` comes to: the constructor it runs, or a stop when
 * nothing says which class it makes. A class the project writes with no
 * constructor anywhere in its chain runs nothing to follow, and neither
 * does `new this()`, which the receiver walk reads instead.
 */
function resolveConstruction(
  construction: NewExpression,
  scan: ScanContext,
): CallOutcome | null {
  const made = construction.getExpression();
  if (Node.isThisExpression(made)) {
    return null;
  }
  const ctor = constructorCalledAt(construction);
  if (ctor !== null) {
    return { kind: "followed", candidate: ctor };
  }
  const declarations = declarationsOf(made);
  if (classAmong(declarations) !== null) {
    return null;
  }
  const callee = constructionCallee(construction);
  return {
    kind: "stopped",
    stop: { callee, reason: constructionStop(made, declarations, scan) },
    declaration: declarationToReport(declarations, callee, scan),
  };
}

/**
 * Why a `new` of a value the walk could not settle stops there. A value
 * whose type is a dependency's class, as a model `mongoose.model()`
 * returns, runs nothing the project wrote, the same as `new Map()`.
 */
function constructionStop(
  made: Node,
  declarations: Node[],
  scan: ScanContext,
): UnfollowedReason {
  const reason = classifyStop(declarations, scan.scanning);
  if (reason !== "unsettledValue") {
    return reason;
  }
  const typed = made.getType().getSymbol()?.getDeclarations() ?? [];
  return typed.length > 0 &&
    typed.every((one) => isInExternalCode(one.getSourceFile()))
    ? "outsideRun"
    : reason;
}

/**
 * The stop a callee comes to, marked for the resolution store when its
 * declaration is project code the syntax could not follow: a function
 * destructured off a hook's result, a name written as a factory call,
 * or a value a wrapper hands back. A callee read out of a table, `T[k]`,
 * is marked too, since the type checker declares no entry for it. Every
 * other stop is already settled, and asking the store reads files a call
 * into a dependency never needs.
 */
function stopFor(
  callee: Node,
  declarations: Node[],
  stop: UnfollowedCall,
  scan: ScanContext,
  parameterIndex?: number,
): CallOutcome {
  const asks =
    scan.resolution !== undefined &&
    (stop.reason === "unsettledValue" ||
      stop.reason === "multipleSources" ||
      Node.isElementAccessExpression(callee));
  return {
    kind: "stopped",
    stop,
    declaration: declarationToReport(declarations, stop.callee, scan),
    ...(parameterIndex === undefined ? {} : { parameterIndex }),
    ...(asks ? { askStore: callee } : {}),
  };
}

/** What the store said about one callee, and what it read to say it. */
interface StoreAnswer {
  func: FunctionRoot | null;
  reads: Reads;
}

/**
 * A plain name comes to the same function wherever it is called, so its
 * answer is kept under its declaration. Anything else is kept under the
 * callee itself.
 */
function storeKeyOf(callee: Node): Node {
  const declarations = Node.isIdentifier(callee)
    ? declarationsBehind(callee.getSymbol())
    : [];
  return declarations.length === 1 ? (declarations[0] as Node) : callee;
}

/**
 * The values a called name may have. The store says nothing about one it
 * can't follow, so what it says of the name counts only when each of
 * these comes to the same function.
 */
function writesOfName(callee: Node): readonly (Node | null)[] {
  return Node.isIdentifier(callee)
    ? valuesInNoOrder(declarationsBehind(callee.getSymbol()))
    : [];
}

/**
 * Ask the store about every marked stop in one body at once, and give
 * back what each outcome settles to. One question for the body costs one
 * derivation, where a question per callee cost one each.
 */
function settleThroughStore(
  outcomes: readonly CallOutcome[],
  scan: ScanContext,
): (outcome: CallOutcome) => CallOutcome {
  const { resolution, storeAnswers } = scan;
  if (resolution === undefined || storeAnswers === undefined) {
    return (outcome) => outcome;
  }
  const unasked = new Map<Node, Node>();
  for (const outcome of outcomes) {
    const callee = outcome.kind === "stopped" ? outcome.askStore : undefined;
    if (callee === undefined) {
      continue;
    }
    const key = storeKeyOf(callee);
    if (!storeAnswers.has(key) && !unasked.has(key)) {
      unasked.set(key, callee);
    }
  }
  if (unasked.size > 0) {
    const sink = createDependencySink();
    const given = new Map(
      [...unasked.values()].map((callee) => [callee, writesOfName(callee)]),
    );
    const found = withDependencySink(sink, () =>
      functionValuesOf(
        [
          ...given.keys(),
          ...[...given.values()].flat().filter((one) => one !== null),
        ],
        resolution,
      ),
    );
    const followed = [...given.keys()].filter((one) => found.get(one) != null);
    const unsure = withDependencySink(sink, () =>
      followedPastSeveralWrites(followed, resolution),
    );
    for (const [key, callee] of unasked) {
      const func = found.get(callee) ?? null;
      const agreed =
        !unsure.has(callee) &&
        (given.get(callee) ?? []).every(
          (value) => value !== null && found.get(value) === func,
        );
      storeAnswers.set(key, { func: agreed ? func : null, reads: sink.reads });
    }
  }

  return (outcome) => {
    const callee = outcome.kind === "stopped" ? outcome.askStore : undefined;
    const answer =
      callee === undefined ? undefined : storeAnswers.get(storeKeyOf(callee));
    if (outcome.kind !== "stopped" || answer === undefined) {
      return outcome;
    }
    // A body that reuses another's answer read the same files, which the
    // per-file cache has to hear about from each of them.
    recordReads(answer.reads);
    const candidate =
      answer.func === null
        ? null
        : resolveDecl(answer.func, outcome.stop.callee);
    return candidate === null ? outcome : { kind: "followed", candidate };
  };
}

/**
 * The declaration a stop says the callee has. An import of a sibling
 * workspace package lands on its built declaration file, where no
 * summary lives, so the stop reports the source declaration behind it
 * instead, spelled as the function the summary there was built on.
 * A declaration that maps to several sources, or to none, is kept.
 */
function declarationToReport(
  declarations: Node[],
  calleeName: string,
  scan: ScanContext,
): Node | null {
  const first = declarations[0];
  if (first === undefined) {
    return null;
  }
  const sources = scan.sourceDeclarationsBehind?.(first) ?? [first];
  const only = sources.length === 1 ? sources[0] : undefined;
  if (only === undefined || only === first) {
    return first;
  }
  return resolveDecl(only, calleeName)?.func ?? only;
}

/** Where the callee an outcome came from is declared, when one place declares it. */
function declaredAtOf(outcome: CallOutcome): CallTarget | null {
  if (outcome.kind === "followed") {
    return placeOfCandidate(outcome.candidate);
  }
  if (outcome.kind === "possible") {
    return null;
  }
  return outcome.declaration === null ? null : targetOf(outcome.declaration);
}

/**
 * The calls still stopped that may take their function out of a table
 * or a map, settled by asking the store which functions each may run.
 * One question for the body, as `settleThroughStore` asks.
 */
function settleThroughDispatch(
  found: readonly FoundCall[],
  scan: ScanContext,
): FoundCall[] {
  const { resolution } = scan;
  const asking = found.filter(mayDispatch);
  if (resolution === undefined || asking.length === 0) {
    return [...found];
  }
  const answers = resolution.dispatchedFunctions(asking.map((one) => one.node));
  return found.map((one) => {
    const answer = answers.get(one.node);
    return answer === undefined || one.outcome.kind !== "stopped"
      ? one
      : { ...one, outcome: dispatchOutcome(answer, one.outcome) };
  });
}

/**
 * Whether a stopped call can be one that takes its function from a
 * table: its callee went to the store already, or it is itself a call,
 * as `handlers.get(kind)(event)` is.
 */
function mayDispatch(one: FoundCall): boolean {
  if (one.outcome.kind !== "stopped" || one.calleeText === undefined) {
    return false;
  }
  if (one.outcome.askStore !== undefined) {
    return true;
  }
  return (
    Node.isCallExpression(one.node) &&
    Node.isCallExpression(one.node.getExpression())
  );
}

/**
 * A call the source narrows to one function is followed into it. Any
 * other is followed into every function it may run, and keeps a stop
 * when an entry came to no function, since that one may run instead.
 */
function dispatchOutcome(
  answer: DispatchedCall,
  stopped: Extract<CallOutcome, { kind: "stopped" }>,
): CallOutcome {
  const { callee } = stopped.stop;
  const candidates = answer.functions.flatMap((func) => {
    const candidate = resolveDecl(func, entryNameOf(func) ?? callee);
    return candidate === null ? [] : [candidate];
  });
  const [only] = candidates;
  if (only === undefined) {
    return stopped;
  }
  if (answer.certain && candidates.length === 1) {
    return { kind: "followed", candidate: only };
  }
  return {
    kind: "possible",
    candidates,
    ...(answer.unresolved > 0
      ? { stop: { callee, reason: "unsettledValue" as const } }
      : {}),
  };
}

/**
 * What a function written as an entry of a table is called, as
 * `jobLoaders.welcome-user-job`, since it has no name of its own. Null
 * for a function that is not an entry.
 */
function entryNameOf(func: Node): string | null {
  const property = func.getParent();
  const key =
    property === undefined || !Node.isPropertyAssignment(property)
      ? null
      : propertyNameOf(property);
  if (property === undefined || key === null) {
    return null;
  }
  const holder = climbSyntax(property.getParentOrThrow()).getParent();
  return holder !== undefined && Node.isVariableDeclaration(holder)
    ? `${holder.getName()}.${key}`
    : key;
}

/**
 * Where the link step looks for a call's summary: where its callee is
 * declared. A bare name or a `this.` call with no declaration is left
 * unplaced, and the link step then matches it by name in its own file.
 * A method called on any other value with no declaration, as on an
 * untyped value, is placed at its own call, where no summary can be,
 * since a function of the same name in the caller's file is never what
 * `rows.remove()` runs.
 */
function placeCallee(
  placements: TargetPlacements,
  calleeText: string,
  call: Node,
  outcome: CallOutcome,
): void {
  if (outcome.kind === "possible") {
    placements.placePossible(
      calleeText,
      outcome.candidates.map(placeOfCandidate),
    );
    return;
  }
  const declared = declaredAtOf(outcome);
  if (declared !== null) {
    placements.place(calleeText, declared);
    return;
  }

  if (isCallOnOtherValue(call)) {
    placements.placeStop(calleeText, targetOf(call));
  }
}

function isCallOnOtherValue(call: Node): boolean {
  if (!Node.isCallExpression(call)) {
    return false;
  }
  const callee = call.getExpression();
  if (
    !Node.isPropertyAccessExpression(callee) &&
    !Node.isElementAccessExpression(callee)
  ) {
    return false;
  }
  return !Node.isThisExpression(callee.getExpression());
}

// ---------------------------------------------------------------------------
// Walk all CallExpressions in a function body (including nested callbacks)
// ---------------------------------------------------------------------------
//
// Unlike `extractInvocationEffects`: which skips nested functions because
// their calls belong to their own summaries: reachability follows every
// CallExpression regardless of nesting. Callbacks passed to higher-order
// functions (`bluebird.map(rs, async r => helper(r))`) would otherwise
// leave `helper` unreachable because no pack matches the callback itself.
// Dedup by function-node key keeps us from double-summarising a helper
// that's also reached directly.

/**
 * What one pass over a function's body has to hand. `reachedFrom` is
 * the file of whoever called this function, which is where a dependency
 * it was handed was constructed. `scanning` is the function whose body
 * this pass is reading, which says whose parameters a callee could be.
 */
interface ScanContext {
  resolution?: ResolutionStore;
  /** What the store said about each callee declaration, for the whole walk. */
  storeAnswers?: Map<Node, StoreAnswer>;
  resolveCallableSources?: (value: Node, alsoFrom?: SourceFile) => Node[];
  sourceDeclarationsBehind?: (declaration: Node) => Node[];
  reachedFrom?: SourceFile;
  scanning?: FunctionRoot;
  /** The functions discovered as units, by file path. */
  units?: ReadonlyMap<string, readonly Node[]>;
  /** The subclass the scanned method runs on, when it is not the class the method is written in. */
  receiverClass?: TsSubclass;
  /** Set once the scan asks which class a declared shape was given. */
  sourcesAsked?: { asked: boolean };
}

/** The key a (callee function, parameter position) pair is tracked under. */
function passedPositionKey(target: CallTarget, position: number): string {
  return `${offsetKeyFor(target.file, target.span)}#${position}`;
}

/** The parameter an argument written at `written` lands in, or null when it lands in none. */
function parameterAt(written: number, from: number | null): number | null {
  return from === null || written < from ? null : written - from;
}

/**
 * `fn.bind(self)` hands back a function that runs `fn`, and the program
 * sends it wherever it likes, so `fn` is reached the way a function
 * passed as an argument is. Binding runs nothing, so a `fn` that comes
 * to no project function leaves no stop.
 */
function boundFunctionReached(
  call: CallExpression,
  scan: ScanContext,
): CallOutcome | null {
  const method = functionMethodCall(call);
  if (method === null || method.runs) {
    return null;
  }
  const name = normalizeCalleeText(method.fn.getText());
  const outcome = resolveCalleeExpression(
    method.fn,
    { calleeName: name, runName: name },
    scan,
  );
  return outcome === null || outcome.kind === "stopped" ? null : outcome;
}

/**
 * A JSX reference is a render-time call: `<UserCard/>` runs `UserCard`
 * the way `userCard()` would, so the closure follows it. Host tags are
 * lowercase and member tags (`<Foo.Bar/>`) wait on richer resolution.
 */
function resolveJsxReference(
  node: Node,
  scan: ScanContext,
): { tag: string; outcome: CallOutcome } | null {
  if (!Node.isJsxOpeningElement(node) && !Node.isJsxSelfClosingElement(node)) {
    return null;
  }
  const tag = node.getTagNameNode();
  if (!Node.isIdentifier(tag) || !/^[A-Z]/.test(tag.getText())) {
    return null;
  }
  const name = tag.getText();
  const declarations = declarationsOf(tag);
  const resolved = functionAmong(declarations, name);
  if (resolved !== null) {
    return { tag: name, outcome: { kind: "followed", candidate: resolved } };
  }
  return {
    tag: name,
    outcome: stopFor(
      tag,
      declarations,
      { callee: name, reason: classifyStop(declarations) },
      scan,
    ),
  };
}

/**
 * What one scan reads: a function's body, or a file's own top-level
 * statements. Module scope is a caller like any other, so the calls it
 * makes are found the same way, with the descent stopping at every
 * function and class the module only defines.
 */
type ScanRoot = FunctionRoot | SourceFile;

/**
 * Whether a node in `root`'s body is written inside another unit nested
 * there, such as a timer callback in a handler. Most bodies have none,
 * and for those the check returns false without walking up the tree.
 */
function nestedUnitTest(
  root: ScanRoot,
  units: ReadonlyMap<string, readonly Node[]> | undefined,
): (node: Node) => boolean {
  const file = root.getSourceFile();
  const nested = new Set(
    (units?.get(file.getFilePath()) ?? []).filter(
      (unit) =>
        unit !== root &&
        unit.getPos() >= root.getPos() &&
        unit.getEnd() <= root.getEnd(),
    ),
  );
  if (nested.size === 0) {
    return () => false;
  }
  return (node) => {
    for (
      let at = node.getParent();
      at !== undefined && at !== root;
      at = at.getParent()
    ) {
      if (nested.has(at)) {
        return true;
      }
    }
    return false;
  };
}

/** A call or JSX reference a scan found, in the order the body writes them. */
interface FoundCall {
  node: Node;
  /** The callee as written, for a call; a JSX reference has none. */
  calleeText?: string;
  outcome: CallOutcome;
}

/** What a scan reads in a body: calls, constructions, and JSX elements that name a component. */
const BODY_SCAN_KINDS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.CallExpression,
  SyntaxKind.NewExpression,
  SyntaxKind.JsxOpeningElement,
  SyntaxKind.JsxSelfClosingElement,
]);

/** The same at module scope, with the definitions `isModuleScopeStop` ends a scan at. */
const MODULE_SCAN_KINDS: ReadonlySet<SyntaxKind> = new Set([
  ...BODY_SCAN_KINDS,
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.ArrowFunction,
  SyntaxKind.FunctionExpression,
  SyntaxKind.ClassDeclaration,
  SyntaxKind.ClassExpression,
]);

function collectReachable(root: ScanRoot, scan: ScanContext): ScanFindings {
  const atModuleScope = Node.isSourceFile(root);
  const inFunc: ScanContext = atModuleScope
    ? { ...scan }
    : { ...scan, scanning: root };
  const calls: Array<{
    key: string;
    name: string;
    func: FunctionRoot;
    receiverClass?: TsSubclass;
  }> = [];
  const stops: UnfollowedCall[] = [];
  const placements = new TargetPlacements();
  const parameterCalls = new Map<
    string,
    { parameterIndex: number; inNestedUnit: boolean }
  >();
  const passedPositions = new Set<string>();
  const seen = new Set<string>();

  const recordStop = (stop: UnfollowedCall): void => {
    const stopKey = `${stop.reason}:${stop.callee}`;
    if (!seen.has(stopKey) && worthRecording(stop.reason)) {
      seen.add(stopKey);
      stops.push(stop);
    }
  };
  const recordFollowed = (candidate: ReachableCandidate): void => {
    const key = candidateKey(candidate);
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    calls.push({ key, ...candidate });
  };
  const record = (outcome: CallOutcome, notesStop = true): void => {
    if (outcome.kind === "stopped") {
      if (notesStop) {
        recordStop(outcome.stop);
      }
      return;
    }
    if (outcome.kind === "possible") {
      outcome.candidates.forEach(recordFollowed);
      if (notesStop && outcome.stop !== undefined) {
        recordStop(outcome.stop);
      }
      return;
    }
    recordFollowed(outcome.candidate);
  };

  // An identifier argument that is a project function is reachable the
  // same way a callee is, and its declaration joins a `passes` fact to
  // whichever parameter the callee calls it through.
  const recordPassedArgs = (
    call: Node,
    calleeText: string,
    calleeOutcome: CallOutcome,
  ): void => {
    if (!Node.isCallExpression(call)) {
      return;
    }
    const calleeTarget = declaredAtOf(calleeOutcome);
    const from = firstArgumentHanded(call);
    call.getArguments().forEach((arg, written) => {
      const position = parameterAt(written, from);
      // A closure written at the call is part of this body, which already
      // has its calls, so the callee calling it through that parameter is
      // no gap.
      if (Node.isArrowFunction(arg) || Node.isFunctionExpression(arg)) {
        if (calleeTarget !== null && position !== null) {
          passedPositions.add(passedPositionKey(calleeTarget, position));
        }
        return;
      }
      if (!Node.isIdentifier(arg)) {
        return;
      }
      const resolved = functionTargetOf(arg);
      if (resolved === null) {
        return;
      }
      record({ kind: "followed", candidate: resolved });
      if (position === null) {
        return;
      }
      placements.placeArg(calleeText, position, targetOf(resolved.func));
      if (calleeTarget !== null) {
        passedPositions.add(passedPositionKey(calleeTarget, position));
      }
    });
  };

  const found: FoundCall[] = [];
  const kinds = atModuleScope ? MODULE_SCAN_KINDS : BODY_SCAN_KINDS;
  forEachInUnitBodyOfKinds(root, kinds, (node) => {
    if (atModuleScope && isModuleScopeStop(node)) {
      return true;
    }
    const jsx = resolveJsxReference(node, inFunc);
    if (jsx !== null) {
      found.push({ node, outcome: jsx.outcome });
      return false;
    }
    if (Node.isNewExpression(node)) {
      const outcome = resolveConstruction(node, inFunc);
      if (outcome !== null) {
        found.push({ node, calleeText: constructionCallee(node), outcome });
      }
      return false;
    }
    if (!Node.isCallExpression(node)) {
      return false;
    }
    const calleeText = normalizeCalleeText(node.getExpression().getText());
    const outcome = resolveCallee(node, calleeText, inFunc);
    if (outcome !== null) {
      found.push({ node, calleeText, outcome });
    }
    const bound = boundFunctionReached(node, inFunc);
    if (bound !== null) {
      found.push({ node, outcome: bound });
    }
    return false;
  });

  const settle = settleThroughStore(
    found.map((one) => one.outcome),
    inFunc,
  );
  const settled = settleThroughDispatch(
    found.map((one) => ({ ...one, outcome: settle(one.outcome) })),
    inFunc,
  );
  const inNestedUnit = nestedUnitTest(root, scan.units);
  for (const one of settled) {
    const outcome = one.outcome;
    const calleeText = one.calleeText;
    // A unit written inside this body, such as a timer callback, notes
    // what it could not follow on its own summary. What it calls is
    // still reached from here.
    const ownCall = !inNestedUnit(one.node);
    if (calleeText === undefined) {
      record(outcome, ownCall);
      continue;
    }
    // One record per callee, however many times the body calls it: a
    // loop calling the same unresolved method twenty times is one
    // thing a reader cannot see, not twenty.
    record(outcome, ownCall);
    placeCallee(placements, calleeText, one.node, outcome);
    recordPassedArgs(one.node, calleeText, outcome);

    // A call through this function's own parameter is still marked on its
    // effect when a nested unit makes it, so a caller passing a function
    // joins to it. Only the note stays with the nested unit.
    if (
      outcome.kind === "stopped" &&
      outcome.stop.reason === "callerSupplied" &&
      outcome.parameterIndex !== undefined
    ) {
      const earlier = parameterCalls.get(calleeText);
      parameterCalls.set(calleeText, {
        parameterIndex: earlier?.parameterIndex ?? outcome.parameterIndex,
        inNestedUnit: (earlier?.inNestedUnit ?? true) && !ownCall,
      });
    }
  }

  return {
    calls,
    stops,
    targets: placements.targets,
    argTargets: placements.argTargets,
    possibleTargets: placements.possibleTargets,
    parameterCalls: [...parameterCalls].map(
      ([callee, { parameterIndex, inNestedUnit }]) => ({
        callee,
        parameterIndex,
        ...(inNestedUnit ? { inNestedUnit: true as const } : {}),
      }),
    ),
    passedPositions,
  };
}

// ---------------------------------------------------------------------------
// Build a library summary from a reached function
// ---------------------------------------------------------------------------

function extractReachableSummary(
  candidate: ReachableCandidate,
  pack: PatternPack,
  options: ExtractorOptions | undefined,
  recognizers: ClosureRecognizers,
): BehavioralSummary {
  const unit: DiscoveredUnit = {
    func: candidate.func,
    kind: "library",
    name: candidate.name,
  };
  const lookups = storeLookupsOf(recognizers.resolution);
  const raw = extractCodeStructure(
    unit,
    pack,
    recognizers.invocation,
    recognizers.access,
    undefined,
    recognizers.resolution,
    lookups.originatesFrom,
    lookups.anchorCallsOf,
    lookups.resolveCallee,
    recognizers.everyUnit,
  );
  raw.boundaryBinding = functionCallBinding({
    transport: "in-process",
    recognition: "reachable",
  });
  return assembleSummary(raw, options);
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

// The closure semantics, as rules: a function is reachable when it is
// an entry point (a pack-discovered seed) or when a reachable function
// calls it. Termination and the fixpoint are the engine's job; this
// file's job shrinks to *fact emission*: saying which call edges
// exist, one frontier function at a time.
const REACHABLE_RULES = [
  rule("reachable", [variable("f")], [lit("entry", variable("f"))]),
  rule(
    "reachable",
    [variable("g")],
    [
      lit("reachable", variable("f")),
      lit("calls", variable("f"), variable("g")),
    ],
  ),
];

/**
 * Expand the seed summaries into a superset that includes every
 * library function transitively reachable through static call edges.
 * Returns `seeds` concatenated with the new library summaries. Seeds
 * already in the set (either by pack discovery or by earlier closure
 * iterations) are never re-emitted.
 *
 * Structure: `entry` and `calls` facts go into a datalog database and
 * `REACHABLE_RULES` derive `reachable`. Because call edges are only
 * discoverable by scanning a function's body, emission is demand-driven:
 * scan the unscanned reachable frontier, add its edges, re-evaluate,
 * repeat until the reachable set stops growing.
 */
/**
 * The recognizers a reached function's body is read with. A reached
 * function is where a service keeps most of its work, so a pack's
 * recognizer has to fire there for the same reason it fires in a
 * handler: the queue write, the query, the config read is behaviour of
 * the code under analysis wherever it happens to be.
 */
export interface ClosureRecognizers {
  /**
   * The store that says what a name in a reached body was written as.
   * A recognizer in a unit's own body gets this, and one in a body the
   * walk stepped into needs the same, or a data access class keeping
   * its table name in a field is reported as a class that states no table.
   */
  resolution?: ResolutionStore;
  /**
   * Every function a callee comes down to, for a call the type checker
   * only takes as far as an interface. One is followed; several is a
   * value with more than one possible source, said as a gap at the call
   * site. `alsoFrom` is the file the walk came in from, which is where
   * the dependency was constructed.
   */
  resolveCallableSources?: (value: Node, alsoFrom?: SourceFile) => Node[];
  /**
   * The source declarations behind one a sibling workspace package
   * publishes as a built declaration file, so a call the walk stops at
   * is recorded where its summary is, rather than at a bodiless twin.
   */
  sourceDeclarationsBehind?: (declaration: Node) => Node[];
  invocation: InvocationRecognizer[];
  access: AccessRecognizer[];
  /** What a pack applies in every unit, such as the runtime's own exit. */
  everyUnit?: EveryUnitDeclarations;
  /** The status the run's frameworks send for each thrown class they list, from `thrownStatusesOf`. */
  thrownStatuses?: ThrownStatuses;
}

const NO_RECOGNIZERS: ClosureRecognizers = { invocation: [], access: [] };

/**
 * The exported functions of files that only a recognizer pack applies
 * to. A recognizer reads calls inside units something else discovers,
 * so with nothing discovering, its effects had no function to live on
 * and the run wrote nothing. These become closure roots: walked with
 * the same recognizers, emitted as the same library summaries, and a
 * discovery pack added later claims its own units first and only
 * upgrades the attribution.
 */
export function recognizerOnlyRoots(
  packsByFile: ReadonlyMap<SourceFile, PatternPack[]>,
  store: Pick<ResolutionStore, "exportsOf">,
): ReachableCandidate[] {
  return [...packsByFile].flatMap(([sourceFile, packs]) => {
    const recognizerOnly = packs.some(
      (pack) =>
        pack.discovery.length === 0 &&
        ((pack.invocationRecognizers?.length ?? 0) > 0 ||
          (pack.accessRecognizers?.length ?? 0) > 0),
    );
    if (!recognizerOnly) {
      return [];
    }

    // A function another file declares is a root of that file.
    const byFunction = new Map<Node, ReachableCandidate>();
    for (const [exportName, declarations] of store.exportsOf(sourceFile)) {
      for (const declaration of declarations) {
        const root = exportedRoot(declaration, exportName);
        if (root !== null && root.func.getSourceFile() === sourceFile) {
          byFunction.set(root.func, root);
        }
      }
    }
    const isDeclared = ({ func }: ReachableCandidate): boolean =>
      Node.isFunctionDeclaration(func);
    const roots = [...byFunction.values()];
    return [
      ...roots.filter(isDeclared),
      ...roots.filter((root) => !isDeclared(root)),
    ];
  });
}

/** An exported function, under its export's name unless that is `default` or it's declared under another. */
function exportedRoot(
  declaration: Node,
  exportName: string,
): ReachableCandidate | null {
  if (Node.isFunctionDeclaration(declaration)) {
    return hasBody(declaration)
      ? { func: declaration, name: declaration.getName() ?? "<anon>" }
      : null;
  }
  if (Node.isVariableDeclaration(declaration)) {
    const func = writtenFunction(declaration.getInitializer());
    return func === null ? null : { func, name: declaration.getName() };
  }
  const func = writtenFunction(declaration);
  if (func === null) {
    return null;
  }
  return exportName === "default"
    ? { func, name: resolveDefaultExportName(declaration, func) }
    : { func, name: exportName };
}

function writtenFunction(value: Node | undefined): FunctionRoot | null {
  return (Node.isArrowFunction(value) ||
    Node.isFunctionExpression(value) ||
    Node.isMethodDeclaration(value)) &&
    hasBody(value)
    ? value
    : null;
}

/**
 * The file whose load-time behavior a seed describes. A module-init
 * summary covers statements rather than a declaration, so there is no
 * function to locate and the file itself is what gets scanned.
 */
function moduleScopeOf(
  seed: BehavioralSummary,
  lookup: SourceFileLookup,
): SourceFile | null {
  if (seed.kind !== "module-init") {
    return null;
  }
  return lookup.bySuffix(seed.location.file);
}

export function expandReachableClosure(
  seeds: BehavioralSummary[],
  project: Project,
  options?: ExtractorOptions,
  projectFileSet?: ReadonlySet<string>,
  facts?: ClosureFacts,
  recognizers: ClosureRecognizers = NO_RECOGNIZERS,
  alreadySummarized: BehavioralSummary[] = [],
  extraRoots: ReadonlyArray<ReachableCandidate> = [],
): BehavioralSummary[] {
  // One source-file enumeration and one per-file function index, shared
  // across every seed locate. Without them each seed re-scanned the
  // project's file list and re-walked the file it landed in.
  const lookup = createSourceFileLookup(project);

  // When the caller hands in shared facts, the closure's entry/calls
  // relations persist there for downstream rule passes (boundary
  // effects); otherwise they live and die locally.
  const db = facts?.db ?? new Database();
  // A function reached through an earlier run's record has a name and a
  // key but no node until something needs its body.
  const nameByKey = new Map<string, string>();
  const funcByKey = new Map<string, FunctionRoot>();
  // Module scope has no function node, so the file itself is the root
  // and the key is its extent rather than any declaration's.
  const moduleByKey = new Map<string, SourceFile>();
  const seedKeys = new Set<string>();
  const scanned = new Set<string>();

  // What each scanned body called and could not be followed into. Held
  // per function key, because the summary it belongs on is only built
  // once the walk has finished.
  const stopsByKey = new Map<string, UnfollowedCall[]>();
  const targetsByKey = new Map<string, ReadonlyMap<string, CallTarget>>();
  const argTargetsByKey = new Map<
    string,
    ReadonlyMap<string, ReadonlyMap<number, CallTarget>>
  >();
  const possibleTargetsByKey = new Map<
    string,
    ReadonlyMap<string, readonly CallTarget[]>
  >();
  const parameterCallsByKey = new Map<string, ReadonlyArray<ParameterCall>>();
  // Every (callee function, position) some body passes a named project
  // function or a closure it writes into. A variable does not count, so a
  // parameter call missing here is a gap even when a caller supplies one.
  const passedPositions = new Set<string>();
  const summariesByKey = new Map<string, BehavioralSummary[]>();

  // The file a function was reached from, which is where whoever called
  // it built the dependencies it works through.
  const reachedFrom = new Map<string, string>();
  const receiverByKey = new Map<string, TsSubclass>();
  const callsByKey = new Map<string, readonly string[]>();
  const units = new Map<string, Node[]>();
  const finding: FindingContext = {
    project,
    lookup,
    facts,
    recognizers,
    storeAnswers: new Map<Node, StoreAnswer>(),
    funcByKey,
    moduleByKey,
    reachedFrom,
    receiverByKey,
    units,
  };

  for (const seed of seeds) {
    const func = lookup.functionAt(seed.location);
    if (func !== null) {
      const filePath = func.getSourceFile().getFilePath();
      units.set(filePath, [...(units.get(filePath) ?? []), func]);
      const key = nodeKey(func);
      seedKeys.add(key);
      nameByKey.set(key, seed.identity.name);
      funcByKey.set(key, func);
      facts?.unitKeyBySummary.set(seed, key);
      rememberSummary(summariesByKey, key, seed);
      db.add("entry", [key]);
      continue;
    }
    const moduleFile = moduleScopeOf(seed, lookup);
    if (moduleFile === null) {
      continue;
    }
    const key = moduleScopeKey(moduleFile);
    seedKeys.add(key);
    moduleByKey.set(key, moduleFile);
    facts?.unitKeyBySummary.set(seed, key);
    rememberSummary(summariesByKey, key, seed);
    db.add("entry", [key]);
  }

  // Roots the caller adds beyond the discovered seeds: the exported
  // functions of files a recognizer-only pack gated, in a run where
  // nothing discovers units there. They enter the walk like a seed and
  // are emitted like a reached function, so a run with only a
  // recognizer pack still describes the functions its effects live in.
  for (const root of extraRoots) {
    const key = nodeKey(root.func);
    if (!nameByKey.has(key)) {
      nameByKey.set(key, root.name);
      funcByKey.set(key, root.func);
    }
    db.add("entry", [key]);
  }

  // Units whose summaries a partial run serves from the cache: still
  // walked through for reachability, but reaching one emits nothing,
  // since its summary already exists with its gaps on it.
  const known = knownUnits(alreadySummarized, lookup, facts);
  const starts = facts?.servedStarts ?? new Map<string, readonly string[]>();
  const served: ServedRun = {
    summaries: alreadySummarized,
    starts,
    bodies: bodiesReached(
      [...starts.values()].flat(),
      facts?.previousScans ?? new Map(),
    ),
  };
  if (facts !== undefined && starts.size > 0) {
    facts.replaced = replacedByUnits(served, seedKeys, lookup, isReachedUnit);
    facts.walkedAgain = startsLeftUndescribed(served, seedKeys, lookup);
    for (const key of [...facts.walkedAgain.values()].flat()) {
      const func = functionAtKey(key, lookup);
      const moduleFile = lookup.byPath(fileOfOffsetKey(key) ?? "");
      if (func !== undefined && !nameByKey.has(key)) {
        nameByKey.set(key, functionNameOrAnon(func));
      } else if (moduleFile !== null && moduleScopeKey(moduleFile) === key) {
        moduleByKey.set(key, moduleFile);
      }
      db.add("entry", [key]);
    }
  }

  for (;;) {
    evaluate(db, REACHABLE_RULES);
    const frontier = db
      .facts("reachable")
      .map(([key]) => String(key))
      .filter((key) => !scanned.has(key));
    if (frontier.length === 0) {
      break;
    }
    for (const key of frontier) {
      scanned.add(key);
      const found = findingsFor(key, finding);
      if (found === null) {
        continue;
      }
      if (found.stops.length > 0) {
        stopsByKey.set(key, found.stops);
      }
      targetsByKey.set(key, found.targets);
      argTargetsByKey.set(key, found.argTargets);
      possibleTargetsByKey.set(key, found.possibleTargets);
      if (found.parameterCalls.length > 0) {
        parameterCallsByKey.set(key, found.parameterCalls);
      }
      for (const position of found.passedPositions) {
        passedPositions.add(position);
      }
      const callerFile = fileOfOffsetKey(plainKeyOf(key));
      // A method reached on a subclass is reached on its own class first,
      // so its own summary is there for callers its variant gets none for.
      const calledHere = found.calls.flatMap((call) =>
        call.receiverClass === undefined
          ? [call]
          : [
              { ...call, key: plainKeyOf(call.key), receiverClass: undefined },
              call,
            ],
      );
      const called: string[] = [];
      for (const call of calledHere) {
        if (!nameByKey.has(call.key)) {
          nameByKey.set(call.key, call.name);
        }
        if (call.func !== undefined && !funcByKey.has(call.key)) {
          funcByKey.set(call.key, call.func);
        }
        if (call.receiverClass !== undefined) {
          receiverByKey.set(call.key, call.receiverClass);
        }
        if (callerFile !== null && !reachedFrom.has(call.key)) {
          reachedFrom.set(call.key, callerFile);
        }
        db.add("calls", [key, call.key]);
        called.push(call.key);
      }
      callsByKey.set(key, called);
    }
  }

  // Emit library summaries in derivation order (the engine appends
  // facts as it derives them, so this tracks the old BFS order).
  const placementsOf = (key: string): BodyPlacements => ({
    targets: targetsByKey.get(key),
    argTargets: argTargetsByKey.get(key),
    possibleTargets: possibleTargetsByKey.get(key),
  });
  const onSubclass = keptVariants(
    [...receiverByKey.keys()].map((key) => ({
      key,
      differs: !sameDeclarations(
        placementsOf(key),
        placementsOf(plainKeyOf(key)),
      ),
      calls: callsByKey.get(key) ?? [],
    })),
  );
  const reached: BehavioralSummary[] = [];
  const pack = reachablePackFor(recognizers.thrownStatuses);
  for (const [keyAtom] of db.facts("reachable")) {
    const key = String(keyAtom);
    const receiverClass = receiverByKey.get(key);
    if (
      known.has(key) ||
      seedKeys.has(key) ||
      (receiverClass !== undefined && !onSubclass.has(key))
    ) {
      continue;
    }
    const name = nameByKey.get(key);
    const file = fileOfOffsetKey(key);
    if (name === undefined || file === null) {
      continue;
    }
    // Symbol resolution loads a callee's file into the program without
    // registering it, and later passes find files through the project.
    // The include set keeps node_modules out.
    if (projectFileSet !== undefined) {
      lazyAddSourceFile(project, projectFileSet, file);
    }
    const func = funcByKey.get(key) ?? functionAtKey(plainKeyOf(key), lookup);
    if (func === undefined) {
      continue;
    }
    const candidate: ReachableCandidate = { func, name };
    const { result: summary } = scanWithRecording(key, facts, () =>
      extractReachableSummary(candidate, pack, options, recognizers),
    );
    if (receiverClass !== undefined) {
      summary.receiverClass = subclassPlace(receiverClass);
      summary.identity.exportPath = [receiverClass.name, name];
    }
    facts?.unitKeyBySummary.set(summary, key);
    rememberSummary(summariesByKey, key, summary);
    reached.push(summary);
  }

  recordStops(stopsByKey, summariesByKey, options);
  recordTargets(targetsByKey, summariesByKey);
  recordArgTargets(argTargetsByKey, summariesByKey);
  for (const [key, possibleTargets] of possibleTargetsByKey) {
    for (const summary of summariesByKey.get(key) ?? []) {
      placePossibleCalls(summary, possibleTargets);
    }
  }
  recordCalleeParameters(parameterCallsByKey, summariesByKey);
  // A run told to leave gaps out has none on the summaries it serves either.
  if (options?.gapHandling !== "silent") {
    const { callsByKey: servedCalls, passed: servedPasses } =
      servedParameterUse(served.bodies);
    const passed = new Set([...passedPositions, ...servedPasses]);
    recordParameterGaps(parameterCallsByKey, summariesByKey, passed);
    recordParameterGaps(
      servedCalls,
      servedSummariesByKey(alreadySummarized, servedCalls, lookup),
      passed,
    );
  }

  return [...seeds, ...reached];
}

/**
 * Which reached functions a summary the cache serves already describes.
 * Finding a summary's function indexes every function in its file, so a
 * file's summaries are looked up once the walk reaches a function there,
 * and a partial run reads the files it walks through instead of every
 * file the cache serves. Each summary looked up gets its unit key.
 */
function knownUnits(
  summaries: readonly BehavioralSummary[],
  lookup: SourceFileLookup,
  facts: ClosureFacts | undefined,
): { has(key: string): boolean } {
  const pendingByFile = new Map<string, BehavioralSummary[]>();
  for (const summary of summaries) {
    const file = lookup.bySuffix(summary.location.file)?.getFilePath();
    if (file === undefined) {
      continue;
    }
    const bucket = pendingByFile.get(file) ?? [];
    bucket.push(summary);
    pendingByFile.set(file, bucket);
  }

  const keys = new Set<string>();
  const lookUpFile = (file: string): void => {
    for (const summary of pendingByFile.get(file) ?? []) {
      const func = lookup.functionAt(summary.location);
      if (func !== null) {
        const key = nodeKey(func);
        keys.add(key);
        facts?.unitKeyBySummary.set(summary, key);
      }
    }
    pendingByFile.delete(file);
  };
  return {
    has(key: string): boolean {
      const file = fileOfOffsetKey(key);
      if (file !== null && pendingByFile.has(file)) {
        lookUpFile(file);
      }
      return keys.has(key);
    },
  };
}

/** What the frontier loop needs to find what one body calls. */
interface FindingContext {
  project: Project;
  lookup: SourceFileLookup;
  facts: ClosureFacts | undefined;
  recognizers: ClosureRecognizers;
  /** What the store said about each callee declaration, for the whole walk. */
  storeAnswers: Map<Node, StoreAnswer>;
  funcByKey: ReadonlyMap<string, FunctionRoot>;
  moduleByKey: ReadonlyMap<string, SourceFile>;
  reachedFrom: ReadonlyMap<string, string>;
  /** The subclass each variant's method runs on, by the variant's key. */
  receiverByKey: ReadonlyMap<string, TsSubclass>;
  /** The functions discovered as units, by file path. */
  units: ReadonlyMap<string, readonly Node[]>;
}

/**
 * What one body calls. An earlier run's record serves when the cache
 * kept it and the body was reached from the same file; otherwise the
 * body is scanned. Null when the body cannot be found.
 */
function findingsFor(key: string, ctx: FindingContext): ScanFindings | null {
  const cameFrom = ctx.reachedFrom.get(key);
  const receiverClass = ctx.receiverByKey.get(key);
  const stored =
    receiverClass === undefined
      ? ctx.facts?.previousScans?.get(key)
      : undefined;
  const recorded =
    stored !== undefined && recordValidFrom(stored.data, cameFrom)
      ? fromScanRecord(stored)
      : null;
  if (stored !== undefined && recorded !== null) {
    ctx.facts?.scans?.set(key, { kind: "reused", unit: stored });
    noteFilesRead(key, ctx.facts, stored.deps);
    return recorded;
  }

  const root: ScanRoot | undefined =
    ctx.funcByKey.get(key) ??
    ctx.moduleByKey.get(key) ??
    functionAtKey(plainKeyOf(key), ctx.lookup);
  if (root === undefined) {
    return null;
  }

  const { resolution, resolveCallableSources, sourceDeclarationsBehind } =
    ctx.recognizers;
  const reachedFrom =
    cameFrom === undefined
      ? undefined
      : (ctx.lookup.byPath(cameFrom) ?? ctx.project.getSourceFile(cameFrom));
  const sourcesAsked = { asked: false };
  const scan: ScanContext = {
    ...(resolution === undefined
      ? {}
      : { resolution, storeAnswers: ctx.storeAnswers }),
    ...(resolveCallableSources === undefined
      ? {}
      : { resolveCallableSources, sourcesAsked }),
    ...(sourceDeclarationsBehind === undefined
      ? {}
      : { sourceDeclarationsBehind }),
    ...(reachedFrom === undefined ? {} : { reachedFrom }),
    ...(receiverClass === undefined ? {} : { receiverClass }),
    units: ctx.units,
  };
  const scanned = scanOrReport(key, ctx.facts, root, scan);
  if (scanned === null) {
    return null;
  }
  const { result, read } = scanned;
  ctx.facts?.scans?.set(key, {
    kind: "fresh",
    findings: result,
    from: sourcesAsked.asked ? (cameFrom ?? null) : undefined,
    read,
  });
  return result;
}

/**
 * Scan one body for what it calls. A body whose scan throws is left out
 * of the closure, so what it calls is not followed, and the run goes on.
 * The files that reach it are marked, so a later run scans it again.
 */
function scanOrReport(
  key: string,
  facts: ClosureFacts | undefined,
  root: ScanRoot,
  scan: ScanContext,
): { result: ScanFindings; read: ReadonlySet<string> } | null {
  try {
    return scanWithRecording(key, facts, () => collectReachable(root, scan));
  } catch (error) {
    noteFunctionUnread({ ...placeOfScan(root), missing: "calls" }, error);
    facts?.keysHooksThrewIn?.add(key);
    return null;
  }
}

function placeOfScan(
  root: ScanRoot,
): Pick<UnreadFunction, "file" | "line" | "name"> {
  const file = root.getSourceFile().getFilePath();
  return Node.isSourceFile(root)
    ? { file, line: 1, name: moduleInitName(root) }
    : { file, line: startLineOf(root), name: functionNameOrAnon(root) };
}

/** The function a key was minted from, found in its file by offsets. */
export function functionAtKey(
  key: string,
  lookup: SourceFileLookup,
): FunctionRoot | undefined {
  const file = fileOfOffsetKey(key);
  const span = spanOfOffsetKey(key);
  if (file === null || span === null) {
    return undefined;
  }
  return lookup.functionWithSpan(file, span) ?? undefined;
}

const NOTHING_READ: ReadonlySet<string> = new Set();

/**
 * Collect the files a scan read, and whether a hook threw in it, into the
 * shared facts, per scanned function, when a caller asked for them. The
 * scan runs bare when the caller did not ask.
 */
function scanWithRecording<T>(
  key: string,
  facts: ClosureFacts | undefined,
  fn: () => T,
): { result: T; read: ReadonlySet<string> } {
  if (facts?.filesByKey === undefined && facts?.scans === undefined) {
    return { result: fn(), read: NOTHING_READ };
  }
  const sink = createDependencySink();
  const result = withDependencySink(sink, fn);
  const read = sink.files;
  noteFilesRead(key, facts, read);
  if (sink.hookThrew) {
    facts.keysHooksThrewIn?.add(key);
  }
  return { result, read };
}

function noteFilesRead(
  key: string,
  facts: ClosureFacts | undefined,
  files: Iterable<string>,
): void {
  const filesByKey = facts?.filesByKey;
  if (filesByKey === undefined) {
    return;
  }
  const bucket = filesByKey.get(key) ?? new Set<string>();
  for (const filePath of files) {
    bucket.add(filePath);
  }
  filesByKey.set(key, bucket);
}

function rememberSummary(
  summariesByKey: Map<string, BehavioralSummary[]>,
  key: string,
  summary: BehavioralSummary,
): void {
  const bucket = summariesByKey.get(key) ?? [];
  bucket.push(summary);
  summariesByKey.set(key, bucket);
}

/**
 * Put each body's unfollowed calls onto the summaries describing that
 * body. A stop deeper in the call chain stays where it happened rather
 * than climbing to every caller, so a reader gets the one place to look.
 */
function recordStops(
  stopsByKey: ReadonlyMap<string, UnfollowedCall[]>,
  summariesByKey: ReadonlyMap<string, BehavioralSummary[]>,
  options: ExtractorOptions | undefined,
): void {
  if (options?.gapHandling === "silent") {
    return;
  }
  for (const [key, stops] of stopsByKey) {
    for (const summary of summariesByKey.get(key) ?? []) {
      summary.gaps.push(...stops.map(unfollowedCallGap));
    }
  }
}

/**
 * Put where each call was declared onto the invocation effects of the
 * summaries describing that body. Naming later turns the declaration
 * into the summary at that place, so the link a reader follows comes
 * from the checker and never from a name that happened to match. A
 * call the checker could not place stays bare, and naming falls back
 * to the name within the same file for that one only.
 */
function recordTargets(
  targetsByKey: ReadonlyMap<string, ReadonlyMap<string, CallTarget>>,
  summariesByKey: ReadonlyMap<string, BehavioralSummary[]>,
): void {
  for (const [key, targets] of targetsByKey) {
    for (const summary of summariesByKey.get(key) ?? []) {
      for (const transition of summary.transitions) {
        for (const effect of transition.effects) {
          if (effect.type !== "invocation") {
            continue;
          }
          const target = targets.get(normalizeCalleeText(effect.callee));
          if (target !== undefined) {
            effect.declaredAt = target;
          }
        }
      }
    }
  }
}

/**
 * Put where each identifier argument that is a project function is
 * declared onto the matching invocation effect, keyed by its position.
 * Naming later turns each one into `argsSummary`, the same way it turns
 * `declaredAt` into `summary`.
 */
function recordArgTargets(
  argTargetsByKey: ReadonlyMap<
    string,
    ReadonlyMap<string, ReadonlyMap<number, CallTarget>>
  >,
  summariesByKey: ReadonlyMap<string, BehavioralSummary[]>,
): void {
  for (const [key, argTargets] of argTargetsByKey) {
    for (const summary of summariesByKey.get(key) ?? []) {
      for (const transition of summary.transitions) {
        for (const effect of transition.effects) {
          if (effect.type !== "invocation") {
            continue;
          }
          const byPosition = argTargets.get(normalizeCalleeText(effect.callee));
          if (byPosition === undefined) {
            continue;
          }
          const argsDeclaredAt: Record<string, CallTarget> = {};
          for (const [position, target] of byPosition) {
            argsDeclaredAt[position] = target;
          }
          if (Object.keys(argsDeclaredAt).length > 0) {
            effect.argsDeclaredAt = argsDeclaredAt;
          }
        }
      }
    }
  }
}

/**
 * Say, on the matching invocation effect, which of this unit's own
 * parameters a `callerSupplied` call goes through. A caller elsewhere
 * that passes a function into that position joins to this call by it.
 */
function recordCalleeParameters(
  parameterCallsByKey: ReadonlyMap<string, ReadonlyArray<ParameterCall>>,
  summariesByKey: ReadonlyMap<string, BehavioralSummary[]>,
): void {
  for (const [key, parameterCalls] of parameterCallsByKey) {
    const byCallee = new Map(
      parameterCalls.map(({ callee, parameterIndex }) => [
        callee,
        parameterIndex,
      ]),
    );
    for (const summary of summariesByKey.get(key) ?? []) {
      for (const transition of summary.transitions) {
        for (const effect of transition.effects) {
          if (effect.type !== "invocation") {
            continue;
          }
          const parameterIndex = byCallee.get(
            normalizeCalleeText(effect.callee),
          );
          if (parameterIndex !== undefined) {
            effect.calleeParameter = parameterIndex;
          }
        }
      }
    }
  }
}
