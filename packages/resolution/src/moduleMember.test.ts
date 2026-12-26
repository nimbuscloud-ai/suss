// A member read off a value that leads to a module, fed facts by hand.
// `store` is a file that exports `save`, and `saveFn` is that function.

import { describe, expect, it } from "vitest";

import { evaluate, proofOf, witnesses } from "@suss/datalog";

import { explainResolutionProof } from "./explain.js";
import {
  databaseOf,
  type Fact,
  functionFacts,
  stateCallsOutsideTests,
} from "./handWrittenFacts.js";
import { RESOLUTION_RULES, WHOLE_EXPORT_NAME } from "./index.js";

const STORE: Fact[] = [
  ...functionFacts("saveFn"),
  ["exportsAs", "store", "save", "saveFn"],
];

/** `read` is `lib.save`. */
const READ: Fact[] = [["readsProperty", "read", "lib", "save"]];

/** `store` sets `module.exports` to one value, and its members beside it. */
const HAS_WHOLE: Fact = ["exportsAs", "store", WHOLE_EXPORT_NAME, "whole"];

function functionsBehind(value: string, facts: readonly Fact[]): string[] {
  const db = databaseOf(facts);
  stateCallsOutsideTests(db);
  return evaluate(db, RESOLUTION_RULES)
    .facts("resolves")
    .filter(([from]) => from === value)
    .map(([, to]) => String(to));
}

describe("a member read off a value that leads to a module", () => {
  it("is what the module exports, through a variable set to the import", () => {
    expect(
      functionsBehind("read", [
        ...STORE,
        ...READ,
        ["binds", "lib", "loaded"],
        ["imports", "loaded", "store", "*"],
      ]),
    ).toEqual(["saveFn"]);
  });

  it("is what the module exports, in a callback given to then", () => {
    expect(
      functionsBehind("read", [
        ...STORE,
        ...READ,
        ["imports", "loaded", "store", "*"],
        ["readsProperty", "then", "loaded", "then"],
        ["call", "chained", "then"],
        ["callArg", "chained", "0", "callback"],
        ["paramOf", "callback", "0", "lib"],
      ]),
    ).toEqual(["saveFn"]);
  });

  it.each<[string, Fact[]]>([
    ["the import itself", [["imports", "lib", "store", "default"]]],
    [
      "a name for the import",
      [
        ["binds", "lib", "imported"],
        ["imports", "imported", "store", "default"],
      ],
    ],
  ])("is an export written beside module.exports, off %s", (_name, facts) => {
    expect(
      functionsBehind("read", [...STORE, ...READ, HAS_WHOLE, ...facts]),
    ).toEqual(["saveFn"]);
  });

  it("isn't an export of an ES module, off its default import", () => {
    expect(
      functionsBehind("read", [
        ...STORE,
        ...READ,
        ["imports", "lib", "store", "default"],
      ]),
    ).toEqual([]);
  });

  it("is explained by the module the value leads to", () => {
    const db = databaseOf([
      ...STORE,
      ...READ,
      ["binds", "lib", "loaded"],
      ["imports", "loaded", "all", "*"],
      ["reExportsAll", "all", "store"],
    ]);
    stateCallsOutsideTests(db);
    evaluate(db, RESOLUTION_RULES, witnesses);

    const proof = proofOf(db, "resolves", ["read", "saveFn"]);
    const explained = explainResolutionProof(proof, { describe: String });
    expect(
      explained?.steps.map(({ reason, notes }) => ({ reason, notes })),
    ).toMatchInlineSnapshot(`
        [
          {
            "notes": [
              "all forwards everything store exports",
            ],
            "reason": "read reads save off lib, which is the module all, and all exports saveFn under that name",
          },
        ]
      `);
  });
});
