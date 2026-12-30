// A written value read on demand, against a slow reading of the same
// facts that looks at every place the value comes through one by one.

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { Database, evaluate } from "@suss/datalog";

import { stateCallsOutsideTests } from "./handWrittenFacts.js";
import { RESOLUTION_QUESTIONS, RESOLUTION_RULES } from "./index.js";
import { askResolution } from "./program.js";
import {
  eachWrittenAnswerFor,
  isTakenFromCaller,
  writtenAnswersFor,
} from "./singleAnswer.js";

// Pinned so a run repeats. The nightly fuzz job sets SUSS_FUZZ_SEED.
const PROPERTY_SEED = Number(process.env.SUSS_FUZZ_SEED) || 20261226;

const COMPLETE = [...RESOLUTION_RULES, ...RESOLUTION_QUESTIONS];

/** A small program: functions with one parameter each, other names for values, names with several writes, objects with a `url`, and calls. */
interface Written {
  /** What each function returns. Its parameter is `<function>#n`. */
  readonly returns: Readonly<Record<string, readonly string[]>>;
  /** What each name is another name for. */
  readonly names: ReadonlyArray<readonly [string, string]>;
  /** Each write of a name that has several. */
  readonly writes?: ReadonlyArray<readonly [string, string]>;
  /** The `url` an object is made with. */
  readonly fields?: ReadonlyArray<readonly [string, string]>;
  /** Each write to the `url` of whatever this value is. */
  readonly stores?: ReadonlyArray<readonly [string, string]>;
  readonly calls: readonly Call[];
}

interface Call {
  readonly runs: string;
  readonly passes: string;
  readonly byKeyword?: boolean;
}

const LITERALS = ["200", "404"];
const UNREADABLE = "request.code";
const NOTHING_YET = "None";
/** Where a type says it has a `url`, which gives it no value. */
const DECLARED = "Options.url";
const NAMES = ["x", "y", "z"];
const WRITTEN_AGAIN = ["path", "status"];
const FUNCTIONS = ["f", "g", "h"];
const PARAMETERS = FUNCTIONS.map((one) => `${one}#n`);
const CALLS = ["call0", "call1", "call2", "call3", "call4"];
const OBJECTS = ["options", "defaults"];
const HAVE_A_URL = [...NAMES, ...WRITTEN_AGAIN, ...PARAMETERS, "x.url"];
const KEYS = [
  ...LITERALS,
  UNREADABLE,
  NOTHING_YET,
  ...NAMES,
  ...WRITTEN_AGAIN,
  ...PARAMETERS,
  ...CALLS,
  ...OBJECTS,
  ...HAVE_A_URL.map((one) => `${one}.url`),
];

function factsOf(written: Written): Database {
  const { returns, names, writes = [], calls } = written;
  const db = new Database();
  for (const literal of [...LITERALS, NOTHING_YET]) {
    db.add("writtenValue", [literal]);
  }
  db.add("placeholderValue", [NOTHING_YET]);
  db.add("noValue", [DECLARED]);

  for (const object of OBJECTS) {
    db.add("objectValue", [object]);
  }

  for (const one of HAVE_A_URL) {
    db.add("readsProperty", [`${one}.url`, one, "url"]);
  }

  for (const [object, value] of written.fields ?? []) {
    db.add("holdsProperty", [object, "url", value]);
  }

  for (const [through, value] of written.stores ?? []) {
    db.add("storesProperty", [through, "url", value, "name"]);
  }

  for (const [name, results] of Object.entries(returns)) {
    db.add("func", [name]);
    db.add("paramOf", [name, "0", `${name}#n`]);
    db.add("paramNamed", [name, "n", `${name}#n`]);
    for (const result of results) {
      db.add("returnsValue", [name, result]);
    }
  }

  for (const [name, value] of names) {
    db.add("binds", [name, value]);
  }

  for (const [name, value] of writes) {
    db.add("mayHold", [name, value]);
    db.add("writesAllStated", [name]);
  }

  calls.forEach(({ runs, passes, byKeyword }, at) => {
    db.add("call", [`call${at}`, `callee${at}`]);
    db.add("binds", [`callee${at}`, runs]);
    if (byKeyword === true) {
      db.add("callKeywordArg", [`call${at}`, "n", passes]);
    } else {
      db.add("callArg", [`call${at}`, "0", passes]);
    }
  });
  stateCallsOutsideTests(db);
  return db;
}

/** The answers of a run that derived everything, with every value asked about. */
function derivedInFull(written: Written): Database {
  const db = factsOf(written);
  for (const key of KEYS) {
    db.add("wanted", [key]);
  }
  evaluate(db, COMPLETE);
  return db;
}

const secondOf = (db: Database, relation: string, first: string): string[] =>
  db.lookup(relation, 0, first).map((row) => String(row[1]));

/** Every place an answer for this value can come through, one step after another. */
function placesBehind(db: Database, key: string): Set<string> {
  const seen = new Set([key]);
  // A value reached by steps is one place. Only the value a walk starts at,
  // and what a call at that start returns, go on through a call.
  const starts = [key];
  for (const start of starts) {
    const walk = [start];
    for (const at of walk) {
      const next = db
        .lookup("stepsTo", 0, at)
        .filter((row) => row[2] === "value")
        .map((row) => String(row[1]));
      for (const place of next) {
        if (!walk.includes(place)) {
          walk.push(place);
          seen.add(place);
        }
      }
    }

    for (const runs of secondOf(db, "invokes", start)) {
      for (const result of secondOf(db, "returnsValue", runs)) {
        if (!starts.includes(result)) {
          starts.push(result);
          seen.add(result);
        }
      }
    }
  }
  return seen;
}

interface Given {
  readonly value: string;
  /** Whether a call passes it, and doesn't write it. */
  readonly isPassed: boolean;
}

/** What this one place is given: by each call, by each write of a name, and by each write of a property that has several to choose from. */
function givenAt(db: Database, place: string): Given[] {
  const passed = db
    .lookup("passesArgument", 1, place)
    .map((row) => String(row[2]));
  const writes = db.has("writesAllStated", [place])
    ? secondOf(db, "mayHold", place)
    : [];
  const objects = db.lookup("readsFrom", 0, place);
  const members = objects.flatMap(([, object, name]) => {
    const own = db
      .lookup("contains", 0, String(object))
      .filter((row) => row[1] === name)
      .map((row) => String(row[2]));
    return own.length > 1 || objects.length > 1 ? own : [];
  });
  return [
    ...passed.map((value) => ({ value, isPassed: true })),
    ...[...writes, ...members].map((value) => ({ value, isPassed: false })),
  ];
}

/** Everything given to the object a property is read from, and to the objects behind that one. */
function givenToObject(
  db: Database,
  place: string,
  seen = new Set<string>(),
): Given[] {
  const objects = secondOf(db, "readsProperty", place).filter(
    (object) => !seen.has(object),
  );
  return objects.flatMap((object) => {
    seen.add(object);
    return [...placesBehind(db, object)].flatMap((behind) => [
      ...givenAt(db, behind),
      ...givenToObject(db, behind, seen),
    ]);
  });
}

/** A placeholder, or where a type declares a property. */
const isNoValue = (db: Database, { value }: Given): boolean =>
  db.has("placeholderValue", [value]) || db.has("noValue", [value]);

/** A caller passing on its own parameter, which makes no claim. */
const isPassedOn = (db: Database, { value, isPassed }: Given): boolean =>
  isPassed && secondOf(db, "refersToParam", value).length > 0;

const isRead = (db: Database, given: Given): boolean =>
  secondOf(db, "isWrittenAs", given.value).length > 0 ||
  isPassedOn(db, given) ||
  isNoValue(db, given);

const isKnownObject = (db: Database, given: Given): boolean =>
  secondOf(db, "objectOf", given.value).length > 0 ||
  isPassedOn(db, given) ||
  isNoValue(db, given);

function slowAnswersFor(db: Database, key: string): string[] {
  const isUnsure = [...placesBehind(db, key)].some(
    (place) =>
      givenAt(db, place).some((given) => !isRead(db, given)) ||
      givenToObject(db, place).some((given) => !isKnownObject(db, given)),
  );
  return isUnsure ? [] : eachWrittenAnswerFor(db, "wantedIsWrittenAs", key);
}

const answersOf = (db: Database): Record<string, string[]> =>
  Object.fromEntries(
    KEYS.map((key) => [
      key,
      writtenAnswersFor(db, "wantedIsWrittenAs", key).sort(),
    ]),
  );

const slowAnswersOf = (db: Database): Record<string, string[]> =>
  Object.fromEntries(KEYS.map((key) => [key, slowAnswersFor(db, key).sort()]));

/** Every value asked about in one question, and then each in a question of its own. */
function askedBothWays(written: Written): Record<string, string[]>[] {
  const together = factsOf(written);
  askResolution(together, KEYS, "wanted");
  const inTurn = factsOf(written);
  for (const key of KEYS) {
    askResolution(inTurn, [key], "wanted");
  }
  return [answersOf(together), answersOf(inTurn)];
}

const arbValue = fc.constantFrom(...KEYS);

const arbWritten: fc.Arbitrary<Written> = fc.record({
  returns: fc.record(
    Object.fromEntries(
      FUNCTIONS.map((one) => [one, fc.array(arbValue, { maxLength: 2 })]),
    ),
  ),
  names: fc.array(fc.tuple(fc.constantFrom(...NAMES), arbValue), {
    maxLength: 5,
  }),
  writes: fc.array(fc.tuple(fc.constantFrom(...WRITTEN_AGAIN), arbValue), {
    maxLength: 5,
  }),
  fields: fc.array(
    fc.tuple(
      fc.constantFrom(...OBJECTS),
      fc.oneof(arbValue, fc.constant(DECLARED)),
    ),
    { maxLength: 3 },
  ),
  stores: fc.array(fc.tuple(fc.constantFrom(...HAVE_A_URL), arbValue), {
    maxLength: 3,
  }),
  calls: fc.array(
    fc.record({
      runs: fc.constantFrom(...FUNCTIONS),
      passes: arbValue,
      byKeyword: fc.boolean(),
    }),
    { minLength: 1, maxLength: CALLS.length },
  ),
});

describe("what a value may have been given on its way", () => {
  it("leaves the answers that looking at every place by itself leaves", () => {
    const refused: string[] = [];
    fc.assert(
      fc.property(arbWritten, (written) => {
        const full = derivedInFull(written);
        const slow = slowAnswersOf(full);
        for (const asked of askedBothWays(written)) {
          expect(asked).toEqual(slow);
        }
        refused.push(
          ...KEYS.filter(
            (key) =>
              slow[key]?.length === 0 &&
              eachWrittenAnswerFor(full, "wantedIsWrittenAs", key).length > 0,
          ),
        );
      }),
      { numRuns: 300, seed: PROPERTY_SEED },
    );
    // The nightly run picks its own seed, so how many there are changes each time.
    const properties = refused.filter((key) => key.endsWith(".url"));
    expect(properties.length).toBeGreaterThan(0);
    expect(refused.length - properties.length).toBeGreaterThan(0);
  });

  /** What `x` is read as, where `x` is the parameter of `f`. */
  const readOfParameter = (calls: readonly Call[]): string[] => {
    const written: Written = {
      returns: { f: [], g: [] },
      names: [["x", "f#n"]],
      calls,
    };
    const [together, inTurn] = askedBothWays(written);
    expect(together).toEqual(slowAnswersOf(derivedInFull(written)));
    expect(inTurn).toEqual(together);
    return together?.x ?? [];
  };

  it("goes once around two functions that pass a value to each other", () => {
    const around: Call[] = [
      { runs: "f", passes: "g#n" },
      { runs: "g", passes: "f#n" },
    ];
    expect(readOfParameter(around)).toEqual([]);
    expect(readOfParameter([...around, { runs: "g", passes: "200" }])).toEqual([
      "200",
    ]);
    expect(
      readOfParameter([
        ...around,
        { runs: "f", passes: "200" },
        { runs: "g", passes: UNREADABLE },
      ]),
    ).toEqual([]);
  });

  it("takes a value two callers pass as one answer", () => {
    expect(
      readOfParameter([
        { runs: "f", passes: "200" },
        { runs: "f", passes: "200", byKeyword: true },
      ]),
    ).toEqual(["200"]);
  });

  it("gives no answer beside a value nobody can read, however often it's passed", () => {
    const unreadable: Call = { runs: "f", passes: UNREADABLE };
    expect(readOfParameter([unreadable])).toEqual([]);
    expect(
      readOfParameter([{ runs: "f", passes: "200" }, unreadable, unreadable]),
    ).toEqual([]);
  });

  it("knows which answers a caller passed", () => {
    // `x` is the parameter, `y` a value of its own, and `path` a name with
    // two writes. `g` is never called, so nobody passes what `z` is.
    const db = factsOf({
      returns: { f: [], g: [] },
      names: [
        ["x", "f#n"],
        ["y", "404"],
        ["z", "g#n"],
      ],
      writes: [
        ["path", "200"],
        ["path", "404"],
      ],
      calls: [{ runs: "f", passes: "200" }],
    });
    db.add("paramDefault", ["g#n", "404"]);
    const asked = ["x", "f#n", "call0", "y", "z", "path"];
    askResolution(db, asked, "wantedWritten");
    expect(asked.filter((key) => isTakenFromCaller(db, key))).toEqual([
      "x",
      "f#n",
    ]);
  });

  it("checks a parameter as a write where a call passes it on as well", () => {
    // `path` is 200 or what `f` was called with, and nothing calls `f`. `g`
    // is passed the same parameter, which makes no claim about `g`'s own.
    const written: Written = {
      returns: { f: [], g: [] },
      names: [["x", "g#n"]],
      writes: [
        ["path", "200"],
        ["path", "f#n"],
      ],
      calls: [
        { runs: "g", passes: "path" },
        { runs: "g", passes: "f#n" },
      ],
    };
    const [together] = askedBothWays(written);
    expect(together).toEqual(slowAnswersOf(derivedInFull(written)));
    expect(together?.x).toEqual([]);
  });
});
