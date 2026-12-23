/**
 * The options object of a registration call, read for a library whose
 * handler is inside another object: `server.route({ method, path,
 * options: { handler } })`.
 */

import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { createTypeScriptAdapter } from "../adapter.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { PatternPack } from "@suss/extractor";

const NESTED: PatternPack = {
  name: "nested",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    {
      kind: "handler",
      match: {
        type: "registrationCall",
        importModule: "nested-server",
        importName: "server",
        registrationChain: [".route"],
      },
      routeOptions: {
        position: 0,
        method: "method",
        path: ["path"],
        handler: ["options", "handler"],
        hooks: [],
      },
      requiresImport: ["nested-server"],
    },
  ],
  terminals: [
    {
      kind: "response",
      match: {
        type: "parameterMethodCall",
        parameterPosition: 1,
        methodChain: ["send"],
      },
      extraction: { defaultStatusCode: 200 },
    },
  ],
  inputMapping: { type: "positionalParams", params: [] },
};

async function routesIn(app: string): Promise<BehavioralSummary[]> {
  const project = createTestProject();
  project.createSourceFile(
    "/app.ts",
    `
      import { server as create } from "nested-server";
      const server = create();
      function list(request: any, reply: any) { reply.send({}); }
      ${app}
    `,
  );
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [NESTED],
    cacheDir: null,
  }).extractAll();
  return summaries.filter(
    (one) => one.identity.boundaryBinding?.semantics.name === "rest",
  );
}

function responsesOf(route: BehavioralSummary | undefined): number {
  return (
    route?.transitions.filter((one) => one.output.type === "response").length ??
    0
  );
}

describe("a handler inside another object of the options", () => {
  it.each([
    [
      "written in place",
      `server.route({ method: "GET", path: "/items", options: { handler: list } });`,
    ],
    [
      "in a variable",
      `const options = { handler: list }; server.route({ method: "GET", path: "/items", options });`,
    ],
  ])("reads one %s", async (_form, app) => {
    const routes = await routesIn(app);

    expect(routes).toHaveLength(1);
    expect(responsesOf(routes[0])).toBe(1);
  });

  it("lists the route when the object comes from somewhere suss can't read", async () => {
    const routes = await routesIn(
      `export function add(options: any) { server.route({ method: "GET", path: "/items", options }); }`,
    );

    expect(routes).toHaveLength(1);
    expect(responsesOf(routes[0])).toBe(0);
  });
});
