import { describe, expect, it } from "vitest";

import { Database, profileEvaluation } from "@suss/datalog";

import { DependencyLedger, noDependencies } from "./dependencyLedger.js";
import { GROUP_ROWS } from "./groupLimit.js";
import { RESOLUTION_QUESTIONS, RESOLUTION_RULES } from "./index.js";
import {
  askResolution,
  askResolutionUnder,
  fittedTo,
  observeDemand,
  queryFacts,
  ROWS_WORTH_A_PROGRAM,
  resolutionProgram,
} from "./program.js";
import {
  closeGroup,
  closeIfFull,
  keepNotes,
  openGroup,
} from "./questionGroup.js";

const PROGRAM = resolutionProgram();

/** How many rows have a note of what they led to. */
const noted = (db: Database): number =>
  db.relations.flatMap(({ index, tuples }) =>
    tuples.filter((row) => index.key(row).lead !== undefined),
  ).length;

/** The rows that go when a group closes. */
function groupRows(db: Database): number {
  return queryFacts(fittedTo(db, PROGRAM).program).reduce(
    (total, relation) => total + db.size(relation),
    0,
  );
}

function databaseOf(facts: Array<[string, ...string[]]>): Database {
  const db = new Database();
  for (const [relation, ...row] of facts) {
    db.add(relation, row);
  }
  return db;
}

const TWO_NAMES: Array<[string, ...string[]]> = [
  ["func", "load"],
  ["binds", "run", "load"],
  ["binds", "again", "run"],
];

/** A name with this many functions behind it, and two more names for the same. */
const wideName = (width: number): Array<[string, ...string[]]> => [
  ["binds", "sameAsWide", "wide"],
  ["binds", "alsoWide", "wide"],
  ...Array.from({ length: width }, (_, at): [string, ...string[]][] => [
    ["binds", "wide", `value${at}`],
    ["func", `value${at}`],
  ]).flat(),
];

const comesTo = (db: Database, key: string) =>
  db.lookup("wantedComesTo", 0, key).map((row) => row[1]);

describe("a group of questions", () => {
  it("keeps the rows of a question for the next one, and drops them when it closes", () => {
    const db = databaseOf(TWO_NAMES);
    askResolution(db, ["run"]);
    const afterOne = groupRows(db);
    askResolution(db, ["again"]);

    expect(afterOne).toBeGreaterThan(0);
    expect(groupRows(db)).toBeGreaterThan(afterOne);

    closeGroup(db);

    expect(groupRows(db)).toBe(0);
    expect(comesTo(db, "run")).toEqual(["load"]);
    expect(comesTo(db, "again")).toEqual(["load"]);
  });

  it("counts the rows it keeps, also in a relation that is new since the last count", () => {
    const db = databaseOf(TWO_NAMES);
    askResolution(db, ["run"]);
    const group = openGroup(db, PROGRAM);
    expect(group.rows()).toBe(groupRows(db));

    askResolution(db, ["again"], "wantedSubject");
    expect(group.rows()).toBe(groupRows(db));
  });

  it("gives the same answers and ledger dependencies under a small limit, a zero limit, and a large limit", () => {
    const facts: Array<[string, ...string[]]> = [
      ["func", "a.ts:1-5"],
      ["binds", "b.ts#target", "a.ts:1-5"],
      ["binds", "b.ts#alias", "b.ts#target"],
      ["objectValue", "c.ts#box"],
      ["holdsProperty", "c.ts#box", "run", "b.ts#alias"],
      ["readsProperty", "d.ts#read", "c.ts#box", "run"],
      ["binds", "d.ts#call", "d.ts#read"],
    ];
    const files = ["a.ts", "b.ts", "c.ts", "d.ts"];
    const asked = ["b.ts#alias", "d.ts#read", "d.ts#call", "b.ts#target"];

    const run = (limit: number) => {
      const db = databaseOf(facts);
      const ledger = new DependencyLedger(files);
      observeDemand(db, ledger);
      const charges = asked.map((name) => {
        const charge = noDependencies();
        ledger.charging(charge, () => {
          openGroup(db, PROGRAM, ledger).ask("wanted", [
            { key: name, row: [name] },
          ]);
        });
        const answer = comesTo(db, name).sort();
        closeIfFull(db, limit);
        return { name, answer, charge };
      });
      closeGroup(db);
      return charges.map(({ name, answer, charge }) => ({
        name,
        answer,
        files: [...charge.files].sort(),
        values: [...charge.values].sort(),
      }));
    };

    const withZero = profileEvaluation(() => run(0));
    const withSmall = profileEvaluation(() => run(1));
    const withLarge = profileEvaluation(() => run(1_000_000));

    expect(withZero.profile.groups.closings).toBe(asked.length);
    expect(withSmall.profile.groups.closings).toBe(asked.length);
    expect(withLarge.profile.groups.closings).toBe(0);
    expect(withZero.result).toEqual(withLarge.result);
    expect(withSmall.result).toEqual(withLarge.result);
  });

  it("closes once it has as many rows as it may keep, and stays open below that", () => {
    const db = databaseOf(TWO_NAMES);
    askResolution(db, ["run"]);
    const rows = groupRows(db);

    expect(closeIfFull(db, rows + 1)).toBe(false);
    expect(groupRows(db)).toBe(rows);
    expect(closeIfFull(db, rows)).toBe(true);
    expect(groupRows(db)).toBe(0);
    expect(closeIfFull(db, 0)).toBe(false);
  });

  it("keeps the rows of a question that needs more than the usual limit, and derives them once", () => {
    const db = databaseOf(wideName(50_000));

    const { profile } = profileEvaluation(() => {
      for (const name of ["wide", "sameAsWide", "alsoWide"]) {
        askResolution(db, [name]);
        expect(new Set(comesTo(db, name)).size, name).toBe(50_000);
      }
    });

    const { questions, closings, largestQuestion } = profile.groups;
    expect({ questions, closings }).toEqual({ questions: 3, closings: 0 });
    expect(largestQuestion).toBeGreaterThan(GROUP_ROWS);
    expect(openGroup(db, PROGRAM).rows()).toBeLessThan(2 * largestQuestion);
  });

  it("gives the whole answer to a question that needs more rows than the group may keep", () => {
    const db = databaseOf([...TWO_NAMES, ...wideName(100)]);
    askResolution(db, ["wide"]);
    const rows = groupRows(db);

    const { profile } = profileEvaluation(() => closeIfFull(db, rows - 1));

    expect(profile.groups).toMatchObject({ closings: 1, rowsDropped: rows });
    expect(groupRows(db)).toBe(0);
    expect(new Set(comesTo(db, "wide")).size).toBe(100);
    askResolution(db, ["run"]);
    expect(comesTo(db, "run")).toEqual(["load"]);
  });

  it("measures what a question needs by the rows it adds, which is all of them in a new group", () => {
    const db = databaseOf(TWO_NAMES);
    const largestOf = (ask: () => void) =>
      profileEvaluation(ask).profile.groups.largestQuestion;
    const first = largestOf(() => askResolution(db, ["run"]));
    const later = largestOf(() => askResolution(db, ["again"]));
    closeGroup(db);
    const alone = databaseOf(TWO_NAMES);
    askResolution(alone, ["again"]);

    expect(first).toBeGreaterThan(0);
    expect(later).toBeLessThan(groupRows(alone));
    expect(
      largestOf(() => {
        openGroup(db, PROGRAM).ask("wanted", [
          { key: "again", row: ["again"] },
        ]);
        closeIfFull(db);
      }),
    ).toBe(groupRows(alone));
  });

  it("doesn't take the questions of a group it replaces for one large question", () => {
    const db = databaseOf(TWO_NAMES);
    askResolution(db, ["run"]);
    askResolution(db, ["again"]);
    db.add("objectValue", ["box"]);
    db.add("holdsProperty", ["box", "run", "load"]);
    db.add("readsProperty", ["box.run", "box", "run"]);

    const { profile } = profileEvaluation(() => {
      askResolution(db, ["box.run"]);
      askResolution(db, ["load"]);
    });

    expect(comesTo(db, "box.run")).toEqual(["load"]);
    expect(profile.groups.questions).toBe(2);
    expect(profile.groups.largestQuestion).toBeLessThan(groupRows(db) / 2);
  });

  it("drops the notes on answers too, which would keep every row they lead to", () => {
    const db = databaseOf(TWO_NAMES);
    keepNotes(db);
    askResolution(db, ["run"]);

    expect(noted(db)).toBeGreaterThan(0);
    closeGroup(db);
    expect(db.facts("wantedComesTo").length).toBeGreaterThan(0);
    expect(noted(db)).toBe(0);
    expect(db.leadNotes).toBeNull();
  });

  it("makes notes for a ledger, and none when nobody follows them", () => {
    const alone = databaseOf(TWO_NAMES);
    askResolution(alone, ["run"]);
    const observed = databaseOf(TWO_NAMES);
    observeDemand(observed, new DependencyLedger([]));
    askResolution(observed, ["run"]);

    expect(noted(alone)).toBe(0);
    expect(noted(observed)).toBeGreaterThan(0);
    expect(comesTo(alone, "run")).toEqual(["load"]);
    const group = openGroup(alone, PROGRAM);
    expect(() => group.leadsOf("wanted", [["run"]])).toThrow("keepNotes");
  });

  it("closes when another ledger starts to listen, and the first one is told what it charged", () => {
    const db = databaseOf([
      ["func", "a.rb:1-9"],
      ["binds", "b.rb#load", "a.rb:1-9"],
    ]);
    const files = ["a.rb", "b.rb"];
    const first = new DependencyLedger(files);
    const charge = { files: new Set<string>(), values: new Set<string>() };
    observeDemand(db, first);
    first.charging({ ...charge, checks: new Map(), hookThrew: false }, () =>
      askResolution(db, ["b.rb#load"]),
    );
    expect(charge.values.size).toBe(0);

    observeDemand(db, new DependencyLedger(files));
    askResolution(db, ["a.rb:1-9"]);

    expect(charge.values).toEqual(new Set(["b.rb#load", "a.rb:1-9"]));
  });

  it("takes a question under an allocation site into the group that is open", () => {
    const db = databaseOf(TWO_NAMES);
    askResolution(db, ["run"]);
    const group = openGroup(db, PROGRAM);

    askResolutionUnder(db, [["run", "site"]]);

    expect(openGroup(db, PROGRAM)).toBe(group);
  });

  it("shares a program between databases, and leaves out only the rules that none of them needs", () => {
    const program = resolutionProgram([]);
    const names = databaseOf(TWO_NAMES);
    const members = databaseOf([
      ["func", "load"],
      ["objectValue", "box"],
      ["holdsProperty", "box", "run", "load"],
      ["readsProperty", "box.run", "box", "run"],
    ]);

    const forNames = fittedTo(names, program);
    askResolution(members, ["box.run"], "wanted", program);
    const forBoth = fittedTo(members, program);

    expect(comesTo(members, "box.run")).toEqual(["load"]);
    expect(forNames.empty).toContain("holdsProperty");
    expect(forBoth.empty).not.toContain("holdsProperty");
    expect(forBoth.empty).not.toContain("binds");
    expect(forBoth.empty).toContain("callKeywordArg");
    expect(fittedTo(names, program)).toBe(forBoth);
  });

  it("gives a large database a program of its own, also after many small ones whose program leaves nothing out", () => {
    const program = resolutionProgram([]);
    const rules = [...RESOLUTION_RULES, ...RESOLUTION_QUESTIONS];
    const derived = new Set(rules.map(({ head }) => head.relation));
    const statedOnce = rules
      .flatMap(({ body }) => body)
      .filter(({ relation }) => !derived.has(relation))
      .map(({ relation, terms }): [string, ...string[]] => [
        relation,
        ...terms.map(() => "x"),
      ]);
    const small = Array.from({ length: 8 }, (_, one) =>
      databaseOf(statedOnce.filter((_, at) => at % 8 === one)),
    );
    const large = databaseOf(
      Array.from({ length: ROWS_WORTH_A_PROGRAM }, (_, at) => [
        "binds",
        `name${at}`,
        "load",
      ]),
    );

    const shared = small.map((db) => fittedTo(db, program)).at(-1);
    const own = fittedTo(large, program);

    expect(shared?.empty).toEqual([]);
    expect(own.empty).toEqual(fittedTo(large, resolutionProgram([])).empty);
    expect(own.empty).toContain("holdsProperty");
    expect(fittedTo(large, program)).toBe(own);
    expect(small.map((db) => fittedTo(db, program)).at(-1)?.empty).toEqual([]);
  });
});
