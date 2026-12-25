import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { checkFactContract, FACT_CONTRACT_CASES } from "./contract.js";

/** Facts an adapter that satisfies every case would produce. */
function conformingFacts(): Database {
  const db = new Database();
  db.add("paramOf", ["fn:a", "0", "fn:a#loader"]);
  db.add("paramOf", ["fn:b", "0", "fn:b#loader"]);
  db.add("returnsValue", ["fn:a", "fn:a#loader"]);
  db.add("call", ["call:1", "f#build"]);
  db.add("writtenValue", ["call:1"]);
  db.add("objectValue", ["list:1"]);
  db.add("holdsProperty", ["list:1", "0", "f#first"]);
  db.add("holdsProperty", ["list:1", "1", "f#second"]);
  db.add("func", ["fn:a"]);
  db.add("objectValue", ["class:1"]);
  db.add("holdsProperty", ["class:1", "load", "fn:a"]);
  db.add("paramOf", ["class:1", "0", "class:1#source"]);
  db.add("callArg", ["call:1", "0", "f#source"]);
  db.add("exportsAs", ["f.py", "build", "fn:a"]);
  db.add("imports", ["f.py#renamed", "source.py", "value"]);
  db.add("fallbackBranch", ["or:1", "f#cached"]);
  db.add("fallbackBranch", ["or:1", "call:1"]);
  db.add("call", ["call:2", "fn:a#loader"]);
  db.add("makesCall", ["fn:a", "call:2"]);
  db.add("bodyCalls", ["fn:a", "fn:a#loader"]);
  db.add("objectValue", ["class:2"]);
  db.add("extends", ["class:2", "f#Loader"]);
  db.add("binds", ["f#Loader", "class:1"]);
  db.add("extendsNamed", ["class:2", "Loader"]);
  db.add("binds", ["f#job", "call:1"]);
  db.add("storesProperty", ["f#job", "retries", "lit:3", "name"]);
  db.add("objectValue", ["table:1"]);
  db.add("holdsProperty", ["table:1", "created", "f#on_created"]);
  db.add("holdsProperty", ["table:1", "deleted", "f#on_deleted"]);
  db.add("binds", ["f#TABLE", "table:1"]);
  db.add("choosesEntry", ["read:1", "f#TABLE"]);
  db.add("objectValue", ["registry:1"]);
  db.add("binds", ["f#REGISTRY", "registry:1"]);
  db.add("paramOf", ["fn:register", "1", "fn:register#handler"]);
  db.add("holdsUnderKey", ["f#REGISTRY", "fn:register#handler"]);
  db.add("writtenEntryAt", ["list:1", "0", "f#first", "value"]);
  db.add("writtenEntryAt", ["list:1", "1", "f#rest", "spread"]);
  db.add("holdsProperty", ["options:1", "a", "f#first"]);
  db.add("writtenEntryAt", ["options:1", "0", "f#first", "value"]);
  db.add("writtenEntryAt", ["options:1", "1", "f#rest", "spread"]);
  db.add("binds", ["f#id", "call:1"]);
  db.add("partAt", ["path:1", "0", "/users/"]);
  db.add("holeAt", ["path:1", "1", "f#id"]);
  db.add("partAt", ["path:1", "2", "/posts"]);
  db.add("elementOf", ["block:1#user", "fn:a#loader"]);
  db.add("positionOf", ["block:1#at", "block:1#user"]);
  db.add("holdsUnderKey", ["comprehension:1", "block:1#user"]);
  db.add("holdsUnderKey", ["comprehension:1", "block:1#at"]);
  db.add("elementPartOf", ["block:2#name", "fn:a#loader", "0"]);
  db.add("elementPartOf", ["block:2#kind", "fn:a#loader", "1"]);
  db.add("holdsUnderKey", ["comprehension:2", "block:2#name"]);
  db.add("readsProperty", ["callee:where", "call:1", "where"]);
  db.add("call", ["call:where", "callee:where"]);
  db.add("paramOf", ["fn:c", "0", "fn:c#left"]);
  db.add("paramOf", ["fn:c", "1", "fn:c#right"]);
  db.add("compares", ["compare:1", "fn:c#left", "fn:c#right"]);
  db.add("returnsValue", ["fn:c", "compare:1"]);
  for (const [relation, row] of ANY_NUMBER_OF_ARGUMENTS) {
    db.add(relation, row);
  }
  return db;
}

/** A function that takes `*rest` and one that takes `**options`, and each passes them on. */
const ANY_NUMBER_OF_ARGUMENTS: readonly [string, string[]][] = [
  ["holdsProperty", ["fn:d#rest", "0", "fn:d#rest[0]"]],
  ["holdsProperty", ["fn:d#rest", "1", "fn:d#rest[1]"]],
  ["paramOf", ["fn:d", "1", "fn:d#rest[0]"]],
  ["paramOf", ["fn:d", "2", "fn:d#rest[1]"]],
  ["returnsValue", ["fn:d", "read:rest"]],
  ["binds", ["read:rest", "fn:d#rest[1]"]],
  ["callArg", ["call:rest", "1", "fn:d#rest[0]"]],
  ["callArg", ["call:rest", "2", "fn:d#rest[1]"]],
  ["paramRestNamed", ["fn:e", "fn:e#options"]],
  ["holdsProperty", ["fn:e#options", "url", "fn:e#options[url]"]],
  ["paramNamed", ["fn:e", "url", "fn:e#options[url]"]],
  ["returnsValue", ["fn:e", "read:url"]],
  ["binds", ["read:url", "fn:e#options[url]"]],
  ["callSpreadNamed", ["call:options", "fn:e#options"]],
];

/** The same facts less those, for a case that counts every argument or entry. */
function withFixedArguments(db: Database): Database {
  for (const [relation, row] of ANY_NUMBER_OF_ARGUMENTS) {
    db.retract(relation, [row]);
  }
  return db;
}

/** The same facts less the two tables and the object written with a spread, for a case that counts every object or entry. */
function withoutTables(db: Database): Database {
  db.retract("objectValue", [["table:1"], ["registry:1"]]);
  db.retract("holdsProperty", [
    ["table:1", "created", "f#on_created"],
    ["table:1", "deleted", "f#on_deleted"],
    ["options:1", "a", "f#first"],
  ]);
  return db;
}

// Two files, because a case about a value leaving its file needs somewhere
// for it to have come from. The fake adapter below ignores the source anyway.
const everyCase = Object.fromEntries(
  FACT_CONTRACT_CASES.map((c) => [c.name, { "f.py": "", "source.py": "" }]),
);

describe("the fact contract", () => {
  it("passes an adapter that keys everything the way the rules expect", async () => {
    expect(await checkFactContract(everyCase, conformingFacts)).toEqual([]);
  });

  it("catches a table entry written with its quotes, and a read at a computed key with no choice of entry", async () => {
    const quoted = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("holdsProperty", [["table:1", "created", "f#on_created"]]);
      db.add("holdsProperty", ["table:1", '"created"', "f#on_created"]);
      return db;
    });
    expect(quoted.map((f) => f.problem).join(" ")).toContain(
      "written without quotes",
    );

    const unread = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("choosesEntry", [["read:1", "f#TABLE"]]);
      return db;
    });
    expect(unread.map((f) => f.problem).join(" ")).toContain(
      "not written down as choosesEntry",
    );
  });

  it("catches a subscript on a table whose entries are not stated in the order they are written", async () => {
    const subscripted = (entries: boolean) => () => {
      const db = conformingFacts();
      db.retract("choosesEntry", [["read:1", "f#TABLE"]]);
      db.add("choosesWrittenEntry", ["read:1", "f#TABLE"]);
      if (entries) {
        db.add("writtenEntryAt", ["table:1", "0", "f#on_created", "value"]);
      }
      return db;
    };
    expect(await checkFactContract(everyCase, subscripted(true))).toEqual([]);

    const failures = await checkFactContract(everyCase, subscripted(false));
    expect(failures.map((f) => f.problem).join(" ")).toContain(
      "not written down as writtenEntryAt",
    );
  });

  it("catches a read at a computed key whose container leads to no table", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("choosesEntry", [["read:1", "f#TABLE"]]);
      db.add("choosesEntry", ["read:1", "f#OTHER"]);
      return db;
    });
    expect(failures.map((f) => f.problem).join(" ")).toContain(
      "nothing leads from it to the table",
    );
  });

  it("catches a write into a table that is not keyed to it", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("binds", [["f#REGISTRY", "registry:1"]]);
      return db;
    });
    expect(failures.map((f) => f.case)).toContain(
      "a function written into a table under a computed key",
    );
  });

  it("catches two parameters sharing a key", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("paramOf", [["fn:b", "0", "fn:b#loader"]]);
      db.add("paramOf", ["fn:b", "0", "fn:a#loader"]);
      return db;
    });
    expect(failures.map((f) => f.case)).toContain(
      "two functions, one parameter name",
    );
  });

  it("catches a class that is not an object value", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = withoutTables(conformingFacts());
      db.retract("objectValue", [["class:1"], ["class:2"], ["list:1"]]);
      return db;
    });
    expect(failures.map((f) => f.problem).join(" ")).toContain(
      "a class is not an object value",
    );
  });

  it("catches a class containing none of its methods", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("holdsProperty", [["class:1", "load", "fn:a"]]);
      return db;
    });
    expect(failures.map((f) => f.case)).toContain("a class declaring a method");
  });

  it("catches a class containing something that is not the method's node", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("holdsProperty", [["class:1", "load", "fn:a"]]);
      db.add("holdsProperty", ["class:1", "load", "f#load"]);
      return db;
    });
    expect(failures.map((f) => f.problem).join(" ")).toContain(
      "not the node that declares the method",
    );
  });

  it("catches constructor parameters keyed on something other than the class", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("paramOf", [["class:1", "0", "class:1#source"]]);
      db.add("paramOf", ["class:1#ctor", "0", "class:1#source"]);
      return db;
    });
    expect(failures.map((f) => f.problem).join(" ")).toContain(
      "none of its constructor's parameters",
    );
  });

  it("catches a construction written down as something other than a call", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("call", [
        ["call:1", "f#build"],
        ["call:2", "fn:a#loader"],
        ["call:where", "callee:where"],
      ]);
      return db;
    });
    expect(failures.map((f) => f.problem).join(" ")).toContain(
      "not written down as a call",
    );
  });

  it("catches a construction that passes its argument nowhere", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = withFixedArguments(conformingFacts());
      db.retract("callArg", [["call:1", "0", "f#source"]]);
      return db;
    });
    expect(failures.map((f) => f.case)).toContain(
      "a class constructed with an argument",
    );
  });

  it("catches a call that is not a written value", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("writtenValue", [["call:1"]]);
      return db;
    });
    expect(failures.map((f) => f.problem).join(" ")).toContain(
      "not a written value",
    );
  });

  it("catches a call the rules were given a comesTo for", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.add("comesTo", ["call:1", "fn:a"]);
      return db;
    });
    expect(failures.map((f) => f.problem).join(" ")).toContain(
      "withhold on purpose",
    );
  });

  it("catches a sequence that keeps its elements under something other than positions", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = withFixedArguments(conformingFacts());
      db.retract("holdsProperty", [["list:1", "0", "f#first"]]);
      db.add("holdsProperty", ["list:1", "first", "f#first"]);
      return db;
    });
    expect(failures.map((f) => f.case)).toContain("a written-out sequence");
  });

  it("catches a module exporting something other than the declaring node", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("exportsAs", [["f.py", "build", "fn:a"]]);
      db.add("exportsAs", ["f.py", "build", "f.py#build"]);
      return db;
    });
    expect(failures.map((f) => f.case)).toContain("a module exporting a name");
  });

  it("catches a file that reaches nothing another file declares", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("imports", [["f.py#renamed", "source.py", "value"]]);
      return db;
    });
    expect(failures.map((f) => f.case)).toContain(
      "a value another file declares",
    );
  });

  it("accepts a binding straight to a definition in the other file", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("imports", [["f.py#renamed", "source.py", "value"]]);
      db.add("binds", ["f.py#Order", "source.py:0-12"]);
      return db;
    });
    expect(failures).toEqual([]);
  });

  it.each([
    {
      broken: "a body that says nothing about the calls it makes",
      edit: (db: Database) => db.retract("makesCall", [["fn:a", "call:2"]]),
      problem: "never placed in the body",
    },
    {
      broken: "a body call keyed apart from the call",
      edit: (db: Database) => {
        db.retract("makesCall", [["fn:a", "call:2"]]);
        db.add("makesCall", ["fn:a", "f:3-8"]);
      },
      problem: "nothing gives its callee",
    },
    {
      broken: "a body that states the call node rather than its callee",
      edit: (db: Database) => {
        db.retract("bodyCalls", [["fn:a", "fn:a#loader"]]);
        db.add("bodyCalls", ["fn:a", "call:2"]);
      },
      problem: "bodyCalls keys a callee differently from call",
    },
    {
      broken: "a callee that never reaches the parameter",
      edit: (db: Database) => {
        db.retract("call", [["call:2", "fn:a#loader"]]);
        db.retract("bodyCalls", [["fn:a", "fn:a#loader"]]);
        db.add("call", ["call:2", "f#other"]);
        db.add("bodyCalls", ["fn:a", "f#other"]);
      },
      problem: "never unwraps",
    },
  ])("catches $broken", async ({ edit, problem }) => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      edit(db);
      return db;
    });
    expect(failures.map((f) => f.problem).join(" ")).toContain(problem);
  });

  it.each<[string, string, string[], string]>([
    [
      "an entry of the list that is no parameter",
      "paramOf",
      ["fn:d", "2", "fn:d#rest[1]"],
      "an argument never arrives in it",
    ],
    [
      "a read of an entry that leads nowhere",
      "binds",
      ["read:rest", "fn:d#rest[1]"],
      "a read of the second one",
    ],
    [
      "a list passed on without its entries",
      "callArg",
      ["call:rest", "2", "fn:d#rest[1]"],
      "none of its entries as an argument",
    ],
    [
      "a dictionary nobody says takes the other keywords",
      "paramRestNamed",
      ["fn:e", "fn:e#options"],
      "no paramRestNamed row",
    ],
    [
      "an entry of the dictionary that is no parameter",
      "paramNamed",
      ["fn:e", "url", "fn:e#options[url]"],
      "not a parameter under its name",
    ],
    [
      "a read by name that leads nowhere",
      "binds",
      ["read:url", "fn:e#options[url]"],
      "a read of the entry",
    ],
    [
      "a dictionary passed on without a row for it",
      "callSpreadNamed",
      ["call:options", "fn:e#options"],
      "no callSpreadNamed row",
    ],
  ])("catches %s", async (_broken, relation, row, problem) => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract(relation, [row]);
      return db;
    });
    expect(failures.map((f) => f.problem)).toEqual([
      expect.stringContaining(problem),
    ]);
  });

  it("accepts a callee linked to its parameter by binds rather than keyed as it", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("call", [["call:2", "fn:a#loader"]]);
      db.retract("bodyCalls", [["fn:a", "fn:a#loader"]]);
      db.add("call", ["call:2", "read:2"]);
      db.add("bodyCalls", ["fn:a", "read:2"]);
      db.add("binds", ["read:2", "fn:a#loader"]);
      return db;
    });
    expect(failures).toEqual([]);
  });

  it("catches a chained method read off something other than the inner call, and one that is never called", async () => {
    const offName = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("readsProperty", [["callee:where", "call:1", "where"]]);
      db.add("readsProperty", ["callee:where", "f#build", "where"]);
      return db;
    });
    const uncalled = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("call", [["call:where", "callee:where"]]);
      return db;
    });

    expect(offName.map((f) => f.problem)).toEqual([
      expect.stringContaining("off the inner call's key"),
    ]);
    expect(uncalled.map((f) => f.problem)).toEqual([
      expect.stringContaining("is not a call whose callee is that read"),
    ]);
  });

  it("catches a comparison left out, one of something other than the parameters, and one nobody returns", async () => {
    const problemWith = async (
      change: (db: Database) => void,
    ): Promise<string[]> => {
      const failures = await checkFactContract(everyCase, () => {
        const db = conformingFacts();
        change(db);
        return db;
      });
      return failures.map((f) => f.problem);
    };
    const comparison = ["compare:1", "fn:c#left", "fn:c#right"];

    expect(
      await problemWith((db) => db.retract("compares", [comparison])),
    ).toEqual([expect.stringContaining("no compares row")]);
    expect(
      await problemWith((db) => {
        db.retract("compares", [comparison]);
        db.add("compares", ["compare:1", "fn:c#left", "f#other"]);
      }),
    ).toEqual([expect.stringContaining("neither a parameter nor bound")]);
    expect(
      await problemWith((db) =>
        db.retract("returnsValue", [["fn:c", "compare:1"]]),
      ),
    ).toEqual([expect.stringContaining("does not return the comparison")]);
  });

  it("accepts a read linked to its parameter by binds rather than keyed as it", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("returnsValue", [["fn:a", "fn:a#loader"]]);
      db.add("returnsValue", ["fn:a", "read:1"]);
      db.add("binds", ["read:1", "fn:a#loader"]);
      return db;
    });
    expect(failures).toEqual([]);
  });

  it("catches a fallback whose branch is not the value node itself", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("fallbackBranch", [["or:1", "call:1"]]);
      db.add("fallbackBranch", ["or:1", "f#build()"]);
      return db;
    });
    expect(failures.map((f) => f.problem).join(" ")).toContain(
      "cannot continue into the branch",
    );
  });

  it("catches a fallback whose branches are keyed apart", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("fallbackBranch", [["or:1", "f#cached"]]);
      db.add("fallbackBranch", ["or:2", "f#cached"]);
      return db;
    });
    expect(failures.map((f) => f.problem).join(" ")).toContain(
      "keyed under different expressions",
    );
  });

  it("catches a class that extends nothing", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("extends", [["class:2", "f#Loader"]]);
      return db;
    });
    expect(failures.map((f) => f.problem).join(" ")).toContain(
      "no class is written down as extending anything",
    );
  });

  it("catches a base that leads to no class", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("binds", [["f#Loader", "class:1"]]);
      return db;
    });
    expect(failures.map((f) => f.problem).join(" ")).toContain(
      "nothing leads from it to the class it names",
    );
  });

  it("catches a base whose written name is not recorded", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("extendsNamed", [["class:2", "Loader"]]);
      return db;
    });
    expect(failures.map((f) => f.problem).join(" ")).toContain(
      "a pack cannot match a library base",
    );
  });

  it("catches a write through a name that nothing records", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("storesProperty", [["f#job", "retries", "lit:3", "name"]]);
      return db;
    });
    expect(failures.map((f) => f.problem).join(" ")).toContain(
      "a write through a name is not written down as one",
    );
  });

  it("catches a write through a name recorded as a store to the receiver", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("storesProperty", [["f#job", "retries", "lit:3", "name"]]);
      db.add("storesProperty", ["f#job", "retries", "lit:3", "receiver"]);
      return db;
    });
    expect(failures.map((f) => f.case)).toContain(
      "a property written through a name",
    );
  });

  it("catches a write through a name keyed so it leads to no construction", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("binds", [["f#job", "call:1"]]);
      return db;
    });
    expect(failures.map((f) => f.problem).join(" ")).toContain(
      "nothing leads from it to the construction",
    );
  });

  it("accepts a write keyed on a reference that binds to the declaration", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("storesProperty", [["f#job", "retries", "lit:3", "name"]]);
      db.add("binds", ["ref:1", "f#job"]);
      db.add("storesProperty", ["ref:1", "retries", "lit:3", "name"]);
      return db;
    });
    expect(failures).toEqual([]);
  });

  it("says which case has no source rather than passing it", async () => {
    const failures = await checkFactContract({}, conformingFacts);
    expect(failures).toHaveLength(FACT_CONTRACT_CASES.length);
    expect(failures[0]?.problem).toContain("no source supplied");
  });

  it("keeps quiet about a case written down as a known gap", async () => {
    const failures = await checkFactContract(
      everyCase,
      () => {
        const db = conformingFacts();
        db.retract("imports", [["f.py#renamed", "source.py", "value"]]);
        return db;
      },
      {
        known: {
          "a value another file declares": "nothing crosses a file yet",
        },
      },
    );
    expect(failures).toEqual([]);
  });

  it("reports a known gap that has started passing, so the list cannot rot", async () => {
    const failures = await checkFactContract(everyCase, conformingFacts, {
      known: { "a written-out sequence": "not done yet" },
    });
    expect(failures.map((f) => f.problem).join(" ")).toContain(
      "take it off the list",
    );
  });
  it("says what a case needed when the source produced none of it", async () => {
    const failures = await checkFactContract(everyCase, () => new Database());
    expect(failures).toHaveLength(FACT_CONTRACT_CASES.length);
    const problems = failures.map((f) => f.problem).join(" | ");
    expect(problems).toContain("expected two parameters");
    expect(problems).toContain("expected one parameter and one return");
    expect(problems).toContain("expected one call");
    expect(problems).toContain("not an object value");
    expect(problems).toContain("exports nothing");
  });

  it("catches a spread keyed on the spread written in the list rather than on what it unpacks", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("writtenEntryAt", [["list:1", "1", "f#rest", "spread"]]);
      db.add("writtenEntryAt", ["list:1", "1", "f#second", "spread"]);
      return db;
    });
    expect(failures.map((f) => f.case)).toEqual([
      "a list written with a spread",
    ]);
  });

  it("catches a template whose parts are numbered apart from its holes", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("partAt", [["path:1", "2", "/posts"]]);
      db.add("partAt", ["path:1", "1", "/posts"]);
      return db;
    });
    expect(failures.map((f) => f.case)).toEqual([
      "a template string with a hole",
    ]);
  });

  it("catches a loop whose collection leads to no parameter, and a list with no entries stated", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("elementOf", [["block:1#user", "fn:a#loader"]]);
      db.add("elementOf", ["block:1#user", "f#users"]);
      db.retract("writtenEntryAt", [
        ["list:1", "0", "f#first", "value"],
        ["list:1", "1", "f#rest", "spread"],
        ["options:1", "0", "f#first", "value"],
        ["options:1", "1", "f#rest", "spread"],
      ]);
      return db;
    });
    expect(failures.map((f) => f.problem)).toEqual([
      expect.stringContaining("no list or object states its entries"),
      expect.stringContaining("no list or object states its entries"),
      expect.stringContaining("nothing leads from it to the parameter"),
    ]);
  });

  it("catches parts of one element keyed under two collections, and a list with only one part stated", async () => {
    const split = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("elementPartOf", [["block:2#kind", "fn:a#loader", "1"]]);
      db.add("elementPartOf", ["block:2#kind", "f#pairs", "1"]);
      return db;
    });
    expect(split.map((f) => f.problem)).toEqual([
      expect.stringContaining("the two parts name different collections"),
    ]);

    const single = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("elementPartOf", [["block:2#kind", "fn:a#loader", "1"]]);
      return db;
    });
    expect(single.map((f) => f.problem)).toEqual([
      expect.stringContaining("no two names are given parts 0 and 1"),
    ]);
  });

  it("catches a loop variable that no read of it leads to, and a position tied to no element", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = conformingFacts();
      db.retract("holdsUnderKey", [["comprehension:1", "block:1#user"]]);
      db.retract("positionOf", [["block:1#at", "block:1#user"]]);
      db.add("positionOf", ["block:1#at", "block:2#user"]);
      return db;
    });
    expect(failures.map((f) => f.case)).toEqual([
      "a callback given each element of a list",
      "a callback given each position in a list",
    ]);
  });

  it("says a sequence keeps no elements when it is an object with none", async () => {
    const failures = await checkFactContract(everyCase, () => {
      const db = withFixedArguments(withoutTables(conformingFacts()));
      db.retract("holdsProperty", [
        ["list:1", "0", "f#first"],
        ["list:1", "1", "f#second"],
      ]);
      return db;
    });
    expect(failures.map((f) => f.problem).join(" ")).toContain(
      "keeps no elements",
    );
  });
});
