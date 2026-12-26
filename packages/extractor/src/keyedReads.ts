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

import { distinctPlaces } from "./responseReads.js";
import { readsAfterTests } from "./testedReads.js";
import { namesInDefaults, whenMissingAt } from "./whenMissing.js";

import type { Predicate } from "@suss/behavioral-ir";
import type { PlaceInResponse, ResponseRead } from "./responseReads.js";
import type {
  PresenceReading,
  TestedPlaces,
  TestedValue,
  WrittenRead,
  WrittenReads,
} from "./testedReads.js";
import type { DefaultNamesReading } from "./whenMissing.js";

/** What only the adapter can say about the key reads its language writes. */
export interface KeyedReading<N>
  extends DefaultNamesReading<N>,
    PresenceReading<N> {
  /** Each value the function may have given this name by the time it's read here, with null for one that suss can't tell. */
  valuesOf(name: N): ReadonlyArray<N | null>;
  /** The same key for two reads of one name that have the same value, or null when there is none. */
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

/** A read, and the members that lead to it from the response, at each place it can be. */
export interface PlacedField<N> {
  readonly node: N;
  readonly paths: readonly PlaceInResponse[];
}

/** Where a read is written says which guards it runs behind. This reads the ones that only ask about the field it takes. */
export interface KeyedRead<N> extends WrittenRead<N> {
  readonly readGuard: (guard: N) => Predicate | null;
}

/** The key reads of the body, and where the adapter's walk puts any other expression. */
export interface PlacedFields<N> {
  readonly placed: readonly PlacedField<N>[];
  readonly placesOf: (node: N) => readonly PlaceInResponse[];
}

/** One member leads to the body, as `json` does. */
const BODY_DEPTH = 1;

/** How many names a value is followed back through. */
const MAX_FOLLOWED = 3;

export function keyedReads<N>(
  within: N,
  { placed, placesOf }: PlacedFields<N>,
  reading: KeyedReading<N>,
): KeyedRead<N>[] {
  const { uses, named } = usesOfNamedReads(within, placed, reading);
  const readsAt = (
    { node, paths }: PlacedField<N>,
    readAt: (path: PlaceInResponse) => ResponseRead,
  ): WrittenReads<N> => ({
    node,
    of: reading.idOf(node),
    atEach: paths.map((path) => [readAt(path)]),
  });
  const written: WrittenReads<N>[] = [
    ...placed.map((one) => {
      const isNamed = named.has(reading.idOf(one.node));
      return readsAt(one, (path) =>
        keyReadAt(one.node, path, isNamed, reading),
      );
    }),
    ...namesInDefaults(within, reading).map((node) => {
      const whenMissing = whenMissingAt(node, reading);
      const one = { node, paths: placesOf(node) };
      return readsAt(one, (path) => ({ path, whenMissing }));
    }),
    ...uses.map((one) => {
      const whenMissing = whenMissingAt(one.node, reading);
      return readsAt(one, (path) => ({
        path,
        readElsewhere: path.length,
        whenMissing,
      }));
    }),
  ];
  const places = placesOfTests({ placed, placesOf }, reading);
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
  node: N,
  path: PlaceInResponse,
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

/** The key reads that only give a value a name, and the uses of those names. */
interface NamedReads<N> {
  /** The `idOf` of each read whose uses say what happens without it. */
  readonly named: ReadonlySet<string | number>;
  readonly uses: readonly PlacedField<N>[];
}

/**
 * The uses of each name that has the value of one key read and nothing
 * else where it's used. A read that raises for a missing key, or has a
 * default, leaves no name without a value, so its uses add nothing.
 * `error["message"]` is a key read itself. Where a name may have another
 * value too, the read itself says whether the code needs the field.
 */
function usesOfNamedReads<N>(
  within: N,
  placed: readonly PlacedField<N>[],
  reading: KeyedReading<N>,
): NamedReads<N> {
  const byId = new Map(placed.map((one) => [reading.idOf(one.node), one]));
  const readOff = new Set(
    placed.flatMap(({ node }) => {
      const from = reading.readOff(node);
      return from === null ? [] : [reading.idOf(from)];
    }),
  );
  const uses: PlacedField<N>[] = [];
  const named = new Set<string | number>();
  const amongOthers = new Set<string | number>();
  const visitName = (name: N): void => {
    const values = reading.valuesOf(name);
    for (const value of values) {
      const id = value === null ? null : reading.idOf(reading.peeled(value));
      const read = id === null ? undefined : byId.get(id);
      if (
        id === null ||
        read === undefined ||
        reading.throwsWhenMissing(read.node) ||
        reading.fallbackAt(read.node) !== null
      ) {
        continue;
      }

      if (values.length > 1) {
        amongOthers.add(id);
      } else if (!readOff.has(reading.idOf(name))) {
        named.add(id);
        uses.push({ node: name, paths: read.paths });
      }
    }
  };
  const visit = (node: N): void => {
    if (reading.isName(node)) {
      visitName(node);
    }
    for (const child of reading.childrenOf(node)) {
      visit(child);
    }
  };
  visit(within);
  return {
    uses,
    named: new Set([...named].filter((id) => !amongOthers.has(id))),
  };
}

/** Where the expressions a test is written on are: a key read, a name one was given to, or a name others are read off. */
function placesOfTests<N>(
  { placed, placesOf }: PlacedFields<N>,
  reading: KeyedReading<N>,
): TestedPlaces<N> {
  const ofReads = new Map(
    placed.map(({ node, paths }) => [reading.idOf(node), paths]),
  );
  const ofNames = placesOfNames(placed, reading);
  const placesAt = (
    expression: N,
    followed: number,
  ): readonly PlaceInResponse[] => {
    const value = reading.peeled(expression);
    const read = ofReads.get(reading.idOf(value));
    if (read !== undefined || !reading.isName(value)) {
      return read ?? [];
    }
    const named = ofNames.get(reading.nameKey(value) ?? "");
    if (named !== undefined) {
      return named;
    }
    const [given, another] = reading.valuesOf(value);
    if (another !== undefined) {
      return placesOf(value);
    }
    return given === undefined || given === null || followed >= MAX_FOLLOWED
      ? []
      : placesAt(given, followed + 1);
  };
  return {
    placesOf: (expression) => placesAt(expression, 0),
    bodyDepth: BODY_DEPTH,
  };
}

/** The places of each name a key is read off, or none for a name that isn't always at the same ones. */
function placesOfNames<N>(
  placed: readonly PlacedField<N>[],
  reading: KeyedReading<N>,
): Map<string, readonly PlaceInResponse[]> {
  const places = new Map<string, readonly PlaceInResponse[]>();
  for (const { node, paths } of placed) {
    const from = reading.readOff(node);
    const key =
      from !== null && reading.isName(from) ? reading.nameKey(from) : null;
    if (key === null) {
      continue;
    }
    const members = reading.membersRead(node);
    const here = paths.map((path) => path.slice(0, path.length - members));
    const known = places.get(key);
    const differs =
      known !== undefined &&
      distinctPlaces([...known, ...here]).length !== known.length;
    places.set(key, differs ? [] : here);
  }
  return places;
}

/** Any value on the way to a field, or read off it. */
function onTheWay<N>(
  path: PlaceInResponse,
  { placesOf, bodyDepth }: TestedPlaces<N>,
): TestedValue<N> {
  const isAt = (container: N, members: readonly string[]): boolean =>
    placesOf(container)
      .map((place) => [...place, ...members])
      .some(
        (at) =>
          at.length > bodyDepth &&
          at.every(
            (member, step) => step >= path.length || path[step] === member,
          ),
      );
  return {
    matches: (expression, members = []) => isAt(expression, members),
    isKeyOf: (key, container, members = []) =>
      isAt(container, [...members, key]),
  };
}
