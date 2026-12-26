// A helper that gives back a query on the relation it is given, fed facts
// by hand. `Log` is a model, and a pack says that `where` and `order` on a
// model give back one of it.

import { describe, expect, it } from "vitest";

import { Database, evaluate, proofOf, witnesses } from "@suss/datalog";

import { explainResolutionProof } from "./explain.js";
import { stateCallsOutsideTests } from "./handWrittenFacts.js";
import { RESOLUTION_RULES } from "./index.js";

type Fact = [string, ...string[]];

const MODEL: Fact[] = [
  ["objectValue", "Log"],
  ["extendsNamed", "Log", "ActiveRecord::Base"],
  ["givesBackOne", "ActiveRecord::Base", "where"],
  ["givesBackOne", "ActiveRecord::Base", "order"],
];

/** `call` is `receiver.method(...)`. */
const callOf = (call: string, receiver: string, method: string): Fact[] => [
  ["readsProperty", `${call} callee`, receiver, method],
  ["call", call, `${call} callee`],
];

/** `def name(logs)`, which ends on `returned`. */
const helper = (name: string, returned: string): Fact[] => [
  ["func", name],
  ["paramOf", name, "0", `${name} logs`],
  ["paramNamed", name, "logs", `${name} logs`],
  ["returnsValue", name, returned],
];

/** `call` is `name(...)`, without its argument. */
const helperCall = (call: string, name: string): Fact[] => [
  ["binds", `${call} callee`, name],
  ["call", call, `${call} callee`],
];

const LOG_GIVEN: Fact[] = [
  ...helperCall("result", "helper"),
  ["callArg", "result", "0", "Log"],
];

function databaseOf(facts: readonly Fact[]): Database {
  const db = new Database();
  for (const [name, ...tuple] of facts) {
    db.add(name, tuple);
  }
  stateCallsOutsideTests(db);
  return db;
}

function comesTo(facts: readonly Fact[], value: string): string[] {
  return evaluate(databaseOf(facts), RESOLUTION_RULES)
    .facts("comesTo")
    .filter(([from]) => from === value)
    .map(([, to]) => String(to));
}

describe("a helper that gives back a query on its parameter", () => {
  it.each<[string, Fact[]]>([
    [
      "one method",
      [
        ...helper("helper", "open"),
        ...callOf("open", "helper logs", "where"),
        ...LOG_GIVEN,
      ],
    ],
    [
      "a chain of methods, through a name",
      [
        ...helper("helper", "sorted"),
        ...callOf("open", "helper logs", "where"),
        ["binds", "kept", "open"],
        ...callOf("sorted", "kept", "order"),
        ...LOG_GIVEN,
      ],
    ],
    [
      "one of two paths, with the parameter itself on the other",
      [
        ...helper("helper", "open"),
        ["returnsValue", "helper", "helper logs"],
        ...callOf("open", "helper logs", "where"),
        ...LOG_GIVEN,
      ],
    ],
    [
      "one arm of a conditional",
      [
        ...helper("helper", "either"),
        ["conditionalBranch", "either", "open"],
        ...callOf("open", "helper logs", "where"),
        ...LOG_GIVEN,
      ],
    ],
    [
      "the parameter itself in one arm, beside a method no pack declares",
      [
        ...helper("helper", "either"),
        ["conditionalBranch", "either", "helper logs"],
        ["conditionalBranch", "either", "recent"],
        ...callOf("recent", "helper logs", "recent"),
        ...LOG_GIVEN,
      ],
    ],
    [
      "another helper's query on the parameter",
      [
        ...helper("inner", "open"),
        ...callOf("open", "inner logs", "where"),
        ...helper("helper", "handed on"),
        ...helperCall("handed on", "inner"),
        ["callArg", "handed on", "0", "helper logs"],
        ...LOG_GIVEN,
      ],
    ],
    [
      "one method, with the argument given by name",
      [
        ...helper("helper", "open"),
        ...callOf("open", "helper logs", "where"),
        ...helperCall("result", "helper"),
        ["callKeywordArg", "result", "logs", "Log"],
      ],
    ],
    [
      "one method, with the helper a method of the caller's own class",
      [
        ...helper("helper", "open"),
        ...callOf("open", "helper logs", "where"),
        ["objectValue", "LogsController"],
        ["holdsProperty", "LogsController", "filter_logs", "helper"],
        ["binds", "self", "LogsController"],
        ...callOf("result", "self", "filter_logs"),
        ["callArg", "result", "0", "Log"],
      ],
    ],
    [
      "one method, and the caller queries the result again",
      [
        ...helper("helper", "open"),
        ...callOf("open", "helper logs", "where"),
        ...helperCall("given back", "helper"),
        ["callArg", "given back", "0", "Log"],
        ...callOf("result", "given back", "order"),
      ],
    ],
  ])("is one of the argument's class for %s", (_, facts) => {
    expect(comesTo([...MODEL, ...facts], "result")).toEqual(["Log"]);
  });

  it.each<[string, Fact[]]>([
    [
      "a method no pack declares",
      [
        ...helper("helper", "names"),
        ...callOf("names", "helper logs", "pluck"),
        ...LOG_GIVEN,
      ],
    ],
    [
      "a class that isn't under the pack's base",
      [
        ...helper("helper", "open"),
        ...callOf("open", "helper logs", "where"),
        ["objectValue", "Basket"],
        ...helperCall("result", "helper"),
        ["callArg", "result", "0", "Basket"],
      ],
    ],
    [
      "a query on something other than the parameter",
      [
        ...helper("helper", "open"),
        ...callOf("open", "elsewhere", "where"),
        ...LOG_GIVEN,
      ],
    ],
  ])("says nothing about %s", (_, facts) => {
    expect(comesTo([...MODEL, ...facts], "result")).toEqual([]);
  });

  it("keeps two callers of one helper apart", () => {
    const facts: Fact[] = [
      ...MODEL,
      ["objectValue", "Order"],
      ["extendsNamed", "Order", "ActiveRecord::Base"],
      ...helper("helper", "open"),
      ...callOf("open", "helper logs", "where"),
      ...LOG_GIVEN,
      ...helperCall("orders", "helper"),
      ["callArg", "orders", "0", "Order"],
    ];

    expect(comesTo(facts, "result")).toEqual(["Log"]);
    expect(comesTo(facts, "orders")).toEqual(["Order"]);
  });

  it("explains the step and what it rests on", () => {
    const db = databaseOf([
      ...MODEL,
      ...helper("helper", "open"),
      ...callOf("open", "helper logs", "where"),
      ...LOG_GIVEN,
    ]);
    evaluate(db, RESOLUTION_RULES, witnesses);

    const explained = explainResolutionProof(
      proofOf(db, "comesTo", ["result", "Log"]),
      { describe: String },
    );

    expect(explained?.steps.map(({ reason }) => reason)).toEqual([
      "result calls a function that gives back a query on Log, which is one of Log",
    ]);
    expect(explained?.assumptions).toEqual([
      "a pack declares that the methods the function calls on a class extending ActiveRecord::Base give back one of that class",
    ]);
  });
});
