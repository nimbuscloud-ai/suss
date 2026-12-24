/**
 * `await import("legacy")` of a CommonJS module gives an object with a
 * `default` that the compiler makes up. The compiler throws an error when
 * it's asked where that name comes from, and a function that used one came
 * out with an empty summary.
 */

import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { createTypeScriptAdapter } from "../adapter.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { PatternPack, UnreadFunction } from "@suss/extractor";

const PACK: PatternPack = {
  name: "handlers",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    { kind: "handler", match: { type: "namedExport", names: ["get"] } },
  ],
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
    { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
  ],
  inputMapping: { type: "positionalParams", params: [] },
};

const LEGACY = `
  declare class Legacy extends Error {
    static render(id: string): string;
    static of(id: string): Legacy;
  }
  declare namespace Legacy { const version: string; }
  export = Legacy;
`;

/** What suss says about a handler with this body, and the functions it threw an error on. */
async function read(body: string): Promise<{
  handler: BehavioralSummary | undefined;
  functionsUnread: UnreadFunction[] | undefined;
}> {
  const project = createTestProject();
  project.createSourceFile("/node_modules/legacy/index.d.ts", LEGACY);
  project.createSourceFile(
    "/src/orders.ts",
    `export async function get(id: string) {\n${body}\n}\n`,
  );
  let functionsUnread: UnreadFunction[] | undefined;
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [PACK],
    onRunUnread: (unread) => {
      ({ functionsUnread } = unread);
    },
  }).extractAll();
  return {
    handler: summaries.find((one) => one.identity.name === "get"),
    functionsUnread,
  };
}

describe("a handler that uses the default of an imported CommonJS module", () => {
  it.each([
    [
      "calls a method of it",
      `const legacy = (await import("legacy")).default;\nreturn legacy.render(id);`,
    ],
    [
      "calls a method of it in one expression",
      `return (await import("legacy")).default.render(id).trim();`,
    ],
    [
      "calls a method with what a generic key picks",
      `const legacy = (await import("legacy")).default;\nconst all = { one: (x: string) => x };\nconst pick = all[id as keyof typeof all];\nreturn legacy.render(pick(id)).replace("a", "b");`,
    ],
    [
      "takes it out by name",
      `const { default: legacy } = await import("legacy");\nreturn legacy.render(id);`,
    ],
    [
      "throws one",
      `if (!id) {\n  throw new (await import("legacy")).default(id);\n}\nreturn id;`,
    ],
    [
      "tests a caught error against it",
      `const legacy = await import("legacy");\ntry {\n  return JSON.parse(id);\n} catch (error) {\n  if (error instanceof legacy.default) {\n    return null;\n  }\n  throw error;\n}`,
    ],
  ])("is read when it %s", async (_what, body) => {
    const { handler, functionsUnread } = await read(body);

    expect(functionsUnread).toEqual([]);
    expect(handler?.gaps.map((gap) => gap.type)).not.toContain("unreadOutcome");
    expect(handler?.transitions.length).toBeGreaterThan(0);
  });
});
