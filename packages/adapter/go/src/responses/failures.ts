/**
 * Responses that fail before their status is sent, as `Encode` does on a
 * value it can't write. The call gives back an error, and the code that
 * tests it can still send another status.
 *
 * A function can also return the error, as `writeJSON` often does, and
 * then its caller is the one that tests it. An error that nobody tests is
 * taken as one that never comes, so `Encode(v)` as a statement of its own
 * is a response. So is one whose error is only logged.
 */

import { IdMap, IdSet } from "@suss/extractor";

import { enclosingFunction } from "../facts/names.js";
import {
  isErrorOf,
  needsCurrentFailure,
  needsCurrentSuccess,
  needsFailure,
} from "./fieldTests.js";
import { stateAfter } from "./landings.js";
import { lastReturned } from "./passedOn.js";
import { hasSent } from "./state.js";
import { writesToName } from "./writes.js";

import type { ConditionInfo } from "@suss/extractor";
import type { GoNode } from "../parser.js";
import type { GoResponseScope } from "../terminals.js";
import type { PathState, Step } from "./state.js";

const MAY_HAVE_SENT =
  "the response before it failed, and suss can't tell whether that was after its status was sent";

const MAY_HAVE_SENT_ON_ERROR =
  "the call sends a status when it returns an error, and this path doesn't check whether the error is nil";

/** A response that failed on a path, and the tests that are only met when it does. */
export interface Failure {
  readonly call: GoNode;
  readonly tests: readonly ConditionInfo<GoNode>[];
}

/** A path's steps, where each response that failed on it is one that may not have been sent. */
export interface FailedSteps {
  readonly steps: readonly Step[];
  readonly failures: readonly Failure[];
}

/**
 * Finds the responses that failed on a path. `returnedAt` is a return
 * statement whose error counts as a failure too, since the caller can
 * find out from it.
 */
export function withFailures(
  steps: readonly Step[],
  path: readonly ConditionInfo<GoNode>[],
  scope: GoResponseScope,
  returnedAt: GoNode | null = null,
): FailedSteps {
  const failures: Failure[] = [];
  const taken: Step[] = [];
  for (const step of steps) {
    if (step.kind === "status" && step.onError === true) {
      const failed =
        path.some((info) => needsCurrentFailure(step.at, info)) ||
        (returnedAt !== null && returnsErrorOf(returnedAt, step.at));
      if (failed) {
        const { onError: _onError, ...sent } = step;
        taken.push(sent);
        continue;
      }
      if (!path.some((info) => needsCurrentSuccess(step.at, info))) {
        taken.push({
          kind: "unread",
          call: step.at,
          why: MAY_HAVE_SENT_ON_ERROR,
        });
      }
      continue;
    }
    const call = failingCall(step);
    if (call === null) {
      taken.push(step);
      continue;
    }
    const tests = path.filter((info) => needsFailure(call, info, scope));
    const isReturned = returnedAt !== null && returnsErrorOf(returnedAt, call);
    if ((tests.length === 0 && !isReturned) || hasSentBy(taken, scope)) {
      taken.push(step);
      continue;
    }
    failures.push({ call, tests });
    taken.push(
      step.kind === "called"
        ? { ...step, hasFailed: true }
        : { kind: "unread", call, why: MAY_HAVE_SENT },
    );
  }
  return { steps: taken, failures };
}

/** The call a step makes that can give back the error of a response it didn't send, or null. An error the function made is the response itself. */
function failingCall(step: Step): GoNode | null {
  if (step.kind === "responded") {
    return step.isError ? null : step.call;
  }
  return step.kind === "called" && step.followed.read.failed.length > 0
    ? step.followed.call
    : null;
}

/** Whether a status was sent before, which the failure of a body after it can't change. */
function hasSentBy(steps: readonly Step[], scope: GoResponseScope): boolean {
  const state = stateAfter(steps, scope);
  return state === null || hasSent(state.marks);
}

/** The error a return gives back, or null when it gives none or `nil`. */
export function errorReturnedAt(statement: GoNode): GoNode | null {
  const error = errorIn(statement);
  return error?.type === "nil" ? null : error;
}

/** The last thing a return gives back, when the function's last result is an `error`. */
function errorIn(statement: GoNode): GoNode | null {
  const result =
    enclosingFunction(statement)?.childForFieldName("result") ?? null;
  const declared =
    result?.type === "parameter_list"
      ? result.namedChildren.at(-1)?.childForFieldName("type")
      : result;
  return declared?.text === "error" ? lastReturned(statement) : null;
}

/** Whether a return gives back the call's error, as it is or with something added to it. */
function returnsErrorOf(statement: GoNode, call: GoNode): boolean {
  const error = errorReturnedAt(statement);
  if (error === null) {
    return false;
  }
  return (
    writesToName(error).some(({ value }) => value?.id === call.id) ||
    [error, ...error.descendantsOfType(["identifier", "call_expression"])].some(
      (part) => isErrorOf(part, call),
    )
  );
}

/** What a function's paths show about the responses that can fail in it. */
export interface FailuresSeen {
  /** For each response that something else is sent after when it fails, the tests that say it did. */
  readonly sentAfter: IdMap<GoNode, ConditionInfo<GoNode>[]>;
  /** The responses whose error the function returns. */
  readonly returned: IdSet<GoNode>;
}

export function noFailuresSeen(): FailuresSeen {
  return { sentAfter: new IdMap(), returned: new IdSet() };
}

export function noteSentAfter(
  { sentAfter }: FailuresSeen,
  failures: readonly Failure[],
): void {
  for (const { call, tests } of failures) {
    const known = sentAfter.get(call) ?? [];
    const added = tests.filter((one) => !known.some((it) => isSame(it, one)));
    sentAfter.set(call, [...known, ...added]);
  }
}

function isSame(
  one: ConditionInfo<GoNode>,
  other: ConditionInfo<GoNode>,
): boolean {
  return (
    one.expression?.id === other.expression?.id &&
    one.polarity === other.polarity
  );
}

/** Whether all a path did is a response that failed. */
export function onlyFailed(
  { marks }: PathState,
  failures: readonly Failure[],
): boolean {
  return (
    failures.length > 0 &&
    marks.every(
      (mark) =>
        mark.kind === "unread" &&
        failures.some(({ call }) => call.id === mark.call.id),
    )
  );
}

/** The tests a path takes when a response didn't fail, for the ones that matter. */
export function whenSent(
  { sentAfter }: FailuresSeen,
  call: GoNode,
): ConditionInfo<GoNode>[] {
  return (sentAfter.get(call) ?? []).map((one) => ({
    ...one,
    polarity: one.polarity === "positive" ? "negative" : "positive",
  }));
}
