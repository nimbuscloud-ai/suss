/**
 * Which fields of a response a client reads, worked out the same way
 * for every adapter.
 *
 *   const res = await fetch(`/orders/${id}`);
 *   const order = await res.json();
 *   return order.customerName;
 *
 * The walk in `@suss/resolution` follows `order` back to `res.json()`.
 * The adapter says which node is the request, and which nodes are a
 * value taken from another, such as `res.json()`, the body of `res`.
 * This module chains those steps back to the request. DESIGN.md says
 * which values get a place and which do not.
 */

import {
  isOptionalShape,
  needsNothingOf,
  optionalShape,
  testsStatus,
} from "@suss/behavioral-ir";
import { setOwnValue } from "@suss/ir-core";

import {
  type ChoiceWithDefault,
  choicesInside,
  choicesWithDefault,
  readsWithDefaultOf,
} from "./readsWithDefault.js";

import type { StatusMembers, TypeShape } from "@suss/behavioral-ir";
import type { RawBranch, RawCondition } from "./index.js";

/** One place a value's walk ended, and the properties read off it on the way. */
export interface ReadStop<N> {
  /** The node the walk ended at, or null when the walk keyed none. */
  readonly node: N | null;
  /** The properties read off it on the way to the value, outermost first. */
  readonly path: readonly string[];
  /** Whether the walk ended at an expression written out, such as a literal default. */
  readonly written?: boolean;
}

/** A node whose value is taken from another value. */
export interface ReadHop<N> {
  /** The value it was taken from. */
  readonly from: N;
  /** The members of `from` it reads, `["json"]` for `res.json()`. */
  readonly segments: readonly string[];
  /** A value taken instead when this step misses, such as the default in `a.get("k", b)`. */
  readonly otherwise?: N;
}

/** What only the adapter can say about the response a client reads. */
export interface ResponseReading<N> {
  /** The same key for every handle on one node. */
  idOf(node: N): string | number;
  /**
   * Where each value's walk ended, asked as one question and keyed by
   * `idOf`. A walk also ends at a node `endsAt` picks.
   */
  stopsOf(
    values: readonly N[],
    endsAt: (node: N) => boolean,
  ): ReadonlyMap<string | number, readonly ReadStop<N>[]>;
  /** Whether the node is the request call whose response this is. */
  isRequest(node: N): boolean;
  /** The value a node is taken from, or null when it is not such a node. */
  hopOf(node: N): ReadHop<N> | null;
  /**
   * Whether `stop` is written later in the same file than `read`. The
   * walk follows a name to its last write, so a name written twice
   * leads an early read to a value it never sees.
   */
  writtenAfter(stop: N, read: N): boolean;
}

/** Past this many steps from a value back to the request, the value is left unplaced. */
const MAX_STEPS = 8;

/** Past this many places a value could be, it's left unplaced. */
const MOST_PLACES = 4;

/** The members read off a response to get to a value, outermost first. */
export type PlaceInResponse = readonly string[];

/**
 * Where in the response each value is, as a function of the value, or
 * null when it isn't always the same place.
 */
export function placesInResponse<N>(
  values: readonly N[],
  reading: ResponseReading<N>,
): (value: N) => PlaceInResponse | null {
  const placesOf = everyPlaceInResponse(values, reading);
  return (value) => {
    const [place, another] = placesOf(value);
    return another === undefined ? (place ?? null) : null;
  };
}

/**
 * Every place in the response a value can be, as a function of the value:
 * two for `data ?? previousData`, and none for a value that can be
 * something else than a part of this response. The values given are asked
 * about together; a step that reaches a value nobody asked about asks the
 * walk again.
 */
export function everyPlaceInResponse<N>(
  values: readonly N[],
  reading: ResponseReading<N>,
): (value: N) => readonly PlaceInResponse[] {
  const stops = new Map<string | number, readonly ReadStop<N>[]>();
  const placed = new Map<string | number, readonly PlaceInResponse[]>();
  const hops = new Map<string | number, ReadHop<N> | null>();
  const inProgress = new Set<string | number>();

  const hopOf = (node: N): ReadHop<N> | null => {
    const id = reading.idOf(node);
    if (!hops.has(id)) {
      hops.set(id, reading.hopOf(node));
    }
    return hops.get(id) ?? null;
  };

  // The adapter follows a step itself, so only the value at the end of
  // the steps needs the walk.
  const needsWalk = (value: N): N | null => {
    let current = value;
    for (let step = 0; step <= MAX_STEPS; step++) {
      if (reading.isRequest(current)) {
        return null;
      }
      const hop = hopOf(current);
      if (hop === null) {
        return current;
      }
      current = hop.from;
    }
    return null;
  };

  const ask = (asked: readonly N[]): void => {
    const fresh = new Map<string | number, N>();
    for (const value of asked) {
      const walked = needsWalk(value);
      if (walked !== null && !stops.has(reading.idOf(walked))) {
        fresh.set(reading.idOf(walked), walked);
      }
    }
    if (fresh.size === 0) {
      return;
    }
    const found = reading.stopsOf(
      [...fresh.values()],
      (node) => reading.isRequest(node) || hopOf(node) !== null,
    );
    for (const id of fresh.keys()) {
      stops.set(id, found.get(id) ?? []);
    }
  };

  // Undefined for a node that is neither the request nor a step.
  const endPlaces = (
    node: N,
    depth: number,
  ): readonly PlaceInResponse[] | undefined => {
    if (reading.isRequest(node)) {
      return [[]];
    }
    const hop = hopOf(node);
    if (hop === null) {
      return undefined;
    }
    const primary = placesAfter(hop, depth);
    if (primary.length === 0 || hop.otherwise === undefined) {
      return primary;
    }
    const fallbackId = reading.idOf(hop.otherwise);
    if (inProgress.has(fallbackId)) {
      return [];
    }
    inProgress.add(fallbackId);
    const fallback = branchPlaces(hop.otherwise, depth + 1);
    inProgress.delete(fallbackId);
    if (fallback === "skip") {
      return primary;
    }
    return fallback.length === 0 ? [] : [...primary, ...fallback];
  };

  const placesAfter = (hop: ReadHop<N>, depth: number): PlaceInResponse[] =>
    placesOf(hop.from, depth + 1).map((place) => [...place, ...hop.segments]);

  /**
   * Where in the response a value or a fallback branch can be, or `"skip"`
   * when every walk ends at a written default that is not another response.
   */
  const branchPlaces = (
    value: N,
    depth: number,
  ): readonly PlaceInResponse[] | "skip" => {
    const direct = endPlaces(value, depth);
    if (direct !== undefined) {
      return direct;
    }
    ask([value]);
    const found: PlaceInResponse[] = [];
    let endsInWrittenDefault = false;
    for (const stop of stops.get(reading.idOf(value)) ?? []) {
      const ends = stopPlaces(stop, value, depth);
      if (ends === "skip") {
        endsInWrittenDefault = true;
        continue;
      }
      if (ends.length === 0) {
        return [];
      }
      found.push(...ends.map((end) => [...end, ...stop.path]));
    }
    return found.length === 0 && endsInWrittenDefault ? "skip" : found;
  };

  // A write after the read is a value the read never sees, and a value
  // written out, such as a literal default, is not another response.
  const stopPlaces = (
    stop: ReadStop<N>,
    value: N,
    depth: number,
  ): readonly PlaceInResponse[] | "skip" => {
    if (stop.node === null) {
      return [];
    }
    if (reading.writtenAfter(stop.node, value)) {
      return "skip";
    }
    const ends = endPlaces(stop.node, depth + 1);
    if (ends === undefined) {
      return stop.written === true ? "skip" : [];
    }
    return ends;
  };

  const placesOf = (value: N, depth: number): readonly PlaceInResponse[] => {
    const id = reading.idOf(value);
    const known = placed.get(id);
    if (known !== undefined) {
      return known;
    }
    if (depth > MAX_STEPS || inProgress.has(id)) {
      return [];
    }
    inProgress.add(id);
    const found = branchPlaces(value, depth);
    inProgress.delete(id);
    const places = found === "skip" ? [] : fewDistinct(found);
    placed.set(id, places);
    return places;
  };

  ask(values);
  return (value) => {
    const hop = hopOf(value);
    return hop?.otherwise === undefined
      ? placesOf(value, 0)
      : placesAfter(hop, 0);
  };
}

/** Each place once, or none when there are more than `MOST_PLACES`. */
function fewDistinct(places: readonly PlaceInResponse[]): PlaceInResponse[] {
  const distinct = distinctPlaces(places);
  return distinct.length > MOST_PLACES ? [] : distinct;
}

export function distinctPlaces(
  places: readonly PlaceInResponse[],
): PlaceInResponse[] {
  return [
    ...new Map(places.map((place) => [place.join("\0"), place])).values(),
  ];
}

/**
 * Whether a guard decides which response a read sees, for `readsOn`: a
 * test on one of these status or success members. A guard nobody could
 * parse might be one, so it counts too.
 */
export function decidesResponse(
  members: StatusMembers,
): (guard: RawCondition) => boolean {
  return (guard) =>
    guard.structured === null || testsStatus(guard.structured, members);
}

/**
 * One read of the response: the members read off it, outermost first, and
 * the steps among them read null-safe. Step `i` reads `path[i]` off the
 * value the members before it lead to, so `body.parent?.name` read off
 * the body is `["parent", "name"]` with step 1 null-safe.
 */
export interface ResponseRead {
  path: readonly string[];
  nullSafeAt?: ReadonlySet<number>;
  /** The steps whose member the server sent wherever the read runs, since a test in front of it says so. */
  shownAt?: ReadonlySet<number>;
  /**
   * The steps whose member the program throws without, as `user` in
   * `if (!body.user) { throw new Error("no user"); }`. Only a branch that
   * ends in a throw either way does without that member.
   */
  thrownWithoutAt?: ReadonlySet<number>;
  /**
   * How many members, from the first on, another expression read, when this
   * read copes with a missing value: the two of `next?.id` after
   * `const next = body.page?.next`. That expression is a read of its own,
   * and it says whether those steps are null-safe.
   */
  readElsewhere?: number | undefined;
  /** How the code copes when the value is missing. Null or left out for a read that needs the value. */
  whenMissing?: WhenMissing | null;
}

/**
 * What the code does at a read whose value is missing:
 *
 *   const message = body.message;                       // named
 *   throw new Error(body.message ?? body.error);        // another
 *   return body.items ? body.items.length : 0;          // tested
 *
 * `named` only gives the value a name, so the reads through that name
 * decide. `another` takes another of `among` values instead, and `of` is
 * the same for each of them. `tested` asks whether the value is there.
 *
 * `handedOn` is for a field nothing here reads. It goes along with an
 * object the code returns, stores or passes on, and whoever gets the
 * object may read it. An adapter that gives `["data", "name"]` this way
 * gives `["data"]` a read of its own too.
 */
export type WhenMissing =
  | { is: "named" }
  | { is: "another"; of: string | number; among: number }
  | { is: "tested" }
  | { is: "handedOn" };

/**
 * The record of fields a set of reads takes. Reads that share a prefix
 * nest, so `["json", "name"]` and `["json", "email"]` make one `json`
 * record with both fields. A leaf is `unknown`, since a read says the
 * caller needs the field and nothing about its type, or optional when
 * the code copes without it. Fields the code takes one of are listed
 * together under `requiredAnyOf`, fields it has a default for under
 * `readsWithDefault`, and fields it does nothing with but hand on under
 * `handedOn`. A record is `nullSafe` when every read of a field off it is. A read through a name only counts for the steps after it.
 * What the program throws without is needed, unless `branch` throws or may
 * return an error too.
 */
export function readShapeOf(
  reads: readonly ResponseRead[],
  branch?: Pick<RawBranch, "terminal" | "mayReturnFailure">,
): TypeShape | null {
  const fails =
    branch?.terminal.kind === "throw" || branch?.mayReturnFailure === true;
  const onBranch = fails ? reads.map(throwingEitherWay) : reads;
  return shapeOf(onBranch, choicesWithDefault(onBranch));
}

/** The read on a branch that throws with the value too, so it does without what the program throws without. */
function throwingEitherWay(read: ResponseRead): ResponseRead {
  return {
    ...read,
    shownAt: new Set([
      ...(read.shownAt ?? []),
      ...(read.thrownWithoutAt ?? []),
    ]),
  };
}

function shapeOf(
  reads: readonly ResponseRead[],
  withDefault: readonly ChoiceWithDefault[],
): TypeShape | null {
  const nested = new Map<string, ResponseRead[]>();
  const leaves = new Map<string, ResponseRead[]>();
  const counted = reads.filter((read) => read.path.length > 0);
  for (const read of counted) {
    const [head] = read.path;
    if (head === undefined) {
      continue;
    }
    if (read.path.length === 1) {
      leaves.set(head, [...(leaves.get(head) ?? []), read]);
      continue;
    }
    nested.set(head, [...(nested.get(head) ?? []), read]);
  }
  const optional = new Set(
    [...leaves].flatMap(([leaf, own]) => (copesWithout(own) ? [leaf] : [])),
  );
  const properties: Record<string, TypeShape> = {};
  for (const leaf of leaves.keys()) {
    if (!nested.has(leaf)) {
      const read: TypeShape = { type: "unknown" };
      setOwnValue(
        properties,
        leaf,
        optional.has(leaf) ? optionalShape(read) : read,
      );
    }
  }
  for (const [name, through] of nested) {
    const inside = choicesInside(withDefault, name);
    setOwnValue(
      properties,
      name,
      objectShape(leaves.get(name) ?? [], through, inside),
    );
  }
  if (Object.keys(properties).length === 0) {
    return null;
  }
  const requiredAnyOf = oneOfEach(leaves).filter(({ keys }) =>
    keys.every((key) => optional.has(key) && !nested.has(key)),
  );
  const usedHere = new Set(
    counted.flatMap((read) => (isHandedOn(read) ? [] : read.path.slice(0, 1))),
  );
  const readHere = counted.filter((read) => !isReadElsewhere(read, 0));
  const nullSafe =
    readHere.length > 0 &&
    readHere.every((read) => read.nullSafeAt?.has(0) === true);
  return {
    type: "record",
    properties,
    ...(requiredAnyOf.length > 0 ? { requiredAnyOf } : {}),
    ...readsWithDefaultOf(withDefault),
    ...handedOnOf(
      Object.keys(properties).filter(
        (key) => !usedHere.has(key) && isOptionalShape(properties[key]),
      ),
    ),
    ...(nullSafe ? { nullSafe } : {}),
  };
}

/** The record's own entry for the keys it only hands on. */
export function handedOnOf(
  keys: readonly string[],
): Pick<Extract<TypeShape, { type: "record" }>, "handedOn"> {
  return keys.length > 0 ? { handedOn: [...keys] } : {};
}

/**
 * What the code reads off an object, given its reads of the object
 * itself and the ones that go through it. Both
 * `body.error ? body.error.message : ""` and
 * `(body.error ?? {}).message ?? ""` do without the error, and
 * `(body.error ?? {}).message` alone doesn't, since it needs the message.
 */
function objectShape(
  own: readonly ResponseRead[],
  through: readonly ResponseRead[],
  withDefault: readonly ChoiceWithDefault[],
): TypeShape {
  const shape = shapeOf(through.map(pastFirst), withDefault);
  if (shape?.type !== "record") {
    return { type: "unknown" };
  }
  const asked = own.some(isTested) || [...own, ...through].some(isShown);
  return (asked && copesWithout([...own, ...through])) ||
    (copesWithout(own) && needsNothingOf(shape))
    ? optionalShape(shape)
    : shape;
}

/** The read as one off the first member on its path. */
function pastFirst(read: ResponseRead): ResponseRead {
  return {
    ...read,
    path: read.path.slice(1),
    nullSafeAt: stepsAfterFirst(read.nullSafeAt),
    shownAt: stepsAfterFirst(read.shownAt),
    readElsewhere: Math.max(0, (read.readElsewhere ?? 0) - 1),
  };
}

/** Whether another expression read the member at this step, and says whether it was null-safe. */
const isReadElsewhere = (
  { readElsewhere = 0 }: ResponseRead,
  step: number,
): boolean => step < readElsewhere;

const isTested = ({ whenMissing }: ResponseRead): boolean =>
  whenMissing?.is === "tested";

const isHandedOn = ({ whenMissing }: ResponseRead): boolean =>
  whenMissing?.is === "handedOn";

const isShown = ({ shownAt }: ResponseRead): boolean =>
  shownAt?.has(0) === true;

/** What a read needs of the first member on its path. */
function needOfFirst(read: ResponseRead): "needed" | "named" | "nothing" {
  if (isShown(read) || isHandedOn(read)) {
    return "nothing";
  }
  // `body.error.message ?? ""` throws where there's no error.
  if (
    read.path.length > 1 &&
    !isReadElsewhere(read, 1) &&
    read.nullSafeAt?.has(1) !== true
  ) {
    return "needed";
  }
  const { is } = read.whenMissing ?? { is: "needed" };
  return is === "needed" || is === "named" ? is : "nothing";
}

/**
 * Whether the code can do without a field, given every read of it or
 * through it. One that needs it is enough to make it needed, also after
 * a test: `if (body.error) { log(); } return body.error.message;`.
 */
function copesWithout(reads: readonly ResponseRead[]): boolean {
  const needs = reads.map(needOfFirst);
  return needs.includes("nothing") && !needs.includes("needed");
}

/**
 * The fields of this record that one expression takes the first of. An
 * expression that can also take something else, such as a literal, needs
 * none of them.
 */
function oneOfEach(
  leaves: ReadonlyMap<string, readonly ResponseRead[]>,
): Array<{ keys: string[] }> {
  const choices = new Map<string | number, { keys: string[]; among: number }>();
  for (const [leaf, reads] of leaves) {
    for (const { whenMissing } of reads) {
      if (whenMissing?.is === "another") {
        const { of, among } = whenMissing;
        const known = choices.get(of)?.keys ?? [];
        choices.set(of, { keys: [...new Set([...known, leaf])], among });
      }
    }
  }
  return [...choices.values()].flatMap(({ keys, among }) =>
    keys.length === among ? [{ keys }] : [],
  );
}

/** The steps of a read's tail, counted from the tail's own start. */
function stepsAfterFirst(
  steps: ReadonlySet<number> | undefined,
): ReadonlySet<number> {
  return new Set(
    [...(steps ?? [])].filter((step) => step > 0).map((step) => step - 1),
  );
}
