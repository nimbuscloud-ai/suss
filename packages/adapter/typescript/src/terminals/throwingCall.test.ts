import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { createTypeScriptAdapter } from "../adapter.js";

import type { BehavioralSummary, Transition } from "@suss/behavioral-ir";
import type { PatternPack, TerminalPattern } from "@suss/extractor";

/** A library whose `stop()` throws an error the framework sends a 404 for. */
function stopThrows(
  sends: { status?: number; otherStatusDoubt?: string } = { status: 404 },
): TerminalPattern {
  const { status, otherStatusDoubt } = sends;
  return {
    kind: "throw",
    match: {
      type: "throwingCall",
      functionName: "stop",
      importedFrom: ["halt/now"],
      errorClass: "Error",
      ...(otherStatusDoubt === undefined ? {} : { otherStatusDoubt }),
    },
    extraction: status === undefined ? {} : { defaultStatusCode: status },
  };
}

function pack(
  everyUnit: TerminalPattern = stopThrows(),
  own: readonly TerminalPattern[] = [],
): PatternPack {
  return {
    name: "served",
    protocol: "http",
    languages: ["typescript"],
    discovery: [
      {
        kind: "handler",
        match: {
          type: "fileConvention",
          filePattern: "**/routes/*.ts",
          exportNames: ["GET"],
        },
        bindingExtraction: {
          method: { type: "fromExportName" },
          path: { type: "fromFilename", root: "routes" },
        },
      },
      {
        kind: "component",
        match: { type: "namedExport", names: ["Page"] },
      },
    ],
    terminals: [
      { ...everyUnit, inEveryUnit: true },
      ...own,
      { kind: "return", match: { type: "returnStatement" }, extraction: {} },
      { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
    ],
    inputMapping: { type: "positionalParams", params: [] },
    invocationRecognizers: [() => null],
  };
}

const LIBRARY = {
  "node_modules/halt/package.json": `{ "name": "halt" }`,
  "node_modules/halt/now.d.ts": "export declare function stop(): never;",
  "guard.ts": "export declare function allowed(): boolean;",
};

async function summaryOf(
  name: string,
  files: Record<string, string>,
  framework: PatternPack = pack(),
): Promise<BehavioralSummary | undefined> {
  const project = createTestProject();
  for (const [file, source] of Object.entries({ ...LIBRARY, ...files })) {
    project.createSourceFile(file, source);
  }
  const summaries: BehavioralSummary[] = await createTypeScriptAdapter({
    project,
    frameworks: [framework],
    cacheDir: null,
  }).extractAll();
  return summaries.find((one) => one.identity.name === name);
}

async function transitionsOf(
  name: string,
  files: Record<string, string>,
  framework: PatternPack = pack(),
): Promise<Transition[]> {
  return (await summaryOf(name, files, framework))?.transitions ?? [];
}

function ending({ output }: Transition): string {
  if (output.type === "response") {
    const status = output.statusCode;
    return status?.type === "literal" ? String(status.value) : "unread";
  }
  return output.type;
}

const route = (body: string, imports = `import { stop } from "halt/now";`) => ({
  "routes/orders.ts": `
    ${imports}
    import { allowed } from "../guard";
    ${body}
  `,
});

describe("a call that throws", () => {
  it.each([
    ["on a line of its own", "stop();"],
    ["returned", "return stop();"],
    ["awaited", "await stop();"],
  ])("ends the path when it's %s", async (_how, call) => {
    const transitions = await transitionsOf(
      "GET",
      route(`export async function GET() {
        if (!allowed()) { ${call} }
        return "ok";
      }`),
    );
    expect(transitions.map(ending)).toEqual(["404", "return"]);
    expect(transitions.map(({ conditions }) => conditions.length)).toEqual([
      1, 1,
    ]);
  });

  it.each([
    [
      "in a block",
      `export function Page() {
        if (!allowed()) { return stop(); }
        return "ok";
      }`,
    ],
    ["awaited", "export async function Page() { return await stop(); }"],
    ["from an arrow", "export const Page = () => stop();"],
  ])("doesn't leave a return suss can't read %s", async (_how, body) => {
    const summary = await summaryOf("Page", {
      "page.ts": `
        import { stop } from "halt/now";
        import { allowed } from "./guard";
        ${body}
      `,
    });
    expect(summary?.transitions.map(ending)).toContain("throw");
    expect(summary?.gaps.map(({ type }) => type)).not.toContain(
      "unreadOutcome",
    );
    expect(summary?.confidence.level).toBe("high");
  });

  it.each([
    ["another name", `import { stop as halt } from "halt/now";`, "halt()"],
    ["the whole module", `import * as now from "halt/now";`, "now.stop()"],
    ["a file that re-exports it", `import { stop } from "../again";`, "stop()"],
    [
      "a file that imports and exports it",
      `import { halt as stop } from "../once";`,
      "stop()",
    ],
  ])("is found through %s", async (_how, imports, call) => {
    const transitions = await transitionsOf("GET", {
      "again.ts": `export { stop } from "halt/now";`,
      "once.ts": `import { stop } from "halt/now"; export { stop as halt };`,
      ...route(`export function GET() { ${call}; }`, imports),
    });
    expect(transitions.map(ending)).toEqual(["404"]);
  });

  it("is not a method of the same name", async () => {
    const transitions = await transitionsOf(
      "GET",
      route(
        `declare const timer: { stop(): void };
         export function GET() { timer.stop(); return "ok"; }`,
        "",
      ),
    );
    expect(transitions.map(ending)).toEqual(["return"]);
  });

  it("leaves the value beside it to be returned in an expression", async () => {
    const transitions = await transitionsOf(
      "GET",
      route("export const GET = () => allowed() || stop();"),
    );
    expect(transitions.map(ending).sort()).toEqual(["404", "return"]);
  });

  it("stays a throw in code that serves no route", async () => {
    const transitions = await transitionsOf("Page", {
      "page.ts": `
        import { stop } from "halt/now";
        export function Page() { stop(); }
      `,
    });
    expect(transitions.map(({ output }) => output)).toEqual([
      expect.objectContaining({
        type: "throw",
        exceptionType: "stop",
        statusWhenUncaught: 404,
      }),
    ]);
  });

  it("gives the reason another status may be sent", async () => {
    const [transition] = await transitionsOf(
      "GET",
      route("export function GET() { stop(); }"),
      pack(stopThrows({ status: 403, otherStatusDoubt: "a setting" })),
    );
    expect(transition).toMatchObject({
      output: { statusCode: { value: 403 } },
      confidence: { level: "low", reason: "a setting" },
    });
  });

  it.each([
    ["410", { type: "literal", value: 410 }],
    [
      "Number(allowed())",
      { type: "unresolved", sourceText: "Number(allowed())" },
    ],
  ])(
    "sends the status it's called with, as in stop(%s)",
    async (written, statusCode) => {
      const { match } = stopThrows();
      const [transition] = await transitionsOf(
        "GET",
        {
          "node_modules/halt/now.d.ts":
            "export declare function stop(status: number): never;",
          ...route(`export function GET() { stop(${written}); }`),
        },
        pack({
          kind: "throw",
          match,
          extraction: { statusCode: { from: "argument", position: 0 } },
        }),
      );
      expect(transition?.output).toMatchObject({
        type: "response",
        statusCode,
      });
    },
  );

  it("has the status the unit's own pack gives it over the one every unit gets", async () => {
    const transitions = await transitionsOf(
      "GET",
      route("export function GET() { stop(); }"),
      pack(stopThrows(), [stopThrows({ status: 500 })]),
    );
    expect(transitions.map(ending)).toEqual(["500"]);
  });

  it("goes to the catch around it", async () => {
    const transitions = await transitionsOf(
      "GET",
      route(`export function GET() {
        try {
          stop();
        } catch (error) {
          return "caught";
        }
      }`),
    );
    expect(transitions.map(ending)).not.toContain("404");
    expect(transitions.map(ending)).toContain("return");
  });
});
