/**
 * Everything a function's own body does with the response, as steps on
 * its paths. Each step says what the code there does, and `placedSteps`
 * decides whether a path that passes it ran it.
 */

import { IdSet } from "@suss/extractor";

import { callsRecover } from "../paths/deferred.js";
import {
  chainStopsIn,
  isQuiet,
  ownCalls,
  statusWritesIn,
  terminalCallsIn,
} from "../terminals.js";
import { builderStepsIn, handedOver, variableStepsIn } from "./builderSteps.js";
import { placedSteps, runsInPlace, runsWhen } from "./placing.js";
import { testsBefore } from "./shortCircuit.js";
import { changedBy, isRead } from "./state.js";

import type { GoNode } from "../parser.js";
import type { GoExit } from "../paths/exits.js";
import type { GoTerminalCall } from "../terminals.js";
import type { PlacedStep } from "./builderSteps.js";
import type {
  CalledStep,
  Followed,
  FollowedRead,
  FollowingScope,
  Step,
} from "./state.js";

export interface BodySteps {
  /** The calls that end a path with the response they send, one for each statement. */
  readonly sending: readonly GoTerminalCall[];
  /** The calls followed into a function whose paths split the caller's. */
  readonly calls: readonly CalledStep[];
  /** Every step as it is written, before it is known whether a path runs it. */
  readonly written: readonly PlacedStep<Step>[];
  /** The steps where they count on a path, in the order they run. */
  readonly placed: readonly PlacedStep<Step>[];
}

export function bodyStepsOf(
  scope: FollowingScope,
  exits: readonly GoExit[],
): BodySteps {
  const { fn } = scope;
  const terminals = terminalCallsIn(scope);
  const statuses = statusWritesIn(scope);
  const stops = chainStopsIn(scope);
  const reserved = new IdSet([
    ...[...terminals, ...statuses].map(({ call }) => call),
    ...stops,
  ]);
  const followed = ownCalls(fn)
    .filter((call) => !reserved.has(call))
    .flatMap((call) => scope.follow(call) ?? []);
  const isListed = (call: GoNode) => reserved.has(call) || isQuiet(call, scope);
  const written: PlacedStep<Step>[] = [
    ...statuses.map(
      ({ call: node, status, ...how }): PlacedStep<Step> => ({
        node,
        step: {
          kind: "status",
          first: status,
          last: status,
          ...how,
          at: node,
        },
      }),
    ),
    ...stops.map((node) => ({
      node,
      step: { kind: "stopped", isSure: true } as const,
    })),
    ...terminals.flatMap((one) =>
      stepsOfTerminal(one).map((step) => ({ node: one.call, step })),
    ),
    ...followed.flatMap((one) =>
      stepsOfCall(one).map((step) => ({ node: one.call, step })),
    ),
    ...variableStepsIn(scope),
    ...builderStepsIn(scope, isListed),
  ];
  // An error that is sure to get back to the framework is returned next, so nothing in the function runs again after it.
  const returnedNext = terminals.filter(
    ({ isError, unsure }) => isError === true && unsure === undefined,
  );
  const leaves = new IdSet(
    [...exits, ...returnedNext].map(({ statement }) => statement),
  );
  const placed = written
    .flatMap(({ node, step }) => {
      const isInPlace = step.kind === "called" && isRecovering(step.followed);
      const runs = isInPlace ? "always" : runsWhen(node);
      return placedSteps({ node, step }, fn, leaves, runs);
    })
    .sort((one, other) => evaluationOrder(one.node, other.node));
  return {
    sending: firstPerStatement(
      terminals.filter(({ call }) => runsWhen(call) === "always"),
    ),
    calls: followed
      .filter(isRead)
      .filter((one) => runsInPlace(one.call) || isRecovering(one))
      .map(calledStep),
    written,
    placed,
  };
}

/** What a path past a response has done. An error that may be dropped is sent after the function returns, if at all. */
function stepsOfTerminal(sends: GoTerminalCall): Step[] {
  const { call, isError = false, unsure } = sends;
  if (unsure === undefined) {
    return [{ kind: "responded", call, isError }];
  }
  return isError ? [] : [{ kind: "unread", call }];
}

function calledStep(followed: FollowedRead): CalledStep {
  return { kind: "called", followed, after: testsBefore(followed.call) };
}

/** A function the reader followed is one step, and a call it couldn't follow may do anything with what it was handed. */
function stepsOfCall(followed: Followed): Step[] {
  if (isRead(followed)) {
    return [calledStep(followed)];
  }
  const { call, handed } = followed;
  return handed.length === 0 ? [] : handedOver(call, handed);
}

/** Orders two nodes of one function by which runs first: the one written before, or the inner one of two that end together. */
export function evaluationOrder(one: GoNode, other: GoNode): number {
  return one.endIndex - other.endIndex || other.startIndex - one.startIndex;
}

/** The first terminal written in each statement, since a path ends at the first response it sends. */
function firstPerStatement(
  terminals: readonly GoTerminalCall[],
): GoTerminalCall[] {
  const seen = new IdSet<GoNode>();
  return terminals.filter((one) => {
    const first = !seen.has(one.statement);
    seen.add(one.statement);
    return first;
  });
}

/** A response written as a statement of its own ends the path there, and one written in a header or an assignment is remembered. */
export function endsItsPath({ statement, unsure }: GoTerminalCall): boolean {
  return statement.type === "expression_statement" && unsure === undefined;
}

/**
 * Whether a deferred call only does something after a panic, as a function
 * that calls `recover` and responds does. Its responses are listed where
 * the `defer` is, and its other paths change nothing.
 */
export function isRecovering(followed: FollowedRead): boolean {
  const { read, call } = followed;
  return (
    runsWhen(call) === "leaving" &&
    callsRecover(read.scope.fn, read.scope.names) &&
    read.returned.every(({ ending }) => ending.state.marks.length === 0) &&
    changedBy(calledStep(followed)).length === 0
  );
}
