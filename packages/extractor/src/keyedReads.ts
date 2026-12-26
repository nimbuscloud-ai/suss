/**
 * The reads of a response body in a language that reads it by key,
 * worked out the same way for the Python and the Ruby adapter:
 *
 *   error = body.get("error")     # named, so its uses say what happens
 *   if error:                     # asks whether the server sent it
 *       show(error["message"])    # runs only when it did
 *
 * The adapter finds the key reads and says where each one is in the
 * response. This adds the uses of the names they are given to, and what
 * the tests in front of each read have shown.
 */

import { readsAfterTests } from "./testedReads.js";
import { namesInDefaults, whenMissingAt } from "./whenMissing.js";

import type { Predicate } from "@suss/behavioral-ir";
import type { ResponseRead } from "./responseReads.js";
import type {
  PresenceReading,
  TestedPlaces,
  TestedValue,
  WrittenRead,
} from "./testedReads.js";
import type { DefaultNamesReading } from "./whenMissing.js";

/** What only the adapter can say about the key reads its language writes. */
export interface KeyedReading<N>
  extends DefaultNamesReading<N>,
    PresenceReading<N> {
  /** The one value the function gives this name, or null when it gives several or suss can't tell. */
  onlyValueOf(name: N): N | null;
  /** The same key for two reads of one name, or null when there is none. */
  nameKey(name: N): string | null;
  /** How many members one read takes: two for `body.dig("error", "message")` in Ruby. */
  membersRead(read: N): number;
  /** The steps of this path the read takes null-safe. */
  nullSafeSteps(read: N, path: readonly string[]): ReadonlySet<number>;
  /** How many of its last members a read raises for with a handler around it that catches exactly that. */
  membersCaught(read: N): number;
  /** Whether a test asks nothing except whether this value is there. */
  asksOnly(test: N, value: TestedValue<N>): boolean;
  textOf(node: N): string;
}

/** A read, and the members that lead to it from the response. */
export interface PlacedField<N> {
  readonly node: N;
  readonly path: readonly string[];
}

/** Where a read is written says which guards it runs behind. This reads the ones that only ask about the field it takes. */
export interface KeyedRead<N> extends WrittenRead<N> {
  readonly readGuard: (guard: N) => Predicate | null;
}

/** One member leads to the body, as `json` does. */
const BODY_DEPTH = 1;

/** How many names a value is followed back through. */
const MAX_FOLLOWED = 3;

export function keyedReads<N>(
  within: N,
  {
    placed,
    placeOf,
  }: {
    placed: readonly PlacedField<N>[];
    placeOf: (node: N) => readonly string[] | null;
  },
  reading: KeyedReading<N>,
): KeyedRead<N>[] {
  const uses = usesOfNamedReads(within, placed, reading);
  const named = new Set(uses.map(({ of }) => reading.idOf(of)));
  const inDefaults = namesInDefaults(within, reading).flatMap((node) => {
    const path = placeOf(node);
    return path === null ? [] : [{ node, path }];
  });
  const written: WrittenRead<N>[] = [
    ...placed.map((one) => ({
      node: one.node,
      read: keyReadAt(one, named.has(reading.idOf(one.node)), reading),
    })),
    ...inDefaults.map(({ node, path }) => ({
      node,
      read: { path, whenMissing: whenMissingAt(node, reading) },
    })),
    ...uses.map(({ node, path }) => ({
      node,
      read: {
        path,
        readElsewhere: path.length,
        whenMissing: whenMissingAt(node, reading),
      },
    })),
  ];
  const places = placesOfTests(placed, reading);
  return readsAfterTests(written, reading, places).map((one) => ({
    ...one,
    readGuard: (guard) =>
      reading.asksOnly(guard, onTheWay(one.read.path, places))
        ? {
            type: "opaque",
            sourceText: reading.textOf(guard),
            reason: "complexExpression",
          }
        : null,
  }));
}

function keyReadAt<N>(
  { node, path }: PlacedField<N>,
  isNamed: boolean,
  reading: KeyedReading<N>,
): ResponseRead {
  const nullSafeAt = reading.nullSafeSteps(node, path);
  const caught = reading.membersCaught(node);
  if (caught > 0) {
    const steps = [...path.keys()].slice(-caught);
    return {
      path,
      nullSafeAt,
      shownAt: new Set(steps),
      whenMissing: { is: "tested" },
    };
  }
  const whenMissing = whenMissingAt(node, reading);
  return {
    path,
    nullSafeAt,
    whenMissing: isNamed ? (whenMissing ?? { is: "named" }) : whenMissing,
  };
}

/** A use of a name, and the key read the name was given. */
interface NamedUse<N> extends PlacedField<N> {
  readonly of: N;
}

/**
 * The uses of each name that is given a key read and nothing else. A read
 * that raises for a missing key, or has a default, leaves no name without
 * a value, so its uses add nothing. `error["message"]` is a key read
 * itself.
 */
function usesOfNamedReads<N>(
  within: N,
  placed: readonly PlacedField<N>[],
  reading: KeyedReading<N>,
): NamedUse<N>[] {
  const byId = new Map(placed.map((one) => [reading.idOf(one.node), one]));
  const readOff = new Set(
    placed.flatMap(({ node }) => {
      const from = reading.readOff(node);
      return from === null ? [] : [reading.idOf(from)];
    }),
  );
  const found: NamedUse<N>[] = [];
  const visit = (node: N): void => {
    if (reading.isName(node) && !readOff.has(reading.idOf(node))) {
      const value = reading.onlyValueOf(node);
      const read =
        value === null
          ? undefined
          : byId.get(reading.idOf(reading.peeled(value)));
      if (
        read !== undefined &&
        !reading.throwsWhenMissing(read.node) &&
        reading.fallbackAt(read.node) === null
      ) {
        found.push({ node, path: read.path, of: read.node });
      }
    }
    for (const child of reading.childrenOf(node)) {
      visit(child);
    }
  };
  visit(within);
  return found;
}

/** Where the expressions a test is written on are: a key read, a name one was given to, or a name others are read off. */
function placesOfTests<N>(
  placed: readonly PlacedField<N>[],
  reading: KeyedReading<N>,
): TestedPlaces<N> {
  const ofReads = new Map(
    placed.map(({ node, path }) => [reading.idOf(node), path]),
  );
  const ofNames = placesOfNames(placed, reading);
  const placeOf = (
    expression: N,
    followed: number,
  ): readonly string[] | null => {
    const value = reading.peeled(expression);
    const read = ofReads.get(reading.idOf(value));
    if (read !== undefined || !reading.isName(value)) {
      return read ?? null;
    }
    const named = ofNames.get(reading.nameKey(value) ?? "");
    if (named !== undefined) {
      return named;
    }
    const given = followed < MAX_FOLLOWED ? reading.onlyValueOf(value) : null;
    return given === null ? null : placeOf(given, followed + 1);
  };
  return {
    placeOf: (expression) => placeOf(expression, 0),
    bodyDepth: BODY_DEPTH,
  };
}

/** The place of each name a key is read off, or null for a name that has more than one in the function. */
function placesOfNames<N>(
  placed: readonly PlacedField<N>[],
  reading: KeyedReading<N>,
): Map<string, readonly string[] | null> {
  const places = new Map<string, readonly string[] | null>();
  for (const { node, path } of placed) {
    const from = reading.readOff(node);
    const key =
      from !== null && reading.isName(from) ? reading.nameKey(from) : null;
    if (key === null) {
      continue;
    }
    const place = path.slice(0, path.length - reading.membersRead(node));
    const known = places.get(key);
    const differs = known !== undefined && !isSamePath(known, place);
    places.set(key, differs ? null : place);
  }
  return places;
}

function isSamePath(
  one: readonly string[] | null,
  other: readonly string[],
): boolean {
  return (
    one !== null &&
    one.length === other.length &&
    one.every((member, step) => member === other[step])
  );
}

/** Any value on the way to a field, or read off it. */
function onTheWay<N>(
  path: readonly string[],
  { placeOf, bodyDepth }: TestedPlaces<N>,
): TestedValue<N> {
  const isAt = (at: readonly string[] | null): boolean =>
    at !== null &&
    at.length > bodyDepth &&
    at.every((member, step) => step >= path.length || path[step] === member);
  return {
    matches: (expression, members = []) => {
      const at = placeOf(expression);
      return isAt(at === null ? null : [...at, ...members]);
    },
    isKeyOf: (key, container, members = []) => {
      const at = placeOf(container);
      return isAt(at === null ? null : [...at, ...members, key]);
    },
  };
}
