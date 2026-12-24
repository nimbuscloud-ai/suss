/**
 * Runs the shared resolution rules over this project's facts. The rules in
 * `@suss/resolution` are the same ones the TypeScript adapter runs, so a
 * Python value is followed the same way a TypeScript one is.
 */

import { isTestFileIn } from "@suss/behavioral-ir/files";
import {
  allocationSitesOf,
  answersFromTestsLeftOut,
  askResolution,
  askResolutionUnder,
  askSources,
  callsRun,
  declaredTypesOf,
  environmentsReaching,
  evaluatedValueOf,
  fallbackAroundOne,
  fallbackAroundOneUnder,
  type HeldUses,
  handedNamesReaching,
  heldUsesOf,
  readUses,
  resolutionProgram,
  resolutionUnderProgram,
  writtenValueOf as sharedWrittenValueOf,
  writtenValuesOf as sharedWrittenValuesOf,
  writtenValueUnder as sharedWrittenValueUnder,
  USES_QUESTION,
  type ValueUses,
  writtenValuesByKey,
} from "@suss/resolution";

import type { Database, OnDemandRules } from "@suss/datalog";
import type { SourceLeaf, SourceQuestion } from "@suss/resolution";

export { resolvedFunctions, settledFunction } from "@suss/resolution";

/** How many evaluations under an allocation site are running over each database. */
const evaluationsUnderSite = new WeakMap<Database, number>();

/**
 * Runs `read`, an evaluation under an allocation site. Settling a callee
 * on the way asks context-free questions, and asking them through the
 * context-free program would reset the site program between one site
 * question and the next, so each would start from nothing. The site
 * program is the same rules plus the site questions, so it gives the
 * same answers to a context-free question.
 */
export function evaluatingUnderSite<T>(db: Database, read: () => T): T {
  evaluationsUnderSite.set(db, (evaluationsUnderSite.get(db) ?? 0) + 1);
  try {
    return read();
  } finally {
    evaluationsUnderSite.set(db, (evaluationsUnderSite.get(db) ?? 1) - 1);
  }
}

/** The program a context-free question goes through right now. */
function programFor(db: Database): OnDemandRules {
  return (evaluationsUnderSite.get(db) ?? 0) > 0
    ? resolutionUnderProgram()
    : resolutionProgram();
}

/** Asks the rules to resolve these keys, and derives what follows. */
export function resolveCalls(db: Database, callKeys: readonly string[]): void {
  askResolution(db, callKeys, "wanted", programFor(db));
}

/** The keys among these whose value passes one of a function's parameters on the way to what it is written as. */
export function passingParameters(
  db: Database,
  keys: readonly string[],
): Set<string> {
  askResolution(db, keys, "wantedParameters", programFor(db));
  return new Set(
    keys.filter((key) => db.lookup("wantedParameterBehind", 0, key).length > 0),
  );
}

/** Asks where these values came from, for a reader that will look up the answers later. */
export function askSourceQuestions(
  db: Database,
  keys: readonly string[],
  question: SourceQuestion,
): void {
  if (keys.length > 0) {
    askResolution(db, keys, question, programFor(db));
  }
}

/** Where each of these values came from, asked as one question. `endsAt` ends a walk at a member the caller knows. */
export function sourcesOf(
  db: Database,
  keys: readonly string[],
  question: SourceQuestion = "wantedSource",
  endsAt?: (member: string) => boolean,
): Map<string, SourceLeaf[]> {
  return askSources(db, keys, programFor(db), question, endsAt);
}

/**
 * Asks the rules only what these keys are written as, which leaves out
 * the walks behind every other answer `resolveCalls` would derive.
 */
function resolveWritten(db: Database, keys: readonly string[]): void {
  askResolution(db, keys, "wantedWritten", programFor(db));
}

/**
 * Asks which parameters end up as the variable name read off each of these
 * environment objects. A project has a handful of environment objects and
 * thousands of parameters, so the question is keyed on the objects, and
 * one answer covers every caller.
 */
export function resolveEnvObjects(
  db: Database,
  objectKeys: readonly string[],
): void {
  askResolution(db, objectKeys, "wantedEnvObject", programFor(db));
}

/**
 * Asks which values each output stream passed on reaches, from every
 * spot that passes one, so a write through a parameter looks its
 * receiver up in `wantedStreamValue`.
 */
export function resolveStreamObjects(
  db: Database,
  objectKeys: readonly string[],
): void {
  askResolution(db, objectKeys, "wantedStreamObject", programFor(db));
}

/** The names of the handed-in parameters the rules followed into the value at `key`. */
export function handedNamesAt(db: Database, key: string): string[] {
  return handedNamesReaching(db, key, programFor(db));
}

/** The environment objects the rules followed into the value at `key`. */
export function environmentsAt(db: Database, key: string): string[] {
  return environmentsReaching(db, key, programFor(db));
}

/**
 * The single expression a value was written as, when its receiver is the
 * instance built at `site`. A field that two constructions fill differently
 * has one value under each site and none without one.
 *
 * A question abandoned on its budget returns null. The pair stays marked
 * as asked, so a second caller gets null too without paying for it again.
 */
export function writtenValueUnder(
  db: Database,
  key: string,
  site: string,
): string | null {
  if (askResolutionUnder(db, [[key, site]]) === "abandoned") {
    return null;
  }
  return sharedWrittenValueUnder(db, key, site, (pairs) => {
    askResolutionUnder(db, pairs);
  });
}

/** Every construction of a class the run can see, as the keys to ask under. */
export function constructionSites(db: Database, classKey: string): string[] {
  askResolution(db, [classKey], "wantedSites", programFor(db));
  return allocationSitesOf(db, classKey);
}

/** The single expression a value was written as, asking the rules about `key` first. */
export function writtenValueOf(db: Database, key: string): string | null {
  resolveWritten(db, [key]);
  return sharedWrittenValueOf(
    db,
    key,
    (keys) => resolveWritten(db, keys),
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
    fallbackAroundOne(db, key, (keys) => resolveWritten(db, keys)) ?? written
  );
}

/**
 * The expression the evaluator reads for `key`. A call stays the call,
 * so it runs with the arguments it was given. For a fallback with a
 * branch that came to nothing, the evaluator's own `or` takes the
 * default and marks it as taken over a value that did not read.
 */
export function evaluatedAsOf(db: Database, key: string): string | null {
  resolveWritten(db, [key]);
  return evaluatedValueOf(
    db,
    key,
    (keys) => resolveWritten(db, keys),
    productionAnswers(db, key),
  );
}

/** `evaluatedAsOf`, when the value's receiver is the instance built at `site`. */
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
      askResolutionUnder(db, pairs);
    }) ?? written
  );
}

/** Every expression a value was written as, for a caller that handles more than one. */
export function writtenValuesOf(db: Database, key: string): string[] {
  resolveWritten(db, [key]);
  return sharedWrittenValuesOf(db, key, (keys) => resolveWritten(db, keys));
}

/**
 * Asks about every one of these keys, and about the call each was written
 * as, so a later read of any of them is already settled. Each round of the
 * rules runs over the whole project's facts, so two rounds for the batch
 * replace two rounds per key.
 */
export function settleWrittenValues(
  db: Database,
  keys: readonly string[],
): void {
  if (keys.length === 0) {
    return;
  }
  resolveWritten(db, keys);
  writtenValuesByKey(db, keys, (behind) => resolveWritten(db, behind));
}

/** Where a name came from, for one construction: the module and the name that module exports it under. */
export interface SubjectOrigin {
  module: string;
  name: string;
}

/** The calls a function's body runs, a lambda's included, by call key in source order. */
export function callsRunBy(db: Database, functionKey: string): string[] {
  return callsRun(db, [functionKey], programFor(db)).get(functionKey) ?? [];
}

/** Every call the anchor rules reach behind a value. The resolution DESIGN.md says why the caller picks among them. */
export function anchorCallsOf(db: Database, key: string): string[] {
  askResolution(db, [key], "wantedAnchor", programFor(db));
  return db.lookup("wantedAnchorCall", 0, key).map((row) => String(row[1]));
}

/**
 * Where a name came from, through any aliases and re-exports the project
 * put between it and the import. Empty when nothing in the project
 * imports what the name refers to. The question leaves out the library
 * calls the name's function makes, which no Python reader asks about.
 */
export function originsOf(db: Database, nameKey: string): SubjectOrigin[] {
  askResolution(db, [nameKey], "wantedNameOrigin", programFor(db));
  return db
    .lookup("wantedComesFrom", 0, nameKey)
    .map((row) => ({ module: String(row[1]), name: String(row[2]) }));
}

/**
 * Where the class a value's declarations give it came from, as the
 * origins every one of them shares. An alias lists each import on the
 * way to the library, so `SessionDep` in one file and `Session` in
 * another agree on the library's `Session` and on nothing else.
 */
export function declaredTypeOrigins(
  db: Database,
  key: string,
): SubjectOrigin[] {
  let shared: SubjectOrigin[] | null = null;
  for (const typeKey of declaredTypesOf(db, key, programFor(db))) {
    const origins = originsOf(db, typeKey);
    shared =
      shared === null
        ? origins
        : shared.filter((one) =>
            origins.some((other) => sameOrigin(one, other)),
          );
    if (shared.length === 0) {
      return [];
    }
  }
  return shared ?? [];
}

function sameOrigin(one: SubjectOrigin, other: SubjectOrigin): boolean {
  return one.module === other.module && one.name === other.name;
}

/** The call a value was built by, and where that call's callee came from. */
export interface SubjectConstruction {
  /** The value key of the call. A router index keys its constructions the same way. */
  constructionKey: string;
  origins: SubjectOrigin[];
}

/**
 * What each of these values was built by. A value written as exactly one
 * expression, and that expression a call whose callee came out of some
 * module, is a construction; anything else is left out of the result.
 *
 * A value written two different ways is left out rather than settled on
 * one of them, because keying a route on the wrong app is worse than
 * keying it on none.
 */
export function subjectConstructions(
  db: Database,
  valueKeys: readonly string[],
): Map<string, SubjectConstruction> {
  const found = new Map<string, SubjectConstruction>();
  if (valueKeys.length === 0) {
    return found;
  }

  const askSubjects = (keys: readonly string[]): void => {
    askResolution(db, keys, "wantedSubject", programFor(db));
  };
  askSubjects(valueKeys);
  const written = writtenValuesByKey(
    db,
    valueKeys,
    askSubjects,
    "wantedSubjectWritten",
  );

  const origins = originsByConstruction(db);
  for (const [valueKey, constructionKey] of written) {
    const from = origins.get(constructionKey);
    if (from !== undefined) {
      found.set(valueKey, { constructionKey, origins: from });
    }
  }
  return found;
}

/**
 * Where the class a call makes came from, as the rules settle the call
 * itself: its callee's import, or what a pack says calling a library
 * call's result makes. `subjectConstructions` leaves a call out of its
 * own answers, so a caller holding the call asks here.
 */
export function callConstructionOrigins(
  db: Database,
  callKey: string,
): SubjectOrigin[] {
  askResolution(db, [callKey], "wantedSubject", programFor(db));
  const found: SubjectOrigin[] = [];
  for (const row of db.lookup("wantedSubjectConstruction", 0, callKey)) {
    const one = { module: String(row[2]), name: String(row[3]) };
    if (
      String(row[1]) === callKey &&
      !found.some((was) => sameOrigin(was, one))
    ) {
      found.push(one);
    }
  }
  return found;
}

/**
 * Where each construction's callee came from. The module and the name
 * follow from the call alone, so two subjects settling on the same
 * construction get the same pair and one entry covers both.
 */
function originsByConstruction(db: Database): Map<string, SubjectOrigin[]> {
  const origins = new Map<string, SubjectOrigin[]>();
  for (const row of db.facts("wantedSubjectConstruction")) {
    const construction = String(row[1]);
    const one = { module: String(row[2]), name: String(row[3]) };
    const listed = origins.get(construction) ?? [];
    if (
      !listed.some((was) => was.module === one.module && was.name === one.name)
    ) {
      listed.push(one);
    }
    origins.set(construction, listed);
  }
  return origins;
}

/**
 * The values an object contains under its own keys, in the order the source
 * writes them. Empty when nothing said what the object contains.
 */
export function containedValues(db: Database, objectKey: string): string[] {
  return db
    .lookup("holdsProperty", 0, objectKey)
    .map((row) => [String(row[1]), String(row[2])] as const)
    .sort(([left], [right]) => Number(left) - Number(right))
    .map(([, value]) => value);
}

/**
 * What the reads of the value at `key` do with it. Every read of a name
 * shares the name's key, so one question covers them all.
 */
export function usesOf(db: Database, key: string): ValueUses {
  askResolution(db, [key], USES_QUESTION, programFor(db));
  return readUses(db, key);
}

/** Where the value built at each key goes, through the project code it is passed to. */
export function heldUsesIn(
  db: Database,
  keys: readonly string[],
): Map<string, HeldUses> {
  return heldUsesOf(db, keys, programFor(db));
}

/** The object a call returns, when the rules settled it on one. */
export function objectReturnedBy(db: Database, callKey: string): string | null {
  const [row] = db.lookup("wantedObjectOf", 0, callKey);
  return row === undefined ? null : String(row[1]);
}
