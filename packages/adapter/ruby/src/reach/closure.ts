/**
 * Walks from each discovered unit to the project methods it calls, and
 * gives each method reached a `library` summary of its own. What a
 * graphql-ruby field reaches can then be read from the summaries alone.
 *
 * Seeds become `entry` facts. Each scanned body adds a `calls` fact for
 * every callee it can place, and the rules derive what is reachable until
 * the set stops growing. A call that cannot be placed becomes an
 * unfollowed-call gap on the summary of the body it is in. A file's
 * load-time statements are a seed too, with the program as the node.
 * DESIGN.md describes how a callee is resolved and where the walk stops.
 */

import {
  functionCallBinding,
  normalizeCalleeText,
  placeArgTargets,
  placeCalleeParameters,
  placeCalls,
  placePossibleCalls,
  ReceiverClasses,
  recordParameterGaps,
  StopList,
  sameDeclarations,
  TargetPlacements,
  unfollowedCallGap,
  worthRecording,
} from "@suss/behavioral-ir";
import { Database, evaluate, lit, rule, variable as v } from "@suss/datalog";
import { askedAhead, assembleSummary, copyOfSummary } from "@suss/extractor";
import {
  type Dependencies,
  type DependencyLedger,
  fileOfKey,
  keptVariants,
  noDependencies,
  plainKeyOf,
  type ReceiverVariant,
  type SubclassPlace,
  variantKey,
} from "@suss/resolution";

import {
  BLOCK_TYPES,
  bodyStatements,
  enclosingDefinition,
  field,
  LAMBDA_TYPE,
  PROGRAM_TYPE,
  rangeOf,
  resultUsedAsValue,
  spanOf,
} from "../ast.js";
import { claimedNodesOf, claimingMethodOf } from "../claims.js";
import { bodyOfMethod, claimsFactsOf, runFactsOf } from "../discovery.js";
import { exitingBranches } from "../exits.js";
import { INVOKE_METHOD, SENDING_METHODS } from "../facts/languageWords.js";
import { nodeId } from "../facts/values.js";
import { optionParserFlagReads } from "../flags.js";
import { jobClaims } from "../jobs.js";
import {
  bodyCalls,
  calleeMethodName,
  calleeText,
  callPlace,
  callsReported,
  handedBlockCalls,
  innerLinks,
  isArglessReceiverCall,
  isSubscript,
  mayBeNoCall,
  methodBody,
  moduleScopeBody,
  placeOfEffect,
} from "../paths/effects.js";
import { askSourcesOfBodies, withSlotSources } from "../provenance.js";
import { helperRaiseEndings } from "../raisedStatuses.js";
import { withEffectsThatRun } from "../responseStatus.js";
import { callbacksReached, storageClaims } from "../storage.js";
import { exampleCalls } from "../testCases.js";
import { forgetEvaluations, parameterDefaults } from "../values/evaluator.js";
import {
  calleeSpellings,
  dispatchedCalls,
  mightReadAsACall,
  readsAsACall,
  resolveCallee,
  resolveMethodOn,
  resolveMethodReference,
} from "./resolveCallee.js";

import type {
  BehavioralSummary,
  BodyPlacements,
  BoundaryBinding,
  DeclaredAt,
  ParameterCall,
  ReceiverClass,
  UnfollowedCall,
  ValueRef,
} from "@suss/behavioral-ir";
import type {
  ExtractorOptions,
  RawCodeStructure,
  RawParameter,
  SkippedFiles,
} from "@suss/extractor";
import type { BodyReadOptions } from "../discovery.js";
import type { LibraryException } from "../pack.js";
import type { RbNode } from "../parser.js";
import type { ReadableBody } from "../paths/effects.js";
import type { EndingCall } from "../responseStatus.js";
import type { WalkReplay } from "../reuse.js";
import type { ExampleReads, ExampleRun, PredicateCall } from "../testCases.js";
import type {
  CalleeResolution,
  CalleeSpellings,
  CallSite,
  DispatchedCall,
  ReachContext,
  ReachedFunction,
} from "./resolveCallee.js";

export interface ReachOptions extends BodyReadOptions {
  /** Every class the run defines and every method defined outside a class, which calls are resolved against. */
  readonly context: ReachContext;
  /** Turns an absolute path into the `location.file` or `declaredAt.file` to record, the same way discovered units record theirs. */
  readonly displayPathOf: (file: string) => string;
  /** How much of what the walk could not follow goes on a summary. Permissive when absent. */
  readonly gapHandling?: ExtractorOptions["gapHandling"];
  /** What an earlier run's walk found where it is still valid, so those bodies are not scanned again. */
  readonly replay?: WalkReplay;
  /** Set when a cache is recording what each scanned body depended on. */
  readonly ledger?: DependencyLedger;
  /** Which blocks a test example runs besides its own. Absent when no pack in the run reads tests. */
  readonly examples?: ExampleReads | undefined;
  /** The exceptions the run's controller packs list, so a raise in a reached method keeps the status the library sends for it. */
  readonly libraryExceptions?: Readonly<Record<string, LibraryException>>;
  /** The files the run goes on without. A method in one of them is not entered. */
  readonly skipped: SkippedFiles;
}

/** A method one scan followed, as a cache stores it. */
export interface StoredTarget {
  readonly key: string;
  readonly file: string;
  readonly name: string;
  readonly exportPath: string[];
  readonly enclosingQualifiedName: string | null;
  readonly receiverClass?: SubclassPlace;
}

/** What one scan of a body found, in a form JSON keeps. */
export interface StoredScan {
  readonly followed: StoredTarget[];
  readonly stops: UnfollowedCall[];
  readonly targets: [string, DeclaredAt][];
  readonly argTargets: [string, [number, DeclaredAt][]][];
  readonly possibleTargets: [string, DeclaredAt[]][];
  readonly parameterCalls: ParameterCall[];
  readonly passedPositions: string[];
  readonly propertyReads: string[];
  /** Absent from a scan an older run stored. */
  readonly receiverClasses?: [string, ReceiverClass][];
}

/** A discovered unit's method, or a file's program node, keyed the same way as its summary's span. */
export interface Seed {
  readonly key: string;
  readonly file: string;
  readonly node: RbNode;
  /** The class the method is written in, or null for a plain top-level function. */
  readonly enclosingQualifiedName: string | null;
}

export interface ReachedUnits {
  /** One `library` summary per reached method, in the order they were reached. */
  readonly summaries: BehavioralSummary[];
  /** The same summaries, by the reached method's key. */
  readonly summariesByKey: ReadonlyMap<string, readonly BehavioralSummary[]>;
  /** Where each callee in a scanned body resolved to, by callee text, keyed by the scanned method's key. */
  readonly targetsByKey: ReadonlyMap<string, ReadonlyMap<string, DeclaredAt>>;
  /** The calls each scanned body could not follow, by the scanned method's key. */
  readonly stopsByKey: ReadonlyMap<string, UnfollowedCall[]>;
  /** Where each `method(:name)` argument that is a project method is declared, by callee text and position, keyed by the scanned method's key. */
  readonly argTargetsByKey: ReadonlyMap<
    string,
    ReadonlyMap<string, ReadonlyMap<number, DeclaredAt>>
  >;
  /** Where each method a hash or `send` call may run is declared, by callee text, keyed by the scanned method's key. */
  readonly possibleTargetsByKey: ReadonlyMap<
    string,
    ReadonlyMap<string, readonly DeclaredAt[]>
  >;
  /** The calls each scanned body makes through one of its own parameters, by the scanned method's key. */
  readonly parameterCallsByKey: ReadonlyMap<string, readonly ParameterCall[]>;
  /** The callee text of each no-argument call that turned out to be a property read, by the scanned method's key, so a summary built before the walk can drop it. */
  readonly propertyReadsByKey: ReadonlyMap<string, ReadonlySet<string>>;
  /** The class each call in a test's body was sent to, by callee text, keyed by the test's key. */
  readonly receiverClassesByKey: ReadonlyMap<
    string,
    ReadonlyMap<string, ReceiverClass>
  >;
  /** Every (method, position) pair that some scanned body passes a named project method into, across the whole run. */
  readonly passedPositions: ReadonlySet<string>;
  /** The keys of the bodies that reached at least one project method, for a caller that reports a body only when it reaches something. */
  readonly followedKeys: ReadonlySet<string>;
  /** Every body scanned or replayed, as a cache stores it. */
  readonly scans: ReadonlyMap<string, StoredScan>;
  /** What each body scanned in this run depended on. Empty unless recording. */
  readonly charges: ReadonlyMap<string, Dependencies>;
  /** Each reached method's summary before parameter gaps were added, for the cache. Empty unless recording or replaying. */
  readonly beforeGaps: ReadonlyMap<string, BehavioralSummary>;
}

const REACHABLE_RULES = [
  rule("reachable", [v("f")], [lit("entry", v("f"))]),
  rule(
    "reachable",
    [v("g")],
    [lit("reachable", v("f")), lit("calls", v("f"), v("g"))],
  ),
];

export async function reachedFunctions(
  seeds: readonly Seed[],
  options: ReachOptions,
): Promise<ReachedUnits> {
  const db = new Database();
  const functionByKey = new Map<string, ReachedFunction>();
  const seedKeys = new Set<string>();
  const scanned = new Set<string>();
  const targetsByKey = new Map<string, ReadonlyMap<string, DeclaredAt>>();
  const stopsByKey = new Map<string, UnfollowedCall[]>();
  const argTargetsByKey = new Map<
    string,
    ReadonlyMap<string, ReadonlyMap<number, DeclaredAt>>
  >();
  const possibleTargetsByKey = new Map<
    string,
    ReadonlyMap<string, readonly DeclaredAt[]>
  >();
  const parameterCallsByKey = new Map<string, readonly ParameterCall[]>();
  const propertyReadsByKey = new Map<string, ReadonlySet<string>>();
  const receiverClassesByKey = new Map<
    string,
    ReadonlyMap<string, ReceiverClass>
  >();
  // A named project method or a lambda written at the call counts, and a
  // block or a variable does not, so a parameter call missing from this
  // set is a gap even when some caller supplies a value.
  const passedPositions = new Set<string>();
  const followedKeys = new Set<string>();

  const { replay, ledger, skipped } = options;
  const scans = new Map<string, StoredScan>();
  const charges = new Map<string, Dependencies>();
  const beforeGaps = new Map<string, BehavioralSummary>();
  const functionFor = (target: StoredTarget): ReachedFunction => {
    const node = replay?.nodeOf(plainKeyOf(target.key)) ?? null;
    const found = node === null ? null : { ...target, node };
    if (found === null || keyOf(found) !== target.key) {
      throw new ReplayFailed(target.key);
    }
    return found;
  };

  for (const seed of seeds) {
    seedKeys.add(seed.key);
    functionByKey.set(seed.key, {
      file: seed.file,
      node: seed.node,
      name: field(seed.node, "name")?.text ?? "<anon>",
      exportPath: [],
      enclosingQualifiedName: seed.enclosingQualifiedName,
    });
    db.add("entry", [seed.key]);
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
    const round = frontier.flatMap((key): RoundEntry[] => {
      scanned.add(key);
      const stored = replay?.scanOf(key);
      if (stored !== undefined) {
        return [{ key, stored }];
      }
      const source = functionByKey.get(key);
      return source === undefined ? [] : [{ key, source }];
    });
    // Without a cache recording, every body in the round asks the rules
    // together, so evaluation runs once per round instead of once per body.
    const batched =
      ledger === undefined
        ? askedAhead(
            () => batchedReads(round, options),
            new Map<string, BodyReads>(),
          )
        : new Map<string, BodyReads>();
    const scanSource = (source: ReachedFunction, key: string): Scan => {
      const scan = scanOnce(source, key, options, batched.get(key), charges);
      // A block a pack claims gets a summary of its own, so the walk
      // starts from it as it does from a discovered unit.
      for (const seed of claimedSeeds(source, claimsFactsOf(options))) {
        if (!functionByKey.has(seed.key)) {
          seedKeys.add(seed.key);
          functionByKey.set(seed.key, seed.target);
          db.add("entry", [seed.key]);
        }
      }
      return scan;
    };
    const scanOf = (entry: RoundEntry): Scan | null =>
      "stored" in entry
        ? scanFromStored(entry.stored, functionFor)
        : skipped.read(
            entry.source.file,
            () => scanSource(entry.source, entry.key),
            null,
          );

    for (const entry of round) {
      const key = entry.key;
      const scan = scanOf(entry);
      if (scan === null) {
        continue;
      }

      scans.set(key, "stored" in entry ? entry.stored : storedScan(scan));
      if (scan.stops.length > 0) {
        stopsByKey.set(key, scan.stops);
      }
      targetsByKey.set(key, scan.targets);
      argTargetsByKey.set(key, scan.argTargets);
      possibleTargetsByKey.set(key, scan.possibleTargets);
      if (scan.propertyReads.size > 0) {
        propertyReadsByKey.set(key, scan.propertyReads);
      }

      if (scan.receiverClasses.size > 0) {
        receiverClassesByKey.set(key, scan.receiverClasses);
      }
      if (scan.parameterCalls.length > 0) {
        parameterCallsByKey.set(key, scan.parameterCalls);
      }
      for (const position of scan.passedPositions) {
        passedPositions.add(position);
      }
      if (scan.followed.length > 0) {
        followedKeys.add(key);
      }

      // A method reached on a subclass is reached on its own class first,
      // so its own summary is there for callers its variant gets none for.
      const calledHere = scan.followed.flatMap((target) =>
        target.receiverClass === undefined
          ? [target]
          : [plainOf(target), target],
      );
      for (const target of calledHere) {
        const calleeKey = keyOf(target);
        if (!functionByKey.has(calleeKey)) {
          functionByKey.set(calleeKey, target);
        }
        db.add("calls", [key, calleeKey]);
      }
    }
  }

  const gapHandling = options.gapHandling ?? "permissive";
  // A recording run asks each method's questions in its own charge.
  if (ledger === undefined) {
    const bodies = db.facts("reachable").flatMap(([keyAtom]) => {
      const key = String(keyAtom);
      const target = functionByKey.get(key);
      return target === undefined || seedKeys.has(key)
        ? []
        : [{ file: target.file, method: target.node }];
    });
    askedAhead(
      () => askSourcesOfBodies(bodies, options.facts, options.storage),
      undefined,
    );
  }
  const placementsOf = (key: string): BodyPlacements => ({
    targets: targetsByKey.get(key),
    argTargets: argTargetsByKey.get(key),
    possibleTargets: possibleTargetsByKey.get(key),
  });
  const onSubclass = keptVariants(
    [...functionByKey].flatMap(([key, target]) =>
      target.receiverClass === undefined
        ? []
        : [variantOf(key, scans, placementsOf)],
    ),
  );
  const summaries: BehavioralSummary[] = [];
  const summariesByKey = new Map<string, BehavioralSummary[]>();
  const library = options.libraryExceptions;
  for (const [keyAtom] of db.facts("reachable")) {
    const key = String(keyAtom);
    const target = functionByKey.get(key);
    if (
      seedKeys.has(key) ||
      target === undefined ||
      (target.receiverClass !== undefined && !onSubclass.has(key))
    ) {
      continue;
    }
    const kept = replay?.summaryOf(key);
    if (kept !== undefined) {
      beforeGaps.set(key, kept);
      const summary = copyOfSummary(kept);
      summariesByKey.set(key, [summary]);
      summaries.push(summary);
      continue;
    }
    const build = (): BehavioralSummary => {
      const raises =
        library === undefined
          ? []
          : helperRaiseEndings(
              target.node,
              options.exceptions,
              library,
              options.claimsIn,
              runFactsOf(options),
            );
      const raw = libraryUnit(target, options, undefined, raises);
      dropPropertyReads(raw, propertyReadsByKey.get(key));
      const summary = assembleSummary(raw, { gapHandling });
      if (target.receiverClass !== undefined) {
        summary.receiverClass = subclassAt(
          target.receiverClass,
          options.displayPathOf,
        );
      }
      if (gapHandling !== "silent") {
        summary.gaps.push(
          ...(stopsByKey.get(key) ?? []).map(unfollowedCallGap),
        );
      }
      placeCalls(summary, targetsByKey.get(key));
      placeArgTargets(summary, argTargetsByKey.get(key));
      placePossibleCalls(summary, possibleTargetsByKey.get(key));
      placeCalleeParameters(summary, parameterCallsByKey.get(key));
      return summary;
    };
    const buildCharged = (): BehavioralSummary =>
      ledger === undefined
        ? build()
        : ledger.charging(chargeOf(charges, key), () => {
            forgetEvaluations(options.context.facts);
            ledger.readFile(target.file);
            return build();
          });
    const summary = skipped.read(target.file, buildCharged, null);
    if (summary === null) {
      continue;
    }

    if (ledger !== undefined) {
      beforeGaps.set(key, copyOfSummary(summary));
    }
    summariesByKey.set(key, [summary]);
    summaries.push(summary);
  }
  if (gapHandling !== "silent") {
    recordParameterGaps(parameterCallsByKey, summariesByKey, passedPositions);
  }

  return {
    summaries,
    summariesByKey,
    targetsByKey,
    stopsByKey,
    argTargetsByKey,
    possibleTargetsByKey,
    parameterCallsByKey,
    propertyReadsByKey,
    receiverClassesByKey,
    passedPositions,
    followedKeys,
    scans,
    charges,
    beforeGaps,
  };
}

/** The blocks and lambdas a pack claims in this body, each with the key the walk keeps it under. */
function claimedSeeds(
  source: ReachedFunction,
  facts: Database | undefined,
): { key: string; target: ReachedFunction }[] {
  return claimedNodesOf(source.node, facts).map((node) => ({
    key: nodeId(source.file, node),
    target: {
      file: source.file,
      node,
      name: "<anon>",
      exportPath: [],
      enclosingQualifiedName: source.enclosingQualifiedName,
    },
  }));
}

/**
 * A method reached on a subclass, set against the same method on its own
 * class. It differs when one of its calls goes somewhere else there. A
 * call that stops on both for different reasons links nowhere either
 * way, so it does not count.
 */
function variantOf(
  key: string,
  scans: ReadonlyMap<string, StoredScan>,
  placementsOf: (key: string) => BodyPlacements,
): ReceiverVariant {
  return {
    key,
    differs: !sameDeclarations(
      placementsOf(key),
      placementsOf(plainKeyOf(key)),
    ),
    calls: scans.get(key)?.followed.map((target) => target.key) ?? [],
  };
}

/** A stored target whose node is no longer where the stored key says, which an earlier check should have caught. */
export class ReplayFailed extends Error {
  constructor(readonly key: string) {
    super(`The cache stored a method at ${key}, and nothing is there now.`);
  }
}

function chargeOf(
  charges: Map<string, Dependencies>,
  key: string,
): Dependencies {
  let charge = charges.get(key);
  if (charge === undefined) {
    charge = noDependencies();
    charges.set(key, charge);
  }
  return charge;
}

/** A body the round reaches: one to scan, or one an earlier run scanned. */
type RoundEntry =
  | { readonly key: string; readonly stored: StoredScan }
  | { readonly key: string; readonly source: ReachedFunction };

/** What one body's scan reads before it walks the calls. */
type BodyReads = BodyCalls & {
  spellings: CalleeSpellings;
  /** What each stopped call may run when it takes its method from a hash or `send`, by call node id. */
  dispatched: ReadonlyMap<number, DispatchedCall>;
};

/** One round's calls read and asked about together, which is how a run without a cache asks them. */
function batchedReads(
  round: readonly RoundEntry[],
  options: ReachOptions,
): Map<string, BodyReads> {
  const bodies = round.flatMap((entry) =>
    "source" in entry
      ? [{ key: entry.key, ...bodyOf(entry.source, options) }]
      : [],
  );
  const written = bodies.flatMap((body) => body.written);
  const spellings = calleeSpellings(
    [...written, ...bodies.flatMap((body) => body.handed)],
    options.context,
  );
  const dispatched = dispatchedAmong(written, spellings, options.context);
  return new Map(
    bodies.map((body) => [body.key, { ...body, spellings, dispatched }]),
  );
}

/**
 * The calls the walk could not follow, asked as one question about
 * whether each takes its method from a hash or picks it with `send`.
 * Ruby runs a method by the name a call writes, so only a `send` or a
 * call that runs a proc can take what it runs from a hash. A call through
 * the body's own parameter runs whatever the caller passed, so it is left
 * out.
 */
function dispatchedAmong(
  written: readonly { call: RbNode; site: CallSite }[],
  spellings: CalleeSpellings,
  ctx: ReachContext,
): ReadonlyMap<number, DispatchedCall> {
  return dispatchedCalls(
    written.filter(({ call, site }) => {
      if (!mayRunAnEntry(call)) {
        return false;
      }
      const outcome = resolveCallee(call, site, ctx, spellings);
      return outcome.kind === "stopped" && outcome.reason !== "callerSupplied";
    }),
    ctx,
  );
}

/** A `send`, or a call that runs the proc its receiver is: `f.call(x)` or `f.(x)`. */
function mayRunAnEntry(call: RbNode): boolean {
  const sent = calleeMethodName(call);
  if (sent !== undefined && SENDING_METHODS.has(sent)) {
    return true;
  }
  if (call.type !== "call" || field(call, "receiver") === null) {
    return false;
  }
  const method = field(call, "method");
  return method === null || method.text === INVOKE_METHOD;
}

/**
 * Scans one body. With a cache recording, the body's own reads are asked
 * about on their own and charged to it, with its file, since the
 * evaluator may read what the file declares around the body. The methods
 * it reaches are charged by key, since their spans go on its summary.
 */
function scanOnce(
  source: ReachedFunction,
  key: string,
  options: ReachOptions,
  read: BodyReads | undefined,
  charges: Map<string, Dependencies>,
): Scan {
  const ledger = options.ledger;
  if (ledger === undefined) {
    return scanBody(
      source,
      options.context,
      options,
      read ?? ownReads(source, options),
    );
  }
  return ledger.charging(chargeOf(charges, key), () => {
    // Nothing an earlier body evaluated may be served to this one uncharged.
    forgetEvaluations(options.context.facts);
    ledger.readFile(source.file);
    const scan = scanBody(
      source,
      options.context,
      options,
      ownReads(source, options),
    );
    for (const target of scan.followed) {
      ledger.touchKey(keyOf(target));
    }
    return scan;
  });
}

/** One body's calls, asked about on their own. */
function ownReads(source: ReachedFunction, options: ReachOptions): BodyReads {
  const body = bodyOf(source, options);
  const spellings = calleeSpellings(
    [...body.written, ...body.handed],
    options.context,
  );
  return {
    ...body,
    spellings,
    dispatched: dispatchedAmong(body.written, spellings, options.context),
  };
}

function storedScan(scan: Scan): StoredScan {
  return {
    followed: scan.followed.map((target) => ({
      key: keyOf(target),
      file: target.file,
      name: target.name,
      exportPath: target.exportPath,
      enclosingQualifiedName: target.enclosingQualifiedName,
      ...(target.receiverClass === undefined
        ? {}
        : { receiverClass: target.receiverClass }),
    })),
    stops: scan.stops,
    targets: [...scan.targets],
    argTargets: [...scan.argTargets].map(([callee, byPosition]) => [
      callee,
      [...byPosition],
    ]),
    possibleTargets: [...scan.possibleTargets].map(([callee, places]) => [
      callee,
      [...places],
    ]),
    parameterCalls: [...scan.parameterCalls],
    passedPositions: [...scan.passedPositions],
    propertyReads: [...scan.propertyReads],
    receiverClasses: [...scan.receiverClasses],
  };
}

function scanFromStored(
  stored: StoredScan,
  functionFor: (target: StoredTarget) => ReachedFunction,
): Scan {
  return {
    followed: stored.followed.map(functionFor),
    stops: stored.stops,
    targets: new Map(stored.targets),
    argTargets: new Map(
      stored.argTargets.map(([callee, byPosition]) => [
        callee,
        new Map(byPosition),
      ]),
    ),
    possibleTargets: new Map(stored.possibleTargets),
    parameterCalls: stored.parameterCalls,
    passedPositions: new Set(stored.passedPositions),
    propertyReads: new Set(stored.propertyReads),
    receiverClasses: new Map(stored.receiverClasses ?? []),
  };
}

/** The walk's key for a method, which is a variant's own when it runs on a subclass. */
function keyOf(target: ReachedFunction): string {
  const key = nodeId(target.file, target.node);
  return target.receiverClass === undefined
    ? key
    : variantKey(key, target.receiverClass);
}

/** The method running on the class it is written in. */
function plainOf(target: ReachedFunction): ReachedFunction {
  const { receiverClass: _, ...plain } = target;
  return plain.enclosingQualifiedName === null
    ? plain
    : { ...plain, exportPath: [plain.enclosingQualifiedName, plain.name] };
}

/** Where a call's callee is declared, with the subclass it runs on when it inherits it. */
function placeOf(
  target: ReachedFunction,
  displayPathOf: (file: string) => string,
): DeclaredAt {
  const place = {
    file: displayPathOf(target.file),
    span: spanOf(target.node),
  };
  return target.receiverClass === undefined
    ? place
    : {
        ...place,
        receiverClass: subclassAt(target.receiverClass, displayPathOf),
      };
}

function subclassAt(
  subclass: SubclassPlace,
  displayPathOf: (file: string) => string,
): SubclassPlace {
  return { name: subclass.name, file: displayPathOf(subclass.file) };
}

/**
 * Removes the calls that reached nothing from a unit built before the
 * walk ran: property reads, and chain links the outer call covers.
 */
export function dropPropertyReads(
  raw: RawCodeStructure,
  dropped: ReadonlySet<string> | undefined,
): void {
  if (dropped === undefined) {
    return;
  }
  for (const branch of raw.branches) {
    branch.effects = branch.effects.filter((effect) => {
      if (effect.type !== "invocation") {
        return true;
      }
      const place = placeOfEffect(effect);
      return place === undefined || !dropped.has(place);
    });
  }
  raw.branches = raw.branches.filter((branch) => !saysNothing(branch));
}

/**
 * A branch with no terminal, conditions or effects. Such a branch is
 * removed. A unit left with no branches reports that its body went
 * unread, which is correct for a resolver whose only statement was a
 * property read.
 */
function saysNothing(branch: RawCodeStructure["branches"][number]): boolean {
  return (
    branch.terminal.kind === "void" &&
    branch.conditions.length === 0 &&
    branch.effects.length === 0 &&
    (branch.extraEffects ?? []).length === 0
  );
}

/** What one pass over a body found. The fields match the per-key maps on `ReachedUnits`. */
interface Scan {
  readonly followed: ReachedFunction[];
  readonly stops: UnfollowedCall[];
  readonly targets: ReadonlyMap<string, DeclaredAt>;
  readonly argTargets: ReadonlyMap<string, ReadonlyMap<number, DeclaredAt>>;
  /** Where each method a hash or `send` call may run is declared, by callee text. */
  readonly possibleTargets: ReadonlyMap<string, readonly DeclaredAt[]>;
  readonly parameterCalls: readonly ParameterCall[];
  readonly passedPositions: ReadonlySet<string>;
  /** The no-argument calls and chain links in this body that reached no project method, by `callPlace`. */
  readonly propertyReads: ReadonlySet<string>;
  /** In a test, the class each call was sent to, by callee text. */
  readonly receiverClasses: ReadonlyMap<string, ReceiverClass>;
}

const EMPTY_SCAN: Scan = {
  followed: [],
  stops: [],
  targets: new Map(),
  argTargets: new Map(),
  possibleTargets: new Map(),
  parameterCalls: [],
  passedPositions: new Set(),
  propertyReads: new Set(),
  receiverClasses: new Map(),
};

/**
 * The `:name` symbol of a bare `method(:name)` argument, also when passed
 * as an `&` block argument, or null for any other argument.
 */
function methodReferenceSymbol(node: RbNode): RbNode | null {
  const target =
    node.type === "block_argument" ? bodyStatements(node)[0] : node;
  if (
    target === undefined ||
    target.type !== "call" ||
    field(target, "receiver") !== null ||
    field(target, "method")?.text !== "method"
  ) {
    return null;
  }
  const args = field(target, "arguments");
  const argChildren = args === null ? [] : bodyStatements(args);
  return argChildren.length === 1 && argChildren[0]?.type === "simple_symbol"
    ? (argChildren[0] as RbNode)
    : null;
}

/** A body's calls, collected before the round asks the rules about all of them at once. */
interface BodyCalls {
  readonly calls: RbNode[];
  /** Every call in this body with no arguments, and every link of a chain. The summary already has an effect for each, and keeps it only when the walk says so. */
  readonly walkSettles: RbNode[];
  /** The links of a chain among the calls, by node id. */
  readonly links: ReadonlySet<number>;
  readonly site: CallSite;
  /** Where one call is written, which for an example that runs a shared group's blocks can be another file. */
  readonly siteFor: (call: RbNode) => CallSite;
  /** The predicate a matcher call in an example calls, and on what. */
  readonly predicateOf: (call: RbNode) => PredicateCall | null;
  readonly written: { call: RbNode; site: CallSite }[];
  /** For a file's load-time statements, the calls in the blocks it hands to other methods, which the walk lists as stops instead of following. */
  readonly handed: { call: RbNode; site: CallSite }[];
}

/**
 * The calls in this body to ask the rules about. A call with no arguments
 * is included when the facts say something about its receiver, because
 * the rules then decide whether it is a call. When they say nothing, it
 * is already a property read.
 */
function bodyOf(source: ReachedFunction, options: ReachOptions): BodyCalls {
  const site = siteOf(source, claimsFactsOf(options));
  const run = options.examples?.runOf(source.node, source.file) ?? null;
  const siteFor = (call: RbNode): CallSite => {
    const file = run?.fileOf(call) ?? source.file;
    return file === source.file
      ? site
      : { ...site, file, method: enclosingDefinition(call) };
  };
  const written = callsWrittenIn(source.node, run, options);
  const reported = (among: RbNode[]): RbNode[] =>
    callsReported(
      among,
      (call) =>
        mayRunAnEntry(call) ||
        mightReadAsACall(call, siteFor(call), options.context),
    );
  const calls = reported(written);
  const handed =
    source.node.type === PROGRAM_TYPE
      ? reported(
          handedBlockCalls(
            source.node,
            options.context.facts,
            options.inheritedMethods,
          ),
        )
      : [];
  const links = innerLinks(written);
  return {
    calls,
    walkSettles: written.filter(
      (call) => mayBeNoCall(call) || links.has(call.id),
    ),
    links,
    site,
    siteFor,
    predicateOf: (call) => run?.predicateOf?.(call) ?? null,
    written: calls.map((call) => ({ call, site: siteFor(call) })),
    handed: handed.map((call) => ({ call, site: siteFor(call) })),
  };
}

/**
 * The calls this source writes. A test example also runs the hooks and
 * values around it, so their calls are read with its own, and the calls
 * the test runner handles itself are left out.
 */
function callsWrittenIn(
  node: RbNode,
  run: ExampleRun | null,
  options: ReachOptions,
): RbNode[] {
  const { facts } = options.context;
  if (run !== null) {
    return exampleCalls(run, options.inheritedMethods, facts).filter(
      (call) => !run.isRunnerCall(call),
    );
  }
  const read = readableBodyOf(node, claimsFactsOf(options));
  return read === null ? [] : bodyCalls(read, options.inheritedMethods, facts);
}

/**
 * The statements this source runs. For a program node they are the file's
 * load-time statements, and for a method or a block, its body.
 */
function readableBodyOf(
  node: RbNode,
  facts: Database | undefined,
): ReadableBody | null {
  return node.type === PROGRAM_TYPE
    ? moduleScopeBody(node)
    : methodBody(node, { facts });
}

/**
 * Where this source's calls are written. At module scope, names are keyed
 * on the file instead of a method, matching how the value facts key them.
 * A block's names belong to the method it is written in, or to the file.
 * A claimed block is read as its method read it before the claim.
 */
function siteOf(
  source: ReachedFunction,
  facts: Database | undefined,
): CallSite {
  const claimer = claimingMethodOf(source.node, facts);
  return {
    file: source.file,
    method: claimer ?? localsOwnerOf(source.node),
    owner: nodeId(source.file, claimer ?? source.node),
    enclosingQualifiedName: source.enclosingQualifiedName,
    receiverClass: source.receiverClass,
    ...(isDefineMethodBody(source.node) ? { selfIsInstance: true } : {}),
  };
}

/** Whether `node` is the inline block or lambda passed to a `define_method` call, which always runs on an instance. */
function isDefineMethodBody(node: RbNode): boolean {
  const parent = node.parent;
  if (BLOCK_TYPES.has(node.type)) {
    return (
      parent?.type === "call" &&
      field(parent, "method")?.text === "define_method"
    );
  }
  if (node.type === LAMBDA_TYPE && parent?.type === "argument_list") {
    const call = parent.parent;
    return (
      call?.type === "call" && field(call, "method")?.text === "define_method"
    );
  }
  return false;
}

function localsOwnerOf(node: RbNode): RbNode | null {
  if (node.type === PROGRAM_TYPE) {
    return null;
  }
  return BLOCK_TYPES.has(node.type) ? enclosingDefinition(node) : node;
}

/**
 * The calls this body makes, out of the ones the round asked about. A
 * no-argument call whose receiver the rules settled on something in the
 * run is kept and resolved like any other call. Otherwise it is a
 * property read, with no invocation and no gap. A subscript is kept only
 * when it runs a `[]` the project writes, since on anything else it takes
 * an entry out.
 */
function callsMade(
  asked: readonly RbNode[],
  siteFor: (call: RbNode) => CallSite,
  ctx: ReachContext,
  spellings: CalleeSpellings,
  inExample: boolean,
): RbNode[] {
  return asked.filter((call) => {
    const site = siteFor(call);
    if (isSubscript(call)) {
      return resolveCallee(call, site, ctx, spellings).kind === "followed";
    }
    return (
      !isArglessReceiverCall(call) ||
      readsAsACall(call, site, ctx, spellings) ||
      (inExample && readsTheObjectSetUp(call, site, ctx, spellings))
    );
  });
}

/**
 * Whether a no-argument call in a test resolves to a project method, or
 * is sent to a class the project defines. A test reads the object it set
 * up, `order.cancelled?` or the column `order.state`, and either is a
 * call on that class, which the intent check counts.
 */
function readsTheObjectSetUp(
  call: RbNode,
  site: CallSite,
  ctx: ReachContext,
  spellings: CalleeSpellings,
): boolean {
  const outcome = resolveCallee(call, site, ctx, spellings);
  return outcome.kind === "followed" || outcome.onClass !== undefined;
}

/** The methods a call runs, one it was followed into or each one a hash or `send` may pick. */
function methodsRun(
  settled: CalleeResolution,
  dispatched: DispatchedCall | undefined,
): readonly ReachedFunction[] {
  return settled.kind === "followed"
    ? [settled.target]
    : (dispatched?.targets ?? []);
}

function linksLast(
  calls: readonly RbNode[],
  links: ReadonlySet<number>,
): readonly RbNode[] {
  return [
    ...calls.filter((call) => !links.has(call.id)),
    ...calls.filter((call) => links.has(call.id)),
  ];
}

/** What the calls of a body that are not links run, by the text the link step matches them on. */
class MethodsByText {
  private readonly ran = new Map<string, string>();

  record(callee: string, runs: readonly ReachedFunction[]): void {
    this.ran.set(normalizeCalleeText(callee), namesOf(runs));
  }

  /** Whether a link that runs these can be listed beside them. */
  agrees(callee: string, runs: readonly ReachedFunction[]): boolean {
    const other = this.ran.get(normalizeCalleeText(callee));
    return runs.length > 0 && (other === undefined || other === namesOf(runs));
  }
}

function namesOf(runs: readonly ReachedFunction[]): string {
  return runs.map(keyOf).sort().join("\u0000");
}

function scanBody(
  source: ReachedFunction,
  ctx: ReachContext,
  options: ReachOptions,
  read: BodyReads,
): Scan {
  const displayPathOf = options.displayPathOf;
  if (readableBodyOf(source.node, claimsFactsOf(options)) === null) {
    return EMPTY_SCAN;
  }

  const site = read.site;
  const inExample =
    (options.examples?.runOf(source.node, source.file) ?? null) !== null;
  const calls = callsMade(
    read.calls,
    read.siteFor,
    ctx,
    read.spellings,
    inExample,
  );
  const ownParameters = positionalParameters(source.node).map((p) => p.name);

  const followed: ReachedFunction[] = [];
  const stops = new StopList();
  const placements = new TargetPlacements();
  const receiverClasses = new ReceiverClasses();
  const parameterCalls: ParameterCall[] = [];
  const passedPositions = new Set<string>();
  const seen = new Set<string>();
  const parameterCallsSeen = new Set<string>();
  // No-argument calls and chain links that stay calls: each one that
  // reached a project method, and in a test each one sent to a class the
  // project defines.
  const keptArgless = new Set<number>();

  // Records each `method(:name)` argument as passed into that position of
  // the callee, under a variant's key and its method's own, since either
  // may summarize it, so it can be joined to the parameter it calls.
  const recordPassedArgs = (
    call: RbNode,
    callee: string,
    target: ReachedFunction | null,
  ): void => {
    const args = field(call, "arguments");
    if (args === null) {
      return;
    }
    const calleeKeys =
      target === null ? [] : [keyOf(target), keyOf(plainOf(target))];
    const passes = (position: number): void => {
      for (const calleeKey of calleeKeys) {
        passedPositions.add(`${calleeKey}#${position}`);
      }
    };
    const argNodes = bodyStatements(args);
    for (let position = 0; position < argNodes.length; position += 1) {
      // A lambda written at the call is part of this body, which already
      // has its calls, so the callee calling it through that parameter is
      // no gap.
      if (argNodes[position]?.type === LAMBDA_TYPE) {
        passes(position);
        continue;
      }
      const symbol = methodReferenceSymbol(argNodes[position] as RbNode);
      if (symbol === null) {
        continue;
      }
      const resolved = resolveMethodReference(symbol.text.slice(1), site, ctx);
      if (resolved === null) {
        continue;
      }
      const key = keyOf(resolved);
      if (!seen.has(key)) {
        seen.add(key);
        followed.push(resolved);
      }
      placements.placeArg(callee, position, placeOf(resolved, displayPathOf));
      passes(position);
    }
  };

  // A write through a model runs the callbacks its class registered. The
  // body never calls them by name, so the storage recognizer supplies them.
  const followCallback = (name: string, key: string): void => {
    const target = ctx.definitions.get(key);
    if (target === undefined) {
      return;
    }
    const targetKey = keyOf(target);
    if (!seen.has(targetKey)) {
      seen.add(targetKey);
      followed.push(target);
    }
    placements.place(name, {
      file: displayPathOf(target.file),
      span: spanOf(target.node),
    });
  };

  const follow = (target: ReachedFunction): void => {
    const key = keyOf(target);
    if (!seen.has(key)) {
      seen.add(key);
      followed.push(target);
    }
  };

  const ranByText = new MethodsByText();
  for (const call of linksLast(calls, read.links)) {
    const callee = calleeText(call);
    const callSite = read.siteFor(call);
    const predicate = read.predicateOf(call);
    const settled =
      predicate === null
        ? resolveCallee(call, callSite, ctx, read.spellings)
        : resolveMethodOn(predicate.target, predicate.method, callSite, ctx);
    const dispatched =
      settled.kind === "stopped" ? read.dispatched.get(call.id) : undefined;
    const [only] = dispatched?.targets ?? [];
    // The outer call already covers a link that runs nothing here. The link
    // step goes by text, so a link that shares its text with a call that
    // runs something else is followed and left off the list.
    const link = read.links.has(call.id);
    const runs = methodsRun(settled, dispatched);
    if (link && !ranByText.agrees(callee, runs)) {
      runs.forEach(follow);
      continue;
    }

    if (!link) {
      ranByText.record(callee, runs);
    }

    // A call that may run any of several methods from a hash or a `send`
    // is followed into each, and placed as possible.
    if (dispatched !== undefined && only !== undefined && !dispatched.certain) {
      dispatched.targets.forEach(follow);
      placements.placePossible(
        callee,
        dispatched.targets.map((target) => placeOf(target, displayPathOf)),
      );
      if (link) {
        keptArgless.add(call.id);
      } else if (dispatched.unresolved > 0) {
        stops.add({ callee, reason: "unsettledValue" });
      }
      continue;
    }
    const outcome: CalleeResolution =
      only === undefined ? settled : { kind: "followed", target: only };
    if (options.storage !== undefined) {
      for (const callback of callbacksReached(
        call,
        callSite.file,
        options.storage,
        callSite.method,
      )) {
        followCallback(callback.name, callback.key);
      }
    }
    placeCallee(placements, outcome, call, {
      callerFile: callSite.file,
      displayPathOf,
    });
    if (inExample && outcome.onClass !== undefined) {
      receiverClasses.add(callee, {
        file: displayPathOf(fileOfKey(outcome.onClass.key)),
        name: outcome.onClass.name,
      });
      keptArgless.add(call.id);
    }
    recordPassedArgs(
      call,
      callee,
      outcome.kind === "followed" ? outcome.target : null,
    );

    if (outcome.kind === "stopped") {
      // A call the storage or job recognizer records is already in the
      // summary as database work or an enqueue, so it is not a gap here.
      const claimed =
        (options.storage !== undefined &&
          storageClaims(
            call,
            callSite.file,
            options.storage,
            callSite.method,
          )) ||
        jobClaims(call, callSite.file, options.jobs, callSite.method);
      if (!claimed && worthRecording(outcome.reason)) {
        stops.add({
          callee,
          reason: outcome.reason,
          ...(resultUsedAsValue(call) ? { usedAsValue: true } : {}),
        });
      }
      if (
        outcome.reason === "callerSupplied" &&
        !parameterCallsSeen.has(callee)
      ) {
        const receiverName = field(call, "receiver")?.text;
        const parameterIndex =
          receiverName === undefined ? -1 : ownParameters.indexOf(receiverName);
        if (parameterIndex !== -1) {
          parameterCallsSeen.add(callee);
          parameterCalls.push({ callee, parameterIndex });
        }
      }
      continue;
    }
    if (mayBeNoCall(call) || link) {
      keptArgless.add(call.id);
    }
    follow(outcome.target);
  }

  const handed = callsMade(
    read.handed.map(({ call }) => call),
    read.siteFor,
    ctx,
    read.spellings,
    false,
  );
  for (const call of handed) {
    const outcome = resolveCallee(
      call,
      read.siteFor(call),
      ctx,
      read.spellings,
    );
    if (outcome.kind === "followed") {
      stops.add({ callee: calleeText(call), reason: "handedBlock" });
    }
  }

  return {
    followed,
    stops: stops.stops,
    targets: placements.targets,
    argTargets: placements.argTargets,
    possibleTargets: placements.possibleTargets,
    parameterCalls,
    passedPositions,
    propertyReads: propertyReadsAmong(read.walkSettles, calls, keptArgless),
    receiverClasses: receiverClasses.settled,
  };
}

/**
 * Where the link step looks for a call's summary. A stop is placed at its
 * own call, where no summary can be, so nothing links it. A call on
 * `self` the resolver could not settle is left unplaced, and the link
 * step then matches it by name in its own file. Any other call that
 * nothing declares is placed at its call too, since a method of the same
 * name elsewhere in the caller's file is never what `rows.delete(x)` runs.
 */
function placeCallee(
  placements: TargetPlacements,
  outcome: CalleeResolution,
  call: RbNode,
  where: { callerFile: string; displayPathOf: (file: string) => string },
): void {
  const callee = calleeText(call);
  if (outcome.kind === "followed") {
    placements.place(callee, placeOf(outcome.target, where.displayPathOf));
    return;
  }

  if (outcome.matchByName === true) {
    return;
  }

  placements.placeStop(callee, {
    file: where.displayPathOf(where.callerFile),
    span: spanOf(call),
  });
}

/**
 * The calls the walk settles that did not stay calls, by `callPlace`. A test
 * example runs blocks from several files, so a kept call protects its place.
 */
function propertyReadsAmong(
  walkSettles: readonly RbNode[],
  made: readonly RbNode[],
  keptArgless: ReadonlySet<number>,
): ReadonlySet<string> {
  const settled = new Set(walkSettles.map((call) => call.id));
  const kept = new Set(
    made
      .filter((call) => !settled.has(call.id) || keptArgless.has(call.id))
      .map(callPlace),
  );
  return new Set(
    walkSettles.map(callPlace).filter((place) => !kept.has(place)),
  );
}

/**
 * A reached method's unit. A module export is built the same way, with
 * the binding that keys it by its module, so the two cannot drift apart.
 */
export function libraryUnit(
  target: Omit<ReachedFunction, "enclosingQualifiedName">,
  options: BodyReadOptions & Pick<ReachOptions, "displayPathOf">,
  binding: BoundaryBinding = functionCallBinding({
    transport: "in-process",
    recognition: "reachable",
  }),
  raises: readonly EndingCall[] = [],
): RawCodeStructure {
  const { file, node, name, exportPath } = target;
  const body = bodyOfMethod(node, file, options);
  const range = rangeOf(node);
  const parameters = positionalParameters(
    node,
    parameterDefaults(node, claimsFactsOf(options)),
  );
  const flags = optionParserFlagReads(
    node,
    parameters.map((parameter) => parameter.name),
  );
  const effects = body.effects ?? [];
  const branches = exitingBranches(
    node,
    effects,
    options.facts,
    raises,
    options.exceptions,
  ) ?? [
    {
      conditions: [],
      terminal: {
        kind: "return",
        statusCode: null,
        body: null,
        exceptionType: null,
        message: null,
        component: null,
        renderTree: null,
        delegateTarget: null,
        emitEvent: null,
        location: range,
      },
      effects: [],
      location: range,
      isDefault: true,
    },
  ];
  return {
    identity: {
      name,
      nameKind: "binding",
      kind: "library",
      file: options.displayPathOf(file),
      range,
      span: spanOf(node),
      exportName: exportPath[0] ?? name,
      exportPath,
    },
    boundaryBinding: binding,
    parameters,
    branches: withSlotSources(
      branches.map((branch) =>
        withEffectsThatRun(branch, {
          effects,
          extraEffects: body.extraEffects,
        }),
      ),
      body.provenance,
    ),
    ...(flags.length === 0 ? {} : { extraInputReads: flags }),
    bodyContent: body.bodyContent ?? "absent",
    dependencyCalls: [],
    declaredContract: null,
  };
}

/** A method's parameters as a summary lists them, with the defaults given for them. */
export function positionalParameters(
  node: RbNode,
  defaults: ReadonlyMap<string, ValueRef> = new Map(),
): RawParameter[] {
  const parameters = field(node, "parameters");
  if (parameters === null) {
    return [];
  }
  const out: RawParameter[] = [];
  let position = 0;
  for (const param of bodyStatements(parameters)) {
    const name = parameterName(param);
    if (name === null) {
      continue;
    }
    const fallback = defaults.get(name);
    out.push({
      name,
      position,
      role: name,
      typeText: null,
      ...(fallback === undefined ? {} : { default: fallback }),
    });
    position += 1;
  }
  return out;
}

function parameterName(param: RbNode): string | null {
  if (param.type === "identifier") {
    return param.text;
  }
  const named = field(param, "name");
  return named !== null && named.type === "identifier" ? named.text : null;
}
