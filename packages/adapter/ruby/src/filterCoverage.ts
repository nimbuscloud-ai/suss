/**
 * Which of a controller's actions a filter runs for, and what a skip
 * leaves of that.
 *
 * Rails turns a skip around: `only:` lists the actions the filter stops
 * running for, and `except:` the only ones it still runs for. A skip
 * with a condition of its own, `if:` or `unless:`, takes the filter off
 * for the requests that meet it, so the filter stays. Where the run
 * can't tell what a call covers, the actions it may change are in doubt,
 * and each of them records why.
 */

import { isNothing } from "./callArguments.js";
import { namesIn } from "./values/literals.js";

import type { PassedArguments } from "./callArguments.js";
import type { RbControllerFilter } from "./pack.js";

/** Some of a controller's actions: the ones in `only`, or all of them when it is null, less the ones in `except`. */
export interface Actions {
  readonly only: ReadonlySet<string> | null;
  readonly except: ReadonlySet<string>;
}

export interface Coverage extends Actions {
  /** The actions the filter may not run for, with the reason. */
  readonly doubts: readonly Doubt[];
}

export interface Doubt extends Actions {
  readonly reason: string;
}

export const EVERY_ACTION: Actions = { only: null, except: new Set() };

export function includesAction(actions: Actions, action: string): boolean {
  if (actions.except.has(action)) {
    return false;
  }
  return actions.only === null || actions.only.has(action);
}

/** Why a filter may not run for an action it covers, or undefined when it does run. */
export function doubtAbout(
  coverage: Coverage,
  action: string,
): string | undefined {
  return coverage.doubts.find((doubt) => includesAction(doubt, action))?.reason;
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

/** The keywords of a filter call that limit it to some actions, as read. */
export interface GivenActions {
  /** The actions listed under each keyword, or null for one the call leaves out. */
  readonly include: ReadonlySet<string> | null;
  readonly exclude: ReadonlySet<string> | null;
  /** Whether the call gives, or may give, a list that couldn't be read. */
  readonly unread: boolean;
}

export function actionsGiven(
  passed: PassedArguments,
  form: RbControllerFilter,
): GivenActions {
  const keywords = form.actionKeywords;
  if (keywords === undefined) {
    return { include: null, exclude: null, unread: false };
  }
  const include = actionsUnder(passed, keywords.include);
  const exclude = actionsUnder(passed, keywords.exclude);
  return {
    include: include.actions,
    exclude: exclude.actions,
    unread: include.unread || exclude.unread,
  };
}

/** The actions a keyword's value comes down to: one symbol, or a list of them. */
function actionsUnder(
  passed: PassedArguments,
  keyword: string,
): { actions: ReadonlySet<string> | null; unread: boolean } {
  const argument = passed.keyword[keyword];
  if (argument === undefined) {
    return { actions: null, unread: passed.unreadKeywords !== null };
  }
  const value = argument.value();
  if (isNothing(value)) {
    return { actions: null, unread: false };
  }
  const names = namesIn(value);
  return names === null
    ? { actions: null, unread: true }
    : { actions: new Set(names), unread: false };
}

/** What a filter covers when its declaration gives these actions. */
export function coverageOf(given: GivenActions): Coverage {
  const actions: Actions = {
    only: given.include,
    except: given.exclude ?? EVERY_ACTION.except,
  };
  return {
    ...actions,
    doubts: given.unread
      ? [{ ...actions, reason: "which actions this filter covers wasn't read" }]
      : [],
  };
}

/** A call that takes a filter off some or all of the actions. */
export interface Skip {
  readonly given: GivenActions;
  /** Whether it passes a condition to test on each request. */
  readonly conditional: boolean;
}

/** What a filter covers after a skip that runs, or null when the skip takes it off every action. */
export function afterSkip(coverage: Coverage, skip: Skip): Coverage | null {
  const { include, exclude } = skip.given;
  if (include === null && exclude === null) {
    return skip.conditional ? coverage : null;
  }
  return {
    ...coverage,
    only: exclude === null ? coverage.only : common(coverage.only, exclude),
    except: new Set([...coverage.except, ...(include ?? [])]),
  };
}

function common(
  one: ReadonlySet<string> | null,
  other: ReadonlySet<string>,
): ReadonlySet<string> {
  return one === null
    ? other
    : new Set([...one].filter((action) => other.has(action)));
}

/** The actions a skip may take a filter off, for one that may not run or whose lists couldn't be read. */
export function actionsSkipped(skip: Skip): readonly Actions[] {
  const { include, exclude, unread } = skip.given;
  if (unread) {
    return [EVERY_ACTION];
  }
  if (include === null && exclude === null) {
    return skip.conditional ? [] : [EVERY_ACTION];
  }
  return [
    ...(include === null ? [] : [{ only: include, except: new Set<string>() }]),
    ...(exclude === null ? [] : [{ only: null, except: exclude }]),
  ];
}
