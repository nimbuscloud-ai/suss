/** Which calls of project functions end a path, asked about one at a time. */

import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import { tryMatchCallThatThrows } from "./callThatThrows.js";

const HELPERS = `
export function fail(): never { throw new Error("no"); }
export const failShort = () => fail();
export const failGrouped = () => (fail());
export function failDeep() { log(); return fail(); }
export function failEither(which: unknown) {
  if (which) { throw new Error("a"); } else { fail(); }
}
export function failTried() {
  try { fail(); } catch { throw new Error("b"); }
}
export function failTriedPlainly() {
  try { fail(); } finally { log(); }
}
export function failAtLast() {
  try { log(); } finally { throw new Error("c"); }
}
export function failInEveryCase(kind: unknown) {
  switch (kind) {
    case 1: throw new Error("a");
    default: fail();
  }
}
export async function failLater() { throw new Error("no"); }
export const errors = { kept() { throw new Error("no"); } };

export function log() {}
export function failForSome(which: unknown) {
  if (which) { throw new Error("a"); }
}
export function failInSomeCases(kind: unknown) {
  switch (kind) { case 1: throw new Error("a"); }
}
export function failCaught() { try { fail(); } catch { log(); } }
export function* failForEach() { yield 1; throw new Error("no"); }
export declare function failElsewhere(): never;
export const failOnce = (which: unknown) => (which ? fail() : 1);
function guarded(_target: unknown, _name: string) {}
export class Guard {
  refuse() { throw new Error("no"); }
  @guarded decorated() { throw new Error("no"); }
  constructor() { throw new Error("no"); }
}
const name = "worked" + "out";
export const table = {
  [name]: () => { throw new Error("no"); },
  replaced: () => { throw new Error("no"); },
};
export class Base { handle() { throw new Error("no"); } }
`;

/** Another file of the project, which no pack has to walk. */
const OTHER = `
import { Base, table } from "./errors";
table.replaced = () => 1;
export class Good extends Base { handle() { return 1; } }
`;

/** The calls that end a path, each one written as a statement of one function. */
function endingAmong(calls: readonly string[]): string[] {
  const project = createTestProject();
  project.createSourceFile("/app/errors.ts", HELPERS);
  project.createSourceFile("/app/other.ts", OTHER);
  const caller = project.createSourceFile(
    "/app/caller.ts",
    `import * as errors from "./errors";
     import { errors as members } from "./errors";
     export async function caller(which: unknown, given: errors.Base) {
       ${calls.join("\n")}
     }`,
  );
  const store = new ResolutionStore();
  return calls.filter((_, at) => {
    const statement = caller.getFunctionOrThrow("caller").getStatements()[at];
    const call = statement?.getFirstDescendantByKindOrThrow(
      SyntaxKind.CallExpression,
    );
    return call !== undefined && tryMatchCallThatThrows(call, store) !== null;
  });
}

describe("a call of a function that always throws", () => {
  it("ends the path", () => {
    const calls = [
      "errors.fail();",
      "errors.failShort();",
      "errors.failGrouped();",
      "errors.failDeep();",
      "errors.failEither(which);",
      "errors.failTried();",
      "errors.failTriedPlainly();",
      "errors.failAtLast();",
      "errors.failInEveryCase(which);",
      "await errors.failLater();",
      "members.kept();",
      "new errors.Guard().refuse();",
    ];

    expect(endingAmong(calls)).toEqual(calls);
  });

  it("doesn't end it when the call may come back", () => {
    const calls = [
      "errors.log();",
      "errors.failForSome(which);",
      "errors.failInSomeCases(which);",
      "errors.failCaught();",
      "errors.failForEach();",
      "errors.failElsewhere();",
      "errors.failOnce(which);",
      "errors.failLater();",
      "new errors.Guard().decorated();",
      "errors.table.workedout();",
      "errors.table.replaced();",
      "given.handle();",
      "which();",
    ];

    expect(endingAmong(calls)).toEqual([]);
  });

  it("isn't found in other syntax or without a store", () => {
    const file = createTestProject().createSourceFile(
      "/app/one.ts",
      "function fail() { throw new Error(); }\nfail();",
    );
    const call = file.getFirstDescendantByKindOrThrow(
      SyntaxKind.CallExpression,
    );

    expect(tryMatchCallThatThrows(file, new ResolutionStore())).toBeNull();
    expect(tryMatchCallThatThrows(call, undefined)).toBeNull();
  });
});
