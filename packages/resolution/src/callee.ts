/**
 * What a call's callee is, and when the rules settle on nothing, why.
 *
 * `resolves` comes back with a function and stays quiet otherwise, and a
 * caller recording a gap needs the quiet cases told apart: a method on
 * what a caller passed in is a different stop from a method on a value
 * this run never read. So when the rules settle nothing, this walks down
 * the facts the value was built from, one construct at a time, until it
 * meets something that says where the value came from.
 *
 * Both halves are here because every language emits the same facts and
 * meets the same stops. The words for an outcome stay with a language.
 */

import { answeredInterfaceOutcomes } from "./interfaceImplementations.js";
import { askResolution, resolutionProgram } from "./program.js";
import { answersFor } from "./singleAnswer.js";

import type { Database, OnDemandRules } from "@suss/datalog";
import type { InterfaceCallOutcome } from "./interfaceImplementations.js";

/** What a value a call is made through turns out to be. */
export type CalleeOutcome =
  /** One function in this run. */
  | { readonly kind: "function"; readonly key: string }
  /** One object in this run, which is a class where a language writes classes as objects. */
  | { readonly kind: "object"; readonly key: string }
  /** More than one, so no single answer, and `sources` tells them apart. */
  | {
      readonly kind: "severalSources";
      readonly sources: readonly string[];
      /** Set when the value is what a call returns and each source is a function that call may run. */
      readonly callees?: readonly string[];
    }
  /** A call through an interface not followed into one implementation, and why for each interface it reads off. */
  | {
      readonly kind: "throughInterface";
      readonly outcomes: readonly InterfaceCallOutcome[];
    }
  /** A call through an interface whose one implementation gets the method from a library type it embeds. */
  | { readonly kind: "fromLibrary"; readonly implementation: string }
  /** A parameter, whose key is here so a caller can say whose parameter it is. */
  | { readonly kind: "callerSupplied"; readonly key: string }
  /** Something a dependency built, or a name from a module this run never read. */
  | { readonly kind: "outsideRun" }
  /** Built in this run by something the rules could not follow through. */
  | { readonly kind: "unsettled" }
  /** Nothing in this run says anything about it. */
  | { readonly kind: "undeclared" };

const UNDECLARED: CalleeOutcome = { kind: "undeclared" };
const UNSETTLED: CalleeOutcome = { kind: "unsettled" };
const OUTSIDE_RUN: CalleeOutcome = { kind: "outsideRun" };

/**
 * What each of these callees is. One batch, so evaluation runs per wave
 * rather than per callee. A language whose adapter states rules of its
 * own passes the program those rules were built into, so this runs over
 * the same evaluation state the rest of that run uses.
 */
export function calleeOutcomes(
  db: Database,
  keys: readonly string[],
  program: OnDemandRules = resolutionProgram(),
): Map<string, CalleeOutcome> {
  askAboutSources(db, keys, program);
  const reading = new Reading(db);
  const outcomes = new Map<string, CalleeOutcome>();
  for (const key of keys) {
    outcomes.set(key, reading.outcomeOf(key));
  }
  return outcomes;
}

/** What one callee is, for a caller with a single key in hand. */
export function calleeOutcomeOf(
  db: Database,
  key: string,
  program: OnDemandRules = resolutionProgram(),
): CalleeOutcome {
  return calleeOutcomes(db, [key], program).get(key) ?? UNDECLARED;
}

/**
 * Ask about the seeds, then about what the seeds nothing came back for
 * were built from, until nothing new turns up. One wave is one
 * evaluation, and the facts a wave reads are already there.
 */
function askAboutSources(
  db: Database,
  keys: readonly string[],
  program: OnDemandRules,
): void {
  let wave = [...new Set(keys)];
  const asked = new Set(wave);
  while (wave.length > 0) {
    askResolution(db, wave, "wanted", program);
    const next: string[] = [];
    for (const key of wave) {
      if (!decidedByCallers(db, key) && settledOutcomes(db, key).length > 0) {
        continue;
      }
      for (const source of sourcesOf(db, key)) {
        if (!asked.has(source)) {
          asked.add(source);
          next.push(source);
        }
      }
    }
    wave = next;
  }
}

/**
 * Whether this run says anything at all about the key: it is a value
 * itself, or something built it. A key that fails this settles on
 * nothing, and asking anyway adds a `wanted` fact that every later
 * question has to derive over, so a caller with a batch of keys and a
 * cheap question about each one puts this in front of the batch.
 */
export function couldBeSettled(db: Database, key: string): boolean {
  return (
    db.has("func", [key]) ||
    db.has("objectValue", [key]) ||
    sourcesOf(db, key).length > 0
  );
}

/** Every value a key could have been built from, whichever construct built it. */
function sourcesOf(db: Database, key: string): string[] {
  const base = db.lookup("readsProperty", 0, key)[0];
  if (base !== undefined) {
    return [String(base[1])];
  }
  const call = db.lookup("call", 0, key)[0];
  if (call !== undefined) {
    return [String(call[1])];
  }
  return writtenSourcesOf(db, key);
}

/**
 * The values written to a name. What a call put in a parameter is left
 * out on purpose: one caller's argument is not what every caller passes,
 * and a caller wanting them apart asks `passesArgument`.
 */
const WRITE_RELATIONS = ["binds", "endsHolding", "mayHold"];

export function writtenSourcesOf(db: Database, key: string): string[] {
  const found: string[] = [];
  for (const relation of WRITE_RELATIONS) {
    for (const row of db.lookup(relation, 0, key)) {
      found.push(String(row[1]));
    }
  }
  return found;
}

/** The functions and objects the rules settled a key on, without repeats. */
function settledOutcomes(db: Database, key: string): CalleeOutcome[] {
  const found = new Map<string, CalleeOutcome>();
  for (const answer of answersFor(db, "wantedComesTo", key)) {
    if (db.has("func", [answer])) {
      found.set(answer, { kind: "function", key: answer });
      continue;
    }
    if (db.has("objectValue", [answer])) {
      found.set(answer, { kind: "object", key: answer });
    }
  }
  return [...found.values()];
}

/**
 * Why a read off an interface was not followed into one implementation.
 * It comes before what the rules settled, since a Rust trait's own method
 * is a function the call may never run. Undefined when the read was
 * followed, or is not off an interface, and then the rules' answer is
 * the outcome.
 */
function unfollowedInterfaceCall(
  db: Database,
  key: string,
): CalleeOutcome | undefined {
  const outcomes = answeredInterfaceOutcomes(db, key);
  if (
    outcomes.length === 0 ||
    outcomes.some((one) => one.kind === "followed")
  ) {
    return undefined;
  }

  const [only, ...rest] = outcomes;
  if (only?.kind === "fromLibrary" && rest.length === 0) {
    return { kind: "fromLibrary", implementation: only.implementation };
  }
  return { kind: "throughInterface", outcomes };
}

/** How two outcomes are told apart when the sources of one value are compared. */
function outcomeKey(outcome: CalleeOutcome): string {
  if (outcome.kind === "function" || outcome.kind === "object") {
    return `${outcome.kind}:${outcome.key}`;
  }
  return outcome.kind;
}

const FUNCTION_SOURCE = "function:";

/** A base the rules did settle leaves the member undeclared; every other stop passes along. */
const THROUGH_BASE: Partial<Record<CalleeOutcome["kind"], CalleeOutcome>> = {
  function: UNDECLARED,
  object: UNDECLARED,
};

/** A call on a function this run read gives back a value the rules cannot see. */
const THROUGH_CALL: Partial<Record<CalleeOutcome["kind"], CalleeOutcome>> = {
  function: UNSETTLED,
  object: UNSETTLED,
};

/** An outcome, and whether the walk that reached it turned back on itself. */
interface Found {
  outcome: CalleeOutcome;
  looped: boolean;
}

/**
 * One pass over one database. An outcome worked out under a loop is left
 * out of the memo, since the loop rather than the facts cut it short.
 */
class Reading {
  private readonly memo = new Map<string, CalleeOutcome>();
  private readonly walking = new Set<string>();

  constructor(private readonly db: Database) {}

  outcomeOf(key: string): CalleeOutcome {
    return this.walk(key).outcome;
  }

  private walk(key: string): Found {
    const known = this.memo.get(key);
    if (known !== undefined) {
      return { outcome: known, looped: false };
    }
    if (this.walking.has(key)) {
      return { outcome: UNDECLARED, looped: true };
    }
    this.walking.add(key);
    const found = this.decide(key);
    this.walking.delete(key);
    if (!found.looped) {
      this.memo.set(key, found.outcome);
    }
    return found;
  }

  private decide(key: string): Found {
    if (decidedByCallers(this.db, key)) {
      return this.fromWrites(key);
    }
    const unfollowed = unfollowedInterfaceCall(this.db, key);
    if (unfollowed !== undefined) {
      return { outcome: unfollowed, looped: false };
    }
    const answers = settledOutcomes(this.db, key);
    if (answers.length > 1) {
      return {
        outcome: { kind: "severalSources", sources: answers.map(outcomeKey) },
        looped: false,
      };
    }
    const only = answers[0];
    if (only !== undefined) {
      return { outcome: only, looped: false };
    }
    return this.refusal(key);
  }

  private refusal(key: string): Found {
    const base = this.db.lookup("readsProperty", 0, key)[0];
    if (base !== undefined) {
      return this.through(THROUGH_BASE, String(base[1]));
    }
    const call = this.db.lookup("call", 0, key)[0];
    if (call !== undefined) {
      return this.throughCall(String(call[1]));
    }
    return this.fromWrites(key);
  }

  /** What a call gives back when the rules settled nothing, read from what it calls. */
  private throughCall(callee: string): Found {
    const found = this.through(THROUGH_CALL, callee);
    if (found.outcome.kind !== "severalSources") {
      return found;
    }
    const callees = found.outcome.sources.flatMap((source) =>
      source.startsWith(FUNCTION_SOURCE)
        ? [source.slice(FUNCTION_SOURCE.length)]
        : [],
    );
    return callees.length < found.outcome.sources.length
      ? found
      : { ...found, outcome: { ...found.outcome, callees } };
  }

  private through(
    table: Partial<Record<CalleeOutcome["kind"], CalleeOutcome>>,
    source: string,
  ): Found {
    const found = this.walk(source);
    return {
      outcome: table[found.outcome.kind] ?? found.outcome,
      looped: found.looped,
    };
  }

  /**
   * What the writes to a name, and the arguments a call put in a
   * parameter, agree the value is. A source that says nothing is left
   * out, so a name narrowed through a second name keeps the outcome it
   * started with rather than counting as a second source.
   */
  private fromWrites(key: string): Found {
    const outcomes: CalleeOutcome[] = [];
    let looped = false;
    for (const source of writtenSourcesOf(this.db, key)) {
      const from = this.walk(source);
      looped = looped || from.looped;
      outcomes.push(from.outcome);
    }
    if (isParameter(this.db, key)) {
      outcomes.push({ kind: "callerSupplied", key });
    }
    return {
      outcome: agreedOutcome(outcomes) ?? whereItCameFrom(this.db, key),
      looped,
    };
  }
}

/**
 * The one outcome several sources agree on, or `severalSources` when they
 * differ. Undefined when none of them says anything.
 */
function agreedOutcome(
  outcomes: readonly CalleeOutcome[],
): CalleeOutcome | undefined {
  const found = new Map<string, CalleeOutcome>();
  for (const outcome of outcomes) {
    if (outcome.kind !== "undeclared") {
      found.set(outcomeKey(outcome), outcome);
    }
  }
  if (found.size > 1) {
    return { kind: "severalSources", sources: [...found.keys()] };
  }
  return [...found.values()][0];
}

/**
 * What a call gives back when the walk knows the one function it runs.
 * The rules answer for every function the call may run, and on a
 * subclass fewer of them run.
 */
export function returnedOutcome(
  db: Database,
  functionKey: string,
  program: OnDemandRules = resolutionProgram(),
): CalleeOutcome {
  const outcomes = calleeOutcomes(db, returnedValues(db, functionKey), program);
  return agreedOutcome([...outcomes.values()]) ?? UNDECLARED;
}

/** The values a function returns, one for each place it returns from. */
export function returnedValues(db: Database, functionKey: string): string[] {
  return db.lookup("returnsValue", 0, functionKey).map((row) => String(row[1]));
}

/** A parameter, so whichever function runs this call decides what the value is. */
function isParameter(db: Database, key: string): boolean {
  return (
    db.lookup("paramNamed", 2, key).length > 0 ||
    db.lookup("paramOf", 2, key).length > 0
  );
}

/**
 * A parameter whose value every caller decides. Following the arguments
 * one caller wrote would answer for all of them, and `passesArgument`
 * keeps the callers apart. A parameter an adapter states a value for, a
 * method's receiver say, is not one of these.
 */
function decidedByCallers(db: Database, key: string): boolean {
  return isParameter(db, key) && db.lookup("binds", 0, key).length === 0;
}

/**
 * The last thing a value can say about itself once no source did: the
 * module it was imported from, when this run never read that module, or
 * that it is written out where it is used, which makes a method on it
 * the language's rather than this run's.
 */
function whereItCameFrom(db: Database, key: string): CalleeOutcome {
  for (const row of db.lookup("imports", 0, key)) {
    if (db.lookup("exportsAs", 0, String(row[1])).length === 0) {
      return OUTSIDE_RUN;
    }
  }
  if (db.has("writtenValue", [key])) {
    return OUTSIDE_RUN;
  }
  return db.has("writesUnstated", [key]) ? UNSETTLED : UNDECLARED;
}
