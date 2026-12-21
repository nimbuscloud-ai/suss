/**
 * The paths through one Go function to each place it ends. It finds the
 * exits, lowers the body with them as terminals, and has the shared path
 * engine enumerate the conditions on each path. Then it says, per path,
 * whether a return fails, and adds what the engine cannot see: the paths
 * a `goto` takes, and a break the lowering could not place.
 *
 * A caller that builds branches reads each exit's paths, the calls
 * `deferred` lists after a path's own (`inRunOrder`), and the goroutines
 * `spawned` lists as units of their own.
 */

import {
  enumerateOrDegrade,
  IdMap,
  IdSet,
  unmodeledFlowCondition,
} from "@suss/extractor";
import { askResolution, nodeOfKey, spanOfKey } from "@suss/resolution";

import { FUNCTION_TYPES, valueKeyOf } from "../facts/names.js";
import { deferredCallsOf, recoveringDeferOf } from "./deferred.js";
import { errorResultOf, goExitsOf, returnOutcomeOn } from "./exits.js";
import { lowerGoBody } from "./lowering.js";
import { predicateOf } from "./predicates.js";
import { spawnedCallsOf } from "./spawned.js";
import { labelOf } from "./syntax.js";

import type { Predicate } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  ConditionInfo,
  RawCondition,
  TerminalPlacement,
} from "@suss/extractor";
import type { GoFacts, GoFilesRead } from "../facts/modules.js";
import type { GoNode } from "../parser.js";
import type { CalledFunction, DeferredCall } from "./deferred.js";
import type { GoExit, ReturnOutcome, ReturnReading } from "./exits.js";
import type { SpawnedCall } from "./spawned.js";

export interface GoBodyReading extends ReturnReading {
  /** Follows a call to the functions it can run, so a deferred call to a function declared elsewhere is read for `recover()`. */
  readonly functionsOf?: (call: GoNode) => readonly CalledFunction[];
}

export interface GoExitPath {
  readonly conditions: readonly ConditionInfo<GoNode>[];
  /** The same conditions as a unit's branch states them, each with the predicate the checker reads. */
  readonly unitConditions: readonly RawCondition[];
  /** For a return, whether it hands back a non-nil error on this path. Null for any other exit. */
  readonly outcome: ReturnOutcome | null;
}

export interface GoExitPaths {
  readonly exit: GoExit;
  readonly paths: readonly GoExitPath[];
  /** The loop the exit is written in, for a reader that places effects. */
  readonly placement: TerminalPlacement | undefined;
}

export interface GoBodyPaths {
  readonly exits: readonly GoExitPaths[];
  /**
   * The paths that run off the end of the body. A function with no
   * results returns there. Go does not compile a function with results
   * that can, so for one of those every path here is one the lowering
   * could not rule out.
   */
  readonly fallthrough: readonly (readonly ConditionInfo<GoNode>[])[];
  /** The conditions of each path in `fallthrough`, as a unit's branch states them. */
  readonly fallthroughConditions: readonly (readonly RawCondition[])[];
  /** Why the paths are not read, or null when they are. Each exit then has one path, under one opaque condition. */
  readonly degraded: string | null;
  /** The labels a `goto` jumps to. Every exit past one has an extra opaque path. */
  readonly gotoLabels: readonly GoNode[];
  readonly deferred: readonly DeferredCall[];
  /** The deferred call that can stop a panic, or null. Past a panic, the function's paths are not followed. */
  readonly recovers: DeferredCall | null;
  readonly spawned: readonly SpawnedCall[];
}

function pastLabel(label: GoNode): ConditionInfo<GoNode> {
  return {
    sourceText: `reached past label ${labelOf(label) ?? ""}, which a goto jumps to`,
    polarity: "positive",
    source: "explicit",
    expression: null,
  };
}

/**
 * Where the paths a goto to `label` takes start. Past the label, and,
 * when a loop encloses the label, from the start of the outermost such
 * loop, since the loop runs its body again after the label.
 */
function regionStart(label: GoNode): number {
  let from = label.startIndex;
  for (let at = label.parent; at !== null; at = at.parent) {
    if (FUNCTION_TYPES.has(at.type)) {
      return from;
    }

    if (at.type === "for_statement") {
      from = at.startIndex;
    }
  }
  return from;
}

/**
 * Turns a path's condition into the condition a unit's branch states,
 * with its predicate. A path repeats the conditions of the branches it
 * passes, so each expression is read once per function.
 */
export function unitConditionReader(
  facts: Database | undefined,
): (condition: ConditionInfo<GoNode>) => RawCondition {
  const read = new IdMap<GoNode, Predicate>();
  const predicate = (expression: GoNode): Predicate => {
    const known = read.get(expression);
    if (known !== undefined) {
      return known;
    }
    const found = predicateOf(expression, facts);
    read.set(expression, found);
    return found;
  };
  return (condition) => ({
    sourceText: condition.sourceText,
    structured:
      condition.expression === null ? null : predicate(condition.expression),
    polarity: condition.polarity,
    source: condition.source,
  });
}

/** The paths through `fn`'s own body to each of its exits. */
export function goBodyPaths(fn: GoNode, reading: GoBodyReading): GoBodyPaths {
  const exits = goExitsOf(fn, reading.names);
  const statements = exits.map((exit) => exit.statement);
  const lowered = lowerGoBody(fn, {
    terminals: statements,
    endsByCall: new IdSet(
      exits
        .filter((exit) => exit.kind !== "return")
        .map((exit) => exit.statement),
    ),
  });
  const input = {
    statements: lowered.statements,
    terminalsByStmt: lowered.terminalsByStmt,
  };
  const unplaced =
    lowered.unplacedBreaks.length === 0
      ? null
      : "a break that ends a switch from where its case cannot be followed";
  const enumerated =
    unplaced === null
      ? enumerateOrDegrade(input, statements)
      : {
          byTerminal: new Map(
            statements.map((one) => [
              one,
              [[unmodeledFlowCondition<GoNode>(unplaced)]],
            ]),
          ),
          fallthrough: [[unmodeledFlowCondition<GoNode>(unplaced)]],
          placement: new Map<GoNode, TerminalPlacement>(),
          degraded: unplaced,
        };

  const regions = lowered.gotoLabels.map((label) => ({
    from: regionStart(label),
    condition: pastLabel(label),
  }));
  const viaGoto = (at: number): ConditionInfo<GoNode>[][] =>
    regions
      .filter((region) => at >= region.from)
      .map((region) => [region.condition]);

  const result = errorResultOf(fn, reading.names);
  const unitCondition = unitConditionReader(reading.facts);
  const fallthrough = [...enumerated.fallthrough, ...viaGoto(fn.endIndex)];
  return {
    exits: exits.map((exit) => ({
      exit,
      paths: [
        ...(enumerated.byTerminal.get(exit.statement) ?? []),
        ...viaGoto(exit.statement.startIndex),
      ].map((conditions) => ({
        conditions,
        unitConditions: conditions.map(unitCondition),
        outcome: returnOutcomeOn(exit, result, conditions, reading),
      })),
      placement: enumerated.placement.get(exit.statement),
    })),
    fallthrough,
    fallthroughConditions: fallthrough.map((path) => path.map(unitCondition)),
    degraded: enumerated.degraded,
    gotoLabels: lowered.gotoLabels,
    ...laterCalls(fn, reading),
  };
}

function laterCalls(
  fn: GoNode,
  reading: GoBodyReading,
): Pick<GoBodyPaths, "deferred" | "recovers" | "spawned"> {
  const deferred = deferredCallsOf(fn);
  return {
    deferred,
    recovers: recoveringDeferOf(deferred, reading.names, reading.functionsOf),
    spawned: spawnedCallsOf(fn),
  };
}

/** One run's facts, as `emitGoFacts` states them over the files `readGoFiles` read. */
export interface GoRun {
  readonly db: Database;
  readonly facts: GoFacts;
  readonly read: GoFilesRead;
}

const rootsByRead = new WeakMap<GoFilesRead, Map<string, GoNode>>();

function rootsOf(read: GoFilesRead): Map<string, GoNode> {
  const known = rootsByRead.get(read);
  if (known !== undefined) {
    return known;
  }
  const roots = new Map(read.files.map((one) => [one.path, one.root]));
  rootsByRead.set(read, roots);
  return roots;
}

/** What `goBodyPaths` reads for a function in `file`, from the run's facts. Null for a file the run did not read. */
export function bodyReadingIn(run: GoRun, file: string): GoBodyReading | null {
  const names = run.facts.files.get(file);
  if (names === undefined) {
    return null;
  }
  const roots = rootsOf(run.read);
  const functionsOf = (call: GoNode): CalledFunction[] => {
    const callee = call.childForFieldName("function");
    if (callee === null) {
      return [];
    }
    const key = valueKeyOf(names, callee);
    askResolution(run.db, [key]);
    return run.db.lookup("wantedResolves", 0, key).flatMap((row) => {
      const target = String(row[1]);
      const fn = nodeOfKey(roots, target);
      const span = spanOfKey(target);
      const calledNames =
        span === null ? undefined : run.facts.files.get(span.file);
      return fn === null ||
        !FUNCTION_TYPES.has(fn.type) ||
        calledNames === undefined
        ? []
        : [{ fn, names: calledNames }];
    });
  };
  return { names, facts: run.db, functionsOf };
}
