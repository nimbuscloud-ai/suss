/**
 * A cached run keeps an answer until a key its question read changes, so
 * every fact a rule joins on needs one of its keys among the ones the run
 * learned of, or a count of what its names found. These tests go over the
 * whole program, and a rule written later is checked with the rest.
 */

import { describe, expect, it } from "vitest";

import { constant, Database, lit, rule, variable } from "@suss/datalog";

import {
  DependencyLedger,
  FactLog,
  noDependencies,
  stillValid,
} from "./dependencyLedger.js";
import { replayChanges } from "./entryReuse.js";
import { FACTS_FROM_PACKS, KEY_COLUMNS } from "./factColumns.js";
import { NAMED_STORE_NAME } from "./index.js";
import { JOINED_ON, recordingJoins } from "./joinedValues.js";
import {
  ASKING_RELATIONS,
  askResolution,
  observeDemand,
  resolutionProgram,
  resolutionUnderProgram,
} from "./program.js";

import type { Literal, OnDemandRules, Rule, Term } from "@suss/datalog";

const v = variable;

const PROGRAMS: Array<[string, OnDemandRules]> = [
  ["the program", resolutionProgram()],
  ["the program with allocation sites", resolutionUnderProgram()],
];

const namesIn = (terms: readonly Term[]): string[] =>
  terms.flatMap((term) => (term.type === "variable" ? [term.name] : []));

const written = ({ relation, terms }: Literal): string =>
  `${relation}(${terms
    .map((term) => (term.type === "variable" ? term.name : term.value))
    .join(", ")})`;

const derivedBy = (program: OnDemandRules): Set<string> =>
  new Set([
    ...ASKING_RELATIONS,
    ...program.rules.map(({ head }) => head.relation),
  ]);

/** The rules a cached run adds to the ones in `program`. */
const addedTo = (program: OnDemandRules): Rule[] =>
  recordingJoins(program, ASKING_RELATIONS).program.rules.slice(
    program.rules.length,
  );

/** The head of an added rule in the words of `body`, or null when its own body is another one. */
function headFor({ head, body: own }: Rule, body: readonly Literal[]) {
  const words = new Map<string, Term>();
  const same =
    own.length === body.length &&
    own.every(({ relation, terms }, at) => {
      const other = body[at] as Literal;
      return (
        relation === other.relation &&
        terms.every((term, column) => {
          const theirs = other.terms[column] as Term;
          if (term.type === "constant") {
            return JSON.stringify(term) === JSON.stringify(theirs);
          }
          const known = words.get(term.name) ?? theirs;
          words.set(term.name, known);
          return JSON.stringify(known) === JSON.stringify(theirs);
        })
      );
    });
  return same
    ? head.terms.map((term) =>
        term.type === "constant" ? term : (words.get(term.name) as Term),
      )
    : null;
}

/** The facts a rule reaches in a way that a cached run could not notice, given the rules added to record it. */
function unrecorded(program: OnDemandRules, added: readonly Rule[]): string[] {
  const inRows = derivedBy(program);
  const keysRecordedAfter = (body: readonly Literal[]): string[] =>
    added
      .filter(({ head }) => head.relation === JOINED_ON)
      .flatMap((one) => namesIn(headFor(one, body) ?? []));
  const namesRecordedAfter = (body: readonly Literal[]): string[] =>
    added.flatMap((one) => JSON.stringify(headFor(one, body)));

  return program.rules.flatMap(({ head, body }) =>
    body.flatMap((literal, at) => {
      const { relation, terms } = literal;
      if (at === 0 || inRows.has(relation) || FACTS_FROM_PACKS.has(relation)) {
        return [];
      }
      const before = body.slice(0, at);
      const bound = new Set(before.flatMap((one) => namesIn(one.terms)));
      const recorded = new Set([
        ...before
          .filter((one) => inRows.has(one.relation))
          .flatMap((one) => namesIn(one.terms)),
        ...before.flatMap((_, end) =>
          keysRecordedAfter(body.slice(0, end + 1)),
        ),
      ]);
      const keys = (KEY_COLUMNS[relation] ?? [])
        .flatMap((column) => namesIn([terms[column] as Term]))
        .filter((name) => bound.has(name));
      const fixed = terms.filter(
        (term) => term.type === "constant" || bound.has(term.name),
      );
      const seen =
        keys.length === 0
          ? namesRecordedAfter(before).includes(JSON.stringify(fixed))
          : keys.some((name) => recorded.has(name));
      return seen
        ? []
        : [`${head.relation}: ${[...before, literal].map(written).join(", ")}`];
    }),
  );
}

describe("what a question joins facts on", () => {
  it.each(PROGRAMS)("is all recorded for %s", (_, program) => {
    expect(unrecorded(program, addedTo(program))).toEqual([]);
  });

  it("would go missing without the rules made for it", () => {
    const missing = unrecorded(resolutionProgram(), []);

    expect(missing).toContain(
      "callsNamed:fb: wanted:callsNamed:fb(f), moduleExport:ffb(m, n, f), imports(c, m, n), call(r, c)",
    );
    expect(missing).toContain(
      "contains:bbf: wanted:contains:bbf(obj, n), storesProperty(x, n, held, name)",
    );
  });

  it.each(PROGRAMS)(
    "costs nothing in %s until a question is asked",
    (_, program) => {
      const derived = derivedBy(program);
      const starts = addedTo(program).map(({ body }) => body[0]?.relation);

      expect(starts.filter((relation) => !derived.has(relation ?? ""))).toEqual(
        [],
      );
    },
  );

  it("is a key when the fact has one, and otherwise every name it is found by", () => {
    const program: OnDemandRules = {
      rules: [
        rule(
          "called",
          [v("r")],
          [
            lit("wantedCalls", v("m"), v("n")),
            lit("imports", v("c"), v("m"), v("n")),
            lit("call", v("r"), v("c")),
          ],
        ),
        rule(
          "alsoCalled",
          [v("r")],
          [
            lit("wantedCalls", v("x"), v("y")),
            lit("imports", v("z"), v("x"), v("y")),
            lit("call", v("r"), v("z")),
          ],
        ),
        rule(
          "written",
          [v("x")],
          [
            lit("wantedCalls", v("m"), v("n")),
            lit("storesProperty", v("o"), v("n"), v("x"), constant("named")),
          ],
        ),
      ],
      demandDriven: ["called"],
      demands: [],
    };

    const { program: recording } = recordingJoins(program, ["wantedCalls"]);

    expect(recording.rules.slice(program.rules.length)).toEqual([
      rule(
        JOINED_ON,
        [v("v2")],
        [
          lit("wantedCalls", v("v0"), v("v1")),
          lit("imports", v("v2"), v("v0"), v("v1")),
        ],
      ),
      rule(
        "foundByName storesProperty 1,3",
        [v("v1"), constant("named")],
        [lit("wantedCalls", v("v0"), v("v1"))],
      ),
    ]);
  });

  it("is left out of a program that derives everything", () => {
    const program: OnDemandRules = {
      rules: resolutionProgram().rules,
      demandDriven: [],
      demands: [],
    };

    expect(recordingJoins(program, ASKING_RELATIONS).program).toBe(program);
  });
});

describe("the columns with a key", () => {
  it("are listed for every fact a rule reads, and for no other", () => {
    const read = new Set(
      PROGRAMS.flatMap(([, program]) => {
        const derived = derivedBy(program);
        return program.rules
          .flatMap(({ body }) => body.map(({ relation }) => relation))
          .filter((relation) => !derived.has(relation));
      }),
    );

    expect([...Object.keys(KEY_COLUMNS), ...FACTS_FROM_PACKS].sort()).toEqual(
      [...read].sort(),
    );
  });
});

describe("a write through a name", () => {
  const FILE = "/src/box.py";
  const SETUP = "/src/setup.py";
  const box = `${FILE}#box`;
  const site = `${FILE}:40-45`;
  const write = (property: string): string[] => [
    `${SETUP}#box`,
    property,
    `${SETUP}:30-36`,
    NAMED_STORE_NAME,
  ];

  const projectWith = (writes: string[][]) => {
    const db = new Database();
    const ledger = new DependencyLedger([FILE, SETUP]);
    const log = new FactLog(db, ledger);
    db.add("binds", [box, site]);
    db.add("binds", [`${SETUP}#box`, box]);
    db.add("objectValue", [site]);
    db.add("readsProperty", [`${FILE}:60-67`, box, "key"]);
    for (const row of writes) {
      db.add("storesProperty", row);
      db.add("writtenValue", [row[2] as string]);
    }
    return { db, ledger, log };
  };

  /** Whether work that read `box.key` before any write can be reused in a run with these writes. */
  const reusedWith = (writes: string[][]): boolean => {
    const before = projectWith([]);
    observeDemand(before.db, before.ledger);
    const asked = noDependencies();
    before.ledger.charging(asked, () =>
      askResolution(before.db, [`${FILE}:60-67`]),
    );
    const { ledger, log } = projectWith(writes);
    return stillValid(
      before.ledger.store(asked),
      replayChanges({
        files: [FILE, SETUP],
        plan: { changed: new Set(), added: new Set(), removed: new Set() },
        records: new Map(),
        ledger,
        log,
        lookAgain: () => null,
      }),
    );
  };

  it("has the field read again when it's the first one", () => {
    expect(reusedWith([])).toBe(true);
    expect(reusedWith([write("other")])).toBe(true);
    expect(reusedWith([write("key")])).toBe(false);
  });

  it("is looked for again by work that asked a second time", () => {
    const { db, ledger } = projectWith([]);
    observeDemand(db, ledger);
    const first = noDependencies();
    const second = noDependencies();
    const ask = () => askResolution(db, [`${FILE}:60-67`]);
    ledger.charging(first, ask);
    ledger.charging(second, ask);

    expect(first.checks.size).toBeGreaterThan(0);
    expect([...second.checks]).toEqual([...first.checks]);
  });
});

describe("a run nobody observes", () => {
  const askedWith = (observed: boolean): Database => {
    const db = new Database();
    db.add("func", ["load"]);
    db.add("paramOf", ["load", "0", "key"]);
    db.add("exportsAs", ["loads", "load", "load"]);
    db.add("imports", ["loadRef", "loads", "load"]);
    if (observed) {
      observeDemand(db, new DependencyLedger([]));
    }
    askResolution(db, ["key"], "wantedWritten");
    return db;
  };

  it("evaluates the program without the added rules", () => {
    const relations = (db: Database): string[] =>
      db.relations.map(({ name }) => name);

    expect(relations(askedWith(true))).toContain(JOINED_ON);
    expect(relations(askedWith(false))).not.toContain(JOINED_ON);
  });
});
