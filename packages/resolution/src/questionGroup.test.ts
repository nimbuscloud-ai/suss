import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { DependencyLedger } from "./dependencyLedger.js";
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
  GROUP_ROWS,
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

  it("gives the whole answer to a question that needs more rows than a group may keep", () => {
    const width = 50_000;
    const db = databaseOf([
      ...TWO_NAMES,
      ...Array.from({ length: width }, (_, at): [string, ...string[]][] => [
        ["binds", "wide", `value${at}`],
        ["func", `value${at}`],
      ]).flat(),
    ]);
    const group = openGroup(db, PROGRAM);
    group.ask("wanted", [{ key: "wide", row: ["wide"] }]);
    expect(group.rows()).toBeGreaterThan(GROUP_ROWS);

    askResolution(db, ["run"]);

    expect(groupRows(db)).toBe(0);
    expect(new Set(comesTo(db, "wide")).size).toBe(width);
    expect(comesTo(db, "run")).toEqual(["load"]);
    askResolution(db, ["again"]);
    expect(comesTo(db, "again")).toEqual(["load"]);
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
