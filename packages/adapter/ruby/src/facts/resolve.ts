/**
 * Runs the shared rules from `@suss/resolution` over this project's facts,
 * with the few steps Ruby writes differently. The other two adapters run
 * the same shared rules.
 */

import { isTestFileIn } from "@suss/behavioral-ir/files";
import { constant, lit, rule, variable as v } from "@suss/datalog";
import {
  allocationSitesOf,
  alsoSteps,
  answersFromTestsLeftOut,
  askResolution,
  askResolutionUnder,
  askSources,
  type CallerQuestions,
  callerQuestions,
  type EnvironmentKey,
  earlierBuildsOf,
  environmentKeys,
  evaluatedValueOf,
  fallbackAroundOne,
  fallbackAroundOneUnder,
  INSTANCE_STEP,
  isTakenFromCaller,
  readUses,
  resolutionProgram,
  SELF_AS_CLASS,
  SELF_AS_INSTANCE,
  settlingFacts,
  writtenValueOf as sharedWrittenValueOf,
  writtenValuesOf as sharedWrittenValuesOf,
  writtenValueUnder as sharedWrittenValueUnder,
  USES_QUESTION,
  type ValueUses,
} from "@suss/resolution";

import { CLASS_OF_INSTANCE, CONSTRUCTOR } from "./languageWords.js";

import type { Database } from "@suss/datalog";
import type { SourceLeaf, SourceQuestion } from "@suss/resolution";

export { resolvedFunctions, settledFunction } from "@suss/resolution";

/** The steps Ruby needs beyond the shared rules. */
export const RUBY_RULES = alsoSteps([
  // The shared rules treat a call of a class as making an instance of it.
  // Ruby writes that call as `new` read off the constant, so this step
  // takes the class as the callee.
  rule(
    "hop",
    [v("x"), v("cls"), INSTANCE_STEP],
    [
      lit("readsProperty", v("x"), v("o"), constant(CONSTRUCTOR)),
      lit("comesTo", v("o"), v("cls")),
      lit("objectValue", v("cls")),
    ],
  ),

  // The same `Klass.new` spelling, for a caller asking where a class is
  // constructed. `callsNamed` only matches a callee written as the class
  // name itself.
  rule(
    "constructsNamed",
    [v("r"), v("cls")],
    [
      lit("binds", v("o"), v("cls")),
      lit("readsProperty", v("c"), v("o"), constant(CONSTRUCTOR)),
      lit("call", v("r"), v("c")),
    ],
  ),

  // `new` in a class method makes one of the class the method runs on,
  // and `self.class` in an instance method is that class.
  rule(
    "selfBehind",
    [v("r"), v("s"), SELF_AS_INSTANCE],
    [
      lit("call", v("r"), v("c")),
      lit("readsProperty", v("c"), v("o"), constant(CONSTRUCTOR)),
      lit("selfBehind", v("o"), v("s"), SELF_AS_CLASS),
    ],
  ),
  rule(
    "selfBehind",
    [v("r"), v("s"), SELF_AS_CLASS],
    [
      lit("call", v("r"), v("c")),
      lit("readsProperty", v("c"), v("o"), constant(CLASS_OF_INSTANCE)),
      lit("selfBehind", v("o"), v("s"), SELF_AS_INSTANCE),
    ],
  ),
]);

/**
 * The shared rules, Ruby's own steps and the questions, built as one
 * program. Every question the adapter asks runs over it, so the whole
 * run shares one evaluation state.
 */
export const RUBY_PROGRAM = resolutionProgram(RUBY_RULES);

/** The facts one of which a value needs before `RUBY_PROGRAM` can settle it. */
export const RUBY_SETTLING_FACTS = settlingFacts(RUBY_RULES);

/** Asks what these values come down to, and adds the answers to `db`. */
export function resolveValues(db: Database, keys: readonly string[]): void {
  askResolution(db, keys, "wanted", RUBY_PROGRAM);
}

/** Asks where these values came from, for a reader that will look up the answers later. */
export function askSourceQuestions(
  db: Database,
  keys: readonly string[],
  question: SourceQuestion,
): void {
  if (keys.length > 0) {
    askResolution(db, keys, question, RUBY_PROGRAM);
  }
}

/** Where each of these values came from, asked as one question. `endsAt` ends a walk at a member the caller knows. */
export function sourcesOf(
  db: Database,
  keys: readonly string[],
  question: SourceQuestion = "wantedSource",
  endsAt?: (member: string) => boolean,
): Map<string, SourceLeaf[]> {
  return askSources(db, keys, RUBY_PROGRAM, question, endsAt);
}

/** Each read of the environment whose key the program works out, with the key. */
export function keysOffEnvironment(db: Database): EnvironmentKey[] {
  return environmentKeys(db, RUBY_PROGRAM);
}

/** What a walk asks to go out through the calls that run a method. */
export function callersIn(db: Database): CallerQuestions {
  return callerQuestions(db, RUBY_PROGRAM);
}

/**
 * Asks which values each output stream passed on reaches, from every
 * spot that passes one, so a write through a parameter looks its
 * receiver up in `wantedStreamValue`.
 */
export function resolveStreamObjects(
  db: Database,
  objects: readonly string[],
): void {
  askResolution(db, objects, "wantedStreamObject", RUBY_PROGRAM);
}

/**
 * The single expression a value was written as. When the value is a call
 * to a project function, the answer is what that function returns.
 */
export function writtenValueOf(db: Database, key: string): string | null {
  resolveValues(db, [key]);
  return sharedWrittenValueOf(
    db,
    key,
    (keys) => resolveValues(db, keys),
    undefined,
    productionAnswers(db, key),
  );
}

function productionAnswers(
  db: Database,
  key: string,
): (answer: string) => boolean {
  return answersFromTestsLeftOut(key, (file) => isTestFileIn(db, file));
}

/**
 * The expression a reader of syntax takes for `key`: the one
 * `writtenValueOf` gives, or the fallback that expression is a branch
 * of when the other branch came to nothing the rules could find.
 */
export function writtenOrFallbackOf(db: Database, key: string): string | null {
  const written = writtenValueOf(db, key);
  if (written === null) {
    return null;
  }
  return (
    fallbackAroundOne(db, key, (keys) => resolveValues(db, keys)) ?? written
  );
}

/**
 * The expression the evaluator reads for `key`. A call stays the call,
 * so it runs with the arguments it was given. For a fallback with a
 * branch that came to nothing, the evaluator's own `||` takes the
 * default and marks it as taken over a value that did not read.
 */
export function evaluatedAsOf(db: Database, key: string): string | null {
  resolveValues(db, [key]);
  return evaluatedValueOf(
    db,
    key,
    (keys) => resolveValues(db, keys),
    productionAnswers(db, key),
  );
}

/** Whether `evaluatedAsOf` gives what some call passes to a parameter. */
export function evaluatedFromCaller(db: Database, key: string): boolean {
  resolveValues(db, [key]);
  return isTakenFromCaller(db, key);
}

/** `evaluatedAsOf`, when the value's receiver is the instance one construction site made. */
export function evaluatedAsUnder(
  db: Database,
  key: string,
  site: string,
): string | null {
  const written = writtenValueUnder(db, key, site);
  if (written === null) {
    return null;
  }
  return (
    fallbackAroundOneUnder(db, key, site, (pairs) => {
      askResolutionUnder(db, pairs, RUBY_PROGRAM);
    }) ?? written
  );
}

/** Every call the anchor rules reach behind a value. The resolution DESIGN.md says why the caller picks among them. */
export function anchorCallsOf(db: Database, key: string): string[] {
  askResolution(db, [key], "wantedAnchor", RUBY_PROGRAM);
  return db.lookup("wantedAnchorCall", 0, key).map((row) => String(row[1]));
}

/** Every expression a value was written as, such as both arms of a ternary, with a call to a project function followed to what it returns. */
export function writtenValuesOf(db: Database, key: string): string[] {
  resolveValues(db, [key]);
  return sharedWrittenValuesOf(db, key, (keys) => resolveValues(db, keys));
}

/** The expressions `writtenValueOf` leaves out because a later write of the name builds the same thing. */
export function builtEarlier(db: Database, key: string): string[] {
  resolveValues(db, [key]);
  return earlierBuildsOf(db, key);
}

/**
 * The single expression a value was written as, when its receiver is the
 * instance one construction site made. An instance variable that two
 * constructions set differently settles here, though it settles on
 * nothing without the site.
 *
 * A question stopped by its budget returns null. The pair stays marked as
 * asked, so a second caller also gets null without paying for it again.
 */
export function writtenValueUnder(
  db: Database,
  key: string,
  site: string,
): string | null {
  if (askResolutionUnder(db, [[key, site]], RUBY_PROGRAM) === "abandoned") {
    return null;
  }
  return sharedWrittenValueUnder(db, key, site, (pairs) => {
    askResolutionUnder(db, pairs, RUBY_PROGRAM);
  });
}

/** Every construction of a class the run can see, as the keys to ask under. */
export function constructionSites(db: Database, classKey: string): string[] {
  askResolution(db, [classKey], "wantedSites", RUBY_PROGRAM);
  return allocationSitesOf(db, classKey);
}

/**
 * What the reads of the value at `key` do with it. A local's reads all
 * share the local's key, so one question covers them.
 */
export function usesOf(db: Database, key: string): ValueUses {
  askResolution(db, [key], USES_QUESTION, RUBY_PROGRAM);
  return readUses(db, key);
}
