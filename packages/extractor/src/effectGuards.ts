/**
 * Which branch an effect belongs to.
 *
 * An adapter finds the calls a body makes once, then has to say which
 * of the branches it also found each call runs on. `firesOn` settles it
 * from what is already extracted: the guards the call is written under,
 * the line it is written on, and where the branch's terminal is. Every
 * adapter attributes effects to branches through it, so they all decide
 * it the same way, for a plain call and for one a pack recognized.
 *
 * This package's DESIGN.md shows why each test is there, with the cases
 * where leaving one out puts an effect on the wrong branch.
 */

import {
  agree,
  areOtherArms,
  contradict,
  entersHandlerOf,
  states,
} from "./sameTest.js";

import type { RawBranch, RawCondition } from "./index.js";
import type { LineRange } from "./paths/structuredStatement.js";

/** Where the call or read behind an effect is written. */
export interface EffectSite {
  /** The line the statement the call is written in starts on. */
  line: number;
  /** The guards the call is written under, spelled the way a branch records its conditions. */
  preconditions?: readonly RawCondition[] | undefined;
  /**
   * For a call in a `finally` or `ensure` body, the first line of the
   * try it cleans up after. The call runs on every path that entered
   * that try, including one that returned or threw before reaching it.
   */
  cleansUpFrom?: number | undefined;
  /**
   * For a call in an `except` or `rescue` clause or in a try's `else`,
   * the lines of that try's other clauses. A path that ends in one of
   * those did not run the call. An adapter can add other lines that a
   * path reaches only when the call's clause didn't run.
   */
  otherClauses?: readonly LineRange[] | undefined;
  /**
   * For a call in a `catch`, that catch's lines. A path that ends there
   * went through the catch, though a path that a throw in the `try` sent
   * there doesn't test `catch`.
   */
  catchLines?: LineRange | undefined;
  /** For a call in the body of a try, the lines of each try it is in the body of. */
  triedIn?: readonly LineRange[] | undefined;
  /**
   * For a call the unit puts off until it leaves, as Go's `defer` does, its
   * place among the calls put off that way. The last one put off runs
   * first, and none runs on a path that ends the process.
   */
  deferredOrder?: number | undefined;
}

/** An effect, and where it was written. */
export interface PlacedEffect<E> {
  effect: E;
  site: EffectSite;
}

/** What the branch test reads off a branch. */
export type BranchEnding = Pick<
  RawBranch,
  "conditions" | "terminal" | "loopAround" | "skipped"
>;

/**
 * Whether the effect written at `site` can run before `branch` reaches its
 * terminal. A call in the loop around the terminal may have run on an
 * earlier pass, whatever its guards say about the last one, so it stays.
 * Anything else needs a branch that does not contradict its guards, and
 * has to be written no later than the terminal ends.
 */
export function firesOn(site: EffectSite, branch: BranchEnding): boolean {
  return inLoopAround(site, branch) || firesOnLastPass(site, branch);
}

/** Whether the effect written at `site` can run before `branch` reaches its terminal, leaving out an earlier pass of a loop around both. */
export function firesOnLastPass(
  site: EffectSite,
  branch: BranchEnding,
): boolean {
  if (
    !guardsHoldOn(site.preconditions, branch.conditions) ||
    entersAnotherArm(site, branch) ||
    endsInAnotherClause(site, branch) ||
    skippedOn(site, branch)
  ) {
    return false;
  }
  return runsBefore(
    site.cleansUpFrom ?? site.line,
    branch.terminal.location.end,
  );
}

/** Whether the call is in one arm of a `switch` and the branch went through another. */
function entersAnotherArm(
  { preconditions = [] }: EffectSite,
  { conditions, terminal }: BranchEnding,
): boolean {
  return preconditions.some((guard) =>
    conditions.some((one) => areOtherArms(one, guard, terminal.location)),
  );
}

/** Whether a throw on the branch jumped over the line the call is written on. */
function skippedOn(site: EffectSite, branch: BranchEnding): boolean {
  return (branch.skipped ?? []).some(
    (lines) => site.line >= lines.start && site.line <= lines.end,
  );
}

/**
 * Whether the read is in the body of a try, and an error from somewhere
 * unknown in that body took the branch to a handler. The error may have
 * come before the read, and the branch that finishes the body has it.
 */
function mayBeCutShort(site: EffectSite, branch: BranchEnding): boolean {
  return (site.triedIn ?? []).some((tried) =>
    branch.conditions.some((one) => entersHandlerOf(one, tried)),
  );
}

/**
 * Whether a field read written at `site` happens on `branch`. It is
 * `firesOn` without the loop rule, and stricter in two ways. A guard
 * `decidesResponse` picks, such as a status test, has to be one the
 * branch states, and a read in a try is left off a branch that an unknown
 * error took to a handler. Either branch may run on a response the read
 * never sees, and the read would be checked against that response's body.
 */
export function readsOn(
  site: EffectSite,
  branch: BranchEnding,
  decidesResponse: (guard: RawCondition) => boolean,
): boolean {
  const holds = (guard: RawCondition): boolean =>
    decidesResponse(guard)
      ? branch.conditions.some((one) => states(one, guard))
      : !branch.conditions.some((one) => contradict(one, guard));
  return (
    (site.preconditions ?? []).every(holds) &&
    !entersAnotherArm(site, branch) &&
    !endsInAnotherClause(site, branch) &&
    !skippedOn(site, branch) &&
    !mayBeCutShort(site, branch) &&
    runsBefore(site.cleansUpFrom ?? site.line, branch.terminal.location.end)
  );
}

/** The effects that can run before the branch reaches its terminal, in the order given, and then the ones put off until the unit leaves. */
export function effectsFiringOn<E>(
  placed: readonly PlacedEffect<E>[],
  branch: BranchEnding,
): E[] {
  const firing = placed.filter((one) => firesOn(one.site, branch));
  const onPath = firing.filter((one) => one.site.deferredOrder === undefined);
  const putOff =
    branch.terminal.kind === "exit"
      ? []
      : firing
          .filter((one) => one.site.deferredOrder !== undefined)
          .sort((a, b) => orderOf(b) - orderOf(a));
  return [...onPath, ...putOff].map((one) => one.effect);
}

function orderOf({ site }: PlacedEffect<unknown>): number {
  return site.deferredOrder ?? 0;
}

/**
 * Whether the branch leaves room for every guard on the effect. A guard
 * the branch wrote down the other way around rules the effect out. A
 * guard it says nothing about does not, because a branch out of a loop
 * or a catch says nothing about what happened inside.
 */
export function guardsHoldOn(
  preconditions: readonly RawCondition[] | undefined,
  conditions: readonly RawCondition[],
): boolean {
  return (preconditions ?? []).every(
    (guard) => !conditions.some((one) => contradict(one, guard)),
  );
}

/** Whether the call written at `site` is inside the loop around the branch's terminal, where it may have run on an earlier pass. */
export function inLoopAround(site: EffectSite, branch: BranchEnding): boolean {
  const loop = branch.loopAround;
  return loop !== undefined && site.line >= loop.start && site.line <= loop.end;
}

/**
 * The guards on a call that the branch states neither way. The path
 * engine merges the two arms of a test when no later ending depends on
 * which one ran, so a branch after the test says nothing about it.
 */
export function unstatedGuards(
  preconditions: readonly RawCondition[] | undefined,
  conditions: readonly RawCondition[],
): RawCondition[] {
  return (preconditions ?? []).filter(
    (guard) =>
      !conditions.some((one) => agree(one, guard) || contradict(one, guard)),
  );
}

/**
 * Each guard on a call as a path that reaches the call states it. That
 * path was read by the caller's own reader, which can say what the
 * guard tests when the effect reader only has its text.
 */
export function guardsAsReached(
  preconditions: readonly RawCondition[] | undefined,
  reaching: readonly Pick<RawBranch, "conditions">[],
): RawCondition[] | undefined {
  const stated = reaching.flatMap((branch) => branch.conditions);
  return preconditions?.map(
    (guard) => stated.find((one) => agree(one, guard)) ?? guard,
  );
}

/** Whether the branch's terminal is in a clause that runs instead of the one the call is in. */
function endsInAnotherClause(site: EffectSite, branch: BranchEnding): boolean {
  const { start, end } = branch.terminal.location;
  return (site.otherClauses ?? []).some(
    (clause) => start >= clause.start && end <= clause.end,
  );
}

/**
 * Whether a call on `effectLine` was written by the time the terminal
 * ending on `terminalEndLine` is reached. The terminal's last line and
 * not its first, because a call written inside the terminal's own
 * expression, `return new Promise((resolve) => resolve(read()))`, runs
 * as part of producing it.
 */
export function runsBefore(
  effectLine: number,
  terminalEndLine: number,
): boolean {
  return effectLine <= terminalEndLine;
}
