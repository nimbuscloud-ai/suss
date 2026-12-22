/**
 * Everything a function's own body does with the response, as steps on
 * its paths. Each step says what the code there does, and `placedSteps`
 * decides whether a path that passes it ran it.
 */

import { IdSet } from "@suss/extractor";

import { callsRecover } from "../paths/deferred.js";
import {
  isQuiet,
  ownCalls,
  statusWritesIn,
  terminalCallsIn,
} from "../terminals.js";
import {
  builderStepsIn,
  handedOver,
  parameterStepsIn,
} from "./builderSteps.js";
import { placedSteps, runsWhen } from "./placing.js";
import { changedBy, isRead } from "./state.js";

import type { GoNode } from "../parser.js";
import type { GoExit } from "../paths/exits.js";
import type { GoTerminalCall } from "../terminals.js";
import type { PlacedStep } from "./builderSteps.js";
import type { Followed, FollowedRead, FollowingScope, Step } from "./state.js";

export interface BodySteps {
  /** The calls that end a path with the response they send, one for each statement. */
  readonly sending: readonly GoTerminalCall[];
  /** The calls followed into a function whose paths split the caller's. */
  readonly calls: readonly FollowedRead[];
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
  const reserved = new IdSet(
    [...terminals, ...statuses].map(({ call }) => call),
  );
  const followed = ownCalls(fn)
    .filter((call) => !reserved.has(call))
    .flatMap((call) => scope.follow(call) ?? []);
  const isListed = (call: GoNode) => reserved.has(call) || isQuiet(call, scope);
  const written: PlacedStep<Step>[] = [
    ...statuses.map(({ call: node, status, sends }) => ({
      node,
      step: {
        kind: "status",
        first: status,
        last: status,
        sends,
        at: node,
      } as const,
    })),
    ...terminals
      .filter(({ mayBeDropped }) => mayBeDropped !== true)
      .map(({ call: node }) => ({
        node,
        step: { kind: "responded", call: node } as const,
      })),
    ...followed.flatMap((one) =>
      stepsOfCall(one).map((step) => ({ node: one.call, step })),
    ),
    ...parameterStepsIn(scope),
    ...builderStepsIn(scope, isListed),
  ];
  const leaves = new IdSet(exits.map(({ statement }) => statement));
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
      .filter((one) => runsWhen(one.call) === "always" || isRecovering(one)),
    written,
    placed,
  };
}

/** A function the reader followed is one step, and a call it couldn't follow may do anything with what it was handed. */
function stepsOfCall(followed: Followed): Step[] {
  if (isRead(followed)) {
    return [{ kind: "called", followed }];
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
export function endsItsPath(terminal: GoTerminalCall): boolean {
  return terminal.statement.type === "expression_statement";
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
    changedBy({ kind: "called", followed }).length === 0
  );
}

/** Whether a path can send a status and go on, and so panic after it. */
export function canPanicAfterSending({ written, sending }: BodySteps): boolean {
  const ending = new IdSet(sending.filter(endsItsPath).map(({ call }) => call));
  return written.some(({ node, step }) => {
    if (step.kind === "called") {
      const { returned } = step.followed.read;
      return returned.some(({ ending: { state } }) => state.marks.length > 0);
    }

    if (step.kind === "responded") {
      return !ending.has(node);
    }
    return step.kind === "unread" || (step.kind === "status" && step.sends);
  });
}
