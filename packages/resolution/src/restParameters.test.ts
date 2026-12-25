// Which argument a caller passes for one entry of `*args` or `**options`,
// asked through the rules that pair any argument with its parameter.

import { describe, expect, it } from "vitest";

import { Database, evaluate, lit, rule, variable } from "@suss/datalog";

import { stateCallsOutsideTests } from "./handWrittenFacts.js";
import {
  addNamedRestEntry,
  addNamedRestRows,
  addRestParameterRows,
  addSpreadRestRows,
  RESOLUTION_RULES,
  REST_ENTRIES,
  restEntryKey,
  restEntryKeys,
  restOfEntry,
} from "./index.js";

import type { AddRow } from "./valuePositions.js";

const v = variable;

const PROGRAM = [
  ...RESOLUTION_RULES,
  rule(
    "given",
    [v("p"), v("a")],
    [lit("passesArgument", v("r"), v("p"), v("a"))],
  ),
];

/** A call of `f` for each list of rows, and what the rules say arrives at `parameter`. */
function givenTo(
  parameter: string,
  state: (add: AddRow) => void,
): readonly unknown[] {
  const db = new Database();
  const add: AddRow = (relation, row) => {
    db.add(relation, row);
  };
  for (const f of ["send", "read"]) {
    add("func", [f]);
    add("binds", [`${f}Ref`, f]);
  }
  state(add);
  stateCallsOutsideTests(db);
  evaluate(db, PROGRAM);
  return db
    .facts("given")
    .filter(([p]) => p === parameter)
    .map(([, argument]) => argument);
}

describe("a parameter that takes any number of arguments", () => {
  const args = { key: "send#args", position: 1 };

  it("gets the argument at each position from its own on", () => {
    const passed = (entry: number) =>
      givenTo(restEntryKey(args.key, entry), (add) => {
        addRestParameterRows(add, "send", args);
        add("call", ["r", "sendRef"]);
        for (const [at, x] of ["a", "b", "c"].entries()) {
          add("callArg", ["r", String(at), x]);
        }
      });
    expect([0, 1, 2].map(passed)).toEqual([["b"], ["c"], []]);
  });

  it("passes its entries on from the position of the spread", () => {
    expect(
      givenTo("read#url", (add) => {
        addRestParameterRows(add, "send", args);
        add("paramOf", ["read", "1", "read#url"]);
        add("call", ["r", "readRef"]);
        addSpreadRestRows(add, "r", { key: args.key, position: 1 });
      }),
    ).toEqual([restEntryKey(args.key, 0)]);
  });
});

describe("a parameter that takes any keyword", () => {
  const passesUrl = (add: AddRow) => {
    add("call", ["r", "sendRef"]);
    add("callKeywordArg", ["r", "url", "x"]);
  };

  it("gets the keyword argument of each name the function reads", () => {
    expect(
      givenTo(restEntryKey("send#options", "url"), (add) => {
        addNamedRestRows(add, "send", "send#options", ["url", "verb"]);
        passesUrl(add);
      }),
    ).toEqual(["x"]);
  });

  it("gets one the function doesn't read once somebody asks for it", () => {
    const asked = (names: readonly string[]) =>
      givenTo(restEntryKey("send#options", "url"), (add) => {
        addNamedRestRows(add, "send", "send#options", []);
        for (const name of names) {
          addNamedRestEntry(add, "send", "send#options", name);
        }
        passesUrl(add);
      });
    expect([asked([]), asked(["url"])]).toEqual([[], ["x"]]);
  });
});

describe("the key of an entry", () => {
  it("leads back to the parameter it's an entry of", () => {
    const keys = [...restEntryKeys("f.py:1-9#args"), "f.py:1-9#options[url]"];
    expect(keys).toHaveLength(REST_ENTRIES + 1);
    expect(new Set(keys.map(restOfEntry))).toEqual(
      new Set(["f.py:1-9#args", "f.py:1-9#options"]),
    );
  });

  it("isn't mistaken for a file whose path has brackets", () => {
    expect(restOfEntry("pages/[id].ts:3-9")).toBeNull();
  });
});
