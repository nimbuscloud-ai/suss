import { describe, expect, it } from "vitest";

import {
  Database,
  deriveOnDemand,
  evaluate,
  LeadNotes,
  LOOKED_UP,
  lit,
  notingLookups,
  notStated,
  planLeads,
  type Rule,
  rule,
  type Tuple,
  variable as v,
} from "./index.js";

const ASKING = new Set(["asked"]);

/** The rows one question leads to, by relation, with what it looked for written down. */
function behind(
  rules: Rule[],
  facts: Array<[string, Tuple]>,
): Record<string, Tuple[]> {
  const program = notingLookups(deriveOnDemand(rules, ["answer"]), ASKING);
  const db = new Database();
  const notes = new LeadNotes(planLeads(program, ASKING));
  db.leadNotes = notes;
  for (const [relation, row] of facts) {
    db.add(relation, row);
  }
  db.add("asked", ["a"]);
  evaluate(db, program.rules);

  const rows: Record<string, Tuple[]> = {};
  const start = notes.leadOf(db.ensureRelation("asked"), ["a"]);
  notes.walk([start], (lead) => {
    const { name } = lead.relation;
    rows[name] = [...(rows[name] ?? []), ...notes.rowsBehind(db, lead)];
  });
  return rows;
}

const MEMBER = [
  rule(
    "answer",
    [v("x"), v("m")],
    [
      lit("asked", v("x")),
      lit("reads", v("x"), v("o")),
      lit("imports", v("o"), v("m")),
    ],
  ),
];

describe("notingLookups", () => {
  it("leads from a question to a value whose fact is missing", () => {
    expect(behind(MEMBER, [["reads", ["a", "client"]]])).toEqual({
      asked: [["a"]],
      [LOOKED_UP]: [["client"]],
    });
  });

  it("writes down each value on the way when several facts lead there", () => {
    const chain = rule(
      "answer",
      [v("x"), v("m")],
      [
        lit("asked", v("x")),
        lit("reads", v("x"), v("o")),
        lit("binds", v("o"), v("d")),
        lit("imports", v("d"), v("m")),
      ],
    );
    expect(
      behind(
        [chain],
        [
          ["reads", ["a", "name"]],
          ["binds", ["name", "client"]],
        ],
      ),
    ).toEqual({
      asked: [["a"]],
      [LOOKED_UP]: expect.arrayContaining([["name"], ["client"]]),
    });
  });

  it("writes down a value that a fact stated later could rule out", () => {
    const unless = rule(
      "answer",
      [v("x")],
      [
        lit("asked", v("x")),
        lit("reads", v("x"), v("o")),
        notStated("hidden", v("o")),
      ],
    );
    expect(behind([unless], [["reads", ["a", "client"]]])).toEqual({
      asked: [["a"]],
      answer: [["a"]],
      [LOOKED_UP]: [["client"]],
    });
  });

  it("adds nothing for a value the question's own rows have", () => {
    const direct = rule(
      "answer",
      [v("x"), v("m")],
      [lit("asked", v("x")), lit("imports", v("x"), v("m"))],
    );
    const program = deriveOnDemand([direct], ["answer"]);

    expect(notingLookups(program, ASKING).rules).toEqual(program.rules);
  });

  it("adds one rule for rules that start the same way, whatever they call their variables", () => {
    const exported = rule(
      "answer",
      [v("y"), v("n")],
      [
        lit("asked", v("y")),
        lit("reads", v("y"), v("p")),
        lit("exports", v("p"), v("n")),
      ],
    );
    const program = deriveOnDemand([...MEMBER, exported], ["answer"]);
    const added = notingLookups(program, ASKING).rules.slice(
      program.rules.length,
    );

    expect(added).toEqual([
      rule(
        LOOKED_UP,
        [v("o")],
        [lit("asked", v("x")), lit("reads", v("x"), v("o"))],
      ),
    ]);
  });

  it("adds nothing for a value the rewrite asks about anyway", () => {
    const origin = rule(
      "origin",
      [v("o"), v("m")],
      [lit("imports", v("o"), v("m"))],
    );
    const through = rule(
      "answer",
      [v("x"), v("m")],
      [
        lit("asked", v("x")),
        lit("reads", v("x"), v("o")),
        lit("origin", v("o"), v("m")),
      ],
    );
    const program = deriveOnDemand(
      [...MEMBER, origin, through],
      ["answer", "origin"],
    );

    expect(program.demands.map(({ demand }) => demand)).not.toEqual([]);
    expect(notingLookups(program, ASKING).rules).toEqual(program.rules);
  });

  it("gives the same program for the same rules, whose rows are cleared with a question's", () => {
    const program = deriveOnDemand(MEMBER, ["answer"]);
    const noting = notingLookups(program, ASKING);

    expect(notingLookups(program, ASKING)).toBe(noting);
    expect(noting.demandDriven).toContain(LOOKED_UP);
    expect(program.demandDriven).not.toContain(LOOKED_UP);
  });
});
