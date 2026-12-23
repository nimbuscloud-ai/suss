/**
 * Which of a controller's actions a filter runs for, and what a skip
 * leaves of that.
 *
 * Rails turns a skip around: `only:` lists the actions the filter stops
 * running for, and `except:` the only ones it still runs for. An `if:` or
 * `unless:` on a skip leaves the filter in place, with the opposite of
 * that condition to meet. Where the run can't tell what a call covers,
 * the actions it may change are in doubt, and each of them records why.
 */

import { literalOf } from "@suss/values";

import { isNothing } from "./callArguments.js";
import { conditionsFor } from "./filterConditions.js";
import { listedNames, UNREAD_LIST } from "./values/literals.js";

import type { Predicate } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { PassedArguments } from "./callArguments.js";
import type { GivenConditions, RequestTest } from "./filterConditions.js";
import type { RbControllerFilter } from "./pack.js";
import type { ListedNames } from "./values/literals.js";

/** Some of a controller's actions: the ones in `only`, or all of them when it is null, less the ones in `except`. */
export interface Actions {
  readonly only: ReadonlySet<string> | null;
  readonly except: ReadonlySet<string>;
}

export interface Coverage extends Actions {
  /** What has to hold on a request to one of the actions for the filter to run. */
  readonly tests: readonly RequestTest[];
  /** The actions the filter may not run for, with the reason. */
  readonly doubts: readonly Doubt[];
}

export interface Doubt extends Actions {
  readonly reason: string;
}

const NONE: ReadonlySet<string> = new Set();

export const EVERY_ACTION: Actions = { only: null, except: NONE };

function includesAction(actions: Actions, action: string): boolean {
  if (actions.except.has(action)) {
    return false;
  }
  return actions.only === null || actions.only.has(action);
}

/** Whether the library runs this filter for some request to the action. */
export function filterCoversAction(filter: Coverage, action: string): boolean {
  return (
    includesAction(filter, action) &&
    conditionsFor(filter.tests, action) !== null
  );
}

/** How a filter runs for an action it covers. */
export interface Running {
  /** Why it may not run at all, or undefined when it does. */
  readonly mayNotRun?: string;
  /** What each request has to meet, or undefined for a filter that runs for every one. */
  readonly conditions?: Predicate[];
}

export function runningFor(coverage: Coverage, action: string): Running {
  const mayNotRun = coverage.doubts.find((doubt) =>
    includesAction(doubt, action),
  )?.reason;
  const conditions = conditionsFor(coverage.tests, action) ?? [];
  return {
    ...(mayNotRun === undefined ? {} : { mayNotRun }),
    ...(conditions.length === 0 ? {} : { conditions }),
  };
}

/** The same coverage, with some of the actions in doubt for a reason. */
export function inDoubt(
  coverage: Coverage,
  actions: readonly Actions[],
  reason: string,
): Coverage {
  const doubts = actions.map(({ only, except }) => ({ only, except, reason }));
  return { ...coverage, doubts: [...coverage.doubts, ...doubts] };
}

/** The keywords of a filter call that limit it to some actions, each null when the call leaves it out. */
export interface GivenActions {
  readonly include: ListedNames | null;
  readonly exclude: ListedNames | null;
}

export function actionsGiven(
  passed: PassedArguments,
  form: RbControllerFilter,
  facts: Database | undefined,
): GivenActions {
  const keywords = form.actionKeywords;
  return keywords === undefined
    ? { include: null, exclude: null }
    : {
        include: actionsUnder(passed, keywords.include, facts),
        exclude: actionsUnder(passed, keywords.exclude, facts),
      };
}

/** The actions a keyword's value comes down to: one symbol, or a list of them. Options that weren't read may give any. */
function actionsUnder(
  passed: PassedArguments,
  keyword: string,
  facts: Database | undefined,
): ListedNames | null {
  const argument = passed.keyword[keyword];
  if (argument === undefined) {
    return passed.unreadKeywords === null ? null : UNREAD_LIST;
  }
  const value = argument.value();
  if (isNothing(value)) {
    return null;
  }
  const single = literalOf(value);
  return single === null
    ? listedNames(argument.node, value, facts)
    : { names: new Set([single]), complete: true };
}

function isUnread(list: ListedNames | null): boolean {
  return list?.complete === false;
}

/**
 * What a filter covers when its declaration gives these actions and
 * conditions. A name that `only:` lists for certain is covered, whatever
 * else is in the list, and one that `except:` lists is not.
 */
export function coverageOf(
  { include, exclude }: GivenActions,
  tests: readonly RequestTest[],
): Coverage {
  const actions: Actions = {
    only: include === null || isUnread(include) ? null : include.names,
    except: exclude?.names ?? NONE,
  };
  const covered = isUnread(exclude) ? NONE : (include?.names ?? NONE);
  const coverage: Coverage = { ...actions, tests, doubts: [] };
  return isUnread(include) || isUnread(exclude)
    ? inDoubt(
        coverage,
        [{ ...actions, except: together(actions.except, covered) }],
        "which actions this filter covers wasn't read",
      )
    : coverage;
}

/** A call that takes a filter off some or all of the actions. */
export interface Skip {
  readonly given: GivenActions;
  readonly conditions: GivenConditions;
  /** Why the actions it may take the filter off are in doubt, when its lists couldn't all be read. */
  readonly unreadReason: string;
}

/** What a filter covers after a skip that runs, or null when the skip takes it off for every request. */
export function afterSkip(coverage: Coverage, skip: Skip): Coverage | null {
  const { given, conditions, unreadReason } = skip;
  const { include, exclude } = given;
  if (include === null && exclude === null && !conditions.given) {
    return null;
  }
  const left: Coverage = {
    ...coverage,
    only:
      exclude === null || isUnread(exclude)
        ? coverage.only
        : common(coverage.only, exclude.names),
    except: together(coverage.except, include?.names ?? NONE),
    tests: [...coverage.tests, ...conditions.tests],
  };
  const doubted: Actions[] = [
    ...(isUnread(include) ? [EVERY_ACTION] : []),
    ...(isUnread(exclude)
      ? [{ only: null, except: exclude?.names ?? NONE }]
      : []),
  ];
  return inDoubt(left, doubted, unreadReason);
}

function common(
  one: ReadonlySet<string> | null,
  other: ReadonlySet<string>,
): ReadonlySet<string> {
  return one === null
    ? other
    : new Set([...one].filter((action) => other.has(action)));
}

function together(
  one: ReadonlySet<string>,
  other: ReadonlySet<string>,
): ReadonlySet<string> {
  return new Set([...one, ...other]);
}

/** The actions a skip may change a filter for, when the skip itself may not run or may be for another filter. */
export function actionsSkipped({
  given: { include, exclude },
  conditions,
}: Skip): readonly Actions[] {
  if (conditions.given || (include === null && exclude === null)) {
    return [EVERY_ACTION];
  }
  return [
    ...(include === null
      ? []
      : [{ only: isUnread(include) ? null : include.names, except: NONE }]),
    ...(exclude === null ? [] : [{ only: null, except: exclude.names }]),
  ];
}
