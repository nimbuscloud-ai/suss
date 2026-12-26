import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { NameValues, valuesAtRead, type WrittenPoint } from "./stated.js";

const at = (start: number): string => `/a.ts:${start}-${start + 1}`;

const VALUE: WrittenPoint = {
  isStated: true,
  placeholder: false,
  construction: null,
};
const PLACEHOLDER: WrittenPoint = { ...VALUE, placeholder: true };
const UNSTATED: WrittenPoint = { ...VALUE, isStated: false };
const built = (construction: string): WrittenPoint => ({
  ...VALUE,
  construction,
});

/** A database with what is stated for the read `r`, from what its point is and what each write gives. */
function stated(
  point: string | null,
  joins: Record<string, string[]>,
  writes: Record<string, WrittenPoint>,
): Database {
  const db = new Database();
  const values = new NameValues(
    {
      reads: new Map([["r", point]]),
      joins: new Map(Object.entries(joins)),
    },
    {
      describe: (write) => writes[write] as WrittenPoint,
      valueOf: (write) => `value of ${write}`,
    },
  );
  values.stateRead(db, "r", "site");
  return db;
}

function factsFor(...given: Parameters<typeof stated>): string[] {
  const db = stated(...given);
  return db
    .relationNames()
    .flatMap((relation) =>
      db.facts(relation).map((row) => `${relation} ${row.join(", ")}`),
    )
    .sort();
}

describe("valuesAtRead", () => {
  const valuesAt = (...given: Parameters<typeof stated>) => {
    const db = stated(...given);
    db.add("readsName", ["site", "name"]);
    return valuesAtRead(db, "site").sort();
  };

  it("gives the value of the one write that reaches the read", () => {
    expect(valuesAt(at(1), {}, { [at(1)]: VALUE })).toEqual([
      `value of ${at(1)}`,
    ]);
  });

  it("goes through every join on the way, and has null for a write without a value", () => {
    expect(
      valuesAt(
        "/a.ts:join2",
        {
          "/a.ts:join1": [at(2), at(3)],
          "/a.ts:join2": [at(1), "/a.ts:join1"],
        },
        { [at(1)]: VALUE, [at(2)]: VALUE, [at(3)]: UNSTATED },
      ),
    ).toEqual([null, `value of ${at(1)}`, `value of ${at(2)}`]);
    expect(valuesAt(at(1), {}, { [at(1)]: UNSTATED })).toEqual([null]);
  });

  it("gives nothing for a name whose reads share one key", () => {
    const db = stated(at(1), {}, { [at(1)]: VALUE });
    expect(valuesAtRead(db, "site")).toEqual([]);
  });
});

describe("NameValues", () => {
  it("binds a read to the value of the one write that reaches it", () => {
    expect(factsFor(at(1), {}, { [at(1)]: VALUE })).toEqual([
      `binds site, value of ${at(1)}`,
    ]);
  });

  it("states every read under its own key, and the join of two reads once", () => {
    const values = new NameValues(
      {
        reads: new Map([
          ["r1", "join"],
          ["r2", "join"],
        ]),
        joins: new Map([["join", [at(1), at(2)]]]),
      },
      { describe: () => VALUE, valueOf: (write) => `value of ${write}` },
    );
    const db = new Database();
    values.stateReads(db);

    expect(["r1", "r3"].map((read) => values.isKnown(read))).toEqual([
      true,
      false,
    ]);
    expect(db.facts("binds")).toEqual([
      ["r1", "join"],
      ["r2", "join"],
    ]);
    expect(db.facts("mayHold")).toHaveLength(2);
  });

  it("states nothing for a read no write comes before", () => {
    expect(factsFor(null, {}, {})).toEqual([]);
  });

  it("gives a write without a value a key of its own", () => {
    expect(factsFor(at(1), {}, { [at(1)]: UNSTATED })).toEqual([
      `binds site, ${at(1)}=`,
      `writesUnstated ${at(1)}=`,
    ]);
  });

  it("leads a join to a write without a value when the adapter has facts for it", () => {
    const element = { ...UNSTATED, hasFacts: true };
    expect(
      factsFor(
        "join",
        { join: [at(1), at(2)] },
        { [at(1)]: VALUE, [at(2)]: element },
      ),
    ).toEqual([
      "binds site, join",
      `mayHold join, ${at(2)}=`,
      `mayHold join, value of ${at(1)}`,
      "writesUnstated join",
    ]);
  });

  it("binds a read of several writes to their join", () => {
    expect(
      factsFor(
        "join",
        { join: [at(1), at(2)] },
        { [at(1)]: VALUE, [at(2)]: PLACEHOLDER },
      ),
    ).toEqual([
      "binds site, join",
      `mayHold join, value of ${at(1)}`,
      `mayHold join, value of ${at(2)}`,
      "writesAllStated join",
    ]);
  });

  it("binds a read to the one write that isn't a placeholder", () => {
    expect(
      factsFor(
        "join",
        { join: [at(1), at(2)] },
        { [at(1)]: built("connect()"), [at(2)]: PLACEHOLDER },
      ),
    ).toEqual([`binds site, value of ${at(1)}`]);
  });

  it("keeps each write that builds the same thing, and says which come before the last", () => {
    const joins = { join: [at(3), at(1), at(2)] };
    const same = built("connect()");
    expect(
      factsFor("join", joins, {
        [at(1)]: same,
        [at(2)]: PLACEHOLDER,
        [at(3)]: same,
      }),
    ).toEqual([
      "binds site, join",
      `builtAgain value of ${at(1)}, value of ${at(3)}`,
      `mayHold join, value of ${at(1)}`,
      `mayHold join, value of ${at(2)}`,
      `mayHold join, value of ${at(3)}`,
      "writesAllStated join",
    ]);
    expect(
      factsFor("join", joins, {
        [at(1)]: same,
        [at(2)]: UNSTATED,
        [at(3)]: same,
      }),
    ).toContain("writesUnstated join");
    expect(
      factsFor("join", joins, {
        [at(1)]: same,
        [at(2)]: built("other()"),
        [at(3)]: same,
      }),
    ).toHaveLength(5);
  });

  it("says of every join on the way whether a write behind it has no value", () => {
    expect(
      factsFor(
        "outer",
        { inner: [at(2), at(3)], outer: [at(1), "inner"] },
        { [at(1)]: VALUE, [at(2)]: VALUE, [at(3)]: UNSTATED },
      ),
    ).toEqual([
      "binds site, outer",
      `mayHold inner, value of ${at(2)}`,
      "mayHold outer, inner",
      `mayHold outer, value of ${at(1)}`,
      "writesUnstated inner",
      "writesUnstated outer",
    ]);
  });
});
