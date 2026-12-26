/**
 * What each call in a reached body runs: one function it surely runs,
 * several it may run, or none, with the reason suss stopped there.
 */

import { dispatchOutcomes, MOST_FOLLOWED } from "@suss/resolution";

import type { UnfollowedCall } from "@suss/behavioral-ir";
import type { Database, OnDemandRules } from "@suss/datalog";
import type { CallReach, DispatchOutcome, OneOfTypes } from "@suss/resolution";

/** Why a call wasn't followed all the way, without the call's own text. */
export type Stop = Pick<UnfollowedCall, "reason" | "candidates" | "limit">;

export interface SettledCall {
  readonly functions: readonly string[];
  /** Whether the call runs the one function listed, whatever happens at run time. */
  readonly certain: boolean;
  /** How many types a value may be, when that decides which function runs. */
  readonly types: number | null;
  /** May be set beside `functions`, for a call followed into only some of what it may run. */
  readonly stop: Stop | null;
}

/** What each of these calls runs. The ones that may take a function out of a table are asked about together. */
export function settledCalls(
  db: Database,
  calls: readonly CallReach[],
  program?: OnDemandRules,
): Map<string, SettledCall> {
  const tables = dispatchOutcomes(
    db,
    calls.filter(mayReadTable).map((one) => one.call),
    program,
  );
  return new Map(
    calls.map((one) => [one.call, settledCall(one, tables.get(one.call))]),
  );
}

/** A table can have an entry suss couldn't read, so even a call found to run one function is asked about. */
function mayReadTable({ runs, oneOf }: CallReach): boolean {
  return runs.length > 0 && oneOf === null;
}

function settledCall(
  call: CallReach,
  table: DispatchOutcome | undefined,
): SettledCall {
  const settled = settledFrom(call, table);
  return {
    ...settled,
    certain: settled.certain && !call.mayVary,
    stop: settled.stop ?? stopFor(call),
  };
}

function stopFor({ passedByCallers, callsKept }: CallReach): Stop | null {
  if (passedByCallers !== null) {
    return {
      reason: "tooManyPassed",
      candidates: passedByCallers,
      limit: MOST_FOLLOWED,
    };
  }
  return callsKept ? { reason: "unsettledValue" } : null;
}

function settledFrom(
  { runs, oneOf }: CallReach,
  table: DispatchOutcome | undefined,
): SettledCall {
  if (table !== undefined) {
    return fromTable(table);
  }
  if (oneOf !== null) {
    return amongTypes(runs, oneOf);
  }
  return {
    functions: runs,
    certain: runs.length === 1,
    types: null,
    stop: null,
  };
}

function fromTable(table: DispatchOutcome): SettledCall {
  return {
    functions: table.functions,
    certain: table.certain,
    types: null,
    stop:
      table.unresolved > 0 || table.functions.length === 0
        ? { reason: "unsettledValue" }
        : null,
  };
}

function amongTypes(
  runs: readonly string[],
  { types, followed }: OneOfTypes,
): SettledCall {
  const isAll = followed === "all";
  return {
    functions: runs,
    certain: isAll && runs.length === 1,
    types: types > 1 ? types : null,
    stop: isAll ? null : typesNotFollowed(types, followed),
  };
}

function typesNotFollowed(
  types: number,
  followed: OneOfTypes["followed"],
): Stop {
  return followed === "none" && types > MOST_FOLLOWED
    ? { reason: "tooManyTypes", candidates: types, limit: MOST_FOLLOWED }
    : { reason: "unreadType" };
}
