/**
 * Whether a run can come out at the end of a list of steps. An adapter
 * asks before it adds the `return` that nobody wrote, so that a function
 * whose `if` and `else` both return doesn't seem to return nothing as well.
 *
 * Only the syntax counts here. A call that never comes back looks like any
 * other, since a pack says so and the body is made without one.
 */

import type { Arm, Block, Handler, Step, Steps } from "./body.js";

export function runsToTheEnd(steps: Steps): boolean {
  return goesOn(steps, new Set());
}

/** The blocks that a step a run can get to leaves. */
type Left = Set<Block>;

/** Steps after one that never goes on don't run, so a `break` there doesn't count. */
function goesOn(steps: Steps, left: Left): boolean {
  return steps.every((step) => {
    const ends = ENDINGS[step.kind] as (step: Step, left: Left) => boolean;
    return ends(step, left);
  });
}

/** Whether a run goes on after a step. Every part is looked at, since each one may leave a block. */
const ENDINGS: {
  readonly [Kind in Step["kind"]]: (
    step: Extract<Step, { readonly kind: Kind }>,
    left: Left,
  ) => boolean;
} = {
  declare: () => true,
  write: () => true,
  unset: () => true,
  run: () => true,
  giveOut: () => true,

  return: () => false,
  throw: () => false,
  leave: ({ block }, left) => {
    left.add(block);
    return false;
  },

  if: ({ steps, otherwise }, left) =>
    anyOf([steps, otherwise].map((arm) => goesOn(arm, left))),

  switch: ({ arms }, left) => switchGoesOn(arms, left),

  loop: ({ over, test, steps, next }, left) => {
    goesOn([...steps, ...next], left);
    return over !== null || test !== null;
  },

  block: (block, left) => {
    const isDone = goesOn(block.steps, left);
    return left.has(block) || isDone;
  },

  try: ({ steps, handlers, otherwise, cleanup }, left) => {
    const leftBefore: Left = new Set();
    const ends = [
      goesOn([...steps, ...otherwise], leftBefore),
      ...handlers.map((handler: Handler) => goesOn(handler.steps, leftBefore)),
    ];

    // A cleanup that returns takes the place of a `break` before it.
    if (!goesOn(cleanup, left)) {
      return false;
    }

    for (const block of leftBefore) {
      left.add(block);
    }
    return anyOf(ends);
  },

  unknown: ({ steps }, left) => {
    goesOn(steps, left);
    return true;
  },
};

/** Past the last arm, or past all of them when none has to fit. */
function switchGoesOn(arms: readonly Arm[], left: Left): boolean {
  const ends = arms.map(
    ({ steps, falls }, at) =>
      goesOn(steps, left) && (!falls || at === arms.length - 1),
  );
  return anyOf(ends) || arms.every(({ test }) => test !== null);
}

const anyOf = (ends: readonly boolean[]): boolean => ends.includes(true);
