/**
 * Whether the program still works when a value it reads is missing,
 * worked out the same way for every adapter:
 *
 *   const level = process.env.LEVEL ?? "info";    // falls back
 *   if (process.env.LEVEL) { use(...) }           // asks first
 *   if (process.env.MODE === "fast") { skip(); }  // only compares
 *
 * A test counts when a missing value has a way past it that doesn't end
 * in a throw. The adapter says how its language writes a test and where
 * each outcome goes on. An outcome that leaves the file, in a field, an
 * export or what a function returns, counts as one that nothing fails on.
 */

import {
  type ComparisonReading,
  comparedWhenMissing,
} from "./comparedWhenMissing.js";

import type { PassedTest } from "./testedReads.js";

/** What an expression does with the value or the question inside it. */
export type TestStep =
  | "compared"
  | "comparedWithFixed"
  | "negated"
  | "throughLogical"
  | "uses"
  | "answer";

/** The question a read is part of, and where its answer goes. */
export interface AskedAt<N> {
  /** What takes the answer. */
  readonly parent: N;
  /** The whole question, as `parent` has it. */
  readonly child: N;
  /** Whether it asks in so many words: a comparison with missing, or a test of the type. */
  readonly compared: boolean;
  /** Whether it compares the value with one the program writes out. */
  readonly comparedWithFixed: boolean;
  readonly negated: boolean;
  readonly throughLogical: boolean;
  /** Whether the read is on the left side of an `and`, guarding its right side. */
  readonly guardsAnd: boolean;
}

export interface TestClimb<N> {
  parentOf(node: N): N | null | undefined;
  /** The expression with the parentheses and the like around it. */
  climbed(node: N): N;
  /** `isAnswer` is set once the value has been tested, so that what is passed on is the answer. */
  stepOf(parent: N, child: N, isAnswer: boolean): TestStep;
  isLeftOfAnd(parent: N, child: N): boolean;
  /** The arms of a `switch` or the like that say what they match, or null for any other node. */
  armsOf(node: N): readonly N[] | null;
}

/**
 * Climbs from a read through everything that only asks about its value.
 * Null when something on the way uses the value. A comparison with a
 * fixed value is a use, unless the caller gives `comparison`.
 */
export function askedAround<N>(
  read: N,
  climb: TestClimb<N>,
  comparison?: ComparisonReading<N>,
): AskedAt<N> | null {
  const seen = {
    compared: false,
    comparedWithFixed: false,
    negated: false,
    throughLogical: false,
    guardsAnd: false,
  };
  let child =
    comparison === undefined
      ? climb.climbed(read)
      : pastKeptMissing(read, climb, comparison);
  let parent = climb.parentOf(child);
  while (parent !== null && parent !== undefined) {
    const isAnswer = seen.compared || seen.comparedWithFixed || seen.negated;
    const written = climb.stepOf(parent, child, isAnswer);
    const isDecided =
      !isAnswer &&
      (written === "uses" || written === "answer") &&
      comparison !== undefined &&
      decidesMissing(parent, climb, comparison);
    const step = isDecided ? "comparedWithFixed" : written;
    if (step === "uses") {
      return null;
    }
    if (step === "answer") {
      return { parent, child, ...seen };
    }
    seen[step] = true;
    seen.guardsAnd ||=
      step === "throughLogical" && climb.isLeftOfAnd(parent, child);
    child = climb.climbed(parent);
    parent = climb.parentOf(child);
  }
  return null;
}

/** The outermost expression around a read that a missing value still gets through, as `x?.trim()` is around `x`. */
function pastKeptMissing<N>(
  read: N,
  climb: TestClimb<N>,
  comparison: ComparisonReading<N>,
): N {
  const past = climb.climbed(read);
  const parent = climb.parentOf(past);
  return parent !== null &&
    parent !== undefined &&
    comparison.whenMissing(parent, null) !== undefined
    ? pastKeptMissing(parent, climb, comparison)
    : past;
}

/** Whether it's known which way a missing value goes at a comparison, or at every arm of a `switch`. */
function decidesMissing<N>(
  node: N,
  climb: TestClimb<N>,
  comparison: ComparisonReading<N>,
): boolean {
  return (climb.armsOf(node) ?? [node]).every(
    (test) => comparedWhenMissing(test, comparison) !== null,
  );
}

/** A name that the outcome of a test is given to, as in `const isOn = process.env.X === "true"`. */
export interface KeptOutcome<N, T> {
  /** Every other place in the file with the name. */
  readonly uses: readonly N[];
  /** The same value, for a test that reads the name instead. */
  readonly tested: T;
}

/** What only the adapter can say about the uses of a value. `T` is how it writes down which value a test is about. */
export interface UseReading<N, T> {
  parentOf(node: N): N | null | undefined;
  isFunction(node: N): boolean;
  /** The value the program takes when this use is missing, or null. */
  fallbackOf(use: N, tested: T): N | null;
  askedAround(use: N, tested: T): AskedAt<N> | null;
  /** Whether a missing value ends in a throw after the test, or null when nothing branches on its outcome. */
  throwsAfter(asked: AskedAt<N>, tested: T): boolean | null;
  /** Where the program ends with an error, as `process.exit(1)` does, in the statement that asks or right after it. */
  failingExits(asked: AskedAt<N>, tested: T): readonly N[];
  /** The name an outcome is given to, or null when it goes where the file doesn't show its uses, such as a field or a caller. */
  keptOutcome(outcome: N, tested: T): KeptOutcome<N, T> | null;
  testsInto(parent: N, child: N): readonly PassedTest<N>[];
  /** The tests that earlier statements beside `child` left at, by an exit that counts. */
  testsLeftBefore(
    parent: N,
    child: N,
    counts: (exit: string) => boolean,
  ): readonly PassedTest<N>[];
  /** Whether the value is there once the test came out that way. */
  isShownBy(test: N, outcome: boolean, tested: T): boolean;
  missingThrowsAt(owner: N, tested: T): boolean;
  assignedBefore(parent: N, child: N, tested: T): boolean;
}

/** Whether a missing value never reaches this use. */
export function isSafeUse<N, T>(
  use: N,
  tested: T,
  reading: UseReading<N, T>,
): boolean {
  return (
    reading.fallbackOf(use, tested) !== null ||
    isOnlyTested(use, tested, reading) ||
    isPresentAt(use, tested, reading)
  );
}

/** Whether the value is only tested here, never passed on, and the program goes on when it is missing. */
function isOnlyTested<N, T>(
  use: N,
  tested: T,
  reading: UseReading<N, T>,
): boolean {
  const asked = reading.askedAround(use, tested);
  if (asked === null) {
    return false;
  }
  if (!asked.comparedWithFixed) {
    const throws = reading.throwsAfter(asked, tested);
    return throws === null
      ? asked.compared || asked.negated || asked.guardsAnd
      : !throws;
  }
  return !(
    failsAfter(asked, tested, reading) ??
    failsThroughName(asked.child, tested, reading)
  );
}

/** How many names an outcome is followed through: two in `const on = x === "a"; const off = !on`. */
const MAX_NAMES = 3;

/**
 * Whether a later test of an outcome's name fails for a missing value, as
 * in `const ok = x === "a"; if (!ok) throw ...`. An outcome whose uses
 * aren't known counts as one that doesn't.
 */
function failsThroughName<N, T>(
  outcome: N,
  tested: T,
  reading: UseReading<N, T>,
  followed = 0,
): boolean {
  const kept =
    followed < MAX_NAMES ? reading.keptOutcome(outcome, tested) : null;
  if (kept === null) {
    return false;
  }
  return kept.uses.some((use) => {
    const asked = reading.askedAround(use, kept.tested);
    return (
      asked !== null &&
      (failsAfter(asked, kept.tested, reading) ??
        failsThroughName(asked.child, kept.tested, reading, followed + 1))
    );
  });
}

/** Whether a missing value ends in a throw or in a failing exit after the test, or null when nothing branches on its outcome. */
function failsAfter<N, T>(
  asked: AskedAt<N>,
  tested: T,
  reading: UseReading<N, T>,
): boolean | null {
  const throws = reading.throwsAfter(asked, tested);
  if (throws !== false) {
    return throws;
  }
  // An exit behind a second test may fail over something else.
  const inBranch = testsAround(asked.child, reading) + 1;
  return reading
    .failingExits(asked, tested)
    .some(
      (exit) =>
        testsAround(exit, reading) <= inBranch &&
        !isPresentAt(exit, tested, reading),
    );
}

/** How many branches a node is inside of. */
function testsAround<N, T>(node: N, reading: UseReading<N, T>): number {
  const parent = reading.parentOf(node);
  if (parent === null || parent === undefined) {
    return 0;
  }
  const isBranch = reading.testsInto(parent, node).length > 0;
  return testsAround(parent, reading) + (isBranch ? 1 : 0);
}

/**
 * Whether some enclosing test has already passed by the time `node`
 * runs: `node` is in the branch a present value takes, or it follows a
 * statement that returns when the value is missing. Throwing there does
 * not count: a program that throws has not coped with the missing value.
 */
export function isPresentAt<N, T>(
  node: N,
  tested: T,
  reading: UseReading<N, T>,
): boolean {
  const isShown = ({ test, outcome }: PassedTest<N>): boolean =>
    reading.isShownBy(test, outcome, tested);
  let child = node;
  let parent = reading.parentOf(child);
  let crossedFunction = false;
  while (parent !== null && parent !== undefined) {
    crossedFunction ||= reading.isFunction(child);
    if (
      (reading.testsInto(parent, child).some(isShown) &&
        !reading.missingThrowsAt(parent, tested)) ||
      reading
        .testsLeftBefore(parent, child, (exit) => exit === "leave")
        .some(isShown) ||
      (!crossedFunction && reading.assignedBefore(parent, child, tested))
    ) {
      return true;
    }
    child = parent;
    parent = reading.parentOf(child);
  }
  return false;
}
