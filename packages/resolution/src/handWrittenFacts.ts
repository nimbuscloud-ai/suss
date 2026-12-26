import { Database } from "@suss/datalog";

import type { HandedFunctions } from "./reachedBodies.js";

/** A relation and its columns. */
export type Fact = [string, ...string[]];

/** What a call is expected to pass at a position, during the call and for every caller unless `marks` differs. */
export function handed(
  position: HandedFunctions["position"],
  functions: readonly string[],
  marks: Partial<HandedFunctions> = {},
): HandedFunctions {
  return {
    position,
    functions,
    mayVary: false,
    asTask: false,
    ...marks,
  };
}

export function databaseOf(facts: readonly Fact[]): Database {
  const db = new Database();
  for (const [name, ...tuple] of facts) {
    db.add(name, tuple);
  }
  return db;
}

export function functionFacts(...keys: readonly string[]): Fact[] {
  return keys.map((key): Fact => ["func", key]);
}

/** `caller` calls `callee` by name, at `call`. */
export function callFacts(
  caller: string,
  call: string,
  callee: string,
): Fact[] {
  return [
    ["makesCall", caller, call],
    ["call", call, `${call}.callee`],
    ["binds", `${call}.callee`, callee],
  ];
}

/**
 * States `callOutsideTests` for every call these facts mention, as an
 * adapter does for each call in a file that is not test code. The rules'
 * own tests write their facts by hand to stand for production code, and
 * only a call outside test code fills a production function's parameter.
 */
export function stateCallsOutsideTests(db: Database): void {
  for (const relation of ["call", "callArg", "callKeywordArg"]) {
    for (const [call] of db.facts(relation)) {
      db.add("callOutsideTests", [String(call)]);
    }
  }
}
