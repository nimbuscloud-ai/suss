/**
 * What a walk out through the callers of a function asks the rules, as
 * one thing that an adapter gives the walk.
 */

import { type Caller, callersOf } from "./arrives.js";
import {
  type CalleeCheck,
  calleeChecksAt,
  calleesPassedAt,
  type PassedCallee,
  type PassedQuestion,
} from "./calledParameter.js";
import { resolutionProgram } from "./program.js";
import { mayHaveUnreadCallers } from "./unreadCallers.js";

import type { Database, OnDemandRules } from "@suss/datalog";

export interface CallerQuestions {
  /** The calls outside test code that run each of these functions. */
  callersOf(
    functions: readonly string[],
  ): ReadonlyMap<string, readonly Caller[]>;
  /** Whether one of these functions may have callers beside the ones `callersOf` gave for it. */
  mayHaveUnreadCallers(fn: string): boolean;
  /** How sure it is what each of these calls runs. */
  calleeChecksAt(calls: readonly string[]): ReadonlyMap<string, CalleeCheck>;
  /** Which function each of these calls passes, in the order of the questions. */
  calleesPassedAt(
    questions: readonly PassedQuestion[],
  ): readonly PassedCallee[];
}

/** These questions for an adapter that has every fact in the database before it asks. */
export function callerQuestions(
  db: Database,
  program: OnDemandRules = resolutionProgram(),
): CallerQuestions {
  return {
    callersOf: (functions) => callersOf(db, functions, program),
    mayHaveUnreadCallers: (fn) => mayHaveUnreadCallers(db, fn),
    calleeChecksAt: (calls) => calleeChecksAt(db, calls, program),
    calleesPassedAt: (questions) => calleesPassedAt(db, questions, program),
  };
}
