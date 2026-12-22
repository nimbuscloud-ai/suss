/**
 * The conditions of a function's paths, and how several paths that come
 * out the same become one branch. That branch keeps the conditions they
 * all have. When another path can meet those too, it also gets one that
 * says suss left some out.
 *
 * A condition is told apart by where it is written as well as by its
 * text. Go code tests `err != nil` after every call that can fail, and
 * each of those is another `err`.
 */

import { unmodeledFlowCondition } from "@suss/extractor";

import type { Predicate } from "@suss/behavioral-ir";
import type { ConditionInfo, RawBranch, RawCondition } from "@suss/extractor";
import type { GoNode } from "../parser.js";
import type { GoResponseScope } from "../terminals.js";

interface Written {
  /** The scope the condition was read in, or the caller's once it has come up through a call. */
  readonly scope: GoResponseScope;
  /** The ids of the calls it came up through and of the expression it tests. */
  readonly at: string;
}

const written = new WeakMap<RawCondition, Written>();

export function noteWhereWritten(
  condition: RawCondition,
  { expression }: ConditionInfo<GoNode>,
  scope: GoResponseScope,
): void {
  written.set(condition, { scope, at: String(expression?.id ?? "") });
}

/** Whether a condition is one the function read in this scope has, rather than one of its caller's. */
export function isOneOf(
  condition: RawCondition,
  scope: GoResponseScope,
): boolean {
  return written.get(condition)?.scope === scope;
}

/** A condition of a function as one of its caller's. Two calls of the function test different things. */
export function broughtUp(
  condition: RawCondition,
  call: GoNode,
  scope: GoResponseScope,
): RawCondition {
  const still = { ...condition };
  const at = `${call.id}/${written.get(condition)?.at ?? ""}`;
  written.set(still, { scope, at });
  return still;
}

export function conditionText({
  polarity,
  sourceText,
}: Pick<RawCondition, "polarity" | "sourceText">): string {
  return `${polarity}:${sourceText}`;
}

/** What makes two conditions the same one, or the same one with the other polarity. */
function keyOf(
  condition: RawCondition,
  polarity: RawCondition["polarity"] = condition.polarity,
): string {
  const { sourceText } = condition;
  const at = written.get(condition)?.at ?? "";
  return `${at}:${conditionText({ polarity, sourceText })}`;
}

function sharedConditions(
  one: readonly RawCondition[],
  other: readonly RawCondition[],
): readonly RawCondition[] {
  const keys = new Set(other.map((condition) => keyOf(condition)));
  return one.filter((condition) => keys.has(keyOf(condition)));
}

const MADE_INTO_ONE = "several paths of a function were made into one";

/** The condition a branch gets when the ones it has don't say all of when it is taken. */
const NOT_ALL_OF_IT: RawCondition = {
  sourceText: unmodeledFlowCondition<never>(MADE_INTO_ONE).sourceText,
  polarity: "positive",
  source: "explicit",
  structured: null,
};

export function withoutAll(
  conditions: readonly RawCondition[],
): RawCondition[] {
  const isMarked = conditions.some(
    ({ sourceText }) => sourceText === NOT_ALL_OF_IT.sourceText,
  );
  return isMarked ? [...conditions] : [...conditions, NOT_ALL_OF_IT];
}

/**
 * The conditions for one branch in place of several paths: the ones they
 * all have, and one more for the rest. A helper that turns down two bad
 * requests with the same 400 gives `r.Host == "" || r.Method == ""`. The
 * rest isn't needed when no other path of the function can meet what they
 * share. When it is too long to read, the branch says suss left some out.
 */
export function conditionsForOne(
  paths: readonly (readonly RawCondition[])[],
  others: readonly (readonly RawCondition[])[],
): RawCondition[] {
  const [first = [], ...rest] = paths;
  const shared = [...rest.reduce(sharedConditions, first)];
  if (!others.some((other) => canMeet(other, shared))) {
    return shared;
  }
  const keys = new Set(shared.map((condition) => keyOf(condition)));
  const ways = withoutOpposites(
    paths.map((one) => one.filter((condition) => !keys.has(keyOf(condition)))),
  );
  if (ways.some((way) => way.length === 0)) {
    return shared;
  }
  const either = eitherOf(ways);
  return either === null ? withoutAll(shared) : [...shared, either];
}

/**
 * The ways without the conditions that go without saying. In `a || (!a && b)`
 * the `!a` does, since the first way covers `a`.
 */
function withoutOpposites(
  ways: readonly (readonly RawCondition[])[],
): readonly (readonly RawCondition[])[] {
  const ruledOut = new Set(
    ways.flatMap(([one, ...more]) =>
      one === undefined || more.length > 0
        ? []
        : [keyOf(one, OPPOSITE[one.polarity])],
    ),
  );
  const fewer = ways.map((way) =>
    way.filter((one) => !ruledOut.has(keyOf(one))),
  );
  return fewer.flat().length < ways.flat().length
    ? withoutOpposites(fewer)
    : fewer;
}

/** How many tests one condition can have and still say something to a reader. */
const MAX_TESTS = 6;

/** One condition that any of the ways meets, or null when it would be too long or has a part that isn't Go. */
function eitherOf(
  ways: readonly (readonly RawCondition[])[],
): RawCondition | null {
  const tests = ways.flat();
  const predicates = ways.map((way) => way.flatMap(positivePredicate));
  const structured = compound(
    "or",
    predicates.map((way) => compound("and", way)),
  );
  const isWhole = predicates.flat().length === tests.length;
  if (!isWhole || testsIn(structured) > MAX_TESTS) {
    return null;
  }
  const texts = ways.map((way) => way.map(positiveText).join(" && "));
  const either: RawCondition = {
    sourceText: [...new Set(texts)].map(inParens).join(" || "),
    polarity: "positive",
    source: "explicit",
    structured,
  };
  const [scope] = tests.flatMap((one) => written.get(one)?.scope ?? []);
  if (scope !== undefined) {
    const at = ways.map((way) => way.map((one) => keyOf(one)));
    written.set(either, { scope, at: JSON.stringify(at) });
  }
  return either;
}

/** How many tests a reader finds in a predicate, counting the ones inside it. */
function testsIn(predicate: Predicate): number {
  if (predicate.type === "compound") {
    return predicate.operands.reduce((sum, one) => sum + testsIn(one), 0);
  }
  return predicate.type === "negation" ? testsIn(predicate.operand) : 1;
}

function inParens(text: string): string {
  return /&&|\|\|/.test(text) ? `(${text})` : text;
}

function positiveText({ polarity, sourceText }: RawCondition): string {
  return polarity === "positive" ? inParens(sourceText) : `!(${sourceText})`;
}

/** The condition's predicate the way round it is met, or an empty list for a condition that suss wrote itself. */
function positivePredicate(condition: RawCondition): Predicate[] {
  const { polarity, structured } = condition;
  if (structured === null) {
    return [];
  }
  return polarity === "positive"
    ? [structured]
    : [{ type: "negation", operand: structured }];
}

function compound(op: "and" | "or", operands: Predicate[]): Predicate {
  const [only, ...more] = operands;
  return only !== undefined && more.length === 0
    ? only
    : { type: "compound", op, operands };
}

/** Whether no condition of one path is the opposite of one in the other. */
function canMeet(
  one: readonly RawCondition[],
  other: readonly RawCondition[],
): boolean {
  const keys = new Set(one.map((condition) => keyOf(condition)));
  return !other.some((condition) =>
    keys.has(keyOf(condition, OPPOSITE[condition.polarity])),
  );
}

const OPPOSITE: Record<RawCondition["polarity"], RawCondition["polarity"]> = {
  positive: "negative",
  negative: "positive",
};

/** One of a function's paths, for putting the ones that come out the same together. */
export interface Outcome<One> {
  readonly path: One;
  readonly conditions: readonly RawCondition[];
  /** What the path comes out as. Two paths with the same text become one. */
  readonly text: string;
}

/** Each outcome once, with the conditions its paths share. `others` are the function's paths that aren't among them. */
export function onePerOutcome<One>(
  outcomes: readonly Outcome<One>[],
  others: readonly (readonly RawCondition[])[],
): [One, RawCondition[]][] {
  const byText = new Map<string, Outcome<One>[]>();
  for (const outcome of outcomes) {
    const { text } = outcome;
    byText.set(text, [...(byText.get(text) ?? []), outcome]);
  }
  return [...byText].flatMap(([text, same]): [One, RawCondition[]][] => {
    const [first] = same;
    const rest = outcomes.filter((one) => one.text !== text);
    const conditions = conditionsForOne(
      same.map((one) => one.conditions),
      [...rest.map((one) => one.conditions), ...others],
    );
    return first === undefined ? [] : [[first.path, conditions]];
  });
}

/** Each branch once, since two paths can come out the same once their calls are filled in. */
export function withoutCopies(branches: readonly RawBranch[]): RawBranch[] {
  const seen = new Set<string>();
  return branches.filter((branch) => {
    const key = JSON.stringify(branch);
    const first = !seen.has(key);
    seen.add(key);
    return first;
  });
}
