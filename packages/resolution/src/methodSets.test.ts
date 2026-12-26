// Which type a method comes from when several of the types another one
// embeds or extends have it, over facts written by hand.

import { describe, expect, it } from "vitest";

import { databaseOf } from "./handWrittenFacts.js";
import {
  askResolution,
  resolvedFunctions,
  stateImplementations,
} from "./index.js";

import type { Fact } from "./handWrittenFacts.js";

function typed(type: string, ...methods: readonly string[]): Fact[] {
  return [
    ["objectValue", type],
    ...methods.flatMap((name): Fact[] => [
      ["holdsProperty", type, name, `${type}.${name}`],
      ["func", `${type}.${name}`],
      ["paramCount", `${type}.${name}`, "0"],
    ]),
  ];
}

function interfaceOf(name: string, ...methods: readonly string[]): Fact[] {
  return [
    ["interfaceType", name],
    ...typed(name, ...methods).filter(([relation]) => relation !== "func"),
  ];
}

function extending(type: string, base: string): Fact[] {
  return [
    ["extends", type, `${type}:${base}`],
    ["extendsNamed", type, base],
    ["binds", `${type}:${base}`, base],
  ];
}

/** `type Server struct{ Store }`: `base` is a field as well as a base. */
function embedding(type: string, base: string): Fact[] {
  return [
    ...extending(type, base),
    ["embeds", type, `${type}:${base}`],
    ["holdsProperty", type, base, `${type}.${base}`],
    ["instanceOf", `${type}.${base}`, `${type}:${base}`],
  ];
}

/** What reading `Run` off a value of this type comes to. */
function runOn(type: string, ...groups: readonly (readonly Fact[])[]) {
  const db = databaseOf([
    ...groups.flat(),
    ["instanceOf", "value", type],
    ["readsProperty", "read", "value", "Run"],
  ]);
  stateImplementations(db);
  askResolution(db, ["read"]);
  return resolvedFunctions(db, "read");
}

const BOTH = [
  typed("Deep", "Run"),
  typed("Mid"),
  embedding("Mid", "Deep"),
  typed("Near", "Run"),
  typed("Both"),
  embedding("Both", "Mid"),
  embedding("Both", "Near"),
];

describe("a method that several embedded types have", () => {
  it("is the one from the fewest steps away", () => {
    expect(runOn("Both", ...BOTH)).toEqual(["Near.Run"]);
    expect(runOn("Mid", ...BOTH)).toEqual(["Deep.Run"]);
  });

  it("is still that one for a type that embeds the one with both", () => {
    expect(
      runOn("Outer", ...BOTH, typed("Outer"), embedding("Outer", "Both")),
    ).toEqual(["Near.Run"]);
  });

  it("may be either when both are as far away", () => {
    expect(
      runOn(
        "Even",
        typed("Even"),
        ...["Left", "Right"].flatMap((base) => [
          typed(base, "Run"),
          embedding("Even", base),
        ]),
      ),
    ).toEqual(["Left.Run", "Right.Run"]);
  });
});

describe("a method an embedded interface has", () => {
  const STORE = [
    interfaceOf("Store", "Run"),
    typed("Pg", "Run"),
    typed("Server"),
    embedding("Server", "Store"),
  ];

  it("is the method of the one type that implements the interface", () => {
    expect(runOn("Server", ...STORE)).toEqual(["Pg.Run"]);
  });

  it("is not that one when the type has a method of its own", () => {
    expect(runOn("Server", ...STORE, typed("Server", "Run"))).toEqual([
      "Server.Run",
    ]);
  });

  it("is not that one when a library type nearer has it", () => {
    const outer = [
      typed("Outer"),
      embedding("Outer", "Server"),
      [
        ["extends", "Outer", "buffer"],
        ["extendsNamed", "Outer", "bytes.Buffer"],
        ["embeds", "Outer", "buffer"],
        ["libraryType", "buffer"],
      ] satisfies Fact[],
    ];

    expect(runOn("Outer", ...STORE, ...outer)).toEqual(["Pg.Run"]);
    expect(
      runOn("Outer", ...STORE, ...outer, [
        ["libraryMethod", "buffer", "Run", "0"],
      ]),
    ).toEqual([]);
  });

  it("is a trait's default body when a type implements the trait and doesn't embed it", () => {
    const trait = [
      ...interfaceOf("Trait", "Run"),
      ["func", "Trait.Run"] satisfies Fact,
    ];

    expect(
      runOn(
        "One",
        trait,
        typed("One"),
        extending("One", "Trait"),
        typed("Two", "Run"),
        extending("Two", "Trait"),
      ),
    ).toEqual(["Trait.Run"]);
  });
});
