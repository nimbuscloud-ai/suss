/**
 * Wrappers that their registration runs only for some requests, such as
 * a filter registered `if: :signed_in?`.
 *
 * What the registration tests is on the wrapper's reference, since one
 * wrapper can be registered under different tests for different units.
 * Its outcomes get those tests in front of their own, and an outcome
 * that needs the opposite of one of them can't happen.
 */

import { excludeEachOther, formatCondition } from "@suss/behavioral-ir";

import type {
  Effect,
  Predicate,
  Transition,
  WrapperReference,
} from "@suss/behavioral-ir";

/** Whether every request that gets as far as the wrapper runs it. */
export function runsForEveryRequest(reference: WrapperReference): boolean {
  return (
    reference.mayNotRun === undefined && reference.conditions === undefined
  );
}

/** Whether some request can pass everything the registration tests. */
export function canRun(reference: WrapperReference): boolean {
  return !excludeEachOther(reference.conditions ?? []);
}

/** The outcome as it happens under the registration: only when all it tests is true. */
export function underRegistration(
  transition: Transition,
  reference: WrapperReference,
): Transition {
  const { conditions } = reference;
  return conditions === undefined
    ? transition
    : {
        ...transition,
        conditions: [...conditions, ...transition.conditions],
        isDefault: false,
      };
}

/**
 * Whether a path of the wrapper needs the opposite of what its
 * registration tested. A path that calls something else before that test
 * is kept, because the call can change the answer: a filter registered
 * `unless: :signed_in?` can sign the caller in and then ask again.
 */
export function ruledOutByRegistration(
  path: Transition,
  { conditions }: WrapperReference,
): boolean {
  if (conditions === undefined) {
    return false;
  }
  const at = path.conditions.findIndex((condition) =>
    excludeEachOther([condition], conditions),
  );
  const opposite = path.conditions[at];
  if (opposite === undefined) {
    return false;
  }
  const tested = path.conditions.slice(0, at + 1).map(formatCondition);
  return path.effects.every(
    (effect) => isCalledBy(effect, tested) || runsAfter(effect, opposite),
  );
}

/** Whether the effect is a call that one of these tests makes. */
function isCalledBy(effect: Effect, tests: readonly string[]): boolean {
  return (
    effect.type === "invocation" &&
    tests.some((test) => mentions(test.replaceAll("()", ""), effect.callee))
  );
}

/** Whether a test's text has this call in it, and not one whose name only starts or ends the same. */
function mentions(test: string, callee: string): boolean {
  let at = test.indexOf(callee);
  while (at !== -1) {
    const before = test[at - 1] ?? " ";
    const after = test[at + callee.length] ?? " ";
    if (!/[\w$.@]/.test(before) && !/[\w$?!]/.test(after)) {
      return true;
    }
    at = test.indexOf(callee, at + 1);
  }
  return false;
}

/** Whether the effect only happens once the test had this result. */
function runsAfter(effect: Effect, test: Predicate): boolean {
  if (effect.type !== "invocation" && effect.type !== "interaction") {
    return false;
  }
  const passed = formatCondition(test);
  return (effect.preconditions ?? []).some(
    (one) => formatCondition(one) === passed,
  );
}
