/**
 * A pack that finds units by where a file is, and what the adapter does
 * with a file that is somewhere else.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { createTypeScriptAdapter } from "./../adapter.js";
import { discoverFileConventions } from "./fileConvention.js";

import type { PatternPack } from "@suss/extractor";

const ROUTE_FILES = "**/app/**/route.ts";

function packFinding(
  filePattern: string,
  bindingExtraction: PatternPack["discovery"][number]["bindingExtraction"],
): PatternPack {
  return {
    name: "convention-test",
    protocol: "http",
    languages: ["typescript"],
    discovery: [
      {
        kind: "handler",
        match: { type: "fileConvention", filePattern, exportNames: ["GET"] },
        ...(bindingExtraction !== undefined ? { bindingExtraction } : {}),
      },
    ],
    terminals: [
      {
        kind: "response",
        match: { type: "returnStatement" },
        extraction: { defaultStatusCode: 200 },
      },
    ],
    inputMapping: { type: "positionalParams", params: [] },
  };
}

const SOURCE = `export function GET() {
  return { ok: true };
}`;

async function bindingFor(
  filePath: string,
  pack: PatternPack,
): Promise<unknown> {
  const project = createTestProject();
  project.createSourceFile(filePath, SOURCE);
  const adapter = createTypeScriptAdapter({ project, frameworks: [pack] });
  const summaries = await adapter.extractAll();
  return summaries[0]?.identity.boundaryBinding;
}

describe("discoverFileConventions", () => {
  it("skips a file the pattern does not name", () => {
    const project = createTestProject();
    const file = project.createSourceFile("/src/lib/helpers.ts", SOURCE);
    expect(
      discoverFileConventions(
        file,
        {
          type: "fileConvention",
          filePattern: ROUTE_FILES,
          exportNames: ["GET"],
        },
        "handler",
      ),
    ).toEqual([]);
  });

  it("finds the exports in a file the pattern names", () => {
    const project = createTestProject();
    const file = project.createSourceFile("/src/app/api/route.ts", SOURCE);
    const found = discoverFileConventions(
      file,
      {
        type: "fileConvention",
        filePattern: ROUTE_FILES,
        exportNames: ["GET"],
      },
      "handler",
    );
    expect(found.map((u) => u.name)).toEqual(["GET"]);
  });

  it("reuses the matcher it compiled for a pattern it has seen", () => {
    const project = createTestProject();
    const match = {
      type: "fileConvention" as const,
      filePattern: ROUTE_FILES,
      exportNames: ["GET"],
    };
    const first = project.createSourceFile("/src/app/a/route.ts", SOURCE);
    const second = project.createSourceFile("/src/app/b/route.ts", SOURCE);
    expect(discoverFileConventions(first, match, "handler")).toHaveLength(1);
    expect(discoverFileConventions(second, match, "handler")).toHaveLength(1);
  });
});

describe("a route whose function the route file does not write", () => {
  const routePack: PatternPack = {
    name: "convention-test",
    protocol: "http",
    languages: ["typescript"],
    discovery: [
      {
        kind: "handler",
        match: {
          type: "fileConvention",
          filePattern: ROUTE_FILES,
          exportNames: ["GET", "POST", "DELETE"],
        },
        bindingExtraction: {
          method: { type: "fromExportName" },
          path: { type: "fromFilename", root: "app", dropBasenames: ["route"] },
        },
      },
      {
        kind: "handler",
        match: {
          type: "fileConvention",
          filePattern: "**/pages/api/**/*.ts",
          exportNames: ["default"],
        },
        bindingExtraction: {
          method: { type: "literal", value: "*" },
          path: { type: "fromFilename", root: "pages" },
        },
      },
    ],
    terminals: [
      {
        kind: "response",
        match: { type: "returnStatement" },
        extraction: { defaultStatusCode: 200 },
      },
    ],
    inputMapping: { type: "positionalParams", params: [] },
  };

  /** Each route summary as `name method path`, sorted. */
  async function routesIn(files: Record<string, string>): Promise<string[]> {
    const project = createTestProject();
    for (const [filePath, source] of Object.entries(files)) {
      project.createSourceFile(filePath, source);
    }
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [routePack],
    });
    const routes: string[] = [];
    for (const summary of await adapter.extractAll()) {
      const semantics = summary.identity.boundaryBinding?.semantics;
      if (semantics?.name === "rest") {
        routes.push(
          `${summary.identity.name} ${semantics.method} ${semantics.path}`,
        );
      }
    }
    return routes.sort();
  }

  it("takes the route from the file that re-exports a handler", async () => {
    const routes = await routesIn({
      "/src/modules/accounts/handlers.ts": [
        "export const GET = async (req: Request) => ({ accounts: [] });",
        "export async function listMembers(req: Request) { return { members: [] }; }",
      ].join("\n"),
      "/src/app/accounts/route.ts": [
        'import { GET } from "../../modules/accounts/handlers";',
        "export { GET };",
      ].join("\n"),
      "/src/app/teams/route.ts":
        'export { GET } from "../../modules/accounts/handlers";',
      "/src/app/members/route.ts": [
        'import { listMembers } from "../../modules/accounts/handlers";',
        "export { listMembers as GET };",
      ].join("\n"),
    });
    expect(routes).toEqual([
      "GET GET /accounts",
      "GET GET /members",
      "GET GET /teams",
    ]);
  });

  it("reads the function a factory with a block body returns", async () => {
    const routes = await routesIn({
      "/src/lib/withAudit.ts": `
export const withAudit = (options: { handler: () => Promise<unknown> }) => {
  const { handler } = options;
  return async (req: Request) => {
    const result = await handler();
    return { result };
  };
};`,
      "/src/app/orders/route.ts": `
import { withAudit } from "../../lib/withAudit";
export const GET = withAudit({ handler: async () => ({ orders: [] }) });
export const DELETE = withAudit({ handler: async () => ({ deleted: true }) });`,
    });
    expect(routes).toEqual(["DELETE DELETE /orders", "GET GET /orders"]);
  });

  it("keeps one route for each name a handler is exported under", async () => {
    const routes = await routesIn({
      "/src/app/reports/route.ts": `
const handler = async (req: Request) => { return { ok: true }; };
export const GET = handler;
export const POST = handler;`,
    });
    expect(routes).toEqual(["GET GET /reports", "POST POST /reports"]);
  });

  it("keeps one route for each name an export list gives a handler", async () => {
    const routes = await routesIn({
      "/src/app/reports/route.ts": `
const handler = async (req: Request) => { return { ok: true }; };
export { handler as GET, handler as POST };`,
    });
    expect(routes).toEqual(["GET GET /reports", "POST POST /reports"]);
  });

  it("reads a default export a factory with a block body returns", async () => {
    const routes = await routesIn({
      "/src/lib/responder.ts": `
declare function traced<T>(fn: T, name: string): T;
export function responder(fn: (req: Request) => Promise<unknown>, name: string) {
  const run = traced(fn, name);
  return async (req: Request) => {
    const result = await run(req);
    return { result };
  };
}`,
      "/src/pages/api/orders/export.ts": `
import { responder } from "../../../lib/responder";
async function exportOrders(req: Request) { return { file: "orders.csv" }; }
export default responder(exportOrders, "orders.export");`,
    });
    expect(routes).toEqual(["default * /api/orders/export"]);
  });
});

describe("a pattern that says how its units are read", () => {
  // The pack's own terminal reads every Response as a 200, so a status
  // taken off the init object shows the pattern's terminals were used.
  const pack: PatternPack = {
    name: "convention-test",
    protocol: "http",
    languages: ["typescript"],
    discovery: [
      {
        kind: "handler",
        match: {
          type: "fileConvention",
          filePattern: ROUTE_FILES,
          exportNames: ["GET"],
          unit: {
            terminals: [
              {
                kind: "response",
                match: { type: "functionCall", functionName: "Response" },
                extraction: {
                  statusCode: {
                    from: "argumentProperty",
                    position: 1,
                    name: "status",
                  },
                  defaultStatusCode: 200,
                },
              },
            ],
            inputMapping: { type: "allPositional" },
          },
        },
        bindingExtraction: {
          method: { type: "fromExportName" },
          path: { type: "fromFilename", root: "app", dropBasenames: ["route"] },
        },
      },
    ],
    terminals: [
      {
        kind: "response",
        match: { type: "functionCall", functionName: "Response" },
        extraction: { defaultStatusCode: 200 },
      },
    ],
    inputMapping: { type: "positionalParams", params: [] },
  };

  it("reads the route, and the closure a factory wraps it in, with the pattern's terminals and inputs", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/src/lib/guard.ts",
      `
export const guarded =
  (handler: (req: Request) => Promise<Response>) =>
  async (req: Request) => {
    if (!req.headers.get("authorization")) {
      return new Response("denied", { status: 401 });
    }
    return handler(req);
  };`,
    );
    project.createSourceFile(
      "/src/app/orders/route.ts",
      `
import { guarded } from "../../lib/guard";
export const GET = guarded(async (req: Request) => new Response("made", { status: 201 }));`,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [pack],
    }).extractAll();

    const route = summaries.find(
      (summary) => summary.identity.boundaryBinding?.semantics.name === "rest",
    );
    expect(
      route?.transitions.map((transition) =>
        transition.output.type === "response"
          ? transition.output.statusCode
          : null,
      ),
    ).toEqual([
      { type: "literal", value: 401 },
      { type: "literal", value: 201 },
    ]);
    expect(
      route?.inputs.map((input) =>
        input.type === "parameter" ? input.name : input.type,
      ),
    ).toEqual(["req"]);
  });
});

describe("a project in a folder called like the routing directory", () => {
  const appRoutes = packFinding(ROUTE_FILES, {
    method: { type: "fromExportName" },
    path: { type: "fromFilename", root: "app", dropBasenames: ["route"] },
  });

  let root: string;

  beforeEach(() => {
    const above = fs.mkdtempSync(path.join(os.tmpdir(), "suss-convention-"));
    root = path.join(fs.realpathSync(above), "app");
    fs.mkdirSync(root);
  });

  afterEach(() => {
    fs.rmSync(path.dirname(root), { recursive: true, force: true });
  });

  async function routesIn(files: readonly string[]): Promise<unknown[]> {
    const project = createTestProject();
    for (const file of files) {
      project.createSourceFile(path.join(root, file), SOURCE);
    }
    const adapter = createTypeScriptAdapter({
      project,
      projectRoot: root,
      frameworks: [appRoutes],
    });
    return (await adapter.extractAll()).map(
      ({ identity }) => identity.boundaryBinding?.semantics,
    );
  }

  const ORDERS = { name: "rest", method: "GET", path: "/api/orders" };

  it("has the routes below its own routing directory, and no others", async () => {
    fs.writeFileSync(path.join(root, "package.json"), "{}");
    expect(await routesIn(["app/api/orders/route.ts", "lib/route.ts"])).toEqual(
      [ORDERS],
    );
  });

  it("is the routing directory when it has no package.json", async () => {
    expect(await routesIn(["api/orders/route.ts"])).toEqual([ORDERS]);
  });
});

describe("a route the file cannot supply", () => {
  it("leaves a unit unbound when its file sits outside the root", async () => {
    // The pattern still matches, since a project can keep an app
    // directory anywhere, but the convention points at a different root.
    const pack = packFinding(ROUTE_FILES, {
      method: { type: "fromExportName" },
      path: { type: "fromFilename", root: "pages" },
    });
    expect(await bindingFor("/src/app/api/route.ts", pack)).toEqual({
      transport: "http",
      semantics: { name: "function-call" },
      recognition: "convention-test",
    });
  });

  it("leaves a unit unbound when nothing says which method it answers", async () => {
    const pack = packFinding(ROUTE_FILES, {
      // A method read off a registration call, which a file-routed unit
      // never has.
      method: { type: "fromRegistration", position: "methodName" },
      path: { type: "fromFilename", root: "app" },
    });
    expect(await bindingFor("/src/app/api/route.ts", pack)).toEqual({
      transport: "http",
      semantics: { name: "function-call" },
      recognition: "convention-test",
    });
  });
});
