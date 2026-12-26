/**
 * What the tests in front of a read of the body have shown, worked out
 * the same way for every adapter:
 *
 *   if (typeof body.error === "string") {
 *     message = body.error;     // the server sent it, or this doesn't run
 *   }
 *
 * The arms of an `if` often come together again, and then no branch
 * states its test, so the read has to say what it already knows. The
 * adapter lists the tests that came out one way before the read runs, and
 * says what each one shows about a value. Both are the same for an `if`,
 * an early return and a ternary.
 */

import { readsAtPlaces } from "./readsAtPlaces.js";

import type { PlaceInResponse, ResponseRead } from "./responseReads.js";

/** A test, and how it came out. */
export interface PassedTest<N> {
  readonly test: N;
  readonly outcome: boolean;
  /** Set for the test of a ternary, or of an `&&` or an `||`. */
  readonly inExpression?: true;
}

/**
 * A value a test may be about. `members` are read off the expression
 * first, for a test written on a parameter the expression is passed for.
 */
export interface TestedValue<N> {
  /** Whether the expression is the value, or something read off it. */
  matches(expression: N, members?: readonly string[]): boolean;
  /** Whether the value is the entry `key` of `container`, for `"error" in body`. */
  isKeyOf(key: string, container: N, members?: readonly string[]): boolean;
}

/** What a test can rule out about a value: that it wasn't sent, or that it's null. */
export type RuledOut = "missing" | "null";

/** What only the adapter can say about the tests its language writes. */
export interface PresenceReading<N> {
  /** The tests that have come out one way by the time the node runs. */
  testsBefore(node: N): readonly PassedTest<N>[];
  /** Whether a test that came out this way rules this out about the value. */
  rulesOut(
    passed: PassedTest<N>,
    value: TestedValue<N>,
    what: RuledOut,
  ): boolean;
  /** Whether the test asks if the value is there, rather than what it is. */
  isAbout(test: N, value: TestedValue<N>, what: RuledOut): boolean;
  /** The test that only asks if the read's value is there, as in `if (body.error)`, or null when the code uses the value. */
  askedBy(read: N): N | null;
  /**
   * Whether the program throws once this test finds the value missing. A
   * ternary, an `&&` and an `||` never do, since they go on either way.
   */
  throwsWithout(test: N, value: TestedValue<N>): boolean;
  /** Whether the node is written inside the other one, or is that node. */
  isInside(node: N, other: N): boolean;
}

/** An expression that reads the response, and what it reads. */
export interface WrittenReads<N> {
  readonly node: N;
  /** Tells the alternatives of this value from those of another. */
  readonly of: string | number;
  /** The same reads at each place the value can be: two for `(data ?? previousData).title`. */
  readonly atEach: ReadonlyArray<readonly ResponseRead[]>;
}

/** A read of the response, and the expression that makes it. */
export interface WrittenRead<N> {
  readonly node: N;
  readonly read: ResponseRead;
}

/** Where the values a test is written on are. */
export interface TestedPlaces<N> {
  /** Every place in the response the expression's value can be where it is written, and none when it can be something else. */
  placesOf(expression: N): readonly PlaceInResponse[];
  /**
   * How many members lead to the body itself: one for `res.json()`. A
   * test of the body says nothing about a field, and the body is there
   * whatever the server put in it.
   */
  readonly bodyDepth: number;
}

/** Each read, with what the tests in front of it have shown about the values on the way to its field. */
export function readsAfterTests<N>(
  written: readonly WrittenReads<N>[],
  presence: PresenceReading<N>,
  places: TestedPlaces<N>,
): WrittenRead<N>[] {
  const asking = { written, presence, places };
  return written.flatMap(({ node, of, atEach }) => {
    const known = atEach.map((reads) =>
      reads.map((read, at) => {
        const same = atEach.flatMap((others) => others.slice(at, at + 1));
        const paths = same.map(({ path }) => path);
        return afterTests(node, read, paths, asking);
      }),
    );
    return readsAtPlaces(known, of).map((read) => ({ node, read }));
  });
}

/** `paths` has where the same read goes at every place its value can be. */
function afterTests<N>(
  node: N,
  read: ResponseRead,
  paths: readonly PlaceInResponse[],
  asking: Asking<N>,
): ResponseRead {
  const { presence, places } = asking;
  if (read.path.length === 0) {
    return read;
  }
  const tests = presence.testsBefore(node);
  const field: FieldRead = { path: read.path, paths };
  const { sent, sentOrThrown, notNull } =
    tests.length === 0 ? NOTHING_SHOWN : shownBy(tests, field, asking);
  const members = read.path.length;
  const asked = members > places.bodyDepth ? presence.askedBy(node) : null;
  const throwsWithout =
    asked !== null &&
    presence.throwsWithout(
      asked,
      testedValueAt(onTheWayTo(field, members), places),
    );
  const copes =
    members > places.bodyDepth &&
    (sent === members || (asked !== null && !throwsWithout));
  // Step `i` reads the member after the first `i`.
  const thrown = withSteps(undefined, places.bodyDepth, sentOrThrown);
  const thrownWithoutAt = throwsWithout
    ? withSteps(thrown, members - 1, members)
    : thrown;
  return {
    ...read,
    ...(copes ? { whenMissing: { is: "tested" } } : {}),
    shownAt: withSteps(read.shownAt, places.bodyDepth, sent),
    ...(thrownWithoutAt.size > 0 ? { thrownWithoutAt } : {}),
    nullSafeAt: withSteps(read.nullSafeAt, 1, notNull + 1),
  };
}

/** How many of a path's leading members the tests in front of a read have shown. */
interface Shown {
  /** The ones the server sent. */
  readonly sent: number;
  /** The same with the tests that throw without the member. */
  readonly sentOrThrown: number;
  /** The ones that aren't null. */
  readonly notNull: number;
}

const NOTHING_SHOWN: Shown = { sent: 0, sentOrThrown: 0, notNull: 0 };

interface Asking<N> {
  readonly written: readonly WrittenReads<N>[];
  readonly presence: PresenceReading<N>;
  readonly places: TestedPlaces<N>;
}

/** The members that lead to a field, and the ones at every place the same read can be. */
interface FieldRead {
  readonly path: PlaceInResponse;
  readonly paths: readonly PlaceInResponse[];
}

/** A value on the way to a field, and every place it can be. */
interface PlacedValue {
  readonly place: PlaceInResponse;
  readonly places: readonly PlaceInResponse[];
}

/** The value after the first `count` members of a path. The other places drop as many members off their own end. */
function onTheWayTo({ path, paths }: FieldRead, count: number): PlacedValue {
  const after = path.length - count;
  return {
    place: path.slice(0, count),
    places: paths.map((one) => one.slice(0, Math.max(one.length - after, 0))),
  };
}

function shownBy<N>(
  tests: readonly PassedTest<N>[],
  field: FieldRead,
  asking: Asking<N>,
): Shown {
  const deepest = (
    from: number,
    down: number,
    shows: (passed: PassedTest<N>, value: PlacedValue) => boolean,
  ): number => {
    for (let count = from; count > down; count--) {
      const value = onTheWayTo(field, count);
      if (tests.some((passed) => shows(passed, value))) {
        return count;
      }
    }
    return down;
  };
  const { presence, places } = asking;
  const { bodyDepth } = places;
  const members = field.path.length;
  const sentOrThrown = deepest(members, bodyDepth, (passed, value) =>
    isRuledOut(passed, value, "missing", asking),
  );
  const sent = deepest(
    sentOrThrown,
    bodyDepth,
    (passed, value) =>
      isRuledOut(passed, value, "missing", asking) &&
      !presence.throwsWithout(passed.test, testedValueAt(value, places)),
  );
  // A field can't be sent inside an object that's null.
  const notNull = deepest(
    members,
    Math.max(sentOrThrown - 1, 0),
    (passed, value) => isRuledOut(passed, value, "null", asking),
  );
  const pastBody = (count: number): number => (count > bodyDepth ? count : 0);
  return {
    sent: pastBody(sent),
    sentOrThrown: pastBody(sentOrThrown),
    notNull,
  };
}

function isRuledOut<N>(
  passed: PassedTest<N>,
  placed: PlacedValue,
  what: RuledOut,
  asking: Asking<N>,
): boolean {
  const { presence, places } = asking;
  const value = testedValueAt(placed, places);
  return (
    presence.rulesOut(passed, value, what) ||
    (passed.inExpression === true &&
      readsValueIn(passed.test, placed.place, asking) &&
      !presence.isAbout(passed.test, value, what))
  );
}

/**
 * Whether a test reads the value. In a ternary, a read anywhere in the
 * test counts as asking for the field, also when suss can't read the
 * test, as in `isProblem(body.error) ? body.error.title : ""`. So the
 * arms count as reading it after the test.
 */
function readsValueIn<N>(
  test: N,
  place: PlaceInResponse,
  { written, presence }: Asking<N>,
): boolean {
  return written.some(
    ({ node, atEach }) =>
      atEach
        .flat()
        .some(
          ({ path }) => path.length === place.length && isWithin(path, place),
        ) && presence.isInside(node, test),
  );
}

/** Asks whether an expression is this value or something read off it, which it can only have when the value is there. */
function testedValueAt<N>(
  { place, places }: PlacedValue,
  { placesOf }: TestedPlaces<N>,
): TestedValue<N> {
  const isAt = (expression: N, members: readonly string[]): boolean => {
    const tested = placesOf(expression).map((at) => [...at, ...members]);
    return (
      tested.length > 0 &&
      (tested.every((at) => isWithin(at, place)) || isOneOf(tested, places))
    );
  };
  return {
    matches: (expression, members = []) => isAt(expression, members),
    isKeyOf: (key, container, members = []) =>
      isAt(container, [...members, key]),
  };
}

/**
 * Whether what is tested can be at each of the places the value can be,
 * and nowhere else: `shown.author` in
 * `if (shown.author) { use(shown.author.name); }`, after
 * `const shown = data ?? previousData`. It's the same author at both.
 */
function isOneOf(
  tested: readonly PlaceInResponse[],
  places: readonly PlaceInResponse[],
): boolean {
  return (
    tested.every((at) => places.some((place) => isWithin(at, place))) &&
    places.every((place) => tested.some((at) => isWithin(at, place)))
  );
}

/** Whether a path is the place, or leads through it. */
function isWithin(path: readonly string[], place: readonly string[]): boolean {
  return place.every((member, step) => path[step] === member);
}

/** The steps, with every one from `from` up to `end`. */
function withSteps(
  steps: ReadonlySet<number> | undefined,
  from: number,
  end: number,
): ReadonlySet<number> {
  const all = new Set(steps);
  for (let step = from; step < end; step++) {
    all.add(step);
  }
  return all;
}
