/**
 * Gives every function a run reaches a unit, with the calls it makes on
 * the branches they run on, so a question about what a route reaches can
 * be read off the summaries.
 *
 * `reachedBodies` finds the functions. This puts each call's effect on its
 * unit, with where the function it runs is declared, and keeps a stop for
 * each call suss couldn't follow. A function written inline that runs as
 * part of the one around it, as the one passed to `sort.Slice` does, gets
 * no unit, and its calls are the outer function's.
 */

import { StopList, worthRecording } from "@suss/behavioral-ir";
import { reachedBodies } from "@suss/resolution";

import { effectsFiringOn } from "../effectGuards.js";
import { callLinks, type ReachedCalls } from "./callLinks.js";
import { type SettledCall, settledCalls } from "./settledCalls.js";

import type { UnfollowedCall } from "@suss/behavioral-ir";
import type { BodyReach, CallReach } from "@suss/resolution";
import type { PlacedEffect } from "../effectGuards.js";
import type { RawBranch, RawCodeStructure, RawEffect } from "../index.js";
import type { BodyPlaces, ReachedCode, ReachRoot } from "./reachedCode.js";

/** A unit on a body the run reaches, and the calls in it suss couldn't follow. */
export interface ReachedUnit {
  readonly body: string;
  readonly structure: RawCodeStructure;
  readonly stops: readonly UnfollowedCall[];
}

/** The units the roots came with and one for each other body they reach, in source order. */
export function reachedUnits(
  code: ReachedCode,
  roots: readonly ReachRoot[],
): ReachedUnit[] {
  const bodies = reachedBodies(
    code.db,
    roots.map((root) => root.body),
    code.program,
  );
  const described = unitsByBody(roots);
  const calls = [...bodies.values()].flatMap((reach) => reach.calls);
  const settled = settledCalls(code.db, calls, code.program);
  const reached: ReachedCalls = {
    code,
    bodies,
    settled,
    ...parametersUsed(code, calls, settled),
  };
  code.askAhead?.([...bodies.keys()]);
  return [...bodies]
    .filter(([, reach]) => reach.hasUnit)
    .flatMap(([body, reach]) =>
      unitsOn(body, reach, described.get(body) ?? [], reached),
    );
}

function unitsByBody(
  roots: readonly ReachRoot[],
): Map<string, RawCodeStructure[]> {
  const units = new Map<string, RawCodeStructure[]>();
  for (const root of roots) {
    units.set(root.body, [...(units.get(root.body) ?? []), ...root.units]);
  }
  return units;
}

/** Which parameters a call runs, and which a call that runs the function passes one to, by their keys. */
function parametersUsed(
  { db }: ReachedCode,
  calls: readonly CallReach[],
  settled: ReadonlyMap<string, SettledCall>,
): Pick<ReachedCalls, "calledParameters" | "filledParameters"> {
  const called = new Set<string>();
  const filled = new Set<string>();
  for (const { call, callsParameter, hands } of calls) {
    if (callsParameter !== null) {
      called.add(callsParameter);
    }
    const positions = new Set(hands.map(({ position }) => String(position)));
    if (positions.size === 0) {
      continue;
    }
    for (const fn of settled.get(call)?.functions ?? []) {
      for (const [, position, key] of db.lookup("paramOf", 0, fn)) {
        if (positions.has(String(position))) {
          filled.add(String(key));
        }
      }
    }
  }
  return { calledParameters: called, filledParameters: filled };
}

function unitsOn(
  body: string,
  reach: BodyReach,
  described: readonly RawCodeStructure[],
  reached: ReachedCalls,
): ReachedUnit[] {
  const { code } = reached;
  const own = described.length > 0 ? described : builtUnit(body, code);
  if (own.length === 0) {
    return [];
  }

  const places = code.placesIn(
    body,
    [body, ...reach.inline],
    reach.calls.map((call) => call.call),
  );
  const recognized = new Set(places.recognized.map((one) => one.call));
  const stops = new StopList();
  const placed: PlacedEffect<RawEffect>[] = [];
  for (const call of reach.calls) {
    const written = runsHere(call, reached) ? null : code.writtenCall(call);
    if (written === null) {
      continue;
    }

    const { links, stop } = callLinks(call, body, reached);
    placed.push({
      effect: {
        type: "invocation",
        callee: written.callee,
        args: written.args,
        async: false,
        location: written.location,
        links,
      },
      site: places.siteOf(call.call),
    });
    if (
      stop !== null &&
      worthRecording(stop.reason) &&
      !recognized.has(call.call)
    ) {
      stops.add({
        callee: written.callee,
        ...stop,
        ...(written.usedAsValue ? { usedAsValue: true } : {}),
      });
    }
  }
  return own.map((structure) => ({
    body,
    structure: withEffects(structure, placed, places),
    stops: stops.stops,
  }));
}

/** Whether all the call does is run a function written in its place, whose own calls are already the unit's. */
function runsHere(
  { call, startsTask, runs }: CallReach,
  { code, bodies }: ReachedCalls,
): boolean {
  return (
    !startsTask &&
    runs.some(
      (fn) =>
        code.db.has("call", [call, fn]) && bodies.get(fn)?.hasUnit === false,
    )
  );
}

/** The unit for a body no root describes. An inline function with a unit of its own is one something else runs. */
function builtUnit(body: string, code: ReachedCode): RawCodeStructure[] {
  const built = code.unitOf(body);
  if (built === null) {
    return [];
  }
  return code.db.has("inlineFn", [body])
    ? [
        {
          ...built,
          identity: { ...built.identity, kind: "scheduled-callback" },
        },
      ]
    : [built];
}

function withEffects(
  structure: RawCodeStructure,
  calls: readonly PlacedEffect<RawEffect>[],
  { recognized }: BodyPlaces,
): RawCodeStructure {
  return {
    ...structure,
    branches: structure.branches.map(
      (branch): RawBranch => ({
        ...branch,
        effects: [...branch.effects, ...effectsFiringOn(calls, branch)],
        extraEffects: [
          ...(branch.extraEffects ?? []),
          ...effectsFiringOn(recognized, branch),
        ],
      }),
    ),
  };
}
