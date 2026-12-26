/**
 * What the rules found behind one call: the functions it may run and the
 * ones it passes on, without the methods another one overrides, and with
 * the parameter a caller fills when they come from one.
 */

import { writtenSourcesOf } from "./callee.js";
import { UNPLACED_STORE_NAME } from "./index.js";
import { oneOfTypes } from "./interfaceImplementations.js";
import { otherValueOf, readsField } from "./otherValues.js";
import { REACH_OVERRIDES } from "./reach.js";
import { inSourceOrder } from "./runsCall.js";
import { withoutOverridden } from "./singleAnswer.js";

import type { Database } from "@suss/datalog";
import type { HandedPosition } from "./inlineFunctions.js";
import type { OneOfTypes } from "./interfaceImplementations.js";

/** A parameter a call runs or passes on, and the functions some caller passes there. */
export interface FilledParameter {
  readonly key: string;
  readonly passed: ReadonlySet<string>;
}

/** Some functions behind a call, those its callers pass among them. */
export interface SettledFunctions {
  readonly functions: readonly string[];
  /** The ones that are only there for some callers, or until something else is written over them. */
  readonly sometimes: ReadonlySet<string>;
  /** The parameter they come from, when the call runs one or passes one on. */
  readonly parameter: FilledParameter | null;
}

export interface SettledHand extends SettledFunctions {
  readonly position: HandedPosition;
  /** Whether it passes on a parameter that the function gives a default of its own, which `functions` leaves out. */
  readonly hasDefault: boolean;
}

/** A call with every function behind it. */
export interface SettledCall {
  readonly call: string;
  readonly runs: SettledFunctions;
  readonly hands: readonly SettledHand[];
  readonly oneOf: OneOfTypes | null;
  readonly callsKept: boolean;
}

/** A function, with the expression it was read from. */
type FoundFunction = readonly [expression: string, fn: string];

/** Settles each call once, however many bodies include it. */
export function settledOnce(db: Database): (call: string) => SettledCall {
  const known = new Map<string, SettledCall>();
  return (call) => {
    const settled = known.get(call) ?? settledCall(db, call);
    known.set(call, settled);
    return settled;
  };
}

function settledCall(db: Database, call: string): SettledCall {
  const oneOf = oneOfTypes(
    db,
    db
      .lookup("wantedCallReadsOff", 0, call)
      .map((row) => [String(row[1]), String(row[2])]),
  );
  const found = db
    .lookup("wantedCallRuns", 0, call)
    .map((row): FoundFunction => [String(row[1]), String(row[2])]);
  const { functions, sometimes } = settledFunctions(
    db,
    found,
    // The types say what a call through an interface may run.
    (one) =>
      oneOf === null &&
      (db.has("wantedPicksFromCaller", [call]) ||
        db.has("wantedCallRunsWritten", [call, one[0]]) ||
        isFromCaller(db, one)),
  );
  const callsKept =
    callsKeptFunction(db, call, functions) ||
    (functions.length > 0 &&
      oneOf === null &&
      isAnyUnsettled(db, [
        ...found.map(([expression]) => expression),
        ...db
          .lookup("wantedCallPicksFrom", 0, call)
          .map((row) => String(row[1])),
      ]));
  return {
    call,
    runs: {
      functions,
      sometimes: callsKept ? new Set(functions) : sometimes,
      parameter: parameterCalled(db, call),
    },
    oneOf,
    callsKept,
    hands: [
      ...handedBy(db, call),
      ...(functions.length === 0 ? givenToLibrary(db, call) : []),
    ],
  };
}

function calleeOf(db: Database, call: string): string | null {
  const [row] = db.lookup("call", 0, call);
  return row === undefined ? null : String(row[1]);
}

/** Whether an expression comes to a function only for some callers. */
function isFromCaller(db: Database, [expression, fn]: FoundFunction): boolean {
  return (
    otherValueOf(db, expression).isFromCaller ||
    (db.has("wantedCallerDecides", [expression]) &&
      !db.has("wantedKnownHere", [expression, fn]))
  );
}

function isAnyUnsettled(db: Database, expressions: readonly string[]): boolean {
  return expressions.some((one) => otherValueOf(db, one).isUnsettled);
}

/** Whether a call is a loop, which only calls what it goes over when that is a function. */
export function isLoop(db: Database, call: string): boolean {
  return db.lookup("loopsOver", 0, call).length > 0;
}

function parameterCalled(db: Database, call: string): FilledParameter | null {
  const [row] = db.lookup("wantedCallOfParam", 0, call);
  const passed = new Set(
    db.lookup("wantedCallersPass", 0, call).map((one) => String(one[1])),
  );
  if (row === undefined) {
    return null;
  }
  // A parameter that is a list isn't called itself, so with no function
  // found in it there is nothing for a caller to have passed.
  const isList =
    isLoop(db, call) || db.lookup("wantedCallOfParamEntry", 0, call).length > 0;
  return isList && passed.size === 0 ? null : { key: String(row[1]), passed };
}

/** Whether the project keeps a function in the place a call reads its own from, and `runs` doesn't have that one. */
function callsKeptFunction(
  db: Database,
  call: string,
  runs: readonly string[],
): boolean {
  // An interface's method is a member that isn't a function either.
  if (db.lookup("wantedCallReadsOff", 0, call).length > 0) {
    return false;
  }
  const callee = calleeOf(db, call);
  return (
    (readsKeptMember(db, call) &&
      (runs.length === 0 ||
        isWrittenElsewhere(db, callee, (value) =>
          db.has("wantedCallRunsWritten", [call, value]),
        ))) ||
    (runs.length === 0 && isVariableWritten(db, callee))
  );
}

/** Whether a call takes its function from an entry of a list or a map, or from a field, rather than calling a method. */
function readsKeptMember(db: Database, call: string): boolean {
  return db
    .lookup("wantedCallsKept", 0, call)
    .map((row) => String(row[1]))
    .some((place) => !db.has("func", [place]) && !isObject(db, place));
}

/**
 * Whether some function writes to a field of this name through a value it
 * was given, `s.hook = fn` in a setter, and the rules didn't follow the
 * write to the expression that reads the field. It goes by the field's
 * name alone, so another type's field can count, which makes a certain
 * call a possible one.
 */
function isWrittenElsewhere(
  db: Database,
  expression: string | null,
  isFollowed: (value: string) => boolean,
): boolean {
  const reads =
    expression === null ? [] : db.lookup("readsProperty", 0, expression);
  return reads
    .flatMap((row) => db.lookup("storesProperty", 1, String(row[2])))
    .some(
      ([, , value, how]) =>
        how === UNPLACED_STORE_NAME &&
        !db.has("placeholderValue", [value]) &&
        !isFollowed(String(value)),
    );
}

/** Whether the variable a call reads its function from is given something other than a declaration. */
function isVariableWritten(db: Database, callee: string | null): boolean {
  return (callee === null ? [] : writtenSourcesOf(db, callee)).some(
    (source) => !db.has("noBody", [source]) && !isObject(db, source),
  );
}

function isObject(db: Database, key: string): boolean {
  return db.has("objectValue", [key]);
}

function handedBy(db: Database, call: string): SettledHand[] {
  const argumentAt = new Map(
    db
      .lookup("callArg", 0, call)
      .map((row) => [Number(row[1]), String(row[2])]),
  );
  const byPosition = groupedBy(
    db.lookup("wantedCallHands", 0, call),
    (row) => Number(row[1]),
    (row): FoundFunction => [String(row[2]), String(row[3])],
  );
  const defaulted = new Set(
    db.lookup("wantedPassesDefault", 0, call).map((row) => Number(row[1])),
  );
  return [...new Set([...byPosition.keys(), ...defaulted])]
    .sort((left, right) => left - right)
    .flatMap((position) => {
      const argument = argumentAt.get(position) ?? "";
      const isListFromCaller = db.has("wantedCallerDecides", [argument]);
      return handedAt(db, {
        call,
        position,
        found: byPosition.get(position) ?? [],
        hasDefault: defaulted.has(position),
        isSometimes: (one) =>
          isFromCaller(db, one) || (isListFromCaller && one[0] !== argument),
      });
    });
}

/**
 * The functions in the fields of a value whose type is a library's, which
 * only the library calls. A call that runs the project's own code isn't
 * asked about, and a field of the project's own type isn't listed, since
 * the call that reads it shows up where the project makes it.
 */
function givenToLibrary(db: Database, call: string): SettledHand[] {
  const rows = db
    .lookup("wantedCallGives", 0, call)
    .map((row) => row.map(String))
    .filter(([, given = ""]) => {
      return db.lookup("wantedGivenType", 0, given).length === 0;
    });
  const setByCaller = new Set(
    rows
      .filter(([, given = "", field = "", expression = ""]) => {
        return (
          db.has("wantedCallerDecides", [given]) &&
          !isWrittenOn(db, { name: given, field, expression })
        );
      })
      .map(([, , field = "", expression = ""]) => `${field} ${expression}`),
  );
  const byField = groupedBy(
    rows,
    ([, , field = ""]) => field,
    ([, , , expression = "", fn = ""]): FoundFunction => [expression, fn],
  );
  const isOurs = db.lookup("wantedGivenType", 0, call).length > 0;
  const defaulted = new Set(
    isOurs
      ? []
      : db.lookup("wantedGivesDefault", 0, call).map((row) => String(row[1])),
  );
  return [...new Set([...byField.keys(), ...defaulted])]
    .sort()
    .flatMap((field) =>
      handedAt(db, {
        call,
        position: field,
        found: byField.get(field) ?? [],
        hasDefault: defaulted.has(field),
        isSometimes: (one) =>
          isFromCaller(db, one) || setByCaller.has(`${field} ${one[0]}`),
      }),
    );
}

/** Whether the source writes this expression to the field of this very name, `app.Action = serve`. */
function isWrittenOn(
  db: Database,
  {
    name,
    field,
    expression,
  }: { name: string; field: string; expression: string },
): boolean {
  return db
    .lookup("storesProperty", 0, name)
    .some((row) => row[1] === field && row[2] === expression);
}

/** One place a call passes something, with what was found there. */
interface HandedPlace {
  readonly call: string;
  readonly position: HandedPosition;
  readonly found: readonly FoundFunction[];
  readonly hasDefault: boolean;
  readonly isSometimes: (one: FoundFunction) => boolean;
}

function handedAt(
  db: Database,
  { call, position, found, hasDefault, isSometimes }: HandedPlace,
): SettledHand[] {
  const settled = settledFunctions(
    db,
    found,
    (one) =>
      isSometimes(one) ||
      otherValueOf(db, one[0]).isUnsettled ||
      (readsField(db, one[0]) && isWrittenElsewhere(db, one[0], () => false)),
  );
  return settled.functions.length === 0 && !hasDefault
    ? []
    : [
        {
          position,
          ...settled,
          hasDefault,
          parameter: parameterPassedOn(db, call, position),
        },
      ];
}

/** The parameter a call passes on at a position, as `Go(fn)` does in `func Forward(fn func()) { Go(fn) }`, once a caller fills it with a function. */
function parameterPassedOn(
  db: Database,
  call: string,
  position: HandedPosition,
): FilledParameter | null {
  const rows = db
    .lookup("wantedCallersPassOn", 0, call)
    .filter((row) => String(row[1]) === String(position));
  const [first] = rows;
  return first === undefined
    ? null
    : {
        key: String(first[2]),
        passed: new Set(rows.map((row) => String(row[3]))),
      };
}

/**
 * The functions behind some expressions, without the methods another one
 * overrides there and the functions declared with no body. One that some
 * expression always comes to isn't there only sometimes.
 */
function settledFunctions(
  db: Database,
  found: readonly FoundFunction[],
  isSometimes: (one: FoundFunction) => boolean,
): Omit<SettledFunctions, "parameter"> {
  const byExpression = groupedBy(
    found,
    ([expression]) => expression,
    ([, fn]) => fn,
  );
  const kept = [...byExpression]
    .flatMap(([expression, functions]) =>
      withoutOverridden(db, expression, functions, REACH_OVERRIDES).map(
        (fn): FoundFunction => [expression, fn],
      ),
    )
    .filter(([, fn]) => !db.has("noBody", [fn]));
  const always = new Set(
    kept.filter((one) => !isSometimes(one)).map(([, fn]) => fn),
  );
  const functions = inSourceOrder(kept.map(([, fn]) => fn));
  return {
    functions,
    sometimes: new Set(functions.filter((fn) => !always.has(fn))),
  };
}

function groupedBy<Row, Key, Value>(
  rows: Iterable<Row>,
  keyFrom: (row: Row) => Key,
  valueFrom: (row: Row) => Value,
): Map<Key, Value[]> {
  const groups = new Map<Key, Value[]>();
  for (const row of rows) {
    const key = keyFrom(row);
    const known = groups.get(key) ?? [];
    known.push(valueFrom(row));
    groups.set(key, known);
  }
  return groups;
}
