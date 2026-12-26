/**
 * What the ops say about an argument where a call passes it. A local can be
 * read in many places, and its type, the call that gets it and the name the
 * source writes belong to one of them.
 */

import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import { opsOverFacts } from "./opsOverFacts.js";

import type { CallOps } from "@suss/recognize";

const LIBRARY = `
  export declare class Client { find(where: unknown): Promise<unknown>; }
  export declare function open(): Promise<Client>;
  export declare function maybe(): Client | Error | undefined;
`;

/** The calls of `callee` in the body of a function with a `flag`, in the order of the source. */
function callsOf(callee: string, body: string): CallOps[] {
  const project = createTestProject();
  project.createSourceFile(
    "/node_modules/ormkit/package.json",
    JSON.stringify({ name: "ormkit", types: "index.d.ts" }),
  );
  project.createSourceFile("/node_modules/ormkit/index.d.ts", LIBRARY);
  const file = project.createSourceFile(
    "/app.ts",
    `
      import { Client, maybe, open } from "ormkit";
      declare function send(value: unknown): void;
      declare function log(value: unknown): void;
      export async function run(flag: boolean) {
        ${body}
      }
    `,
  );
  const store = new ResolutionStore();
  return file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((call) => call.getExpression().getText() === callee)
    .map((call) =>
      opsOverFacts(call, {
        resolve: (value) => store.resolveWrittenValue(value),
        originatesFrom: (value, module) => store.originatesFrom(value, module),
        resolution: store,
      }),
    );
}

const argumentOf = (call: CallOps | undefined) => call?.valueAt?.(0) ?? null;

describe("an argument where a call passes it", () => {
  it.each([
    {
      where: "after a guard on its class",
      body: "const db = maybe(); if (!(db instanceof Client)) return; send(db);",
    },
    {
      where: "after a throw",
      body: "const db = maybe(); if (!db || db instanceof Error) throw db; send(db);",
    },
    {
      where: "behind an await",
      body: "const db = await open(); send(db);",
    },
    {
      where: "behind a cast",
      body: "const db = JSON.parse('{}') as Client; send(db);",
    },
  ])("has the type it has there, $where", ({ body }) => {
    const [call] = callsOf("send", body);

    expect(argumentOf(call)?.shape?.()).toEqual({
      type: "ref",
      name: "Client",
    });
  });

  it("is passed to that call, when another one gets the same local", () => {
    const body = "const db = await open(); send(db); log(db);";
    const gets = ["send", "log"].map((callee) => {
      const [call] = callsOf(callee, body);
      return argumentOf(call)?.passedTo?.()?.call.calleeText();
    });

    expect(gets).toEqual(["send", "log"]);
  });

  it("keeps the name of a local set to a member read", () => {
    const [call] = callsOf(
      "send",
      "const url = process.env.API_URL; send(url);",
    );

    expect(argumentOf(call)?.asArg()).toEqual({
      kind: "identifier",
      name: "url",
    });
  });

  it("has what the caller of a function kept in a local passes", () => {
    const [call] = callsOf(
      "fetch",
      'const go = (path: string) => fetch(path); await go("/orders");',
    );

    expect(argumentOf(call)?.evaluated?.()).toBe("/orders");
  });
});
