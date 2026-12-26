/**
 * What a call's effect says about the functions behind it: the one it
 * runs, the ones it may run, and the ones it passes on.
 *
 * A reader follows a passed function through the parameter it fills, so
 * that takes a callee this run read, with a call of the parameter in it.
 * A function passed anywhere else, to a library for one, is listed with
 * those the call may run.
 */

import type { DeclaredAt } from "@suss/behavioral-ir";
import type { BodyReach, CallReach } from "@suss/resolution";
import type { CallLinks } from "../index.js";
import type { ReachedCode } from "./reachedCode.js";
import type { SettledCall, Stop } from "./settledCalls.js";

/** Everything known about the calls of a run, which a link on any one of them may need. */
export interface ReachedCalls {
  readonly code: ReachedCode;
  readonly bodies: ReadonlyMap<string, BodyReach>;
  readonly settled: ReadonlyMap<string, SettledCall>;
  /** The keys of the parameters a function calls. */
  readonly calledParameters: ReadonlySet<string>;
  /** The keys of the parameters some call passes a function to. */
  readonly filledParameters: ReadonlySet<string>;
}

/** A function a call passes, and where. */
interface PassedFunction {
  readonly position: string;
  readonly place: DeclaredAt;
  readonly asTask: boolean;
  /** Whether a reader finds it through the parameter it fills. */
  readonly throughParameter: boolean;
  /** Whether the call passes something else there at other times. */
  readonly mayVary: boolean;
}

export function callLinks(
  call: CallReach,
  body: string,
  reached: ReachedCalls,
): { links: CallLinks; stop: Stop | null } {
  const runs = reached.settled.get(call.call);
  const own = placesOf(runs?.functions ?? [], reached);
  const isCertain = runs?.certain === true && own.length === 1;
  const passed = functionsPassed(call, runs, reached);
  // Without a place, naming links the call to any function in the file
  // that has its last word for a name.
  const declaredAt = isCertain ? own[0] : reached.code.placeOf(call.call);
  const possible = distinct([
    ...(isCertain ? [] : own),
    ...passed.filter((one) => !one.throughParameter).map((one) => one.place),
  ]);
  const args = onePerPosition(passed);
  const calleeParameter = ownParameter(call, body, reached);
  const startsTask =
    call.startsTask || (own.length === 0 && passed.some((one) => one.asTask));
  return {
    links: {
      ...(declaredAt == null ? {} : { declaredAt }),
      ...(possible.length === 0 ? {} : { possibleDeclaredAt: possible }),
      ...(isCertain || runs?.types == null
        ? {}
        : { receiverTypes: runs.types }),
      ...(args === null ? {} : { argsDeclaredAt: args }),
      ...(calleeParameter === null ? {} : { calleeParameter }),
      ...(startsTask ? { startsTask: true } : {}),
    },
    stop:
      stopAt(call, runs, calleeParameter, reached) ??
      (passesUnknown(call) ? { reason: "unsettledArgument" } : null),
  };
}

/** Whether it passes a function on without the run knowing any it may be, such as a parameter with a default. */
function passesUnknown({ hands }: CallReach): boolean {
  return hands.some(({ functions }) => functions.length === 0);
}

/** Where each of these functions is written, leaving out one that is part of the function around it. */
function placesOf(
  functions: readonly string[],
  { code, bodies }: ReachedCalls,
): DeclaredAt[] {
  return functions
    .filter((fn) => bodies.get(fn)?.hasUnit !== false)
    .flatMap((fn) => code.placeOf(fn) ?? []);
}

function functionsPassed(
  { hands }: CallReach,
  runs: SettledCall | undefined,
  reached: ReachedCalls,
): PassedFunction[] {
  const [callee] = runs?.certain === true ? runs.functions : [];
  return hands.flatMap(({ position, functions, mayVary, asTask }) => {
    const places = placesOf(functions, reached);
    const throughParameter =
      !mayVary &&
      places.length === 1 &&
      callee !== undefined &&
      callsParameterAt(callee, String(position), reached);
    return places.map((place) => ({
      position: String(position),
      place,
      asTask,
      throughParameter,
      mayVary,
    }));
  });
}

/** Whether a function calls the parameter it has at a position. */
function callsParameterAt(
  fn: string,
  position: string,
  { code, calledParameters }: ReachedCalls,
): boolean {
  return code.db
    .lookup("paramOf", 0, fn)
    .some(
      (row) =>
        String(row[1]) === position && calledParameters.has(String(row[2])),
    );
}

/** The function passed at each position, leaving out a position that gets several or that varies. */
function onePerPosition(
  passed: readonly PassedFunction[],
): Record<string, DeclaredAt> | null {
  const byPosition = new Map<string, DeclaredAt[]>();
  for (const { position, place } of passed.filter((one) => !one.mayVary)) {
    byPosition.set(position, [...(byPosition.get(position) ?? []), place]);
  }
  const single = [...byPosition].flatMap(([position, places]) =>
    places.length === 1 && places[0] !== undefined
      ? [[position, places[0]] as const]
      : [],
  );
  return single.length === 0 ? null : Object.fromEntries(single);
}

function distinct(places: readonly DeclaredAt[]): DeclaredAt[] {
  const keyed = places.map(
    (place) =>
      [`${place.file}:${place.span.start}-${place.span.end}`, place] as const,
  );
  return [...new Map(keyed).values()];
}

/** The position of the parameter the call runs, or null when it isn't one of the body's own. */
function ownParameter(
  { callsParameter }: CallReach,
  body: string,
  { code }: ReachedCalls,
): number | null {
  if (callsParameter === null) {
    return null;
  }
  const own = code.db
    .lookup("paramOf", 2, callsParameter)
    .find((row) => row[0] === body);
  return own === undefined ? null : Number(own[1]);
}

function stopAt(
  { callsParameter }: CallReach,
  runs: SettledCall | undefined,
  calleeParameter: number | null,
  { filledParameters }: ReachedCalls,
): Stop | null {
  const kept = runs?.stop ?? null;
  // In `if fn == nil { fn = other }` the call runs the parameter or
  // something else, and the callers settle only the parameter.
  if (kept !== null || callsParameter === null) {
    return kept;
  }

  if (!filledParameters.has(callsParameter)) {
    return { reason: "unboundParameter" };
  }
  const isFollowed =
    calleeParameter !== null || (runs?.functions.length ?? 0) > 0;
  return isFollowed ? null : { reason: "unsettledValue" };
}
