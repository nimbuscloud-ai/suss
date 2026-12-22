/**
 * What each boundary reaches, on both sides of a diff.
 *
 * A reviewer of a pull request cares which requests now touch something
 * they did not touch before, such as a route that started writing to a
 * table or a handler that stopped calling another service. A change deep
 * in a call chain matters only through those requests. So the walk starts
 * at every unit serving a boundary, follows the calls out of it, and
 * collects the boundaries it reaches.
 *
 * It walks the `calls` facts breadth-first instead of running a reach
 * query per boundary, because a project with a thousand routes would run
 * a thousand fixpoints that way.
 */

import {
  BOUNDARY_ROLE,
  isRuntimeConfigProvider,
  leavesTheProcess,
} from "@suss/behavioral-ir";
import {
  boundariesTouchedBy,
  boundarySpelling,
  functionOf,
  hopSpelling,
  NO_ACCESS,
  readCallFacts,
  runtimeReads,
  touchLabel,
} from "@suss/checker";
import { labelWithDetail } from "@suss/ir-core";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type {
  Access,
  CallEdge,
  CallFacts,
  EnvVarRead,
  FunctionKey,
} from "@suss/checker";
import type { BoundaryBinding, Relation } from "@suss/ir-core";

/** One boundary a unit reaches, and the chain of calls that gets there. */
export interface ReachedEffect {
  readonly relation: Relation;
  /** The boundary and the detail together, which is how a report prints them. */
  readonly label: string;
  readonly boundary: string;
  readonly binding: BoundaryBinding;
  /** The variable a config read takes, which the boundary label leaves out. */
  readonly detail?: string;
  /** The calls from the unit serving the boundary to the unit that touches this one. */
  readonly through: readonly string[];
  /** Set when a call in `through` may run another function instead. */
  readonly possible?: true;
  /** What each access along any chain states about the columns it touches. */
  readonly accesses: readonly Access[];
}

/** A unit serving a boundary, and what a request through it reaches. */
export interface ServedBoundaryReach {
  readonly summary: BehavioralSummary;
  readonly boundary: string;
  readonly binding: BoundaryBinding;
  readonly effects: readonly ReachedEffect[];
}

/** What one boundary reaches, on one side of the diff. */
interface Entrypoint {
  readonly boundary: string;
  readonly binding: BoundaryBinding;
  readonly unit: string;
  readonly file: string;
  readonly reached: Map<string, ReachedEffect>;
}

/** How a boundary and what it reaches changed. */
export interface EntrypointChange {
  readonly key: string;
  readonly boundary: string;
  readonly binding: BoundaryBinding;
  readonly unit: string;
  readonly file: string;
  /** Whether the whole boundary is new, gone, or was there before. */
  readonly change: "added" | "removed" | "changed";
  readonly gained: readonly ReachedEffect[];
  readonly lost: readonly ReachedEffect[];
}

/**
 * The most functions one walk visits. The visited set already stops
 * cycles. This cap stops a graph so wide that walking it from every
 * boundary would cost more than the answer is worth.
 */
const WALK_LIMIT = 5000;

/**
 * The key that pairs a boundary across the two sides of the diff. It
 * includes the boundary as well as the unit because one function often
 * serves many boundaries: a shared `respond` middleware is the handler of
 * every route that lists it last.
 */
export function entrypointKey(
  file: string,
  unit: string,
  boundary: string,
): string {
  return `${boundary} ${file}::${unit}`;
}

function effectKey(relation: Relation, label: string): string {
  return `${relation} ${label}`;
}

function adjacency(edges: readonly CallEdge[]): Map<FunctionKey, CallEdge[]> {
  const out = new Map<FunctionKey, CallEdge[]>();
  for (const edge of edges) {
    const from = out.get(edge.from);
    if (from === undefined) {
      out.set(edge.from, [edge]);
      continue;
    }
    from.push(edge);
  }
  return out;
}

/** A function the walk reaches, and the calls that got there. */
interface Reaching {
  fn: FunctionKey;
  through: string[];
  possible: boolean;
}

/**
 * Every boundary reachable from one function, with the shortest chain of
 * calls to each. The routes that function serves are left out.
 */
function reachedFrom(
  start: FunctionKey,
  out: ReadonlyMap<FunctionKey, CallEdge[]>,
  facts: CallFacts,
): Map<string, ReachedEffect> {
  const reached = new Map<string, ReachedEffect>();
  const seen = new Set<FunctionKey>([start]);
  let frontier: Reaching[] = [{ fn: start, through: [], possible: false }];
  let walked = 0;

  while (frontier.length > 0 && walked < WALK_LIMIT) {
    const next: Reaching[] = [];
    for (const { fn, through, possible } of frontier) {
      walked += 1;
      for (const summary of facts.units.get(fn) ?? []) {
        for (const touch of boundariesTouchedBy(summary)) {
          if (
            !leavesTheProcess(touch.binding) ||
            (fn === start && touch.relation === "provides")
          ) {
            continue;
          }
          // Two variables read through one boundary get a line each.
          const label = touchLabel(touch);
          const key = effectKey(touch.relation, label);
          const access = touch.access ?? NO_ACCESS;
          const already = reached.get(key);
          if (already !== undefined) {
            reached.set(key, {
              ...already,
              accesses: [...already.accesses, access],
            });
            continue;
          }
          reached.set(key, {
            relation: touch.relation,
            label,
            boundary: touch.label,
            binding: touch.binding,
            ...(touch.detail === undefined ? {} : { detail: touch.detail }),
            through,
            ...(possible ? { possible } : {}),
            accesses: [access],
          });
        }
      }
      for (const edge of out.get(fn) ?? []) {
        if (seen.has(edge.to)) {
          continue;
        }
        seen.add(edge.to);
        next.push({
          fn: edge.to,
          through: [...through, hopSpelling(edge, facts)],
          possible: possible || edge.recorded === "possible",
        });
      }
    }
    frontier = next;
  }

  return reached;
}

/** The boundary a unit serves from outside the process, if it serves one. */
function servedBinding(summary: BehavioralSummary): BoundaryBinding | null {
  const binding = summary.identity.boundaryBinding;
  if (
    binding === null ||
    BOUNDARY_ROLE[summary.kind] !== "provider" ||
    !leavesTheProcess(binding)
  ) {
    return null;
  }
  return binding;
}

/**
 * What each unit serving a boundary reaches, on one side. The diff and
 * the plain tree both call this, so they agree about what a route reaches.
 */
export function boundaryReach(
  summaries: readonly BehavioralSummary[],
): ServedBoundaryReach[] {
  const facts = readCallFacts(summaries);
  const out = adjacency(facts.edges());
  const environments = environmentReads(summaries);
  const reach: ServedBoundaryReach[] = [];

  for (const summary of summaries) {
    const binding = servedBinding(summary);
    if (binding === null) {
      continue;
    }
    const boundary = boundarySpelling(binding);
    const reached = reachedFrom(functionOf(summary), out, facts);
    for (const effect of environments.get(summary) ?? []) {
      reached.set(effectKey(effect.relation, effect.label), effect);
    }
    reach.push({ summary, boundary, binding, effects: [...reached.values()] });
  }

  return reach;
}

/**
 * The reads of each deployable's environment, by the code that runs in
 * it. That code includes what runs once when the process starts, such
 * as a service built at module scope, which no request reaches through
 * a call. The checker places code in a deployable, so a function that
 * starts reading a variable is reported for the same deployables the
 * pairing would call it missing from.
 */
function environmentReads(
  summaries: readonly BehavioralSummary[],
): Map<BehavioralSummary, ReachedEffect[]> {
  const byRuntime = new Map<BehavioralSummary, ReachedEffect[]>();
  if (!summaries.some(isRuntimeConfigProvider)) {
    return byRuntime;
  }
  for (const { runtime, binding, reads } of runtimeReads([...summaries])) {
    const byName = new Map<string, ReachedEffect>();
    for (const read of [...reads].sort(byReader)) {
      const already = byName.get(read.name);
      const access = { fields: [read.name], by: [] };
      if (already !== undefined) {
        byName.set(read.name, {
          ...already,
          accesses: [...already.accesses, access],
        });
        continue;
      }
      byName.set(read.name, {
        relation: "reads",
        label: labelWithDetail(binding, read.name),
        boundary: boundarySpelling(binding),
        binding,
        detail: read.name,
        through: [read.summary.identity.name],
        accesses: [access],
      });
    }
    byRuntime.set(runtime, [...byName.values()]);
  }
  return byRuntime;
}

/** Reads in file and unit order, so a report shows the same reader every run. */
function byReader(a: EnvVarRead, b: EnvVarRead): number {
  return (
    a.summary.location.file.localeCompare(b.summary.location.file) ||
    a.summary.identity.name.localeCompare(b.summary.identity.name)
  );
}

function entrypointsOf(
  summaries: readonly BehavioralSummary[],
): Map<string, Entrypoint> {
  const entrypoints = new Map<string, Entrypoint>();

  for (const { summary, boundary, binding, effects } of boundaryReach(
    summaries,
  )) {
    const key = entrypointKey(
      summary.location.file,
      summary.identity.name,
      boundary,
    );
    if (entrypoints.has(key)) {
      continue;
    }
    entrypoints.set(key, {
      boundary,
      binding,
      unit: summary.identity.name,
      file: summary.location.file,
      reached: new Map(
        effects.map((effect) => [
          effectKey(effect.relation, effect.label),
          effect,
        ]),
      ),
    });
  }

  return entrypoints;
}

function difference(
  from: ReadonlyMap<string, ReachedEffect>,
  against: ReadonlyMap<string, ReachedEffect>,
): ReachedEffect[] {
  const only: ReachedEffect[] = [];
  for (const [key, effect] of from) {
    if (!against.has(key)) {
      only.push(effect);
    }
  }
  return only.sort(
    (a, b) =>
      a.relation.localeCompare(b.relation) || a.label.localeCompare(b.label),
  );
}

const NOTHING: ReadonlyMap<string, ReachedEffect> = new Map();

function whichWay(
  before: Entrypoint | undefined,
  after: Entrypoint | undefined,
): EntrypointChange["change"] {
  if (before === undefined) {
    return "added";
  }
  return after === undefined ? "removed" : "changed";
}

function changeOf(
  before: Entrypoint | undefined,
  after: Entrypoint | undefined,
): EntrypointChange | null {
  const side = after ?? before;
  if (side === undefined) {
    return null;
  }
  const gained = difference(
    after?.reached ?? NOTHING,
    before?.reached ?? NOTHING,
  );
  const lost = difference(
    before?.reached ?? NOTHING,
    after?.reached ?? NOTHING,
  );
  if (gained.length === 0 && lost.length === 0) {
    return null;
  }
  return {
    key: entrypointKey(side.file, side.unit, side.boundary),
    boundary: side.boundary,
    binding: side.binding,
    unit: side.unit,
    file: side.file,
    change: whichWay(before, after),
    gained,
    lost,
  };
}

/**
 * Every boundary whose reach changed, sorted by name so two runs over
 * the same change print the same report.
 */
export function reachChanges(
  before: readonly BehavioralSummary[],
  after: readonly BehavioralSummary[],
): EntrypointChange[] {
  const beforeSide = entrypointsOf(before);
  const afterSide = entrypointsOf(after);
  const changes: EntrypointChange[] = [];

  for (const key of new Set([...beforeSide.keys(), ...afterSide.keys()])) {
    const change = changeOf(beforeSide.get(key), afterSide.get(key));
    if (change !== null) {
      changes.push(change);
    }
  }

  return changes.sort(
    (a, b) =>
      a.boundary.localeCompare(b.boundary) || a.unit.localeCompare(b.unit),
  );
}
