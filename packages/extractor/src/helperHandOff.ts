/**
 * Splices a project helper's paths into the caller that handed it a
 * value, so a client caller that leaves its status test to a helper
 * still shows which statuses it handles.
 *
 *   resp = requests.get(url)
 *   return check_response(resp)
 *
 * Each adapter finds the call, reads the helper's paths with the
 * caller's terminals, and says which parameter got which value. It also
 * adds a terminal at the call, so the path engine returns the paths that
 * reach it. Splitting the caller's branches along the helper's paths is
 * the same in every language, so it lives here.
 */

import {
  isOptionalShape,
  optionalShape,
  predicateRefs,
  replacePredicateRefs,
  shapeWhereSent,
} from "@suss/behavioral-ir";
import { ownValue, setOwnValue } from "@suss/ir-core";

import {
  conditionKey,
  type EffectSite,
  firesOn,
  firesOnLastPass,
  guardsAsReached,
  inLoopAround,
  unstatedGuards,
} from "./effectGuards.js";
import { unmodeledFlowCondition } from "./paths/enumeratePaths.js";
import { mergedReadsWithDefault } from "./readsWithDefault.js";

import type { Predicate, TypeShape, ValueRef } from "@suss/behavioral-ir";
import type { RawBranch, RawCondition, RawTerminal } from "./index.js";

/**
 * Past this many paths a helper is doing more than reading a response,
 * and multiplying every caller path by it would bury the caller's own.
 */
export const MAX_HELPER_PATHS = 16;

/** Past this many ways through the calls to helpers that send, the copies the split makes are past what it can list. */
const MAX_WAYS = 16;
const TOO_MANY_WAYS = `more than ${MAX_WAYS} ways past the calls that hand off the response`;

/**
 * A throw or an exit in the helper ends the caller at the call, and so
 * does a response from a helper that writes the response itself.
 */
function endsCaller(site: HandOffSite, helper: RawBranch): boolean {
  const { kind } = helper.terminal;
  return (
    kind === "throw" ||
    kind === "exit" ||
    (site.writesResponse === true && kind === "response")
  );
}

function readsOfBoth(
  caller: RawBranch,
  helper: RawBranch,
): Pick<RawBranch, "expectedInput"> {
  const expectedInput = mergeReadShapes(
    caller.expectedInput ?? null,
    helper.expectedInput ?? null,
  );
  return expectedInput === null ? {} : { expectedInput };
}

/** The caller's branch going on past the call along a helper path that returned. */
function returnedThrough(caller: RawBranch, helper: RawBranch): RawBranch {
  return {
    ...caller,
    ...readsOfBoth(caller, helper),
    conditions: [...caller.conditions, ...helper.conditions],
    isDefault: caller.isDefault && helper.isDefault,
  };
}

/**
 * A path that reached the call, ended there by a helper path that ends
 * the caller. What the helper's ending says about the status and body
 * is what the caller's branch says.
 */
function endedThrough(
  reaching: RawBranch,
  helper: RawBranch,
  at: { start: number; end: number },
): RawBranch {
  const {
    statusCodeReading: _status,
    bodyShapeReading: _body,
    ...rest
  } = reaching;
  return {
    ...rest,
    ...readsOfBoth(reaching, helper),
    ...readingsOf(helper),
    conditions: [...reaching.conditions, ...helper.conditions],
    terminal: { ...helper.terminal, location: at },
    location: at,
    isDefault: false,
  };
}

function readingsOf(
  helper: RawBranch,
): Pick<RawBranch, "statusCodeReading" | "bodyShapeReading"> {
  return {
    ...(helper.statusCodeReading === undefined
      ? {}
      : { statusCodeReading: helper.statusCodeReading }),
    ...(helper.bodyShapeReading === undefined
      ? {}
      : { bodyShapeReading: helper.bodyShapeReading }),
  };
}

function negated(guard: RawCondition): RawCondition {
  const { neverHolds: _neverHolds, ...rest } = guard;
  return {
    ...rest,
    polarity: guard.polarity === "positive" ? "negative" : "positive",
  };
}

/**
 * The branch where the call did not run, one path per unstated guard:
 * the first guard was false, or it was true and the second was false,
 * and so on.
 */
function withoutTheCall(
  branch: RawBranch,
  unstated: readonly RawCondition[],
): RawBranch[] {
  return unstated.map((guard, index) => ({
    ...branch,
    conditions: [
      ...branch.conditions,
      ...unstated.slice(0, index),
      negated(guard),
    ],
  }));
}

/**
 * The fields two readers of one response read between them, as the
 * records of field names a branch's `expectedInput` lists. A record
 * stays null-safe only when both read it that way, since one plain read
 * throws on a null value, and a field stays optional only when both can
 * do without it.
 */
export function mergeReadShapes(
  a: TypeShape | null,
  b: TypeShape | null,
): TypeShape | null {
  return a === null || b === null ? (a ?? b) : mergedShape(a, b);
}

function mergedShape(a: TypeShape, b: TypeShape): TypeShape {
  const merged = mergedWhereSent(shapeWhereSent(a), shapeWhereSent(b));
  return isOptionalShape(a) && isOptionalShape(b)
    ? optionalShape(merged)
    : merged;
}

function mergedWhereSent(a: TypeShape, b: TypeShape): TypeShape {
  if (a.type !== "record" || b.type !== "record") {
    return a.type === "record" ? a : b;
  }
  const properties: Record<string, TypeShape> = { ...a.properties };
  for (const [name, shape] of Object.entries(b.properties)) {
    const known = ownValue(properties, name);
    setOwnValue(
      properties,
      name,
      known === undefined ? shape : mergedShape(known, shape),
    );
  }
  const requiredAnyOf = [a, b]
    .flatMap((shape) => shape.requiredAnyOf ?? [])
    .filter(({ keys }) =>
      keys.every((key) => isOptionalShape(properties[key])),
    );
  return {
    type: "record",
    properties,
    ...(requiredAnyOf.length > 0 ? { requiredAnyOf } : {}),
    ...mergedReadsWithDefault(a, b),
    ...(a.nullSafe === true && b.nullSafe === true ? { nullSafe: true } : {}),
  };
}

/**
 * One call in a caller's body that hands a helper the response, in
 * source order. A branch reaches it when an effect written there would
 * fire on the branch.
 */
export interface HandOffSite extends EffectSite {
  /** The helper's paths, in the caller's terms. */
  helper: readonly RawBranch[];
  /** The lines the call is written on. */
  at: { start: number; end: number };
  /**
   * A terminal the adapter adds at the call, from `handOffEnding`, and
   * enumerates with its own. The branches that end in this object are
   * the paths that reach the call, with what the caller did by then.
   */
  ending: RawTerminal;
  /** Set when the helper writes the response itself, as a Rails helper that renders does, so a path through it that responds ends the caller. */
  writesResponse?: true;
}

/** A call that hands a helper the response, and the site the split reads. */
export interface HandOffCall<N> {
  call: N;
  site: HandOffSite;
}

/** The hand-off at `call`, written on the lines `at`, to a helper with these paths. */
export function handOffAt<N>(
  call: N,
  written: EffectSite,
  helper: readonly RawBranch[],
  at: { start: number; end: number },
): HandOffCall<N> {
  return { call, site: { ...written, helper, at, ending: handOffEnding(at) } };
}

/** What a path that reaches the hand-off ends in, for the adapter to read those paths as branches. */
export function reachingEnd(
  site: HandOffSite,
): Pick<RawBranch, "terminal" | "location"> {
  return { terminal: site.ending, location: site.at };
}

/** The terminal that marks a hand-off call for the path engine, so the paths reaching the call come back as branches. */
export function handOffEnding(at: { start: number; end: number }): RawTerminal {
  return {
    kind: "void",
    statusCode: null,
    body: null,
    exceptionType: null,
    message: null,
    component: null,
    renderTree: null,
    delegateTarget: null,
    emitEvent: null,
    location: at,
  };
}

/** A branch past the hand-offs, and whether a guard it said nothing about was filled in on the way. */
interface PastHandOffs {
  branch: RawBranch;
  filledIn: boolean;
}

/**
 * The branch taken past each hand-off call on it, from `from` up to
 * `until`, along the helper paths that return. When the branch says
 * nothing about a guard on the call, the call runs only where the guard
 * is true, and the branch goes on unchanged where it is false. Each way
 * past a helper that reads a response is listed, one for each status it
 * handles. The ways past helpers that send are counted for each of those.
 */
function pastHandOffs(
  branch: RawBranch,
  sites: readonly HandOffSite[],
  from: number,
  until: number,
): PastHandOffs[] {
  let groups: PastHandOffs[][] = [[{ branch, filledIn: false }]];
  for (let index = from; index < until; index++) {
    groups = groupsPast(sites[index] as HandOffSite, groups);
  }
  return groups.flat();
}

function groupsPast(
  site: HandOffSite,
  groups: readonly PastHandOffs[][],
): PastHandOffs[][] {
  if (site.writesResponse !== true) {
    return groups.flatMap((ways) =>
      ways.flatMap((way) => pastSite(site, way)).map((way) => [way]),
    );
  }
  return groups.map((ways) =>
    atMostMaxWays(ways.flatMap((way) => pastSite(site, way))),
  );
}

function pastSite(site: HandOffSite, way: PastHandOffs): PastHandOffs[] {
  if (!firesOn(site, way.branch)) {
    return [way];
  }
  const past = pastOneHandOff(site, way.branch);
  const filledIn = way.filledIn || past.filledIn;
  return past.paths.map((branch) => ({ branch, filledIn }));
}

/** Past `MAX_WAYS`, the ways go on as one under the tests all of them take. */
function atMostMaxWays(ways: PastHandOffs[]): PastHandOffs[] {
  if (ways.length <= MAX_WAYS) {
    return ways;
  }
  const one = ways.map(({ branch }) => branch).reduce(together);
  return [{ branch: withTooManyWays(one), filledIn: false }];
}

function withTooManyWays(branch: RawBranch): RawBranch {
  const { sourceText, polarity, source } =
    unmodeledFlowCondition<never>(TOO_MANY_WAYS);
  const marker: RawCondition = {
    sourceText,
    polarity,
    source,
    structured: null,
  };
  const marked = branch.conditions.some(
    (condition) => conditionKey(condition) === conditionKey(marker),
  );
  return {
    ...branch,
    conditions: marked ? branch.conditions : [...branch.conditions, marker],
    isDefault: false,
  };
}

/**
 * The branch past one hand-off call: along each helper path that returns
 * where the call ran, and unchanged where it didn't. A call in the loop
 * around the branch's ending may have run on an earlier pass or not,
 * unless the branch states that it ran on the last one.
 */
function pastOneHandOff(
  site: HandOffSite,
  branch: RawBranch,
): { paths: RawBranch[]; filledIn: boolean } {
  const returned = site.helper.filter((helper) => !endsCaller(site, helper));
  const unstated = guardsInDoubt(site, branch);
  const ranOnLastPass = unstated.length === 0 && firesOnLastPass(site, branch);
  if (inLoopAround(site, branch) && !ranOnLastPass) {
    return {
      paths: [
        ...returned.map((helper) => returnedThrough(branch, helper)),
        branch,
      ],
      filledIn: false,
    };
  }
  const ran =
    unstated.length === 0
      ? branch
      : {
          ...branch,
          conditions: [...branch.conditions, ...unstated],
          isDefault: false,
        };
  return {
    paths: [
      ...returned.map((helper) => returnedThrough(ran, helper)),
      ...withoutTheCall(branch, unstated),
    ],
    filledIn: unstated.length > 0,
  };
}

/**
 * The guards on the call that the branch states neither way, and so may
 * not meet. A branch that ends in the call's `catch` went through it,
 * even one that a throw in the `try` sent there and that doesn't test
 * `catch`.
 */
function guardsInDoubt(site: HandOffSite, branch: RawBranch): RawCondition[] {
  const unstated = unstatedGuards(site.preconditions, branch.conditions);
  return endsInCatch(site, branch)
    ? unstated.filter(({ source }) => source !== "catchBlock")
    : unstated;
}

function endsInCatch(site: HandOffSite, branch: RawBranch): boolean {
  const { start, end } = branch.terminal.location;
  return (
    site.catchLines !== undefined &&
    start >= site.catchLines.start &&
    end <= site.catchLines.end
  );
}

/**
 * The path engine lists the path that rejoins after a test beside each
 * arm of the test. Filling in a guard the rejoined path says nothing
 * about gives back an arm already listed. That behaviour is kept once,
 * where it first came, as the arm's own copy, and on the default path
 * when any copy is.
 */
function withoutArmsListedTwice(paths: readonly PastHandOffs[]): RawBranch[] {
  if (!paths.some(({ filledIn }) => filledIn)) {
    return paths.map(({ branch }) => branch);
  }
  const keyed = paths.map((path) => ({
    ...path,
    key: behaviourKey(path.branch),
  }));
  const groups = new Map<string, PastHandOffs[]>();
  for (const { key, ...path } of keyed) {
    groups.set(key, [...(groups.get(key) ?? []), path]);
  }
  const placed = new Set<string>();
  return keyed.flatMap(({ key, branch }) => {
    const group = groups.get(key) ?? [];
    if (group.length < 2 || !group.some(({ filledIn }) => filledIn)) {
      return [branch];
    }
    if (placed.has(key)) {
      return [];
    }
    placed.add(key);
    const own = group.find(({ filledIn }) => !filledIn) ?? { branch };
    return [
      {
        ...own.branch,
        isDefault: group.some((copy) => copy.branch.isDefault),
      },
    ];
  });
}

/** What a branch does and when, with its tests in any order. */
function behaviourKey(branch: RawBranch): string {
  const tests = branch.conditions
    .map((condition) => `${condition.polarity}:${condition.sourceText}`)
    .sort();
  return JSON.stringify([branch.terminal, branch.location, tests]);
}

/**
 * The caller's branches split at each hand-off call. A helper path that
 * ends the caller ends it at the call. It is built from the
 * paths that reach the call, so it keeps the guards around the call and
 * none of the tests, calls or reads the caller makes after it. On a
 * helper path that returns, a branch goes on through the call to its own
 * ending.
 */
export function splitAtHandOffs(
  branches: readonly RawBranch[],
  written: readonly HandOffSite[],
): RawBranch[] {
  if (written.length === 0) {
    return [...branches];
  }

  const sites = written.map((site) => ({
    ...site,
    helper: withReturnsTogether(site),
    preconditions: guardsAsReached(
      site.preconditions,
      branches.filter((branch) => branch.terminal === site.ending),
    ),
  }));
  const siteEndedBy = new Map(
    sites.map((site, index) => [site.ending, index] as const),
  );
  const continued = withoutArmsListedTwice(
    branches
      .filter((branch) => !siteEndedBy.has(branch.terminal))
      .flatMap((branch) => pastHandOffs(branch, sites, 0, sites.length)),
  );
  const ended = branches.flatMap((reaching) => {
    const index = siteEndedBy.get(reaching.terminal);
    const site = index === undefined ? undefined : sites[index];
    if (index === undefined || site === undefined) {
      return [];
    }
    return pastHandOffs(reaching, sites, 0, index).flatMap(({ branch }) =>
      site.helper
        .filter((helper) => endsCaller(site, helper))
        .map((helper) => endedThrough(branch, helper, site.at)),
    );
  });
  return withoutCopies([...ended, ...continued]);
}

/**
 * For a helper that writes the response itself, its paths that return
 * made into one. The caller goes on the same way past each, so it goes on
 * once, under the tests every one of them takes, and its own tests on
 * what came back split it from there. A helper that reads a response
 * keeps them apart, since a test on the response there is what the
 * caller handles.
 */
function withReturnsTogether(site: HandOffSite): readonly RawBranch[] {
  if (site.writesResponse !== true) {
    return site.helper;
  }
  const ends = site.helper.filter((helper) => endsCaller(site, helper));
  const [first, ...rest] = site.helper.filter(
    (helper) => !endsCaller(site, helper),
  );
  return first === undefined ? ends : [...ends, rest.reduce(together, first)];
}

/** One path that goes back to the caller for two, under the tests both take. */
function together(one: RawBranch, other: RawBranch): RawBranch {
  const { expectedInput: _own, ...rest } = one;
  const expectedInput = mergeReadShapes(
    one.expectedInput ?? null,
    other.expectedInput ?? null,
  );
  const otherKeys = new Set(other.conditions.map(conditionKey));
  return {
    ...rest,
    ...(expectedInput === null ? {} : { expectedInput }),
    conditions: one.conditions.filter((condition) =>
      otherKeys.has(conditionKey(condition)),
    ),
    isDefault: one.isDefault || other.isDefault,
  };
}

/**
 * Two helper paths can come out the same in the caller, which sees each
 * one at the call. The sends in two catches do, since every catch prints
 * as `catch`. Each such branch is kept once.
 */
function withoutCopies(branches: readonly RawBranch[]): RawBranch[] {
  const seen = new Set<string>();
  return branches.filter((branch) => {
    const key = JSON.stringify({
      ...branch,
      conditions: branch.conditions.map(
        ({ handlerOf: _handlerOf, from: _from, ...printed }) => printed,
      ),
    });
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/**
 * A helper's paths with each test on a parameter it was handed turned
 * into a test on the caller's variable, keyed parameter to variable.
 * Null when no path tests what it was handed, or when there are too many
 * paths to splice. This is for an adapter that writes a variable's value
 * as a dependency on the variable's name, the way the caller's own tests
 * on it are written.
 */
export function helperPathsOnVariables(
  helperBranches: readonly RawBranch[],
  passed: ReadonlyMap<string, string>,
  helper: NonNullable<RawCondition["from"]>,
): RawBranch[] | null {
  const renamed = helperBranches.map((branch) => ({
    ...branch,
    conditions: branch.conditions.map((condition) => ({
      ...condition,
      from: helper,
      structured:
        condition.structured === null
          ? null
          : onCallerVariables(condition.structured, passed),
    })),
  }));
  const variables = new Set(passed.values());
  const testsWhatItGot = renamed.some((branch) =>
    branch.conditions.some(
      (condition) =>
        condition.structured !== null &&
        predicateRefs(condition.structured).some((ref) =>
          variables.has(rootName(ref) ?? ""),
        ),
    ),
  );
  return testsWhatItGot && renamed.length <= MAX_HELPER_PATHS ? renamed : null;
}

function onCallerVariables(
  predicate: Predicate,
  passed: ReadonlyMap<string, string>,
): Predicate {
  const rename = (ref: ValueRef): ValueRef => {
    if (ref.type === "derived") {
      return { ...ref, from: rename(ref.from) };
    }
    if (ref.type === "input") {
      const name = passed.get(ref.inputRef);
      return name === undefined
        ? ref
        : { type: "dependency", name, accessChain: ref.path };
    }
    if (ref.type === "dependency") {
      const name = passed.get(ref.name);
      return name === undefined ? ref : { ...ref, name };
    }
    return ref;
  };
  return replacePredicateRefs(predicate, rename);
}

function rootName(ref: ValueRef): string | null {
  if (ref.type === "derived") {
    return rootName(ref.from);
  }
  return ref.type === "dependency" ? ref.name : null;
}

/**
 * A helper's condition as the caller sees it. A test on one of the
 * helper's own parameters or locals refers to a name the caller does not
 * have, or has for something else, so only its text is kept.
 */
export function onHelperNamesAsText(
  condition: RawCondition,
  helperNames: ReadonlySet<string>,
): RawCondition {
  const ownName = (ref: ValueRef): boolean =>
    helperNames.has(
      (ref.type === "input" ? ref.inputRef : rootName(ref)) ?? "",
    );
  return condition.structured !== null &&
    predicateRefs(condition.structured).some(ownName)
    ? { ...condition, structured: null }
    : condition;
}
