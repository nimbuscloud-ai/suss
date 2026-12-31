/**
 * The paths of a helper that got a caller's response, few enough for the
 * caller to take on.
 *
 * A handler that a whole client shares can have twenty paths, most of
 * them for things the response has no part in. Past the limit, paths
 * that end the same way are joined. A joined path is taken when the
 * tests of any of them are true, so a check gets the same statuses from
 * it as from the paths it replaces. A test that doesn't read the
 * response is left out, and a condition on the path says so.
 */

import { isDeepStrictEqual } from "node:util";

import { mergeReadShapes } from "./mergedReads.js";
import { unmodeledFlowCondition } from "./paths/enumeratePaths.js";
import { testKey, withPlaceOf } from "./sameTest.js";

import type { Predicate, TypeShape } from "@suss/behavioral-ir";
import type { RawBranch, RawCondition, RawTerminal } from "./index.js";

/**
 * Past this many paths a helper is doing more than reading a response,
 * and multiplying every caller path by it would bury the caller's own.
 */
export const MAX_HELPER_PATHS = 16;

const TESTS_LEFT_OUT = unmodeledFlowCondition<never>(
  `other tests in a function with more than ${MAX_HELPER_PATHS} paths`,
).sourceText;

/**
 * The most comparisons a joined test is made of when some of them come
 * from a helper further down. Those may be joined already, and without a
 * limit they grow with every level.
 */
const MAX_TESTS_JOINED = 64;

const TOO_MANY_TESTS: RawCondition = {
  sourceText: unmodeledFlowCondition<never>(
    `more than ${MAX_TESTS_JOINED} tests in the functions called here`,
  ).sourceText,
  structured: null,
  polarity: "positive",
  source: "explicit",
};

// The tests here read a response, which stays the same, so their text is enough.
const conditionKey = (condition: RawCondition): string =>
  `${condition.polarity}:${testKey(condition)}`;

const oppositeKey = (condition: RawCondition): string =>
  `${condition.polarity === "positive" ? "negative" : "positive"}:${testKey(condition)}`;

/**
 * The helper's paths, each test marked as the helper's. Null when no
 * path has a test on what the helper was handed, which `readsIt` tells.
 */
export function pathsForCaller(
  paths: readonly RawBranch[],
  helper: NonNullable<RawCondition["from"]>,
  readsIt: (test: Predicate) => boolean,
): RawBranch[] | null {
  const isKept = ({ structured }: RawCondition): boolean =>
    structured !== null && readsIt(structured);
  if (!paths.some(({ conditions }) => conditions.some(isKept))) {
    return null;
  }
  return fewEnough(paths, isKept).map((path) => ({
    ...path,
    conditions: path.conditions.map((test) =>
      withPlaceOf(test, { from: helper, ...test }),
    ),
  }));
}

/**
 * The ways a caller's path goes on past the helpers it calls one after
 * the other, few enough to go on with. Each helper multiplies them, so
 * past the limit they are joined as one helper's paths are. The path
 * keeps what it had before the first call.
 */
export function fewEnoughWays(
  before: RawBranch,
  ways: readonly RawBranch[],
  readsIt: (test: Predicate) => boolean,
): RawBranch[] {
  const isKept = ({ structured }: RawCondition): boolean =>
    structured !== null && readsIt(structured);
  const past = ways.map((way) => ({
    ...way,
    conditions: way.conditions.slice(before.conditions.length),
  }));
  return fewEnough(past, isKept).map((way) => ({
    ...before,
    conditions: [...before.conditions, ...way.conditions],
    isDefault: way.isDefault,
    ...withReads(way.expectedInput ?? before.expectedInput),
  }));
}

const withReads = (
  expectedInput: TypeShape | null | undefined,
): Pick<RawBranch, "expectedInput"> =>
  expectedInput === undefined ? {} : { expectedInput };

/**
 * What two paths with the same ending have in common when they become
 * one, tried in this order until few enough are left. A path that keeps
 * none of its tests stays apart from the others in each, since a caller
 * takes it whatever the response is.
 */
const JOINED_BY: ((path: RawBranch, kept: RawCondition[]) => unknown)[] = [
  (_path, kept) => kept.map(conditionKey),
  ({ expectedInput }, kept) => [kept.length > 0, expectedInput ?? null],
  (_path, kept) => kept.length > 0,
];

function fewEnough(
  paths: readonly RawBranch[],
  isKept: (test: RawCondition) => boolean,
): readonly RawBranch[] {
  let few = paths;
  for (const joinedBy of JOINED_BY) {
    if (few.length <= MAX_HELPER_PATHS) {
      break;
    }

    const alike = new Map<string, RawBranch[]>();
    for (const path of few) {
      const kept = onceEach(path.conditions.filter(isKept));
      const key = JSON.stringify([path.terminal.kind, joinedBy(path, kept)]);
      alike.set(key, [...(alike.get(key) ?? []), path]);
    }
    few = [...alike.values()].map((same) => oneForAll(same, isKept));
  }
  return few;
}

function oneForAll(
  paths: readonly RawBranch[],
  isKept: (test: RawCondition) => boolean,
): RawBranch {
  const [first] = paths as [RawBranch];
  const kept = paths.map((path) => onceEach(path.conditions.filter(isKept)));
  const leftOut = paths.flatMap(({ conditions }) =>
    conditions.filter((test) => !isKept(test)),
  );
  return {
    conditions: [
      ...anyOf(kept),
      ...(leftOut.length === 0 ? [] : [markerFor(leftOut)]),
    ],
    terminal: endingOfAll(paths.map(({ terminal }) => terminal)),
    effects: [],
    location: first.location,
    isDefault: paths.some(({ isDefault }) => isDefault),
    expectedInput: readsOfAll(paths, kept),
  };
}

/** What the endings have in common, so a path that throws one of two classes has the ancestors of neither. */
function endingOfAll(endings: readonly RawTerminal[]): RawTerminal {
  const [{ kind, location, ...first }] = endings as [RawTerminal];
  const inAll = Object.entries(first).filter(([key, value]) =>
    endings.every((one) => isDeepStrictEqual(Reflect.get(one, key), value)),
  );
  return {
    statusCode: null,
    body: null,
    exceptionType: null,
    message: null,
    component: null,
    renderTree: null,
    delegateTarget: null,
    emitEvent: null,
    ...Object.fromEntries(inAll),
    kind,
    location,
  };
}

/** A path past two checks of one status has that test twice, and is still the same path. */
function onceEach(tests: readonly RawCondition[]): RawCondition[] {
  return [...new Map(tests.map((test) => [conditionKey(test), test])).values()];
}

/** Paths with other tests read other fields for other statuses, and one path can't say which it reads when. */
function readsOfAll(
  paths: readonly RawBranch[],
  kept: readonly RawCondition[][],
): TypeShape | null {
  const [first = null, ...others] = paths.map((path) => path.expectedInput);
  const [tests, ...otherTests] = kept.map((one) => one.map(conditionKey));
  if (otherTests.every((one) => isDeepStrictEqual(one, tests))) {
    return others.reduce<TypeShape | null>(
      (known, reads) => mergeReadShapes(known, reads ?? null),
      first,
    );
  }
  return others.every((reads) => isDeepStrictEqual(reads ?? null, first))
    ? first
    : null;
}

/** The tests every path makes, then one condition that is true when the rest of any path's are. */
function anyOf(paths: readonly RawCondition[][]): RawCondition[] {
  const [first = []] = paths;
  const inAll = first.filter((test) =>
    paths.every((tests) => includesTest(tests, test)),
  );
  const rests = paths.map((tests) =>
    tests.filter((test) => !includesTest(inAll, test)),
  );
  if (rests.some((tests) => tests.length === 0)) {
    return inAll;
  }

  const joined = either(withoutElse(rests));
  const fromFurtherDown = rests.some((tests) =>
    tests.some(({ from }) => from !== undefined),
  );
  const tooMany =
    fromFurtherDown && testsIn(joined.structured) > MAX_TESTS_JOINED;
  return [...inAll, tooMany ? TOO_MANY_TESTS : joined];
}

/** How many comparisons a test is made of. */
function testsIn(test: Predicate | null): number {
  if (test?.type === "compound") {
    return test.operands.reduce((sum, one) => sum + testsIn(one), 0);
  }
  return test?.type === "negation" ? testsIn(test.operand) : 1;
}

function includesTest(tests: readonly RawCondition[], test: RawCondition) {
  return tests.some((one) => conditionKey(one) === conditionKey(test));
}

/**
 * The paths of an if chain without the tests that say no earlier arm was
 * taken: "a, or not a and b" is "a or b". A path keeps them when it has
 * nothing else, since it's how a reader sees which tests there were.
 */
function withoutElse(paths: readonly RawCondition[][]): RawCondition[][] {
  const arms = new Set<string>();
  return paths.map((tests) => {
    const own = tests.filter((test) => !arms.has(oppositeKey(test)));
    const [arm, ...more] = own;
    if (arm === undefined) {
      return tests;
    }
    if (more.length === 0) {
      arms.add(conditionKey(arm));
    }
    return own;
  });
}

function either(paths: readonly RawCondition[][]): RawCondition {
  const byText = new Map(
    paths.map((tests) => [
      tests.map(conditionKey).join(" and "),
      tests.map(asPredicate),
    ]),
  );
  return {
    sourceText: [...byText.keys()].join(" or "),
    structured: {
      type: "compound",
      op: "or",
      operands: [...byText.values()].map((operands) => {
        const [only, ...more] = operands as [Predicate];
        return more.length === 0
          ? only
          : { type: "compound", op: "and", operands };
      }),
    },
    polarity: "positive",
    source: "explicit",
  };
}

function asPredicate({ structured, polarity }: RawCondition): Predicate {
  const operand = structured as Predicate;
  return polarity === "negative" ? { type: "negation", operand } : operand;
}

function markerFor(leftOut: readonly RawCondition[]): RawCondition {
  return {
    sourceText: TESTS_LEFT_OUT,
    structured: null,
    polarity: "positive",
    source: "explicit",
    ...(leftOut.every(wasRead) ? { readAndLeftOut: true } : {}),
  };
}

function wasRead({ structured, readAndLeftOut }: RawCondition): boolean {
  return (
    readAndLeftOut === true ||
    (structured !== null && structured.type !== "opaque")
  );
}
