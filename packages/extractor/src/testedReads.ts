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

import type { ResponseRead } from "./responseReads.js";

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

/** A read of the response, and the expression that makes it. */
export interface WrittenRead<N> {
  readonly node: N;
  readonly read: ResponseRead;
}

/** Where the values a test is written on are. */
export interface TestedPlaces<N> {
  /** Where in the response an expression's value is, or null when it isn't from the response. */
  placeOf(expression: N): readonly string[] | null;
  /**
   * How many members lead to the body itself: one for `res.json()`. A
   * test of the body says nothing about a field, and the body is there
   * whatever the server put in it.
   */
  readonly bodyDepth: number;
}

/** Each read, with what the tests in front of it have shown about the values on the way to its field. */
export function readsAfterTests<N, Read extends WrittenRead<N>>(
  written: readonly Read[],
  presence: PresenceReading<N>,
  places: TestedPlaces<N>,
): Read[] {
  const asking = { written, presence, places };
  return written.map((one) => ({ ...one, read: afterTests(one, asking) }));
}

function afterTests<N>(
  { node, read }: WrittenRead<N>,
  asking: Asking<N>,
): ResponseRead {
  const { presence, places } = asking;
  if (read.path.length === 0) {
    return read;
  }
  const tests = presence.testsBefore(node);
  const { sent, sentOrThrown, notNull } =
    tests.length === 0 ? NOTHING_SHOWN : shownBy(tests, read.path, asking);
  const members = read.path.length;
  const asked = members > places.bodyDepth ? presence.askedBy(node) : null;
  const throwsWithout =
    asked !== null && presence.throwsWithout(asked, valueAt(read.path, places));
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
  readonly written: readonly WrittenRead<N>[];
  readonly presence: PresenceReading<N>;
  readonly places: TestedPlaces<N>;
}

function shownBy<N>(
  tests: readonly PassedTest<N>[],
  path: readonly string[],
  asking: Asking<N>,
): Shown {
  const deepest = (
    from: number,
    down: number,
    shows: (passed: PassedTest<N>, place: readonly string[]) => boolean,
  ): number => {
    for (let count = from; count > down; count--) {
      const place = path.slice(0, count);
      if (tests.some((passed) => shows(passed, place))) {
        return count;
      }
    }
    return down;
  };
  const { presence, places } = asking;
  const { bodyDepth } = places;
  const sentOrThrown = deepest(path.length, bodyDepth, (passed, place) =>
    rulesOutAt(passed, place, "missing", asking),
  );
  const sent = deepest(
    sentOrThrown,
    bodyDepth,
    (passed, place) =>
      rulesOutAt(passed, place, "missing", asking) &&
      !presence.throwsWithout(passed.test, valueAt(place, places)),
  );
  // A field can't be sent inside an object that's null.
  const notNull = deepest(
    path.length,
    Math.max(sentOrThrown - 1, 0),
    (passed, place) => rulesOutAt(passed, place, "null", asking),
  );
  const pastBody = (count: number): number => (count > bodyDepth ? count : 0);
  return {
    sent: pastBody(sent),
    sentOrThrown: pastBody(sentOrThrown),
    notNull,
  };
}

function rulesOutAt<N>(
  passed: PassedTest<N>,
  place: readonly string[],
  what: RuledOut,
  asking: Asking<N>,
): boolean {
  const { presence, places } = asking;
  const value = valueAt(place, places);
  return (
    presence.rulesOut(passed, value, what) ||
    (passed.inExpression === true &&
      readsValueIn(passed.test, place, asking) &&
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
  place: readonly string[],
  { written, presence }: Asking<N>,
): boolean {
  return written.some(
    ({ node, read }) =>
      read.path.length === place.length &&
      isWithin(read.path, place) &&
      presence.isInside(node, test),
  );
}

/** The value at a place, which something read off it can only have when the value is there. */
function valueAt<N>(
  place: readonly string[],
  { placeOf }: TestedPlaces<N>,
): TestedValue<N> {
  const isAt = (expression: N, members: readonly string[]): boolean => {
    const at = placeOf(expression);
    return at !== null && isWithin([...at, ...members], place);
  };
  return {
    matches: (expression, members = []) => isAt(expression, members),
    isKeyOf: (key, container, members = []) =>
      isAt(container, [...members, key]),
  };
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
