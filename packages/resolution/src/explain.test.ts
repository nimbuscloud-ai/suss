// The renderer over witness proofs: run the resolution rules on a
// small fact base, reconstruct one answer's proof, and check the chain
// comes out as the sentences a person would accept.

import { describe, expect, it } from "vitest";

import {
  Database,
  evaluate,
  lit,
  proofOf,
  rule,
  variable as v,
  witnesses,
} from "@suss/datalog";

import { explainResolutionProof, renderExplanation } from "./explain.js";
import { stateCallsOutsideTests } from "./handWrittenFacts.js";
import { RESOLUTION_RULES, VALUE_STEP } from "./index.js";

import type { Atom } from "@suss/datalog";

function evaluated(facts: Array<[string, ...string[]]>): Database {
  const db = new Database();
  for (const [name, ...tuple] of facts) {
    db.add(name, tuple);
  }
  stateCallsOutsideTests(db);
  evaluate(db, RESOLUTION_RULES, witnesses);
  return db;
}

const say = (atom: Atom): string => String(atom);

describe("explainResolutionProof", () => {
  it("renders an import chain as one hop per step", () => {
    const db = evaluated([
      ["func", "handlerFn"],
      ["exportsAs", "lib", "handler", "handlerFn"],
      ["imports", "h", "lib", "handler"],
      ["binds", "x", "h"],
    ]);

    const proof = proofOf(db, "resolves", ["x", "handlerFn"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained).not.toBeNull();
    expect(explained?.atoms).toEqual(["x", "h", "handlerFn"]);
    expect(explained?.steps.map((step) => step.rule)).toEqual([
      "alias",
      "import",
    ]);
    expect(explained?.steps[0].reason).toBe("x is declared as h");
    expect(explained?.steps[1].reason).toBe(
      "h is imported from lib under the name handler",
    );
    expect(explained?.truncated).toBe(false);
  });

  it("says a fallback hop as the branch that resolves", () => {
    const db = evaluated([
      ["func", "builtFn"],
      ["binds", "client", "orExpr"],
      ["fallbackBranch", "orExpr", "globalRead"],
      ["fallbackBranch", "orExpr", "builtFn"],
    ]);

    const proof = proofOf(db, "resolves", ["client", "builtFn"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps.map((step) => step.rule)).toEqual([
      "alias",
      "fallback",
    ]);
    expect(explained?.steps[1].reason).toBe(
      "orExpr is a fallback expression, and builtFn is the branch that resolves",
    );
  });

  it("says a two-way name once per write, with the ordering called out", () => {
    const db = evaluated([
      ["func", "devFn"],
      ["func", "prodFn"],
      ["mayHold", "panel", "devFn"],
      ["mayHold", "panel", "prodFn"],
      ["writesAllStated", "panel"],
    ]);

    const toDev = explainResolutionProof(
      proofOf(db, "resolves", ["panel", "devFn"]),
      { describe: say },
    );
    const toProd = explainResolutionProof(
      proofOf(db, "resolves", ["panel", "prodFn"]),
      { describe: say },
    );

    expect(toDev?.steps.map((step) => step.rule)).toEqual([
      "one of several writes",
    ]);
    expect(toDev?.steps[0].reason).toBe(
      "panel is written more than once, and one of those writes makes it devFn",
    );
    expect(toProd?.steps[0].reason).toBe(
      "panel is written more than once, and one of those writes makes it prodFn",
    );
    expect(toDev?.assumptions).toEqual([
      "nothing says which write to panel ran last, so every write it has is a possible value",
    ]);
  });

  it("says which barrels forwarded a re-exported name", () => {
    const db = evaluated([
      ["func", "daoFn"],
      ["exportsAs", "inner", "dao", "daoFn"],
      ["reExports", "barrel", "dao", "inner", "dao"],
      ["imports", "d", "barrel", "dao"],
    ]);

    const proof = proofOf(db, "resolves", ["d", "daoFn"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps).toHaveLength(1);
    expect(explained?.steps[0].notes).toEqual([
      "barrel takes dao from inner, where it is called dao",
    ]);
  });

  it("renders a factory unwrap with the factory's own chain inline", () => {
    // const wrapped = makeHandler(inner), where makeHandler is imported
    // and returns a function that calls its parameter.
    const db = evaluated([
      ["func", "factoryFn"],
      ["func", "returnedFn"],
      ["func", "innerFn"],
      ["paramOf", "factoryFn", "0", "param"],
      ["returnsValue", "factoryFn", "returnedFn"],
      ["binds", "callInside", "param"],
      ["bodyCalls", "returnedFn", "callInside"],
      ["exportsAs", "lib", "makeHandler", "factoryFn"],
      ["imports", "mk", "lib", "makeHandler"],
      ["call", "wrapped", "mk"],
      ["callArg", "wrapped", "0", "innerFn"],
      ["binds", "h", "wrapped"],
    ]);

    const proof = proofOf(db, "resolves", ["h", "innerFn"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.atoms).toEqual(["h", "wrapped", "innerFn"]);
    const unwrap = explained?.steps[1];
    expect(unwrap?.rule).toBe("factory unwrap");
    expect(unwrap?.reason).toBe(
      "wrapped calls factoryFn, a factory that passes its argument through, so it comes down to innerFn",
    );
    // The factory arrived through an import, and that chain shows
    // under the hop rather than vanishing into it.
    expect(unwrap?.notes).toContain(
      "mk is imported from lib under the name makeHandler",
    );
  });

  it("surfaces a pack-declared wrapper as an assumption", () => {
    const db = evaluated([
      ["func", "innerFn"],
      ["unwrapsByName", "tracing", "withTracing", "0"],
      ["call", "wrapped", "callee"],
      ["imports", "callee", "tracing", "withTracing"],
      ["callArg", "wrapped", "0", "innerFn"],
      ["binds", "h", "wrapped"],
    ]);

    const proof = proofOf(db, "resolves", ["h", "innerFn"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps[1]?.reason).toBe(
      "wrapped calls withTracing from tracing, which passes argument 0 through, so it comes down to innerFn",
    );
    expect(explained?.assumptions).toEqual([
      "withTracing from tracing passes argument 0 through to its result, as a pack or the language adapter declares",
    ]);
    const lines = renderExplanation(explained!, say);
    expect(lines).toContain(
      "  assuming withTracing from tracing passes argument 0 through to its result, as a pack or the language adapter declares",
    );
  });

  it("surfaces a wrapper that is called on what a call of it returned", () => {
    const db = evaluated([
      ["func", "innerFn"],
      ["unwrapsWhenCalled", "tracing", "traced", "0"],
      ["call", "configured", "callee"],
      ["imports", "callee", "tracing", "traced"],
      ["call", "wrapped", "configured"],
      ["callArg", "wrapped", "0", "innerFn"],
    ]);

    // `traced(options)(innerFn)`
    const proof = proofOf(db, "resolves", ["wrapped", "innerFn"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps[0]?.reason).toBe(
      "wrapped calls what traced from tracing returned, which passes argument 0 through, so it comes down to innerFn",
    );
    expect(explained?.assumptions).toEqual([
      "what traced from tracing returns passes argument 0 through to its result, as a pack or the language adapter declares",
    ]);
  });

  it("says a call hands back its receiver, as the language declares", () => {
    const db = evaluated([
      ["func", "handle"],
      ["returnsReceiver", "bind"],
      ["readsProperty", "bindCallee", "handle", "bind"],
      ["call", "bound", "bindCallee"],
      ["binds", "h", "bound"],
    ]);

    const proof = proofOf(db, "resolves", ["h", "handle"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps.map((step) => step.rule)).toEqual([
      "alias",
      "returns its receiver",
    ]);
    expect(explained?.steps[1]?.reason).toBe(
      "bound calls bind on handle, which hands back what it was called on",
    );
    expect(explained?.assumptions).toEqual([
      "bind hands back the object it is called on, as the language adapter declares",
    ]);
  });

  it("surfaces a pack-declared finder as an assumption", () => {
    const db = evaluated([
      ["objectValue", "Account"],
      ["extendsNamed", "Account", "ActiveRecord::Base"],
      ["binds", "AccountRef", "Account"],
      ["givesBackOne", "ActiveRecord::Base", "find"],
      ["readsProperty", "findCallee", "AccountRef", "find"],
      ["call", "found", "findCallee"],
    ]);

    const proof = proofOf(db, "comesTo", ["found", "Account"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps.map((step) => step.rule)).toEqual([
      "declared finder",
    ]);
    expect(explained?.steps[0].reason).toBe(
      "found calls find on Account, which gives back one of it",
    );
    expect(explained?.assumptions).toEqual([
      "a pack declares that find on a class extending ActiveRecord::Base gives back one of that class",
    ]);
  });

  it("says which arm of a conditional gives the instance", () => {
    const db = evaluated([
      ["objectValue", "Account"],
      ["binds", "AccountRef", "Account"],
      ["call", "made", "AccountRef"],
      ["conditionalBranch", "either", "made"],
    ]);

    const proof = proofOf(db, "comesTo", ["either", "Account"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps).toEqual([
      expect.objectContaining({
        rule: "instance in one arm",
        reason:
          "either is a conditional, and one arm of it, made, gives an instance of Account",
        notes: ["made makes an instance of Account"],
      }),
    ]);
  });

  it("surfaces a class-declared finder such as a scope as an assumption", () => {
    const db = evaluated([
      ["objectValue", "Asset"],
      ["binds", "AssetRef", "Asset"],
      ["classGivesBackOne", "Asset", ".ready"],
      ["readsProperty", "readyCallee", "AssetRef", ".ready"],
      ["call", "scoped", "readyCallee"],
    ]);

    const proof = proofOf(db, "comesTo", ["scoped", "Asset"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps.map((step) => step.rule)).toEqual([
      "declared class finder",
    ]);
    expect(explained?.steps[0].reason).toBe(
      "scoped calls .ready on Asset, which gives back one of it",
    );
    expect(explained?.assumptions).toEqual([
      "a class body declaration states that .ready gives back one of the class it is called on",
    ]);
  });

  it("surfaces a pack-declared finder that takes the class as an argument", () => {
    const db = evaluated([
      ["objectValue", "User"],
      ["extendsNamed", "User", "SQLModel"],
      ["binds", "UserRef", "User"],
      ["givesBackOneOfArgument", "SQLModel", "get", "0"],
      ["readsProperty", "getCallee", "session", "get"],
      ["call", "found", "getCallee"],
      ["callArg", "found", "0", "UserRef"],
    ]);

    const proof = proofOf(db, "comesTo", ["found", "User"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps.map((step) => step.rule)).toEqual([
      "declared argument finder",
    ]);
    expect(explained?.steps[0].reason).toBe(
      "found calls get with User at argument 0, which gives back one of it",
    );
    expect(explained?.assumptions).toEqual([
      "a pack declares that get with a class extending SQLModel at argument 0 gives back one of that class",
    ]);
  });

  it("surfaces a pack-declared function called on its own", () => {
    const db = evaluated([
      ["objectValue", "User"],
      ["binds", "UserRef", "User"],
      ["givesBackOneOfImport", "sqlmodel", "select", "0"],
      ["imports", "selectRef", "sqlmodel", "select"],
      ["call", "found", "selectRef"],
      ["callArg", "found", "0", "UserRef"],
    ]);

    const proof = proofOf(db, "comesTo", ["found", "User"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps.map((step) => step.rule)).toEqual([
      "declared import finder",
    ]);
    expect(explained?.steps[0].reason).toBe(
      "found calls select from sqlmodel with User at argument 0, which gives back one of it",
    );
    expect(explained?.assumptions).toEqual([
      "a pack declares that select from sqlmodel gives back one of the class at argument 0",
    ]);
  });

  it("says when the depth cap stopped the walk", () => {
    const facts: Array<[string, ...string[]]> = [["func", "end"]];
    let previous = "end";
    for (let i = 0; i < 10; i++) {
      facts.push(["binds", `n${i}`, previous]);
      previous = `n${i}`;
    }
    const db = evaluated(facts);

    const proof = proofOf(db, "resolves", [previous, "end"], { maxDepth: 4 });
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.truncated).toBe(true);
    const lines = renderExplanation(explained!, say);
    expect(lines[lines.length - 1]).toBe(
      "  the chain goes on past the proof depth cap",
    );
  });

  it("returns null for a fact that was never derived", () => {
    const db = evaluated([["func", "f"]]);
    const proof = proofOf(db, "resolves", ["ghost", "f"]);

    expect(explainResolutionProof(proof, { describe: say })).toBeNull();
  });

  it("returns null for a relation whose proof is not a chain", () => {
    const db = evaluated([["exportsAs", "lib", "n", "f"]]);
    const proof = proofOf(db, "moduleExport", ["lib", "n", "f"]);

    expect(explainResolutionProof(proof, { describe: say })).toBeNull();
  });

  it("says what a rewritten name ends up as", () => {
    const db = evaluated([
      ["func", "second"],
      ["endsHolding", "x", "second"],
    ]);

    const proof = proofOf(db, "resolves", ["x", "second"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps[0].rule).toBe("last write");
    expect(explained?.steps[0].reason).toBe(
      "x is written more than once, and the last write leaves it as second",
    );
  });

  it("says which call put a value in a parameter", () => {
    const db = evaluated([
      ["func", "wrapperFn"],
      ["func", "innerFn"],
      ["paramOf", "wrapperFn", "0", "p"],
      ["binds", "wname", "wrapperFn"],
      ["call", "r", "wname"],
      ["callArg", "r", "0", "innerFn"],
    ]);

    const proof = proofOf(db, "resolves", ["p", "innerFn"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps[0].rule).toBe("argument");
    expect(explained?.steps[0].reason).toBe(
      "p is a parameter of wrapperFn, and a call passes it innerFn",
    );
  });

  it("says which property an expression read, and off what", () => {
    const db = evaluated([
      ["func", "listFn"],
      ["objectValue", "routesObj"],
      ["holdsProperty", "routesObj", "list", "listFn"],
      ["binds", "routes", "routesObj"],
      ["readsProperty", "expr", "routes", "list"],
    ]);

    const proof = proofOf(db, "resolves", ["expr", "listFn"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps[0].rule).toBe("property read");
    expect(explained?.steps[0].reason).toBe(
      "expr reads list off routes, which contains listFn",
    );
  });

  it("says a call makes an instance of its class", () => {
    const db = evaluated([
      ["objectValue", "clsObj"],
      ["binds", "cname", "clsObj"],
      ["call", "r", "cname"],
      ["binds", "x", "r"],
    ]);

    const proof = proofOf(db, "comesTo", ["x", "clsObj"]);
    const explained = explainResolutionProof(proof, { describe: say });

    const instance = explained?.steps.find(
      (step) => step.rule === "class instance",
    );
    expect(instance?.reason).toBe("r makes an instance of clsObj");
    expect(instance?.notes).toContain("cname is declared as clsObj");
  });

  it("says what a call runs and what that returns", () => {
    const db = evaluated([
      ["func", "makerFn"],
      ["func", "returnedFn"],
      ["binds", "mk", "makerFn"],
      ["call", "r", "mk"],
      ["returnsValue", "makerFn", "returnedFn"],
    ]);

    const proof = proofOf(db, "givesBack", ["r", "returnedFn"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps[0].rule).toBe("call result");
    expect(explained?.steps[0].reason).toBe(
      "r runs makerFn, which returns returnedFn",
    );
    expect(explained?.steps[0].notes).toContain("mk is declared as makerFn");
  });

  it("ends a comesFrom chain at the import", () => {
    const db = evaluated([
      ["imports", "h", "some-lib", "handler"],
      ["binds", "x", "h"],
    ]);

    const proof = proofOf(db, "comesFrom", ["x", "some-lib", "handler"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps.map((step) => step.rule)).toEqual([
      "alias",
      "import",
    ]);
    expect(explained?.steps[1].reason).toBe(
      "h is imported from some-lib under the name handler",
    );

    const direct = proofOf(db, "comesFrom", ["h", "some-lib", "handler"]);
    const directExplained = explainResolutionProof(direct, { describe: say });
    expect(directExplained?.steps.map((step) => step.rule)).toEqual(["import"]);
  });

  it("says a member was read off a module imported whole", () => {
    const db = evaluated([
      ["imports", "ns", "some-lib", "*"],
      ["readsProperty", "member", "ns", "handler"],
    ]);

    const proof = proofOf(db, "comesFrom", ["member", "some-lib", "handler"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps.map((step) => step.rule)).toEqual([
      "namespace member",
    ]);
    expect(explained?.steps[0].reason).toBe(
      "member reads handler off some-lib, which is imported whole",
    );
  });

  it("says a member read off a module imported whole steps to what the module exports", () => {
    const db = evaluated([
      ["func", "handlerFn"],
      ["exportsAs", "impl", "handler", "handlerFn"],
      ["reExports", "routes", "handler", "impl", "handler"],
      ["imports", "ns", "routes", "*"],
      ["readsProperty", "member", "ns", "handler"],
    ]);

    const proof = proofOf(db, "resolves", ["member", "handlerFn"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps.map((step) => step.rule)).toEqual([
      "namespace member value",
    ]);
    expect(explained?.steps[0].reason).toBe(
      "member reads handler off ns, which imports routes whole, and routes exports handlerFn under that name",
    );
    expect(explained?.steps[0].notes).toEqual([
      "routes takes handler from impl, where it is called handler",
    ]);
  });

  it("says a barrel forwards everything another module exports", () => {
    const db = evaluated([
      ["func", "daoFn"],
      ["exportsAs", "inner", "dao", "daoFn"],
      ["reExportsAll", "barrel", "inner"],
      ["imports", "d", "barrel", "dao"],
    ]);

    const proof = proofOf(db, "resolves", ["d", "daoFn"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps[0].notes).toEqual([
      "barrel forwards everything inner exports",
    ]);
    const lines = renderExplanation(explained!, say);
    expect(lines).toContain("    barrel forwards everything inner exports");
  });

  it("renders a step rule it has no phrase for by its label", () => {
    const custom = [
      ...RESOLUTION_RULES,
      rule(
        "stepsTo",
        [v("x"), v("y"), VALUE_STEP],
        [lit("customHop", v("x"), v("y"))],
        "custom hop",
      ),
    ];
    const db = new Database();
    db.add("func", ["target"]);
    db.add("customHop", ["x", "target"]);
    evaluate(db, custom, witnesses);

    const proof = proofOf(db, "resolves", ["x", "target"]);
    const explained = explainResolutionProof(proof, { describe: say });

    expect(explained?.steps[0].reason).toBe("x steps to target (custom hop)");
  });
});
