import path from "node:path";

import { type CallExpression, Node, Project } from "ts-morph";
import { describe, expect, it } from "vitest";

import {
  readGraphqlMetadata,
  readHttpMetadata,
  readSourceDocumentMetadata,
  storageBinding,
  summaryIdentifier,
} from "@suss/behavioral-ir";
import { assembleSummary, httpRouteDiscovery } from "@suss/extractor";
import {
  allOf,
  anyOf,
  httpRequests,
  imported,
  requestRecognizersOf,
  returnedBy,
  spelled,
} from "@suss/recognize";
import { createTestProject, testCompilerOptions } from "@suss/test-project";

import { fetchRequests } from "./__fixtures__/fetchRequests.js";
import { createTypeScriptAdapter, extractCodeStructure } from "./adapter.js";
import { readContract } from "./contract.js";
import { discoverUnits } from "./discovery/index.js";
import { ResolutionStore } from "./facts/store.js";

import type { BehavioralSummary, BoundaryBinding } from "@suss/behavioral-ir";
import type {
  AstCapableValueOps,
  DiscoveredSubUnitParent,
  PatternPack,
  SubUnitOpsCarrier,
} from "@suss/extractor";
import type { CallOps, RequestMethod } from "@suss/recognize";
import type { FunctionRoot } from "./conditions.js";
import type { DiscoveredUnit } from "./discovery/index.js";

/** An axios-like client: the default import spelled `axios`, and what its `create` returns. */
const AXIOS_LIKE = anyOf(
  allOf(spelled("axios"), imported({ from: ["axios"], named: ["default"] })),
  returnedBy(
    "create",
    imported({ from: ["axios"], named: ["axios", "default"] }),
  ),
);

/** A request written as one config object, whose `method` defaults to GET. */
const CONFIG_CALL: RequestMethod = {
  sends: { from: { at: 0, property: ["method"] }, default: "GET" },
  url: { at: 0, property: ["url"] },
};

function restMethodOf(
  target:
    | BehavioralSummary
    | { boundaryBinding: BoundaryBinding | null }
    | null
    | undefined,
): string | null {
  const binding =
    target && "identity" in target
      ? target.identity.boundaryBinding
      : (target?.boundaryBinding ?? null);
  const sem = binding?.semantics;
  return sem?.name === "rest" ? sem.method : null;
}

function restPathOf(
  target:
    | BehavioralSummary
    | { boundaryBinding: BoundaryBinding | null }
    | null
    | undefined,
): string | null {
  const binding =
    target && "identity" in target
      ? target.identity.boundaryBinding
      : (target?.boundaryBinding ?? null);
  const sem = binding?.semantics;
  return sem?.name === "rest" ? sem.path : null;
}

const zodOpenapiPack: PatternPack = {
  name: "hono",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    {
      kind: "handler",
      match: {
        type: "registrationCall",
        importModule: "@hono/zod-openapi",
        importName: "OpenAPIHono",
        registrationChain: [".openapi"],
      },
      bindingExtraction: {
        method: {
          type: "fromArgumentProperty",
          position: 0,
          property: "method",
        },
        path: { type: "fromArgumentProperty", position: 0, property: "path" },
      },
    },
  ],
  terminals: [],
  contractReading: {
    discovery: {
      importModule: "@hono/zod-openapi",
      importName: "OpenAPIHono",
      registrationChain: [".openapi"],
    },
    responseExtraction: { property: "responses" },
    methodProperty: "method",
    pathProperty: "path",
    endpoint: { from: "registrationArgument", position: 0 },
  },
  inputMapping: {
    type: "positionalParams",
    params: [{ position: 0, role: "context" }],
  },
};

const tsRestPack: PatternPack = {
  name: "ts-rest",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    {
      kind: "handler",
      match: {
        type: "registrationCall",
        importModule: "@ts-rest/express",
        importName: "initServer",
        registrationChain: [".router"],
      },
      bindingExtraction: {
        method: { type: "fromContract" },
        path: { type: "fromContract" },
      },
    },
  ],
  terminals: [
    {
      kind: "response",
      match: {
        type: "returnShape",
        requiredProperties: ["status", "body"],
      },
      extraction: {
        statusCode: { from: "property", name: "status" },
        body: { from: "property", name: "body" },
      },
    },
  ],
  contractReading: {
    discovery: {
      importModule: "@ts-rest/core",
      importName: "initContract",
      registrationChain: [".router"],
    },
    responseExtraction: { property: "responses" },
    methodProperty: "method",
    pathProperty: "path",
    paramsExtraction: { property: "pathParams" },
  },
  inputMapping: {
    type: "objectParam",
    knownProperties: {
      params: "pathParams",
      body: "requestBody",
      query: "queryParams",
      headers: "headers",
    },
  },
};

function fixturesDir() {
  return path.resolve(__dirname, "../../../../fixtures/ts-rest");
}

function createFixtureProject(): Project {
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    compilerOptions: { ...testCompilerOptions },
  });

  project.addSourceFilesAtPaths(path.join(fixturesDir(), "*.ts"));
  return project;
}

const raise = (msg: string): never => {
  throw new Error(msg);
};

describe("extractCodeStructure", () => {
  it("extracts parameters from a destructured ts-rest handler", async () => {
    const project = createTestProject();
    const source = `
      import { initServer } from "@ts-rest/express";
      const s = initServer();
      export const router = s.router({} as any, {
        getUser: async ({ params, body }) => {
          return { status: 200, body: {} };
        },
      });
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, tsRestPack.discovery);

    expect(units).toHaveLength(1);

    const raw = extractCodeStructure(units[0], tsRestPack);

    expect(raw.parameters).toEqual([
      { name: "params", position: 0, role: "pathParams", typeText: null },
      { name: "body", position: 0, role: "requestBody", typeText: null },
    ]);
    expect(raw.identity.name).toBe("getUser");
    expect(raw.identity.kind).toBe("handler");
  });

  /** The inputs of a ts-rest handler whose one parameter is written as the pattern. */
  function inputsTakenBy(pattern: string) {
    const file = createTestProject().createSourceFile(
      "test.ts",
      `
        import { initServer } from "@ts-rest/express";
        const s = initServer();
        export const router = s.router({} as any, {
          getUser: async (${pattern}) => {
            return { status: 200, body: {} };
          },
        });
      `,
    );
    const [unit] = discoverUnits(file, tsRestPack.discovery);
    return extractCodeStructure(unit, tsRestPack).parameters.map(
      ({ name, role, field }) => ({ name, role, field }),
    );
  }

  it.each([
    [
      "a rename",
      "{ params: p, body: { name: label } }",
      [
        { name: "p", role: "pathParams", field: undefined },
        { name: "label", role: "requestBody", field: "name" },
      ],
    ],
    [
      "a quoted key",
      '{ "params": p }',
      [{ name: "p", role: "pathParams", field: undefined }],
    ],
    [
      "a nested rest",
      "{ body: { id, ...others } }",
      [
        { name: "id", role: "requestBody", field: "id" },
        { name: "others", role: "requestBody", field: undefined },
      ],
    ],
    [
      "the rest of the object",
      "{ params, ...others }",
      [
        { name: "params", role: "pathParams", field: undefined },
        { name: "others", role: "rest", field: undefined },
      ],
    ],
    [
      "a position, which is none of the object's own properties",
      "{ body: [first] }",
      [{ name: "first", role: "first", field: undefined }],
    ],
  ])("gives the role of the property %s takes", (_, pattern, inputs) => {
    expect(inputsTakenBy(pattern)).toEqual(inputs);
  });

  it("names a handler written under a quoted key by the key, without its quotes", async () => {
    const project = createTestProject();
    const source = `
      import { initServer } from "@ts-rest/express";
      const s = initServer();
      export const router = s.router({} as any, {
        "get-user": async () => {
          return { status: 200, body: {} };
        },
        "list-users"() {
          return { status: 200, body: {} };
        },
      });
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, tsRestPack.discovery);

    expect(units.map((unit) => unit.name).sort()).toEqual([
      "get-user",
      "list-users",
    ]);
  });

  it("gives each name an ArrayBindingPattern binds its own input under allPositional, skipping holes", async () => {
    const project = createTestProject();
    const source = `
      export const handler = ([state, setState, , rest]: [string, (s: string) => void, number, unknown]) => {
        return state;
      };
    `;
    const file = project.createSourceFile("test.ts", source);
    const allPositionalPack: PatternPack = {
      ...tsRestPack,
      name: "all-positional",
      discovery: [
        { kind: "handler", match: { type: "namedExport", names: ["handler"] } },
      ],
      inputMapping: { type: "allPositional" },
    };
    const units = discoverUnits(file, allPositionalPack.discovery);
    expect(units).toHaveLength(1);

    const raw = extractCodeStructure(units[0], allPositionalPack);
    expect(raw.parameters).toEqual([
      { name: "state", position: 0, role: "state", typeText: null },
      { name: "setState", position: 0, role: "setState", typeText: null },
      { name: "rest", position: 0, role: "rest", typeText: null },
    ]);
  });

  it("gives each name a nested pattern binds its own input under allPositional", () => {
    const file = createTestProject().createSourceFile(
      "test.ts",
      "export const handler = ({ owner: { id: label } }: { owner: { id: string } }) => label;",
    );
    const pack: PatternPack = {
      ...tsRestPack,
      name: "all-positional",
      discovery: [
        { kind: "handler", match: { type: "namedExport", names: ["handler"] } },
      ],
      inputMapping: { type: "allPositional" },
    };
    const [unit] = discoverUnits(file, pack.discovery);

    expect(extractCodeStructure(unit, pack).parameters).toEqual([
      {
        name: "label",
        position: 0,
        role: "owner",
        field: "id",
        typeText: null,
      },
    ]);
  });

  it("extracts dependency calls from function body", async () => {
    const project = createTestProject();
    const source = `
      import { initServer } from "@ts-rest/express";
      declare const db: { findById(id: string): Promise<any> };
      const s = initServer();
      export const router = s.router({} as any, {
        getUser: async ({ params }) => {
          const user = await db.findById(params.id);
          if (!user) return { status: 404, body: { error: "not found" } };
          return { status: 200, body: user };
        },
      });
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, tsRestPack.discovery);
    const raw = extractCodeStructure(units[0], tsRestPack);

    expect(raw.dependencyCalls).toHaveLength(1);
    expect(raw.dependencyCalls[0].name).toBe("db.findById");
    expect(raw.dependencyCalls[0].assignedTo).toBe("user");
    expect(raw.dependencyCalls[0].async).toBe(true);
  });

  it("extracts branches with conditions and terminals", async () => {
    const project = createTestProject();
    const source = `
      import { initServer } from "@ts-rest/express";
      declare const db: { findById(id: string): Promise<any> };
      const s = initServer();
      export const router = s.router({} as any, {
        getUser: async ({ params }) => {
          const user = await db.findById(params.id);
          if (!user) return { status: 404, body: { error: "not found" } };
          return { status: 200, body: user };
        },
      });
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, tsRestPack.discovery);
    const raw = extractCodeStructure(units[0], tsRestPack);

    expect(raw.branches).toHaveLength(2);

    expect(raw.branches[0].terminal.kind).toBe("response");
    expect(raw.branches[0].terminal.statusCode).toEqual({
      type: "literal",
      value: 404,
    });
    expect(raw.branches[0].isDefault).toBe(false);
    expect(raw.branches[0].conditions.length).toBeGreaterThan(0);

    expect(raw.branches[1].terminal.kind).toBe("response");
    expect(raw.branches[1].terminal.statusCode).toEqual({
      type: "literal",
      value: 200,
    });
    expect(raw.branches[1].isDefault).toBe(true);
  });

  it("extracts positional parameters (Express style)", async () => {
    const expressPack: PatternPack = {
      ...tsRestPack,
      name: "express",
      inputMapping: {
        type: "positionalParams",
        params: [
          { position: 0, role: "request" },
          { position: 1, role: "response" },
          { position: 2, role: "next" },
        ],
      },
      discovery: [
        {
          kind: "handler",
          match: { type: "namedExport", names: ["getUser"] },
        },
      ],
    };
    const project = createTestProject();
    const source = `
      export function getUser(req: any, res: any, next: any) {
        return { status: 200, body: {} };
      }
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, expressPack.discovery);
    const raw = extractCodeStructure(units[0], expressPack);

    expect(raw.parameters).toEqual([
      { name: "req", position: 0, role: "request", typeText: null },
      { name: "res", position: 1, role: "response", typeText: null },
      { name: "next", position: 2, role: "next", typeText: null },
    ]);
  });

  it("extracts non-destructured object parameter", async () => {
    const project = createTestProject();
    const source = `
      import { initServer } from "@ts-rest/express";
      const s = initServer();
      export const router = s.router({} as any, {
        getUser: async (ctx) => {
          return { status: 200, body: {} };
        },
      });
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, tsRestPack.discovery);
    const raw = extractCodeStructure(units[0], tsRestPack);

    expect(raw.parameters).toEqual([
      { name: "ctx", position: 0, role: "request", typeText: null },
    ]);
  });

  it("handles expression-body arrow with no dependency calls", async () => {
    const project = createTestProject();
    const source = `
      import { initServer } from "@ts-rest/express";
      const s = initServer();
      export const router = s.router({} as any, {
        health: async () => ({ status: 200, body: { ok: true } }),
      });
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, tsRestPack.discovery);
    const raw = extractCodeStructure(units[0], tsRestPack);

    expect(raw.dependencyCalls).toHaveLength(0);
    expect(raw.branches).toHaveLength(1);
    expect(raw.branches[0].isDefault).toBe(true);
  });

  it("extracts multiple dependency calls including sync", async () => {
    const project = createTestProject();
    const source = `
      import { initServer } from "@ts-rest/express";
      declare const db: { findById(id: string): Promise<any> };
      declare function validate(x: any): boolean;
      const s = initServer();
      export const router = s.router({} as any, {
        getUser: async ({ params }) => {
          const isValid = validate(params.id);
          const user = await db.findById(params.id);
          if (!user) return { status: 404, body: { error: "not found" } };
          return { status: 200, body: user };
        },
      });
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, tsRestPack.discovery);
    const raw = extractCodeStructure(units[0], tsRestPack);

    expect(raw.dependencyCalls).toHaveLength(2);
    expect(raw.dependencyCalls[0].name).toBe("validate");
    expect(raw.dependencyCalls[0].async).toBe(false);
    expect(raw.dependencyCalls[1].name).toBe("db.findById");
    expect(raw.dependencyCalls[1].async).toBe(true);
  });

  it("handles handler with no parameters", async () => {
    const project = createTestProject();
    const source = `
      import { initServer } from "@ts-rest/express";
      const s = initServer();
      export const router = s.router({} as any, {
        health: async () => {
          return { status: 200, body: { ok: true } };
        },
      });
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, tsRestPack.discovery);
    const raw = extractCodeStructure(units[0], tsRestPack);

    expect(raw.parameters).toEqual([]);
  });

  it("extracts dependency calls nested inside if/try blocks", async () => {
    const project = createTestProject();
    const source = `
      import { initServer } from "@ts-rest/express";
      declare const db: { findById(id: string): Promise<any>; log(msg: string): void };
      declare function validate(x: any): boolean;
      const s = initServer();
      export const router = s.router({} as any, {
        getUser: async ({ params }) => {
          const isValid = validate(params.id);
          if (isValid) {
            const user = await db.findById(params.id);
            if (user) {
              return { status: 200, body: user };
            }
          }
          try {
            const fallback = db.log("miss");
          } catch (e) {}
          return { status: 404, body: { error: "not found" } };
        },
      });
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, tsRestPack.discovery);
    const raw = extractCodeStructure(units[0], tsRestPack);

    expect(raw.dependencyCalls).toHaveLength(3);
    expect(raw.dependencyCalls.map((d) => d.name)).toEqual([
      "validate",
      "db.findById",
      "db.log",
    ]);
    expect(raw.dependencyCalls[1].async).toBe(true);
    expect(raw.dependencyCalls[2].async).toBe(false);
  });

  it("extracts ternary return branches as separate branches with conditions", async () => {
    const project = createTestProject();
    const source = `
      import { initServer } from "@ts-rest/express";
      declare const db: { findById(id: string): Promise<any> };
      const s = initServer();
      export const router = s.router({} as any, {
        getUser: async ({ params }) => {
          const user = await db.findById(params.id);
          return user
            ? { status: 200, body: user }
            : { status: 404, body: { error: "not found" } };
        },
      });
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, tsRestPack.discovery);
    const raw = extractCodeStructure(units[0], tsRestPack);

    expect(raw.branches).toHaveLength(2);

    expect(raw.branches[0].terminal.statusCode).toEqual({
      type: "literal",
      value: 200,
    });
    expect(raw.branches[0].conditions.length).toBeGreaterThan(0);
    expect(raw.branches[0].conditions[0].polarity).toBe("positive");

    expect(raw.branches[1].terminal.statusCode).toEqual({
      type: "literal",
      value: 404,
    });
    expect(raw.branches[1].conditions.length).toBeGreaterThan(0);
    expect(raw.branches[1].conditions[0].polarity).toBe("negative");
  });

  it("extracts destructured dependency call assignedTo as null", async () => {
    const project = createTestProject();
    const source = `
      import { initServer } from "@ts-rest/express";
      declare const db: { find(id: string): Promise<{ name: string; email: string }> };
      const s = initServer();
      export const router = s.router({} as any, {
        getUser: async ({ params }) => {
          const { name, email } = await db.find(params.id);
          return { status: 200, body: { name, email } };
        },
      });
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, tsRestPack.discovery);
    const raw = extractCodeStructure(units[0], tsRestPack);

    expect(raw.dependencyCalls).toHaveLength(1);
    expect(raw.dependencyCalls[0].name).toBe("db.find");
    expect(raw.dependencyCalls[0].assignedTo).toBeNull();
    expect(raw.dependencyCalls[0].async).toBe(true);
  });
});

describe("readContract", () => {
  it("reads contract responses from same-file contract definition", async () => {
    const project = createTestProject();
    const source = `
      import { initContract } from "@ts-rest/core";
      import { initServer } from "@ts-rest/express";

      const c = initContract();
      const contract = c.router({
        getUser: {
          method: "GET",
          path: "/users/:id",
          responses: {
            200: null as any,
            404: null as any,
          },
        },
      });

      const s = initServer();
      export const router = s.router(contract, {
        getUser: async ({ params }) => {
          return { status: 200, body: {} };
        },
      });
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, tsRestPack.discovery);

    expect(units).toHaveLength(1);

    const result = readContract(
      units[0],
      tsRestPack.contractReading ??
        raise("ts-rest pack missing contractReading"),
      tsRestPack.name,
      new ResolutionStore(),
    );

    expect(result).not.toBeNull();
    expect(result?.declaredContract.responses).toEqual([
      { statusCode: 200 },
      { statusCode: 404 },
    ]);
    expect(result?.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/users/:id" },
      recognition: "ts-rest",
    });
  });

  it("reads the contract of a handler written outside the router call", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/handlers.ts",
      `
      export const gizmoHandlers = {
        async getGizmo() { return { status: 200, body: {} }; },
      };
      `,
    );
    const file = project.createSourceFile(
      "/router.ts",
      `
      import { initContract } from "@ts-rest/core";
      import { initServer } from "@ts-rest/express";
      import { gizmoHandlers } from "./handlers";

      const c = initContract();
      const contract = c.router({
        getGadget: {
          method: "GET",
          path: "/gadgets/:id",
          responses: { 200: null as any, 404: null as any },
        },
        getGizmo: {
          method: "GET",
          path: "/gizmos/:id",
          responses: { 200: null as any },
        },
      });

      const s = initServer();
      const getGadget = async () => ({ status: 200, body: {} });
      export const gadgets = s.router(contract, { getGadget });
      export const gizmos = s.router(contract, gizmoHandlers);
      `,
    );
    const resolution = new ResolutionStore();
    resolution.extractFiles(project.getSourceFiles());
    const units = discoverUnits(file, tsRestPack.discovery, resolution);

    const read = units.map((unit) =>
      readContract(
        unit,
        tsRestPack.contractReading ??
          raise("ts-rest pack missing contractReading"),
        tsRestPack.name,
        resolution,
      ),
    );
    expect(units.map((unit) => unit.name)).toEqual(["getGadget", "getGizmo"]);
    expect(read.map((one) => one?.boundaryBinding?.semantics)).toEqual([
      { name: "rest", method: "GET", path: "/gadgets/:id" },
      { name: "rest", method: "GET", path: "/gizmos/:id" },
    ]);
    expect(read.map((one) => one?.declaredContract.responses.length)).toEqual([
      2, 1,
    ]);
  });

  it("returns null when handler is not in a router call", async () => {
    const project = createTestProject();
    const source = `
      export async function standalone() {
        return { status: 200, body: {} };
      }
    `;
    const file = project.createSourceFile("test.ts", source);

    const fn = file.getFunctions()[0];
    const result = readContract(
      { func: fn, kind: "handler", name: "standalone" },
      tsRestPack.contractReading ??
        raise("ts-rest pack missing contractReading"),
      tsRestPack.name,
      new ResolutionStore(),
    );

    expect(result).toBeNull();
  });

  it("returns null when handler name does not match any contract endpoint", async () => {
    const project = createTestProject();
    const source = `
      import { initContract } from "@ts-rest/core";
      import { initServer } from "@ts-rest/express";

      const c = initContract();
      const contract = c.router({
        getUser: {
          method: "GET",
          path: "/users/:id",
          responses: { 200: null as any },
        },
      });

      const s = initServer();
      export const router = s.router(contract, {
        deleteUser: async () => {
          return { status: 200, body: {} };
        },
      });
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, tsRestPack.discovery);

    expect(units).toHaveLength(1);
    expect(units[0].name).toBe("deleteUser");

    const result = readContract(
      units[0],
      tsRestPack.contractReading ??
        raise("ts-rest pack missing contractReading"),
      tsRestPack.name,
      new ResolutionStore(),
    );
    expect(result).toBeNull();
  });

  it("reads the responses off a registration-argument route object", () => {
    const project = createTestProject();
    const source = `
      import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
      const routes = {
        provision: createRoute({
          method: "post",
          path: "/v1/tenants/{tenantId}/provision",
          responses: { 200: { description: "ok" }, 409: { description: "conflict" } },
        }),
      } as const;
      export function register(app: OpenAPIHono): void {
        app.openapi(routes.provision as any, async (c) => c.json({}, 200));
      }
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, zodOpenapiPack.discovery);
    expect(units).toHaveLength(1);

    const result = readContract(
      units[0],
      zodOpenapiPack.contractReading ??
        raise("zod-openapi pack missing contractReading"),
      zodOpenapiPack.name,
      new ResolutionStore(),
    );
    expect(result?.declaredContract.responses).toEqual([
      { statusCode: 200 },
      { statusCode: 409 },
    ]);
    expect(result?.declaredContract.provenance).toBe("independent");
  });

  it("reads the responses for a handler passed to the registration by name", () => {
    const project = createTestProject();
    const source = `
      import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
      const provision = createRoute({
        method: "post",
        path: "/v1/tenants/{tenantId}/provision",
        responses: { 200: { description: "ok" }, 409: { description: "conflict" } },
      });
      const provisionTenant = async (c: any) => c.json({}, 200);
      export function register(app: OpenAPIHono): void {
        app.openapi(provision, provisionTenant);
      }
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, zodOpenapiPack.discovery);
    expect(units).toHaveLength(1);

    const result = readContract(
      units[0],
      zodOpenapiPack.contractReading ??
        raise("zod-openapi pack missing contractReading"),
      zodOpenapiPack.name,
      new ResolutionStore(),
    );
    expect(result?.declaredContract.responses).toEqual([
      { statusCode: 200 },
      { statusCode: 409 },
    ]);
  });

  it("counts the statuses a route spreads in from a shared object", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/errors.ts",
      `
      export const errorResponses = {
        401: { description: "unauthorized" },
        ...{ 503: { description: "unavailable" } },
      };
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
      import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
      import { errorResponses } from "./errors";
      const routes = {
        read: createRoute({
          method: "get",
          path: "/v1/tenants/{tenantId}",
          responses: { 200: { description: "ok" }, ...errorResponses },
        }),
      } as const;
      export function register(app: OpenAPIHono): void {
        app.openapi(routes.read as any, async (c) => c.json({}, 200));
      }
      `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [zodOpenapiPack],
    });

    const [route] = await adapter.extractAll();
    expect(
      readHttpMetadata(route)?.declaredContract?.responses.map(
        (one) => one.statusCode,
      ),
    ).toEqual([200, 401, 503]);
  });

  it("returns null when a registration-argument handler stands alone", () => {
    const project = createTestProject();
    const source = `
      export async function standalone() {
        return null;
      }
    `;
    const file = project.createSourceFile("test.ts", source);
    const fn = file.getFunctions()[0];

    const result = readContract(
      { func: fn, kind: "handler", name: "standalone" },
      zodOpenapiPack.contractReading ??
        raise("zod-openapi pack missing contractReading"),
      zodOpenapiPack.name,
      new ResolutionStore(),
    );
    expect(result).toBeNull();
  });

  it("reads contract for method-shorthand handlers", async () => {
    const project = createTestProject();
    const source = `
      import { initContract } from "@ts-rest/core";
      import { initServer } from "@ts-rest/express";

      const c = initContract();
      const contract = c.router({
        getUser: {
          method: "GET",
          path: "/users/:id",
          responses: { 200: null as any, 404: null as any },
        },
      });

      const s = initServer();
      export const router = s.router(contract, {
        async getUser({ params }) {
          return { status: 200, body: {} };
        },
      });
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, tsRestPack.discovery);

    expect(units).toHaveLength(1);

    const result = readContract(
      units[0],
      tsRestPack.contractReading ??
        raise("ts-rest pack missing contractReading"),
      tsRestPack.name,
      new ResolutionStore(),
    );

    expect(result).not.toBeNull();
    expect(result?.declaredContract.responses).toHaveLength(2);
    expect(restMethodOf(result ?? null)).toBe("GET");
  });

  it("extracts body TypeShape from c.type<T>() declarations", async () => {
    const project = createTestProject();
    const source = `
      import { initContract } from "@ts-rest/core";
      import { initServer } from "@ts-rest/express";

      const c = initContract();
      const contract = c.router({
        getUser: {
          method: "GET",
          path: "/users/:id",
          responses: {
            200: c.type<{ id: string; name: string }>(),
            404: c.type<{ error: string }>(),
          },
        },
      });

      const s = initServer();
      export const router = s.router(contract, {
        getUser: async () => ({ status: 200, body: { id: "x", name: "y" } }),
      });
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, tsRestPack.discovery);
    const result = readContract(
      units[0],
      tsRestPack.contractReading ??
        raise("ts-rest pack missing contractReading"),
      tsRestPack.name,
      new ResolutionStore(),
    );

    expect(result).not.toBeNull();
    if (result === null) {
      throw new Error("expected contract result");
    }
    const [ok, notFound] = result.declaredContract.responses;
    expect(ok).toEqual({
      statusCode: 200,
      body: {
        type: "record",
        properties: { id: { type: "text" }, name: { type: "text" } },
      },
    });
    expect(notFound).toEqual({
      statusCode: 404,
      body: {
        type: "record",
        properties: { error: { type: "text" } },
      },
    });
  });

  it("omits body when response schema is not a c.type<T>() call", async () => {
    const project = createTestProject();
    const source = `
      import { initContract } from "@ts-rest/core";
      import { initServer } from "@ts-rest/express";

      const c = initContract();
      const contract = c.router({
        getUser: {
          method: "GET",
          path: "/users/:id",
          responses: {
            200: null as any,
          },
        },
      });

      const s = initServer();
      export const router = s.router(contract, {
        getUser: async () => ({ status: 200, body: {} }),
      });
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, tsRestPack.discovery);
    const result = readContract(
      units[0],
      tsRestPack.contractReading ??
        raise("ts-rest pack missing contractReading"),
      tsRestPack.name,
      new ResolutionStore(),
    );

    expect(result).not.toBeNull();
    expect(result?.declaredContract.responses).toEqual([{ statusCode: 200 }]);
  });

  it("returns null boundaryBinding when contract has no method or path", async () => {
    const project = createTestProject();
    const source = `
      import { initContract } from "@ts-rest/core";
      import { initServer } from "@ts-rest/express";

      const c = initContract();
      const contract = c.router({
        process: {
          responses: { 200: null as any },
        },
      });

      const s = initServer();
      export const router = s.router(contract, {
        process: async () => {
          return { status: 200, body: {} };
        },
      });
    `;
    const file = project.createSourceFile("test.ts", source);
    const units = discoverUnits(file, tsRestPack.discovery);
    const result = readContract(
      units[0],
      tsRestPack.contractReading ??
        raise("ts-rest pack missing contractReading"),
      tsRestPack.name,
      new ResolutionStore(),
    );

    expect(result).not.toBeNull();
    expect(result?.boundaryBinding).toBeNull();
  });

  it("reads a contract the server imports through a barrel", () => {
    const project = createTestProject();
    project.createSourceFile(
      "/contract/users.ts",
      `
      import { initContract } from "@ts-rest/core";
      const c = initContract();
      export const usersContract = c.router({
        getUser: {
          method: "GET",
          path: "/users/:id",
          responses: { 200: null as any },
        },
      });
      `,
    );
    project.createSourceFile("/contract/index.ts", `export * from "./users";`);
    const file = project.createSourceFile(
      "/server.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { usersContract } from "./contract/index";

      const s = initServer();
      export const router = s.router(usersContract, {
        getUser: async () => ({ status: 200, body: {} }),
      });
      `,
    );
    const units = discoverUnits(file, tsRestPack.discovery);

    const result = readContract(
      units[0],
      tsRestPack.contractReading ??
        raise("ts-rest pack missing contractReading"),
      tsRestPack.name,
      new ResolutionStore(),
    );

    expect(restMethodOf(result ?? null)).toBe("GET");
    expect(restPathOf(result ?? null)).toBe("/users/:id");
  });

  it("reads a composed contract whose sub-contract lives in another module", () => {
    const project = createTestProject();
    project.createSourceFile(
      "/contract/internal.ts",
      `
      import { initContract } from "@ts-rest/core";
      const ic = initContract();
      export const internalApi = ic.router({
        fetchThing: {
          method: "GET",
          path: "/things/:id",
          responses: { 200: null as any },
        },
      });
      `,
    );
    project.createSourceFile(
      "/contract/index.ts",
      `
      import { initContract } from "@ts-rest/core";
      import { internalApi } from "./internal";
      const c = initContract();
      export const apiContract = c.router({ internal: internalApi });
      `,
    );
    const file = project.createSourceFile(
      "/server.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { apiContract } from "./contract/index";

      const s = initServer();
      export const router = s.router(apiContract.internal, {
        fetchThing: async () => ({ status: 200, body: {} }),
      });
      `,
    );
    const units = discoverUnits(file, tsRestPack.discovery);

    const result = readContract(
      units[0],
      tsRestPack.contractReading ??
        raise("ts-rest pack missing contractReading"),
      tsRestPack.name,
      new ResolutionStore(),
    );

    expect(restPathOf(result ?? null)).toBe("/things/:id");
  });

  it("reads a path the contract states as a constant from another module", () => {
    const project = createTestProject();
    project.createSourceFile("/paths.ts", `export const USERS = "/users";`);
    const file = project.createSourceFile(
      "/server.ts",
      `
      import { initContract } from "@ts-rest/core";
      import { initServer } from "@ts-rest/express";
      import { USERS } from "./paths";

      const c = initContract();
      const contract = c.router({
        getUser: {
          method: "GET",
          path: \`\${USERS}/:id\`,
          responses: { 200: null as any },
        },
      });

      const s = initServer();
      export const router = s.router(contract, {
        getUser: async () => ({ status: 200, body: {} }),
      });
      `,
    );
    const units = discoverUnits(file, tsRestPack.discovery);

    const result = readContract(
      units[0],
      tsRestPack.contractReading ??
        raise("ts-rest pack missing contractReading"),
      tsRestPack.name,
      new ResolutionStore(),
    );

    expect(restPathOf(result ?? null)).toBe("/users/:id");
  });

  it("reads an endpoint the routes object spreads in from a base object", () => {
    const project = createTestProject();
    const file = project.createSourceFile(
      "/server.ts",
      `
      import { initContract } from "@ts-rest/core";
      import { initServer } from "@ts-rest/express";

      const c = initContract();
      const baseRoutes = {
        getUser: {
          method: "GET",
          path: "/users/:id",
          responses: { 200: null as any },
        },
      };
      const contract = c.router({ ...baseRoutes });

      const s = initServer();
      export const router = s.router(contract, {
        getUser: async () => ({ status: 200, body: {} }),
      });
      `,
    );
    const units = discoverUnits(file, tsRestPack.discovery);

    const result = readContract(
      units[0],
      tsRestPack.contractReading ??
        raise("ts-rest pack missing contractReading"),
      tsRestPack.name,
      new ResolutionStore(),
    );

    expect(restPathOf(result ?? null)).toBe("/users/:id");
  });
});

describe("module imports on summaries", () => {
  it("records which project files a summary's own file imports", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/helper.ts",
      "export const helper = (): number => 1;",
    );
    project.createSourceFile(
      "/api.ts",
      `
      import { initContract } from "@ts-rest/core";
      import { initServer } from "@ts-rest/express";
      import { helper } from "./helper";

      const c = initContract();
      const contract = c.router({
        getUser: {
          method: "GET",
          path: "/users/:id",
          responses: { 200: null as any },
        },
      });
      const s = initServer();
      export const router = s.router(contract, {
        getUser: async () => {
          return { status: 200, body: { n: helper() } };
        },
      });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();
    const getUser = summaries.find((s) => s.identity.name === "getUser");
    expect(getUser?.metadata?.moduleImports).toEqual(["/helper.ts"]);
  });
});

const graphqlServerPack: PatternPack = {
  name: "apollo",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    {
      kind: "resolver",
      match: {
        type: "resolverMap",
        importModule: "@apollo/server",
        importName: "ApolloServer",
        mapProperty: "resolvers",
      },
    },
  ],
  terminals: [],
  inputMapping: {
    type: "positionalParams",
    params: [
      { position: 0, role: "parent" },
      { position: 1, role: "args" },
    ],
  },
};

describe("a GraphQL server's schema", () => {
  async function summariesForServer(): Promise<BehavioralSummary[]> {
    const project = createTestProject();
    project.createSourceFile(
      "/server.ts",
      `
      import { ApolloServer } from "@apollo/server";
      new ApolloServer({
        typeDefs: \`type Query { ping: String  pong: String }\`,
        resolvers: {
          Query: { ping: () => "pong", pong: () => "ping" },
        },
      });
      `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [graphqlServerPack],
      cacheDir: null,
    });
    return adapter.extractAll();
  }

  it("is stated once, on a summary for the file that declares it", async () => {
    const summaries = await summariesForServer();
    const withSdl = summaries.filter(
      (s) => readGraphqlMetadata(s)?.schemaSdl !== undefined,
    );
    expect(withSdl).toHaveLength(1);
    expect(withSdl[0]?.identity.boundaryBinding).toBeNull();
    expect(
      readGraphqlMetadata(withSdl[0] as BehavioralSummary)?.schemaSdl,
    ).toContain("type Query");
    expect(withSdl[0]?.location.file).toBe("/server.ts");
  });

  it("is what every resolver in the map points at", async () => {
    const summaries = await summariesForServer();
    const resolvers = summaries.filter((s) => s.kind === "resolver");
    expect(resolvers.map((s) => s.identity.name).sort()).toEqual([
      "Query.ping",
      "Query.pong",
    ]);
    for (const resolver of resolvers) {
      expect(readSourceDocumentMetadata(resolver)?.label).toBe("/server.ts");
      expect(readGraphqlMetadata(resolver)?.schemaSdl).toBeUndefined();
    }
  });
});

describe("library env-read markers", () => {
  const { contractReading: _dropped, ...zodOpenapiBase } = zodOpenapiPack;
  const packWithLibraryVars: PatternPack = {
    ...zodOpenapiBase,
    name: "aws-lambda",
    discovery: [],
    libraryEnvVars: [
      { module: "@aws-lambda-powertools/", prefixes: ["POWERTOOLS_"] },
    ],
  };

  it("emits one marker when a project file imports the declared library", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/handler.ts",
      `
      import { Logger } from "@aws-lambda-powertools/logger";
      export const logger = new Logger();
      `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [packWithLibraryVars],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();
    const marker = summaries.find(
      (s) => s.metadata?.libraryEnvReads !== undefined,
    );
    expect(marker?.metadata?.libraryEnvReads).toEqual({
      module: "@aws-lambda-powertools/",
      prefixes: ["POWERTOOLS_"],
    });
    expect(marker?.location.file).toBe("/handler.ts");
  });

  it("emits nothing when no file imports the library", async () => {
    const project = createTestProject();
    project.createSourceFile("/plain.ts", "export const x = 1;");
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [packWithLibraryVars],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();
    expect(
      summaries.find((s) => s.metadata?.libraryEnvReads !== undefined),
    ).toBeUndefined();
  });

  it("emits runtimeEnvVars markers when a summary in the run reads runtime config", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/handler.ts",
      "export function handler() { return process.env.TABLE_NAME; }",
    );
    const exportPack: PatternPack = {
      name: "exports-test",
      protocol: "in-process",
      languages: ["typescript"],
      discovery: [
        {
          kind: "handler",
          match: { type: "namedExport", names: ["handler"] },
        },
      ],
      terminals: [],
      inputMapping: { type: "positionalParams", params: [] },
    };
    const runtimePack: PatternPack = {
      ...zodOpenapiBase,
      name: "node",
      discovery: [],
      accessRecognizers: [
        (access) =>
          (access as Node).getText() === "process.env.TABLE_NAME"
            ? [
                {
                  type: "interaction",
                  binding: {
                    transport: "in-process",
                    semantics: { name: "runtime-config" },
                    recognition: "node",
                  },
                  interaction: {
                    class: "config-read",
                    name: "TABLE_NAME",
                    defaulted: false,
                  },
                },
              ]
            : null,
      ],
      runtimeEnvVars: ["NODE_OPTIONS", "TZ"],
    };
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [exportPack, runtimePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();
    const marker = summaries.find((s) => s.identity.name === "node env reads");
    expect(marker?.metadata?.libraryEnvReads).toEqual({
      module: "node",
      names: ["NODE_OPTIONS", "TZ"],
      extensions: expect.arrayContaining([".ts", ".js"]),
    });
  });
});

describe("createTypeScriptAdapter: ts-rest fixtures", () => {
  it("extracts summaries from fixture handler file", async () => {
    const project = createFixtureProject();
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const handlerPath = project
      .getSourceFiles()
      .find((f) => f.getFilePath().endsWith("handlers.ts"))
      ?.getFilePath();

    const resolvedHandlerPath =
      handlerPath ?? raise("handlers.ts source file not loaded");

    const summaries = await adapter.extractFromFiles([resolvedHandlerPath]);

    expect(summaries).toHaveLength(2);

    const names = summaries.map((s) => s.identity.name).sort();
    expect(names).toEqual(["createUser", "getUser"]);
  });

  it("getUser handler has correct transitions", async () => {
    const project = createFixtureProject();
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const getUser = summaries.find((s) => s.identity.name === "getUser");

    expect(getUser).toBeDefined();
    expect(getUser?.kind).toBe("handler");

    expect(getUser?.transitions).toHaveLength(4);

    const statusCodes = getUser?.transitions.map((t) => {
      if (
        t.output.type === "response" &&
        t.output.statusCode?.type === "literal"
      ) {
        return t.output.statusCode.value;
      }
      return null;
    });
    expect(statusCodes).toEqual([404, 404, 404, 200]);

    expect(getUser?.transitions[3].isDefault).toBe(true);

    expect(getUser?.transitions[0].isDefault).toBe(false);
    expect(getUser?.transitions[1].isDefault).toBe(false);
    expect(getUser?.transitions[2].isDefault).toBe(false);
  });

  it("getUser handler has correct inputs", async () => {
    const project = createFixtureProject();
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const getUser = summaries.find((s) => s.identity.name === "getUser");

    expect(getUser).toBeDefined();

    const paramsInput = getUser?.inputs.find(
      (i) => i.type === "parameter" && i.name === "params",
    );
    expect(paramsInput).toBeDefined();
    expect(paramsInput?.type).toBe("parameter");
    if (paramsInput?.type === "parameter") {
      expect(paramsInput?.role).toBe("pathParams");
    }
  });

  it("getUser handler detects contract gap for undeclared 500", async () => {
    const project = createFixtureProject();
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const getUser = summaries.find((s) => s.identity.name === "getUser");

    expect(getUser).toBeDefined();

    const gap500 = getUser?.gaps.find((g) => g.description.includes("500"));
    expect(gap500).toBeDefined();
    expect(gap500?.type).toBe("unhandledCase");
    expect(gap500?.description).toContain("never produced");
  });

  it("getUser handler has dependency call for db.findById", async () => {
    const project = createFixtureProject();
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const getUser = summaries.find((s) => s.identity.name === "getUser");

    expect(getUser).toBeDefined();

    expect(getUser?.metadata).toBeDefined();
    if (getUser === undefined) {
      return;
    }
    expect(readHttpMetadata(getUser)?.declaredContract).toBeDefined();
  });

  it("getUser handler has high confidence when all conditions are structured", async () => {
    const project = createFixtureProject();
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const getUser = summaries.find((s) => s.identity.name === "getUser");

    expect(getUser).toBeDefined();
    expect(getUser?.confidence.level).toBe("high");
  });

  it("createUser handler has correct transitions", async () => {
    const project = createFixtureProject();
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const createUser = summaries.find((s) => s.identity.name === "createUser");

    expect(createUser).toBeDefined();
    expect(createUser?.kind).toBe("handler");

    expect(createUser?.transitions).toHaveLength(2);

    const statusCodes = createUser?.transitions.map((t) => {
      if (
        t.output.type === "response" &&
        t.output.statusCode?.type === "literal"
      ) {
        return t.output.statusCode.value;
      }
      return null;
    });
    expect(statusCodes).toEqual([400, 201]);
  });

  it("getUser handler has boundary binding from contract", async () => {
    const project = createFixtureProject();
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const getUser = summaries.find((s) => s.identity.name === "getUser");

    expect(getUser).toBeDefined();
    expect(getUser?.identity.boundaryBinding).toBeDefined();
    expect(restMethodOf(getUser)).toBe("GET");
    expect(restPathOf(getUser)).toBe("/users/:id");
  });

  it("extractAll skips declaration files", async () => {
    const project = createFixtureProject();

    project.createSourceFile(
      "types.d.ts",
      "export interface Foo { bar: string }",
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();

    const names = summaries.map((s) => s.identity.name).sort();
    expect(names).toEqual(["createUser", "getUser"]);
  });

  it("getUser conditions are structured predicates, not opaque", async () => {
    const project = createFixtureProject();
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const getUser = summaries.find((s) => s.identity.name === "getUser");
    expect(getUser).toBeDefined();

    if (getUser === undefined) {
      throw new Error("expected getUser summary");
    }
    for (const t of getUser.transitions) {
      for (const c of t.conditions) {
        expect(c.type).not.toBe("opaque");
      }
    }

    const t0 = getUser.transitions[0];
    expect(t0.conditions).toHaveLength(1);
    expect(t0.conditions[0].type).toBe("truthinessCheck");
    if (t0.conditions[0].type === "truthinessCheck") {
      expect(t0.conditions[0].negated).toBe(true);
      expect(t0.conditions[0].subject.type).toBe("derived");
    }

    const t1 = getUser?.transitions[1];
    expect(t1.conditions.length).toBeGreaterThanOrEqual(2);
    expect(t1.conditions[0].type).toBe("negation");
    const t1Last = t1.conditions[t1.conditions.length - 1];
    expect(t1Last.type).toBe("truthinessCheck");
    if (t1Last.type === "truthinessCheck") {
      expect(t1Last.negated).toBe(true);
      expect(t1Last.subject.type).toBe("dependency");
    }

    const t2 = getUser?.transitions[2];
    expect(t2.conditions.length).toBeGreaterThanOrEqual(3);
    const t2Last = t2.conditions[t2.conditions.length - 1];
    expect(t2Last.type).toBe("truthinessCheck");
    if (t2Last.type === "truthinessCheck") {
      expect(t2Last.negated).toBe(false);
      expect(t2Last.subject.type).toBe("derived");
      if (t2Last.subject.type === "derived") {
        expect(t2Last.subject.derivation.type).toBe("propertyAccess");
        if (t2Last.subject.derivation.type === "propertyAccess") {
          expect(t2Last.subject.derivation.property).toBe("deletedAt");
        }
      }
    }
  });

  it("createUser guard condition has compound or predicate", async () => {
    const project = createFixtureProject();
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const createUser = summaries.find((s) => s.identity.name === "createUser");
    expect(createUser).toBeDefined();
    if (createUser === undefined) {
      throw new Error("expected createUser summary");
    }

    const t0 = createUser.transitions[0];
    expect(t0.conditions.length).toBeGreaterThan(0);
  });

  it("produces reverse gap when handler returns undeclared status", async () => {
    const project = createTestProject();
    const source = `
      import { initContract } from "@ts-rest/core";
      import { initServer } from "@ts-rest/express";

      const c = initContract();
      const contract = c.router({
        getUser: {
          method: "GET",
          path: "/users/:id",
          responses: {
            200: null as any,
          },
        },
      });

      const s = initServer();
      export const router = s.router(contract, {
        getUser: async ({ params }) => {
          if (!params.id) return { status: 400 as const, body: { error: "bad" } };
          return { status: 200 as const, body: { id: params.id } };
        },
      });
    `;
    const file = project.createSourceFile("test.ts", source);
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });
    const summaries = await adapter.extractFromFiles([file.getFilePath()]);

    expect(summaries).toHaveLength(1);

    const reverseGap = summaries[0].gaps.find((g) =>
      g.description.includes("400"),
    );
    expect(reverseGap).toBeDefined();
    expect(reverseGap?.description).toContain("not declared");
  });

  it("gapHandling: silent suppresses all gaps", async () => {
    const project = createFixtureProject();
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
      extractorOptions: { gapHandling: "silent" },
    });

    const summaries = await adapter.extractAll();
    const getUser = summaries.find((s) => s.identity.name === "getUser");

    expect(getUser).toBeDefined();
    expect(getUser?.gaps).toEqual([]);
  });

  it("file with no matching handlers produces empty result", async () => {
    const project = createTestProject();
    const source = `
      export function helper(x: number) { return x + 1; }
    `;
    project.createSourceFile("utils.ts", source);

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    expect(summaries).toEqual([]);
  });

  it("extractFromFiles silently skips nonexistent paths", async () => {
    const project = createFixtureProject();
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractFromFiles(["/does/not/exist.ts"]);
    expect(summaries).toEqual([]);
  });
});

describe("createTypeScriptAdapter: cross-pack dedup", () => {
  it("produces one summary per (function, kind) even when multiple packs discover the same unit", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "Button.tsx",
      `
      export default function Button({ label }: { label: string }) {
        return <button>{label}</button>;
      }
    `,
    );

    const packA: PatternPack = {
      name: "pack-a",
      protocol: "in-process",
      languages: ["typescript"],
      discovery: [
        {
          kind: "component",
          match: { type: "namedExport", names: ["default"] },
        },
      ],
      terminals: [
        { kind: "render", match: { type: "jsxReturn" }, extraction: {} },
      ],
      inputMapping: { type: "componentProps", paramPosition: 0 },
    };
    const packB: PatternPack = { ...packA, name: "pack-b" };

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [packA, packB],
    });

    const summaries = (await adapter.extractAll()).filter(
      (s) => s.identity.name === "Button",
    );
    expect(summaries).toHaveLength(1);
    expect(summaries[0].identity.boundaryBinding?.recognition).toBe("pack-a");
  });

  it("respects framework order: first-listed wins", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "Thing.tsx",
      "export default function Thing() { return <div />; }",
    );
    const makePack = (name: string): PatternPack => ({
      name,
      protocol: "in-process",
      languages: ["typescript"],
      discovery: [
        {
          kind: "component",
          match: { type: "namedExport", names: ["default"] },
        },
      ],
      terminals: [
        { kind: "render", match: { type: "jsxReturn" }, extraction: {} },
      ],
      inputMapping: { type: "componentProps", paramPosition: 0 },
    });

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [makePack("react-router"), makePack("react")],
    });

    const summaries = (await adapter.extractAll()).filter(
      (s) => s.identity.name === "Thing",
    );
    expect(summaries).toHaveLength(1);
    expect(summaries[0].identity.boundaryBinding?.recognition).toBe(
      "react-router",
    );
  });
});

/**
 * A stand-in for a storage pack: it fires on `query({ TableName, IndexName })`
 * and reads the table and the index straight off the literal.
 */
const storagePack: PatternPack = {
  name: "storage",
  protocol: "in-process",
  languages: ["typescript"],
  discovery: [],
  terminals: [],
  inputMapping: { type: "allPositional" },
  accessRecognizers: [
    (access) => {
      const node = access as Node;
      if (
        !Node.isCallExpression(node) ||
        node.getExpression().getText() !== "query"
      ) {
        return null;
      }
      const input = node.getArguments()[0];
      if (input === undefined || !Node.isObjectLiteralExpression(input)) {
        return null;
      }
      const literal = (name: string): string | null => {
        const property = input.getProperty(name);
        const value = Node.isPropertyAssignment(property)
          ? property.getInitializer()
          : undefined;
        return value !== undefined && Node.isStringLiteral(value)
          ? value.getLiteralValue()
          : null;
      };
      return [
        {
          type: "interaction",
          binding: storageBinding({
            recognition: "storage",
            storageSystem: "aws.dynamodb",
            scope: "default",
            container: literal("TableName"),
            accessPath: literal("IndexName"),
          }),
          callee: "query",
          interaction: {
            class: "storage-access",
            kind: "read",
            fields: ["*"],
            operation: "Query",
          },
        },
      ];
    },
  ],
};

describe("createTypeScriptAdapter: aliased decorator imports", () => {
  const NEST_TYPES: Readonly<Record<string, string>> = {
    "/node_modules/@nestjs/common/package.json": JSON.stringify({
      name: "@nestjs/common",
      types: "index.d.ts",
    }),
    "/node_modules/@nestjs/common/index.d.ts": `
      export declare function Controller(prefix?: string): ClassDecorator;
      export declare function Get(path?: string): MethodDecorator;
      export declare function Post(path?: string): MethodDecorator;
    `,
  };
  const decoratedRoutePack: PatternPack = {
    name: "nest-test",
    protocol: "http",
    languages: ["typescript"],
    discovery: [
      {
        kind: "handler",
        match: {
          type: "decoratedRoute",
          importModule: "@nestjs/common",
          classDecorators: ["Controller"],
          methodDecoratorRouteMap: { Get: "GET", Post: "POST" },
        },
      },
    ],
    terminals: [
      { kind: "return", match: { type: "returnStatement" }, extraction: {} },
    ],
    inputMapping: { type: "positionalParams", params: [] },
  };

  async function extractController(source: string) {
    const project = createTestProject();
    for (const [file, text] of Object.entries(NEST_TYPES)) {
      project.createSourceFile(file, text);
    }
    project.createSourceFile("/app/orders.controller.ts", source);
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [decoratedRoutePack],
    });
    return await adapter.extractAll();
  }

  it("discovers a handler whose decorator was imported under an alias", async () => {
    const summaries = await extractController(`
      import { Controller, Get as HttpGet } from "@nestjs/common";

      @Controller("orders")
      export class OrdersController {
        @HttpGet(":id")
        getOrder() {
          return { id: 1 };
        }
      }
    `);

    const handler = summaries.find((one) =>
      one.identity.name.includes("getOrder"),
    );
    expect(handler).toBeDefined();
    expect(handler?.identity.boundaryBinding?.semantics).toMatchObject({
      name: "rest",
      method: "GET",
    });
  });

  it("ignores a foreign export renamed to a decorator's name", async () => {
    const summaries = await extractController(`
      import { Controller, Post as Get } from "@nestjs/common";

      @Controller("orders")
      export class OrdersController {
        @Get(":id")
        getOrder() {
          return { id: 1 };
        }
      }
    `);

    const handler = summaries.find((one) =>
      one.identity.name.includes("getOrder"),
    );
    expect(handler?.identity.boundaryBinding?.semantics).toMatchObject({
      name: "rest",
      method: "POST",
    });
  });
});

describe("createTypeScriptAdapter: componentProps roles", () => {
  it("keeps the passed name through renames and marks a rest binding", async () => {
    const pack: PatternPack = {
      name: "test-components",
      protocol: "in-process",
      languages: ["typescript"],
      discovery: [
        { kind: "component", match: { type: "namedExport", names: ["Chip"] } },
      ],
      terminals: [
        { kind: "return", match: { type: "returnStatement" }, extraction: {} },
      ],
      inputMapping: { type: "componentProps", paramPosition: 0 },
    };
    const project = createTestProject();
    project.createSourceFile(
      "chip.tsx",
      `
      export function Chip({
        label,
        totalCount: _totalCount,
        "aria-label": ariaLabel,
        ...rest
      }: { label: string; totalCount: number; "aria-label": string } & Record<
        string,
        unknown
      >) {
        return <span {...rest}>{label}{String(_totalCount)}{ariaLabel}</span>;
      }
    `,
    );
    const adapter = createTypeScriptAdapter({ project, frameworks: [pack] });
    const summaries = await adapter.extractAll();
    const chip = summaries.find((one) => one.identity.name === "Chip");
    expect(
      chip?.inputs.flatMap((input) =>
        input.type === "parameter" ? [[input.name, input.role]] : [],
      ),
    ).toEqual([
      ["label", "label"],
      ["_totalCount", "totalCount"],
      ["ariaLabel", "aria-label"],
      ["rest", "rest"],
    ]);
  });

  it("reads a prop destructured again as a field of that prop", async () => {
    const pack: PatternPack = {
      name: "test-components",
      protocol: "in-process",
      languages: ["typescript"],
      discovery: [
        { kind: "component", match: { type: "namedExport", names: ["Nav"] } },
      ],
      terminals: [
        { kind: "return", match: { type: "returnStatement" }, extraction: {} },
      ],
      inputMapping: { type: "componentProps", paramPosition: 0 },
    };
    const project = createTestProject();
    project.createSourceFile(
      "nav.tsx",
      `
      type NavProps = {
        data: { menu: string[]; brand_name: string; extra: number; more: number };
        pair: [string, string];
        compact: boolean;
      };
      export function Nav({
        data: { menu, brand_name: brandName, ...others },
        pair: [first],
        compact,
      }: NavProps) {
        return <nav>{menu.length}{brandName}{first}{String(others)}</nav>;
      }
    `,
    );
    const adapter = createTypeScriptAdapter({ project, frameworks: [pack] });
    const summaries = await adapter.extractAll();
    const nav = summaries.find((one) => one.identity.name === "Nav");
    expect(
      nav?.inputs.flatMap((input) =>
        input.type === "parameter"
          ? [[input.name, input.role, input.field ?? null]]
          : [],
      ),
    ).toEqual([
      ["menu", "data", "menu"],
      ["brandName", "data", "brand_name"],
      ["others", "data", null],
      ["first", "pair", null],
      ["compact", "compact", null],
    ]);
    expect(nav?.inputReads?.map((read) => read.input).sort()).toEqual([
      "brandName",
      "first",
      "menu",
      "others",
    ]);
  });
});

describe("createTypeScriptAdapter: reachable closure", () => {
  it("records where a rendered component is declared on the render edge", async () => {
    const componentPack: PatternPack = {
      name: "test-components",
      protocol: "in-process",
      languages: ["typescript"],
      discovery: [
        { kind: "component", match: { type: "namedExport", names: ["Page"] } },
      ],
      terminals: [
        { kind: "render", match: { type: "jsxReturn" }, extraction: {} },
      ],
      inputMapping: { type: "positionalParams", params: [] },
    };
    const project = createTestProject();
    project.createSourceFile(
      "avatar.tsx",
      `
      export function Avatar({ src }: { src: string }) {
        return <img src={src} />;
      }
    `,
    );
    project.createSourceFile(
      "page.tsx",
      `
      import { Avatar } from "./avatar";

      export function Page() {
        return <div><Avatar src="/me.png" /></div>;
      }
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [componentPack],
    });

    const summaries = await adapter.extractAll();
    const page = summaries.find((s) => s.identity.name === "Page");
    const render = page?.transitions
      .map((t) => t.output)
      .find((o) => o.type === "render");
    expect(render?.type).toBe("render");
    const avatarNode =
      render?.type === "render" && render.root?.type === "element"
        ? render.root.children.find(
            (child) => child.type === "element" && child.tag === "Avatar",
          )
        : undefined;
    expect(
      avatarNode?.type === "element" ? avatarNode.target : undefined,
    ).toEqual({ file: "/avatar.tsx", name: "Avatar" });
  });

  it("follows a JSX reference to a component nothing exports", async () => {
    const componentPack: PatternPack = {
      name: "test-components",
      protocol: "in-process",
      languages: ["typescript"],
      discovery: [
        { kind: "component", match: { type: "namedExport", names: ["Page"] } },
      ],
      terminals: [
        { kind: "return", match: { type: "returnStatement" }, extraction: {} },
      ],
      inputMapping: { type: "positionalParams", params: [] },
    };
    const project = createTestProject();
    project.createSourceFile(
      "page.tsx",
      `
      function Avatar({ src }: { src: string }) {
        return <img src={src} />;
      }

      export function Page() {
        return <div><Avatar src="/me.png" /></div>;
      }
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [componentPack],
    });

    const summaries = await adapter.extractAll();
    const byName = Object.fromEntries(
      summaries.map((s) => [s.identity.name, s]),
    );

    expect(byName.Page).toBeDefined();
    expect(byName.Avatar).toBeDefined();
    expect(byName.Avatar.kind).toBe("library");
    expect(byName.Avatar.identity.boundaryBinding?.recognition).toBe(
      "reachable",
    );
  });

  it("discovers internal helpers transitively called from a handler", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "helpers.ts",
      `
      export function fetchFromDb(id: string): { id: string } | null {
        if (id === "") return null;
        return { id };
      }
      export function formatResponse(row: { id: string }) {
        return { id: row.id, label: "ok" };
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { fetchFromDb, formatResponse } from "./helpers";
      const s = initServer();
      export const router = s.router({} as any, {
        getThing: async ({ params }: { params: { id: string } }) => {
          const row = fetchFromDb(params.id);
          if (!row) return { status: 404 as const, body: { error: "missing" } };
          return { status: 200 as const, body: formatResponse(row) };
        },
      });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const byName = Object.fromEntries(
      summaries.map((s) => [s.identity.name, s]),
    );

    expect(byName.getThing).toBeDefined();
    expect(byName.fetchFromDb).toBeDefined();
    expect(byName.formatResponse).toBeDefined();

    expect(byName.fetchFromDb.kind).toBe("library");
    expect(byName.fetchFromDb.identity.boundaryBinding).toEqual({
      transport: "in-process",
      semantics: { name: "function-call" },
      recognition: "reachable",
    });
  });

  it("runs pack recognizers over a reached helper's body", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "helpers.ts",
      `
      export function enqueue(id: string) {
        sendIt(id);
        return { id };
      }
      export function sendIt(id: string) {
        return id;
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { enqueue } from "./helpers";
      const s = initServer();
      export const router = s.router({} as any, {
        go: async ({ params }: { params: { id: string } }) => {
          return { status: 200 as const, body: enqueue(params.id) };
        },
      });
    `,
    );

    const recognizerPack: PatternPack = {
      name: "sender",
      protocol: "in-process",
      languages: ["typescript"],
      discovery: [],
      terminals: [],
      inputMapping: { type: "positionalParams", params: [] },
      invocationRecognizers: [
        (call) => {
          const node = call as CallExpression;
          if (node.getExpression().getText() !== "sendIt") {
            return null;
          }
          return [
            {
              type: "interaction",
              binding: {
                transport: "sqs",
                semantics: {
                  name: "message-bus",
                  messageBus: "aws_sqs",
                  channel: "thing.done",
                },
                recognition: "sender",
              },
              callee: "sendIt",
              interaction: { class: "message-send" },
            },
          ];
        },
      ],
    };

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack, recognizerPack],
    });

    const summaries = await adapter.extractAll();
    const helper = summaries.find((s) => s.identity.name === "enqueue");
    expect(helper).toBeDefined();
    const sends = (helper?.transitions ?? []).flatMap((t) =>
      t.effects.filter(
        (e) =>
          e.type === "interaction" && e.interaction.class === "message-send",
      ),
    );
    expect(sends).toHaveLength(1);
  });

  it("lets a recognizer in a reached body ask what a value was written as", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "dao.ts",
      `
      export class Dao {
        private readonly tableName: string;
        constructor() {
          const stage = "prod";
          this.tableName = \`\${stage}-orders-v1\`;
        }
        read() {
          return query(this.tableName);
        }
      }
      export function query(table: string) {
        return table;
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { Dao } from "./dao";
      const s = initServer();
      const dao = new Dao();
      export const router = s.router({} as any, {
        go: async () => {
          return { status: 200 as const, body: dao.read() };
        },
      });
    `,
    );

    // A storage pack in miniature: the value it wants is behind a
    // field, so it has to ask what that field was written as.
    let resolvedText: string | null = null;
    const readerPack: PatternPack = {
      name: "reader",
      protocol: "in-process",
      languages: ["typescript"],
      discovery: [],
      terminals: [],
      inputMapping: { type: "positionalParams", params: [] },
      invocationRecognizers: [
        (call, ctx) => {
          const node = call as CallExpression;
          if (node.getExpression().getText() !== "query") {
            return null;
          }
          const argument = node.getArguments()[0];
          const resolve = (
            ctx as { resolveWrittenValue?: (v: Node) => Node | null }
          ).resolveWrittenValue;
          const written =
            argument === undefined || resolve === undefined
              ? null
              : resolve(argument);
          resolvedText = written === null ? null : written.getText();
          return null;
        },
      ],
    };

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack, readerPack],
    });
    await adapter.extractAll();

    expect(resolvedText).toBe("`${stage}-orders-v1`");
  });

  it("transitively reaches helpers called by other helpers", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "helpers.ts",
      `
      export function outer(ctx: { id: string }) {
        return inner(ctx.id);
      }
      export function inner(id: string) {
        return { id, inner: true };
      }
      export function unused(x: string) {
        return x;
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { outer } from "./helpers";
      const s = initServer();
      export const router = s.router({} as any, {
        go: async ({ params }: { params: { id: string } }) => {
          return { status: 200 as const, body: outer(params) };
        },
      });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const names = (await adapter.extractAll()).map((s) => s.identity.name);
    expect(names).toContain("outer");
    expect(names).toContain("inner");
    expect(names).not.toContain("unused");
  });

  it("links a call to the unit declared where the checker resolved it", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "store.ts",
      `
      export function read(id: string) {
        return { id };
      }
      export const write = (id: string) => ({ id });
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { read, write } from "./store";
      const s = initServer();
      export const router = s.router({} as any, {
        go: async ({ params }: { params: { id: string } }) => {
          write(params.id);
          return { status: 200 as const, body: read(params.id) };
        },
      });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const handler = summaries.find((s) => s.identity.name === "go");
    const linkOf = (callee: string) => {
      const call = handler?.transitions
        .flatMap((t) => t.effects)
        .find((e) => e.type === "invocation" && e.callee === callee);
      return call?.type === "invocation" ? call.summary : undefined;
    };
    const unitNamed = (name: string) =>
      summaries.find((s) => s.identity.name === name)?.identity.id;
    expect(unitNamed("read")).toBeDefined();
    expect(unitNamed("write")).toBeDefined();
    expect(linkOf("read")).toBe(unitNamed("read"));
    expect(linkOf("write")).toBe(unitNamed("write"));
  });

  it("never links a call to a library method to a unit that shares its name", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "queue.ts",
      `
      export function push(item: string) {
        return item;
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { push } from "./queue";
      const s = initServer();
      export const router = s.router({} as any, {
        go: async ({ params }: { params: { id: string } }) => {
          const items: string[] = [];
          const item = push(params.id);
          items.push(item);
          return { status: 200 as const, body: items };
        },
      });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const push = summaries.find((s) => s.identity.name === "push");
    const handler = summaries.find((s) => s.identity.name === "go");
    const linkOf = (callee: string) => {
      const call = handler?.transitions
        .flatMap((t) => t.effects)
        .find((e) => e.type === "invocation" && e.callee === callee);
      expect(call).toBeDefined();
      return call?.type === "invocation" ? call.summary : undefined;
    };
    expect(push).toBeDefined();
    expect(linkOf("push")).toBe(push?.identity.id);
    // Array.prototype.push is declared in a library file, and the
    // project's own push is a different function.
    expect(linkOf("items.push")).toBeUndefined();
  });

  it("stops at declaration-file boundaries (skips external deps)", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      declare const db: { findById(id: string): { id: string } | null };
      const s = initServer();
      export const router = s.router({} as any, {
        get: async ({ params }: { params: { id: string } }) => {
          const row = db.findById(params.id);
          return { status: 200 as const, body: row };
        },
      });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);
    expect(summaries[0].identity.name).toBe("get");
  });

  it("opt-out via includeReachable: false yields only pack-discovered units", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "helpers.ts",
      "export function helper(x: string) { return x; }",
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { helper } from "./helpers";
      const s = initServer();
      export const router = s.router({} as any, {
        go: async ({ params }: { params: { id: string } }) => {
          return { status: 200 as const, body: { v: helper(params.id) } };
        },
      });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
      includeReachable: false,
    });

    const summaries = await adapter.extractAll();
    expect(summaries.map((s) => s.identity.name)).toEqual(["go"]);
  });

  it("deduplicates when the same helper is reached from multiple seeds", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "helpers.ts",
      "export function shared(x: string) { return x.toUpperCase(); }",
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { shared } from "./helpers";
      const s = initServer();
      export const router = s.router({} as any, {
        a: async () => ({ status: 200 as const, body: shared("a") }),
        b: async () => ({ status: 200 as const, body: shared("b") }),
      });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const names = (await adapter.extractAll())
      .map((s) => s.identity.name)
      .sort();
    expect(names.filter((n) => n === "shared")).toHaveLength(1);
    expect(names).toEqual(["a", "b", "shared"]);
  });

  it("walks into the class a handler constructed its service with", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "dao.ts",
      `
      export interface OrdersReader {
        findByCustomer(id: string): Promise<string>;
      }
      export class OrdersDao implements OrdersReader {
        async findByCustomer(id: string): Promise<string> {
          return query({ TableName: "orders-v1", IndexName: "byCustomer" });
        }
      }
      export function query(input: { TableName: string; IndexName: string }) {
        return JSON.stringify(input);
      }
    `,
    );
    project.createSourceFile(
      "service.ts",
      `
      import type { OrdersReader } from "./dao";
      export class OrdersService {
        constructor(private readonly dao: OrdersReader) {}
        async forCustomer(id: string) {
          return this.dao.findByCustomer(id);
        }
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { OrdersDao } from "./dao";
      import { OrdersService } from "./service";
      const s = initServer();
      export const router = s.router({} as any, {
        list: async ({ params }: { params: { id: string } }) => {
          const service = new OrdersService(new OrdersDao());
          return { status: 200 as const, body: await service.forCustomer(params.id) };
        },
      });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack, storagePack],
    });

    const summaries = await adapter.extractAll();
    const dao = summaries.find(
      (summary) => summary.identity.name === "findByCustomer",
    );
    expect(dao).toBeDefined();
    const accesses = (dao?.transitions ?? []).flatMap((transition) =>
      transition.effects.flatMap((effect) =>
        effect.type === "interaction" &&
        effect.interaction.class === "storage-access"
          ? [effect.binding.semantics]
          : [],
      ),
    );
    expect(accesses).toHaveLength(1);
    expect(accesses[0]).toMatchObject({
      container: "orders-v1",
      accessPath: "byCustomer",
    });
  });

  it("follows a default-imported project function the way it follows a named one", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "mapper.ts",
      `
      declare const audit: { log: (m: string) => void };
      const toView = (id: string) => {
        audit.log(id);
        return { id };
      };
      export default toView;
    `,
    );
    project.createSourceFile(
      "service.ts",
      `
      import toView from "./mapper";
      export function present(id: string) {
        return toView(id);
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { present } from "./service";
      const s = initServer();
      export const router = s.router({} as any, {
        show: async ({ params }: { params: { id: string } }) => {
          return { status: 200 as const, body: present(params.id) };
        },
      });
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const present = summaries.find(
      (summary) => summary.identity.name === "present",
    );
    expect(present).toBeDefined();
    expect(
      (present?.gaps ?? []).filter((gap) => gap.type === "unfollowedCall"),
    ).toEqual([]);
    expect(
      summaries.some((summary) => summary.identity.name === "toView"),
    ).toBe(true);
  });

  it("records the call a return hands back, so callers can be found", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "mapper.ts",
      `
      export function toView(row: { id: string }) {
        return { id: row.id };
      }
    `,
    );
    project.createSourceFile(
      "service.ts",
      `
      import { toView } from "./mapper";
      export function present(row: { id: string }) {
        return toView(row);
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { present } from "./service";
      const s = initServer();
      export const router = s.router({} as any, {
        show: async ({ params }: { params: { id: string } }) => {
          return { status: 200 as const, body: present({ id: params.id }) };
        },
      });
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const present = summaries.find(
      (summary) => summary.identity.name === "present",
    );
    const toView = summaries.find(
      (summary) => summary.identity.name === "toView",
    );
    expect(toView).toBeDefined();

    const calls = (present?.transitions ?? [])
      .flatMap((transition) => transition.effects)
      .filter((effect) => effect.type === "invocation");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      callee: "toView",
      summary: summaryIdentifier(toView as BehavioralSummary),
    });
  });

  it("records the call an arrow hands back with no return written", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "mapper.ts",
      `
      export function toView(row: { id: string }) {
        return { id: row.id };
      }
    `,
    );
    project.createSourceFile(
      "service.ts",
      `
      import { toView } from "./mapper";
      export function present(rows: Array<{ id: string }>) {
        return rows.map((row) => toView(row));
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { present } from "./service";
      const s = initServer();
      export const router = s.router({} as any, {
        list: async () => {
          return { status: 200 as const, body: present([]) };
        },
      });
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const present = summaries.find(
      (summary) => summary.identity.name === "present",
    );
    const toView = summaries.find(
      (summary) => summary.identity.name === "toView",
    );
    expect(toView).toBeDefined();

    // The map call is an invocation of its own; this is about the one
    // the arrow hands back.
    const calls = (present?.transitions ?? [])
      .flatMap((transition) => transition.effects)
      .filter(
        (effect) => effect.type === "invocation" && effect.callee === "toView",
      );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      callee: "toView",
      summary: summaryIdentifier(toView as BehavioralSummary),
    });
  });

  it("records a call an arrow hands back only once", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "mapper.ts",
      "export function toView(row: { id: string }) { return { id: row.id }; }",
    );
    project.createSourceFile(
      "service.ts",
      `
      import { toView } from "./mapper";
      export function present(rows: Array<{ id: string }>) {
        return rows.map((row) => { return toView(row); });
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { present } from "./service";
      const s = initServer();
      export const router = s.router({} as any, {
        list: async () => ({ status: 200 as const, body: present([]) }),
      });
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const present = summaries.find(
      (summary) => summary.identity.name === "present",
    );

    // The block form goes through the return case, the concise form
    // through the arrow case, and neither shape counts a call twice.
    expect(
      (present?.transitions ?? [])
        .flatMap((transition) => transition.effects)
        .filter(
          (effect) =>
            effect.type === "invocation" && effect.callee === "toView",
        ),
    ).toHaveLength(1);
  });

  it("leaves a gap where a method on an injected interface has nothing wiring it up", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "dao.ts",
      `
      export interface EditionDao {
        getEditions(publicationId: string): Promise<string[]>;
      }
    `,
    );
    project.createSourceFile(
      "service.ts",
      `
      import type { EditionDao } from "./dao";
      export class EditionService {
        constructor(private readonly dao: EditionDao) {}
        listForPublication(id: string) {
          return this.dao.getEditions(id);
        }
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { EditionService } from "./service";
      const s = initServer();
      declare const service: EditionService;
      export const router = s.router({} as any, {
        listEditions: async ({ params }: { params: { id: string } }) => {
          return { status: 200 as const, body: await service.listForPublication(params.id) };
        },
      });
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const service = summaries.find(
      (summary) => summary.identity.name === "listForPublication",
    );
    expect(service).toBeDefined();
    // The call is recorded, since it happens, and it reaches no
    // summary, since nothing here says which class the field was
    // given.
    const effects = (service?.transitions ?? []).flatMap(
      (transition) => transition.effects,
    );
    expect(effects).toHaveLength(1);
    expect(effects[0]).toMatchObject({
      type: "invocation",
      callee: "this.dao.getEditions",
    });
    expect((effects[0] as { summary?: string }).summary).toBeUndefined();

    const unfollowed = (service?.gaps ?? []).filter(
      (gap) => gap.type === "unfollowedCall",
    );
    expect(unfollowed).toHaveLength(1);
    expect(unfollowed[0]?.description).toContain("this.dao.getEditions");
    expect(unfollowed[0]?.description).toContain("without a body");
  });

  it("says a value has more than one possible source when two wirings reach the same call", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "dao.ts",
      `
      export interface Reader {
        load(id: string): Promise<string[]>;
      }
      export class FileReader implements Reader {
        async load(id: string) { return [id]; }
      }
      export class HttpReader implements Reader {
        async load(id: string) { return [id, id]; }
      }
    `,
    );
    project.createSourceFile(
      "service.ts",
      `
      import type { Reader } from "./dao";
      export class Service {
        constructor(private readonly reader: Reader) {}
        run(id: string) {
          return this.reader.load(id);
        }
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { FileReader, HttpReader } from "./dao";
      import { Service } from "./service";
      const fromFiles = new Service(new FileReader());
      const fromHttp = new Service(new HttpReader());
      const s = initServer();
      export const router = s.router({} as any, {
        listEditions: async ({ params }: { params: { id: string } }) => {
          return { status: 200 as const, body: await fromFiles.run(params.id) };
        },
        listLegacy: async ({ params }: { params: { id: string } }) => {
          return { status: 200 as const, body: await fromHttp.run(params.id) };
        },
      });
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const service = summaries.find(
      (summary) => summary.identity.name === "run",
    );
    expect(service).toBeDefined();

    const unfollowed = (service?.gaps ?? []).filter(
      (gap) => gap.type === "unfollowedCall",
    );
    expect(unfollowed).toHaveLength(1);
    expect(unfollowed[0]?.description).toContain("this.reader.load");
    expect(unfollowed[0]?.description).toContain(
      "more than one possible source",
    );
  });

  it("reaches a function passed by name to a helper that calls it through a parameter", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "routers.ts",
      `
      export function walkStatements(items: string[], visit: (item: string) => void) {
        for (const item of items) {
          visit(item);
        }
      }
      export function recordMountStatement(item: string) {
        return item;
      }
      export function collectMounts(items: string[]) {
        walkStatements(items, recordMountStatement);
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { collectMounts } from "./routers";
      const s = initServer();
      export const router = s.router({} as any, {
        go: async ({ params }: { params: { id: string } }) => {
          collectMounts([params.id]);
          return { status: 200 as const, body: null };
        },
      });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const byName = Object.fromEntries(
      summaries.map((s) => [s.identity.name, s]),
    );
    expect(byName.recordMountStatement).toBeDefined();
    expect(byName.recordMountStatement.kind).toBe("library");

    const passing = byName.collectMounts?.transitions
      .flatMap((t) => t.effects)
      .find((e) => e.type === "invocation" && e.callee === "walkStatements");
    expect(passing?.type).toBe("invocation");
    expect(
      passing?.type === "invocation" ? passing.argsSummary : undefined,
    ).toEqual({ "1": byName.recordMountStatement.identity.id });

    const called = byName.walkStatements?.transitions
      .flatMap((t) => t.effects)
      .find((e) => e.type === "invocation" && e.callee === "visit");
    expect(
      called?.type === "invocation" ? called.calleeParameter : undefined,
    ).toBe(1);

    const unbound = (byName.walkStatements?.gaps ?? []).filter(
      (gap) => gap.type === "unfollowedCall" && gap.callee === "visit",
    );
    expect(unbound).toHaveLength(0);
  });

  it("leaves an argument passed into an unresolved callee harmless", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "helpers.ts",
      `
      export function double(x: number) {
        return x * 2;
      }
      export function run(arr: number[]) {
        return arr.map(double);
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { run } from "./helpers";
      const s = initServer();
      export const router = s.router({} as any, {
        go: async ({ params }: { params: { id: string } }) => {
          return { status: 200 as const, body: run([1, 2]) };
        },
      });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const byName = Object.fromEntries(
      summaries.map((s) => [s.identity.name, s]),
    );
    expect(byName.double).toBeDefined();
    expect(byName.double.kind).toBe("library");

    const mapCall = byName.run?.transitions
      .flatMap((t) => t.effects)
      .find((e) => e.type === "invocation" && e.callee === "arr.map");
    expect(mapCall?.type).toBe("invocation");
    expect(
      mapCall?.type === "invocation" ? mapCall.argsSummary : undefined,
    ).toEqual({ "0": byName.double.identity.id });
    expect(mapCall?.type === "invocation" ? mapCall.summary : undefined).toBe(
      undefined,
    );
  });

  it("gaps a call through a parameter nothing here passes a function into", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "routers.ts",
      `
      export function walkStatements(items: string[], visit: (item: string) => void) {
        for (const item of items) {
          visit(item);
        }
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { walkStatements } from "./routers";
      const s = initServer();
      export const router = s.router({} as any, {
        go: async ({ params }: { params: { id: string; visit: (item: string) => void } }) => {
          walkStatements([params.id], params.visit);
          return { status: 200 as const, body: null };
        },
      });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const walkStatements = summaries.find(
      (s) => s.identity.name === "walkStatements",
    );
    expect(walkStatements).toBeDefined();

    const gap = (walkStatements?.gaps ?? []).find(
      (g) => g.type === "unfollowedCall" && g.callee === "visit",
    );
    expect(gap).toBeDefined();
    expect(gap?.description).toContain(
      "the callers in this run don't pass it a function by name",
    );
  });

  it("leaves no gap on a call through a parameter a caller passes a closure it writes", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "routers.ts",
      `
      export function walkStatements(items: string[], visit: (item: string) => void) {
        for (const item of items) {
          visit(item);
        }
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { walkStatements } from "./routers";
      const s = initServer();
      export const router = s.router({} as any, {
        go: async ({ params }: { params: { id: string } }) => {
          walkStatements([params.id], (item) => item);
          return { status: 200 as const, body: null };
        },
      });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const walkStatements = summaries.find(
      (s) => s.identity.name === "walkStatements",
    );
    expect(walkStatements?.gaps).toEqual([]);
  });
});

/**
 * A pack that discovers a `handler` export and gates on nothing, so
 * every file is walked and a job file with no export discovers no unit.
 */
const jobPack: PatternPack = {
  name: "test-job",
  protocol: "in-process",
  languages: ["typescript"],
  discovery: [
    { kind: "handler", match: { type: "namedExport", names: ["handler"] } },
  ],
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
  ],
  inputMapping: { type: "allPositional" },
};

describe("createTypeScriptAdapter: module scope as a closure root", () => {
  function jobProject(): ReturnType<typeof createTestProject> {
    const project = createTestProject();
    project.createSourceFile(
      "accounts.ts",
      `
      export function syncAccounts(): number {
        return 1;
      }
    `,
    );
    return project;
  }

  it("reaches the functions a job calls while its module loads", async () => {
    const project = jobProject();
    project.createSourceFile(
      "job.ts",
      `
      import { syncAccounts } from "./accounts";

      function finish(total: number): number {
        return total;
      }

      const total = syncAccounts();
      finish(total);
    `,
    );
    const adapter = createTypeScriptAdapter({ project, frameworks: [jobPack] });

    const summaries = await adapter.extractAll();
    const moduleInit = summaries.find((s) => s.kind === "module-init");
    expect(moduleInit?.location.file).toBe("/job.ts");
    expect(
      moduleInit?.transitions
        .flatMap((t) => t.effects)
        .flatMap((e) => (e.type === "invocation" ? [e.callee] : [])),
    ).toEqual(["syncAccounts", "finish"]);
    expect(
      summaries
        .filter((s) => s.kind === "library")
        .map((s) => s.identity.name)
        .sort(),
    ).toEqual(["finish", "syncAccounts"]);
  });

  it("keeps one summary for a function both discovered and called at module scope", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "job.ts",
      `
      export function handler(): number {
        return 1;
      }

      handler();
    `,
    );
    const adapter = createTypeScriptAdapter({ project, frameworks: [jobPack] });

    const summaries = await adapter.extractAll();
    expect(summaries.filter((s) => s.identity.name === "handler")).toHaveLength(
      1,
    );
  });

  it("leaves a call written inside a function to that function", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "job.ts",
      `
      function inner(): number {
        return 1;
      }

      function outer(): number {
        return inner();
      }

      outer();
    `,
    );
    const adapter = createTypeScriptAdapter({ project, frameworks: [jobPack] });

    const summaries = await adapter.extractAll();
    const moduleInit = summaries.find((s) => s.kind === "module-init");
    expect(
      moduleInit?.transitions
        .flatMap((t) => t.effects)
        .flatMap((e) => (e.type === "invocation" ? [e.callee] : [])),
    ).toEqual(["outer"]);
    const outer = summaries.find((s) => s.identity.name === "outer");
    expect(
      outer?.transitions
        .flatMap((t) => t.effects)
        .flatMap((e) => (e.type === "invocation" ? [e.callee] : [])),
    ).toEqual(["inner"]);
  });

  it("reaches a job's callees when the caller names the file", async () => {
    const project = jobProject();
    project.createSourceFile(
      "job.ts",
      `
      import { syncAccounts } from "./accounts";

      await syncAccounts();
    `,
    );
    const adapter = createTypeScriptAdapter({ project, frameworks: [jobPack] });

    const summaries = await adapter.extractFromFiles(["/job.ts"]);
    expect(summaries.map((s) => `${s.kind}:${s.identity.name}`).sort()).toEqual(
      ["library:syncAccounts", "module-init:job.ts"],
    );
  });
});

describe("createTypeScriptAdapter: rethrow enrichment", () => {
  it("populates rethrow.possibleSources from direct callees' throws", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "helpers.ts",
      `
      export function loadUser(id: string) {
        if (!id) throw new Error("missing id");
        if (id.length < 3) throw new Error("id too short");
        return { id };
      }

      export function wrapper(id: string) {
        try {
          return loadUser(id);
        } catch (err) {
          throw err;
        }
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { wrapper } from "./helpers";
      const s = initServer();
      export const router = s.router({} as any, {
        get: async ({ params }: { params: { id: string } }) => {
          return { status: 200 as const, body: wrapper(params.id) };
        },
      });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const wrapperSummary = summaries.find((s) => s.identity.name === "wrapper");
    expect(wrapperSummary).toBeDefined();

    const rethrowTransition = wrapperSummary?.transitions.find(
      (t) => t.output.type === "throw",
    );
    expect(rethrowTransition).toBeDefined();

    const rethrowMeta = rethrowTransition?.metadata?.rethrow as
      | { possibleSources: Array<{ via: string; message: string | null }> }
      | undefined;
    expect(rethrowMeta).toBeDefined();

    const messages = rethrowMeta?.possibleSources.map((s) => s.message).sort();
    expect(messages).toEqual(["id too short", "missing id"]);

    expect(
      rethrowMeta?.possibleSources.every((s) => s.via === "loadUser"),
    ).toBe(true);
  });

  it("resolves transitive rethrow chains (A → B → C)", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "helpers.ts",
      `
      export function deepest(id: string) {
        if (!id) throw new Error("deep failure");
        return { id };
      }

      export function middle(id: string) {
        try {
          return deepest(id);
        } catch (err) {
          throw err;
        }
      }

      export function outer(id: string) {
        try {
          return middle(id);
        } catch (err) {
          throw err;
        }
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { outer } from "./helpers";
      const s = initServer();
      export const router = s.router({} as any, {
        get: async ({ params }: { params: { id: string } }) => {
          return { status: 200 as const, body: outer(params.id) };
        },
      });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const summaries = await adapter.extractAll();
    const outerSummary = summaries.find((s) => s.identity.name === "outer");
    const rethrowTransition = outerSummary?.transitions.find(
      (t) => t.output.type === "throw",
    );
    const rethrowMeta = rethrowTransition?.metadata?.rethrow as
      | { possibleSources: Array<{ via: string; message: string | null }> }
      | undefined;
    expect(rethrowMeta).toBeDefined();

    const deep = rethrowMeta?.possibleSources.find(
      (s) => s.message === "deep failure",
    );
    expect(deep).toBeDefined();
    expect(deep?.via).toBe("middle");
  });

  it("does NOT enrich throws that already carry a static message", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "helpers.ts",
      `
      export function direct() {
        throw new Error("direct");
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { direct } from "./helpers";
      const s = initServer();
      export const router = s.router({} as any, {
        get: async () => {
          return { status: 200 as const, body: { v: direct() } };
        },
      });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const helper = (await adapter.extractAll()).find(
      (s) => s.identity.name === "direct",
    );
    const throwTransition = helper?.transitions.find(
      (t) => t.output.type === "throw",
    );
    expect(throwTransition).toBeDefined();
    expect(throwTransition?.metadata?.rethrow).toBeUndefined();
  });

  it("unions throws from every call site in a single try body, leaving out a callee that never throws", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "helpers.ts",
      `
      export function a() { throw new Error("a-err"); }
      export function b() { throw new Error("b-err"); }
      export function c() { return 42; }

      export function tryAll() {
        try {
          a();
          b();
          c();
        } catch (err) {
          throw err;
        }
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { tryAll } from "./helpers";
      const s = initServer();
      export const router = s.router({} as any, {
        get: async () => {
          tryAll();
          return { status: 200 as const, body: { ok: true } };
        },
      });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const fn = (await adapter.extractAll()).find(
      (s) => s.identity.name === "tryAll",
    );
    const rethrow = fn?.transitions.find((t) => t.output.type === "throw");
    const meta = rethrow?.metadata?.rethrow as
      | { possibleSources: Array<{ via: string; message: string | null }> }
      | undefined;
    expect(meta).toBeDefined();

    const sources = [...(meta?.possibleSources ?? [])].sort((x, y) =>
      x.via.localeCompare(y.via),
    );
    expect(sources.map((s) => s.via)).toEqual(["a", "b"]);
    expect(sources.map((s) => s.message)).toEqual(["a-err", "b-err"]);
  });

  /** For each throw of a function with two tries, the calls it may come from. */
  async function sourcesOfTwoRethrows(
    a: string,
    b: string,
  ): Promise<string[][]> {
    const project = createTestProject();
    project.createSourceFile(
      "helpers.ts",
      `
      declare const busy: boolean;
      export function a() { ${a} }
      export function b() { ${b} }

      export function twoRethrows() {
        try { a(); } catch (e) { throw e; }
        try { b(); } catch (e) { throw e; }
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { twoRethrows } from "./helpers";
      const s = initServer();
      export const router = s.router({} as any, {
        get: async () => {
          twoRethrows();
          return { status: 200 as const, body: { ok: true } };
        },
      });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const fn = (await adapter.extractAll()).find(
      (s) => s.identity.name === "twoRethrows",
    );
    return (fn?.transitions ?? [])
      .filter((t) => t.output.type === "throw")
      .sort((x, y) => x.location.start - y.location.start)
      .map(({ metadata }) => {
        const { possibleSources } = metadata?.rethrow as {
          possibleSources: { via: string; message: string | null }[];
        };
        return possibleSources.map(({ via, message }) => `${via} ${message}`);
      });
  }

  it("enriches each rethrow independently when a function has multiple try-catches", async () => {
    expect(
      await sourcesOfTwoRethrows(
        `if (busy) { throw new Error("a-err"); }`,
        `if (busy) { throw new Error("b-err"); }`,
      ),
    ).toEqual([["a a-err"], ["b b-err"]]);
  });

  it("lists one rethrow, and none after it, when the first call always throws", async () => {
    expect(
      await sourcesOfTwoRethrows(
        `throw new Error("a-err");`,
        `throw new Error("b-err");`,
      ),
    ).toEqual([["a a-err"]]);
  });

  it("does NOT enrich a throw of a parameter with no enclosing try-catch", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "helpers.ts",
      `
      export function rethrowsInput(err: Error) {
        throw err;
      }
    `,
    );
    project.createSourceFile(
      "handlers.ts",
      `
      import { initServer } from "@ts-rest/express";
      import { rethrowsInput } from "./helpers";
      const s = initServer();
      export const router = s.router({} as any, {
        get: async () => {
          return { status: 200 as const, body: { v: rethrowsInput(new Error("x")) } };
        },
      });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestPack],
    });

    const helper = (await adapter.extractAll()).find(
      (s) => s.identity.name === "rethrowsInput",
    );
    const throwTransition = helper?.transitions.find(
      (t) => t.output.type === "throw",
    );
    expect(throwTransition).toBeDefined();
    expect(throwTransition?.metadata?.rethrow).toBeUndefined();
  });
});

describe("access recognizers", () => {
  it("resolves a name through the context's fact lookup", async () => {
    const { runtimeConfigBinding } = await import("@suss/behavioral-ir");
    const seen: string[] = [];
    const recognizingPack: PatternPack = {
      name: "test-config",
      protocol: "http",
      languages: ["typescript"],
      discovery: [
        {
          kind: "handler",
          match: { type: "namedExport", names: ["handler"] },
          requiresImport: [],
        },
      ],
      terminals: [
        { kind: "return", match: { type: "returnStatement" }, extraction: {} },
      ],
      inputMapping: { type: "positionalParams", params: [] },
      accessRecognizers: [
        (access, rawCtx) => {
          const node = access as Node;
          const ctx = rawCtx as {
            resolveWrittenValue: (value: Node) => Node | null;
          };
          if (!Node.isCallExpression(node)) {
            return null;
          }
          if (node.getExpression().getText() !== "track") {
            return null;
          }
          const arg = node.getArguments()[0];
          const resolved =
            arg === undefined ? null : ctx.resolveWrittenValue(arg);
          const name =
            resolved !== null && Node.isStringLiteral(resolved)
              ? resolved.getLiteralValue()
              : null;
          if (name === null) {
            return null;
          }
          seen.push(name);
          return [
            {
              type: "interaction",
              binding: runtimeConfigBinding({
                recognition: "test-config",
                deploymentTarget: "lambda",
                instanceName: "<runtime>",
              }),
              callee: node.getExpression().getText(),
              interaction: { class: "config-read", name, defaulted: false },
            },
          ];
        },
      ],
    };

    const project = createTestProject();
    project.createSourceFile(
      "handler.ts",
      `
      const EVENT_NAME = "user.created";
      function track(name: string) { return name; }
      export function handler() {
        track(EVENT_NAME);
        return { ok: true };
      }
    `,
    );
    await createTypeScriptAdapter({
      project,
      frameworks: [recognizingPack],
    }).extractAll();
    expect(seen).toEqual(["user.created"]);
  });

  it("hands a declared pack the ops for a tagged template", async () => {
    const asked: unknown[] = [];
    const readingPack: PatternPack = {
      name: "test-tagged",
      protocol: "http",
      languages: ["typescript"],
      discovery: [
        {
          kind: "handler",
          match: { type: "namedExport", names: ["handler"] },
          requiresImport: [],
        },
      ],
      terminals: [
        { kind: "return", match: { type: "returnStatement" }, extraction: {} },
      ],
      inputMapping: { type: "positionalParams", params: [] },
      accessRecognizers: [
        (access, rawCtx) => {
          const node = access as Node;
          const { ops } = rawCtx as { ops?: CallOps };
          if (Node.isTaggedTemplateExpression(node)) {
            asked.push({
              method: ops?.method(),
              parts: ops?.valueAt(0)?.parts(),
            });
          }
          if (Node.isPropertyAccessExpression(node)) {
            asked.push({ propertyAccessGets: ops });
          }
          return null;
        },
      ],
    };

    const project = createTestProject();
    project.createSourceFile(
      "handler.ts",
      `
      const deck = { query: (parts: TemplateStringsArray) => parts };
      export function handler() {
        return deck.query\`SELECT id FROM tapes\`;
      }
    `,
    );
    await createTypeScriptAdapter({
      project,
      frameworks: [readingPack],
    }).extractAll();

    expect(asked).toEqual([
      { method: "query", parts: ["SELECT id FROM tapes"] },
      { propertyAccessGets: undefined },
    ]);
  });
});

describe("consumer extraction", () => {
  const fetchPack: PatternPack = {
    name: "fetch",
    protocol: "http",
    languages: ["typescript"],
    discovery: [],
    requestRecognizers: fetchRequests(),
    terminals: [
      {
        kind: "return",
        match: { type: "returnStatement" },
        extraction: {},
      },
      {
        kind: "throw",
        match: { type: "throwExpression" },
        extraction: {},
      },
    ],
    inputMapping: {
      type: "positionalParams",
      params: [],
    },
  };

  it("resolves a URL bound to a constant, same-module or imported", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "urls.ts",
      'export const ORDERS_URL = "/api/orders";\n',
    );
    project.createSourceFile(
      "consumer.ts",
      `
      import { ORDERS_URL } from "./urls.js";
      const USERS_URL = "/api/users";
      export async function loadUsers() {
        return fetch(USERS_URL);
      }
      export async function loadOrders() {
        return fetch(ORDERS_URL, { method: "POST" });
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    const paths = summaries
      .map((s) => {
        const sem = s.identity.boundaryBinding?.semantics;
        return sem?.name === "rest" ? `${sem.method} ${sem.path}` : null;
      })
      .sort();
    expect(paths).toEqual(["GET /api/users", "POST /api/orders"]);
  });

  it("reads the method off a shorthand property, a named options object and a spread", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      const base = { headers: { "content-type": "application/json" } };
      const removal = { method: "DELETE" };
      export async function patchSettings() {
        const method = "PATCH";
        return fetch("/settings", { method, headers: {} });
      }
      export async function removeSetting(id: string) {
        return fetch(\`/settings/\${id}\`, removal);
      }
      export async function createSetting() {
        return fetch("/settings", { ...base, method: "POST" });
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    const paths = summaries
      .map((s) => {
        const sem = s.identity.boundaryBinding?.semantics;
        return sem?.name === "rest" ? `${sem.method} ${sem.path}` : null;
      })
      .sort();
    expect(paths).toEqual([
      "DELETE /settings/{id}",
      "PATCH /settings",
      "POST /settings",
    ]);
  });

  it("reads the method off an options object a project function returns, bound to a name first", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export const optionsFor = (token: string | undefined) => {
        const options = {
          headers: { Authorization: \`Bearer \${token}\` },
          method: "DELETE",
        };
        return options;
      };
      export async function removeSubscription(id: string, token: string) {
        const options = optionsFor(token);
        return fetch(\`https://api.example.com/subscriptions/\${id}\`, options);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    const paths = summaries
      .map((s) => {
        const sem = s.identity.boundaryBinding?.semantics;
        return sem?.name === "rest" ? `${sem.method} ${sem.path}` : null;
      })
      .filter((path) => path !== null);
    expect(paths).toEqual(["DELETE /subscriptions/{id}"]);
  });

  it("reads a path joined with + the way it reads the same template", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      const BASE = "https://api.example.com";
      const CARTS = "/carts/";
      export async function loadUser(id: string) {
        const url = "/users/" + id;
        return fetch(url);
      }
      export async function removeCart(id: string) {
        return fetch(BASE + CARTS + id, { method: "DELETE" });
      }
      export async function loadItem(cartId: string, itemId: string) {
        return fetch(BASE + \`/carts/\${cartId}\` + "/items/" + itemId);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    const paths = summaries
      .map((s) => {
        const sem = s.identity.boundaryBinding?.semantics;
        return sem?.name === "rest" ? `${sem.method} ${sem.path}` : null;
      })
      .sort();
    expect(paths).toEqual([
      "DELETE /carts/{id}",
      "GET /carts/{cartId}/items/{itemId}",
      "GET /users/{id}",
    ]);
  });

  it("reads each prefix a branch picks as a request of its own, and a joined list as a hole over segments", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function loadOrders(v2: boolean) {
        const prefix = v2 ? "/api/v2" : "/api";
        return fetch(prefix + "/orders");
      }
      export async function loadFile(names: string[]) {
        const parts: string[] = [];
        for (const name of names) {
          parts.push(encodeURIComponent(name));
        }
        return fetch("/files/" + parts.join("/"));
      }
      export async function loadChoice(flag: boolean) {
        const kind = flag ? "a?b" : "c";
        return fetch("/items/" + kind);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    const paths = summaries
      .map((s) => {
        const sem = s.identity.boundaryBinding?.semantics;
        return sem?.name === "rest" ? `${sem.method} ${sem.path}` : null;
      })
      .sort();
    expect(paths).toEqual([
      "GET /api/orders",
      "GET /api/v2/orders",
      "GET /files/{value*}",
      "GET /items/{value}",
    ]);
  });

  it("keeps a segment one branch builds around holes to one segment", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      function prefixOf(version: string): string {
        const match = version.match(/^(\\d+)\\.(\\d+)/);
        if (!match) return "latest";
        return \`v\${match[1]}.\${match[2]}\`;
      }
      export class ArchiveClient {
        private readonly base: string;
        private readonly versionPrefix: string;
        constructor(base: string, version: string) {
          this.base = base;
          this.versionPrefix = prefixOf(version);
        }
        private channelPrefix(channel: string): string {
          return channel === "exact" ? this.versionPrefix : "latest";
        }
        async load(channel: string) {
          return fetch(\`\${this.base}/\${this.channelPrefix(channel)}/archive.tar.gz\`);
        }
      }
      export async function loadEvents(base: string, query: Record<string, string>) {
        const params = new URLSearchParams(query).toString();
        return fetch(\`\${base}/events\${params ? \`?\${params}\` : ""}\`);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    const paths = summaries
      .flatMap((s) => {
        const sem = s.identity.boundaryBinding?.semantics;
        return sem?.name === "rest" ? [sem.path] : [];
      })
      .sort();
    expect(paths).toEqual([
      "{base}/events{value?}",
      "{base}/{value}/archive.tar.gz",
    ]);
  });

  it("leaves out a value only a throwing case of a switch keeps", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function loadOrders(kind: string) {
        let base = "";
        switch (kind) {
          case "shipping":
            base = "/shipping/v3";
            break;
          case "returns":
            base = "/returns/v2";
            break;
          default: {
            throw new Error(\`unsupported \${kind}\`);
          }
        }
        return fetch(\`\${base}/orders\`);
      }
      export async function loadLabels(kind: string) {
        let base = "";
        switch (kind) {
          case "draft":
          case "open":
            base = "/labels/open";
            break;
          default:
            throw new Error("closed");
        }
        return fetch(base);
      }
      function pick(): string {
        try {
          throw new Error("retry");
        } catch {
          // A caught throw does not end the function.
        }
        return "/after";
      }
      export async function loadAfter() {
        return fetch(pick());
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    const paths = summaries
      .flatMap((s) => {
        const sem = s.identity.boundaryBinding?.semantics;
        return sem?.name === "rest" ? [sem.path] : [];
      })
      .sort();
    expect(paths).toEqual([
      "/after",
      "/labels/open",
      "/returns/v2/orders",
      "/shipping/v3/orders",
    ]);
  });

  it("extracts a consumer summary from a function with fetch()", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function loadUser(id: string) {
        const res = await fetch("/users/" + id);
        if (!res.ok) {
          throw new Error("failed");
        }
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);
    expect(summaries[0].kind).toBe("client");
    expect(summaries[0].identity.name).toBe("loadUser");
  });

  it("extracts boundary binding from literal URL argument", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function getHealth() {
        const res = await fetch("/health");
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);
    expect(summaries[0].identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/health" },
      recognition: "fetch",
    });
  });

  it("stamps a service-call interaction effect on the default branch (#180 unified-shape migration)", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function loadUser(id: string) {
        const res = await fetch("/users/" + id);
        return res.json();
      }
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    const summary =
      summaries.find((s) => s.identity.name === "loadUser") ??
      raise("loadUser summary missing");
    const defaultTransition =
      summary.transitions.find((t) => t.isDefault) ??
      raise("no default transition");
    const serviceCall = defaultTransition.effects.find(
      (e) => e.type === "interaction" && e.interaction.class === "service-call",
    );
    expect(serviceCall).toBeDefined();
    if (
      serviceCall === undefined ||
      serviceCall.type !== "interaction" ||
      serviceCall.interaction.class !== "service-call"
    ) {
      throw new Error("expected service-call interaction");
    }
    expect(serviceCall.interaction.method).toBe("GET");
    expect(serviceCall.binding.semantics.name).toBe("rest");
  });

  it("keeps the service-call effect, with no method, when suss could not read the method", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      declare function loadOptions(): RequestInit;
      export async function saveUser(id: string) {
        const res = await fetch("/users/" + id, loadOptions());
        return res.json();
      }
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    const summary =
      summaries.find((s) => s.identity.name === "saveUser") ??
      raise("saveUser summary missing");
    const effects = summary.transitions
      .filter((t) => t.isDefault)
      .flatMap((t) => t.effects)
      .filter(
        (e) =>
          e.type === "interaction" && e.interaction.class === "service-call",
      );

    expect(
      effects.map((e) => e.type === "interaction" && e.interaction),
    ).toEqual([{ class: "service-call" }]);
    expect(summary.identity.boundaryBinding?.semantics).toMatchObject({
      method: null,
    });
  });

  it("extracts a template-literal path with substitutions as OpenAPI placeholders", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function getPet(petId: string) {
        const res = await fetch(\`/pet/\${petId}\`);
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);
    expect(restPathOf(summaries[0])).toBe("/pet/{petId}");
  });

  it("extracts a template literal with no substitutions as the literal text", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function ping() {
        const res = await fetch(\`/health\`);
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(restPathOf(summaries[0])).toBe("/health");
  });

  it("extracts a template-literal path with multiple substitutions", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function getComment(petId: string, commentId: string) {
        const res = await fetch(\`/pet/\${petId}/comments/\${commentId}\`);
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(restPathOf(summaries[0])).toBe("/pet/{petId}/comments/{commentId}");
  });

  it("narrows an absolute URL with a query string to its pathname", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function getOrder(id: string) {
        const res = await fetch("https://shop.example.com/api/orders/123?verbose=true");
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(restPathOf(summaries[0])).toBe("/api/orders/123");
  });

  it("strips the query string from a relative literal", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function search(term: string) {
        const res = await fetch("/search?q=widgets&limit=10");
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(restPathOf(summaries[0])).toBe("/search");
  });

  it("narrows an absolute template-literal URL with a parameter to its pathname", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function getOrder(id: string) {
        const res = await fetch(\`https://shop.example.com/api/orders/\${id}\`);
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(restPathOf(summaries[0])).toBe("/api/orders/{id}");
  });

  it("answers a null path, and survives, when an absolute URL names no path at all", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function openApp() {
        const res = await fetch("myapp://host");
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);
    expect(restPathOf(summaries[0])).toBeNull();
  });

  it("keeps '/' as the path for a bare absolute URL with a real host", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function ping() {
        const res = await fetch("https://host");
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(restPathOf(summaries[0])).toBe("/");
  });

  it("keeps '/' as the path for a bare absolute URL with a query string", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function ping() {
        const res = await fetch("https://host?q=1");
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(restPathOf(summaries[0])).toBe("/");
  });

  it("treats a protocol-relative literal as absolute", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function getOrder() {
        const res = await fetch("//api.example.com/orders/123");
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(restPathOf(summaries[0])).toBe("/orders/123");
  });

  it("drops the host placeholder when a template literal's substitution is the host itself", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function getX(host: string) {
        const res = await fetch(\`https://\${host}/api/x\`);
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(restPathOf(summaries[0])).toBe("/api/x");
  });

  it("does not take a production parameter's value from a test that calls it", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "lib/google.ts",
      `
      export async function authorize(workspaceId: string, apiHost: string) {
        const res = await fetch(\`\${apiHost}/api/google-sheet\`, {
          headers: { workspaceId },
        });
        return res.json();
      }
    `,
    );
    project.createSourceFile(
      "lib/google.test.ts",
      `
      import { authorize } from "./google";
      const apiHost = "http://test.com";
      export async function run() {
        await fetch(\`\${apiHost}/health\`);
        return authorize("ws", apiHost);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    const authorize = summaries.find((s) => s.identity.name === "authorize");
    const semantics = authorize?.identity.boundaryBinding?.semantics;
    expect(semantics?.name === "rest" ? semantics.host : null).toBeUndefined();
  });

  it("drops the host remainder when a template literal's substitution sits in the middle of the host", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function getX(env: string) {
        const res = await fetch(\`https://\${env}.example.com/api/x\`);
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(restPathOf(summaries[0])).toBe("/api/x");
  });

  it("reads a template whose substitution is a constant bound to a bare origin", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      const BASE = "https://api.example.com";
      export async function getUser(id: string) {
        const res = await fetch(\`\${BASE}/users/\${id}\`);
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(restPathOf(summaries[0])).toBe("/users/{id}");
  });

  it("keeps the path a base constant states after its origin", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      const BASE = "https://api.example.com/v1";
      export async function getUsers() {
        const res = await fetch(\`\${BASE}/users\`);
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(restPathOf(summaries[0])).toBe("/v1/users");
  });

  it("reads a template whose base falls back to a local origin", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      const base = process.env.API_URL ?? "http://localhost:3000";
      export async function getTeams() {
        const res = await fetch(\`\${base}/teams\`);
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(restPathOf(summaries[0])).toBe("/teams");
  });

  const originShapes = [
    {
      what: "leaves the scheme to whatever loads the page",
      url: "//${host}/api/x",
      path: "/api/x",
    },
    {
      what: "writes host text before the substitution",
      url: "https://api-${env}.example.com/api/x",
      path: "/api/x",
    },
    {
      what: "splits the host across a substitution",
      url: "https://api${shard}.example.com/x",
      path: "/x",
    },
    {
      what: "substitutes the port",
      url: "https://example.com:${port}/x",
      path: "/x",
    },
    {
      what: "brackets a literal address and names a port",
      url: "https://[${host}]:8080/x",
      path: "/x",
    },
    {
      what: "substitutes the scheme",
      url: "${scheme}://example.com/x",
      path: "/x",
    },
    {
      what: "builds the scheme out of literal text and a substitution",
      url: "http${secure}://example.com/x",
      path: "/x",
    },
    {
      what: "carries userinfo",
      url: "https://${user}@example.com/x",
      path: "/x",
    },
    {
      what: "substitutes the path, after a host written out in full",
      url: "https://shop.example.com/orders/${id}",
      path: "/orders/{id}",
    },
    {
      what: "claims no path when the authority never ends",
      url: "https://example.com${suffix}",
      path: null,
    },
  ];

  function fetchSource(url: string): string {
    return [
      "export async function getX(",
      "  host: any, shard: any, port: any, scheme: any,",
      "  user: any, env: any, id: any, suffix: any, secure: any,",
      ") {",
      `  const res = await fetch(\`${url}\`);`,
      "  return res.json();",
      "}",
    ].join("\n");
  }

  it.each([
    { what: "a scheme with nothing after it", url: "https://" },
    { what: "an authority opener with nothing after it", url: "//" },
  ])("claims no path for $what", async ({ url }) => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      [
        "export async function getX() {",
        `  const res = await fetch("${url}");`,
        "  return res.json();",
        "}",
      ].join("\n"),
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(restPathOf(summaries[0])).toBeNull();
  });

  it.each(originShapes)("$what", async ({ url, path }) => {
    const project = createTestProject();
    project.createSourceFile("consumer.ts", fetchSource(url));

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(restPathOf(summaries[0])).toBe(path);
  });

  it("stops composing a template literal's path at a query string, dropping the substitution after it", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function search(fmt: string) {
        const res = await fetch(\`/report?format=\${fmt}\`);
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(restPathOf(summaries[0])).toBe("/report");
  });

  it("uses the trailing property name when the substitution is a property access", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      interface Req { params: { id: string } }
      export async function handler(req: Req) {
        const res = await fetch(\`/users/\${req.params.id}\`);
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(restPathOf(summaries[0])).toBe("/users/{id}");
  });

  it("falls back to {param} when the substitution is not a simple identifier", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function search() {
        const res = await fetch(\`/search/\${"x".padStart(3)}\`);
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(restPathOf(summaries[0])).toBe("/search/{param}");
  });

  it("extracts method from options argument", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function createUser(data: any) {
        const res = await fetch("/users", { method: "POST", body: JSON.stringify(data) });
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);
    expect(restMethodOf(summaries[0])).toBe("POST");
    expect(restPathOf(summaries[0])).toBe("/users");
  });

  it("defaults method to GET when no options argument", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function getUser() {
        const res = await fetch("/users/1");
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);
    expect(restMethodOf(summaries[0])).toBe("GET");
  });

  it("omits path when URL is non-literal", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function getUser(id: string, urlFor: (id: string) => string) {
        const url = urlFor(id);
        const res = await fetch(url);
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);
    expect(restPathOf(summaries[0])).toBeNull();
  });

  it("produces status-code conditions the checker can read", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function loadUser(id: string) {
        const result = await fetch("/users/" + id);
        if (result.status === 404) {
          return null;
        }
        if (result.status === 200) {
          return result.json();
        }
        throw new Error("unexpected status");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);

    const s = summaries[0];
    expect(s.transitions.length).toBeGreaterThanOrEqual(2);

    const statusesPerTransition = s.transitions.map((t) => {
      const statuses: number[] = [];
      for (const c of t.conditions) {
        const json = JSON.stringify(c);
        const match = json.match(/"value":(\d{3})/);
        if (match !== null && json.includes("status")) {
          statuses.push(Number(match[1]));
        }
      }
      return statuses;
    });

    const allStatuses = statusesPerTransition.flat();
    expect(allStatuses).toContain(404);
    expect(allStatuses).toContain(200);
  });
});

describe("response property semantics", () => {
  const fetchPackWithSemantics: PatternPack = {
    name: "fetch",
    protocol: "http",
    languages: ["typescript"],
    discovery: [],
    requestRecognizers: fetchRequests(),
    terminals: [
      { kind: "return", match: { type: "returnStatement" }, extraction: {} },
      { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
    ],
    inputMapping: { type: "positionalParams", params: [] },
    responseSemantics: [
      {
        name: "ok",
        access: "property",
        semantics: { type: "statusRange", min: 200, max: 299 },
      },
      {
        name: "status",
        access: "property",
        semantics: { type: "statusCode" },
      },
      {
        name: "json",
        access: "method",
        semantics: { type: "body" },
      },
      {
        name: "headers",
        access: "property",
        semantics: { type: "headers" },
      },
    ],
  };

  it("resolves response.ok to a status range comparison", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function loadUser() {
        const res = await fetch("/users/1");
        if (res.ok) {
          return res.json();
        }
        throw new Error("request failed");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPackWithSemantics],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);

    const s = summaries[0];
    const compounds = s.transitions
      .flatMap((t) => t.conditions)
      .filter((c) => c.type === "compound" && c.op === "and");
    expect(compounds).toHaveLength(1);

    const compound = compounds[0];
    if (compound.type === "compound") {
      expect(compound.operands).toHaveLength(2);
      const [gte, lte] = compound.operands;
      expect(gte).toMatchObject({
        type: "comparison",
        op: "gte",
        right: { type: "literal", value: 200 },
      });
      expect(lte).toMatchObject({
        type: "comparison",
        op: "lte",
        right: { type: "literal", value: 299 },
      });
    }
  });

  it("resolves negated !response.ok to negation(status range)", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function loadUser() {
        const res = await fetch("/users/1");
        if (!res.ok) {
          throw new Error("request failed");
        }
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPackWithSemantics],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);

    const s = summaries[0];
    const negations = s.transitions
      .flatMap((t) => t.conditions)
      .filter((c) => c.type === "negation");
    expect(negations.length).toBeGreaterThanOrEqual(1);

    const negation = negations.find(
      (c) => c.type === "negation" && c.operand.type === "compound",
    );
    expect(negation).toBeDefined();
    if (negation?.type === "negation" && negation.operand.type === "compound") {
      expect(negation.operand.op).toBe("and");
      expect(negation.operand.operands).toHaveLength(2);
    }
  });

  it("leaves status comparisons unchanged", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function loadUser() {
        const res = await fetch("/users/1");
        if (res.status === 404) {
          return null;
        }
        return res.json();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPackWithSemantics],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);

    const s = summaries[0];
    const statusBranch = s.transitions.find((t) =>
      t.conditions.some(
        (c) =>
          c.type === "comparison" &&
          c.op === "eq" &&
          c.right.type === "literal" &&
          c.right.value === 404,
      ),
    );
    expect(statusBranch).toBeDefined();
  });

  it("gives each arm of a status test a branch when neither arm returns and the body goes on", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      declare function setPassed(passed: boolean): void;
      declare function setLoading(loading: boolean): void;
      declare function track(event: string): void;
      export async function checkKey(apiKey: string) {
        const res = await fetch("/keys/check", { method: "POST", body: apiKey });
        if (res.status === 200) {
          setPassed(true);
        } else {
          setPassed(false);
        }
        if (apiKey.length > 8) {
          track("long key");
        }
        setLoading(false);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [{ ...fetchPackWithSemantics, terminals: [] }],
    });
    const [summary] = await adapter.extractAll();
    const conditions = (summary?.transitions ?? []).map((t) =>
      JSON.stringify(t.conditions),
    );

    // The test on the key's length gets no branches of its own.
    expect(conditions).toHaveLength(3);
    expect(conditions.filter((c) => c.includes('"status"'))).toHaveLength(2);
    expect(conditions.some((c) => c.includes('"negation"'))).toBe(true);
    expect(conditions).toContain("[]");
  });

  it("keeps the arms of a switch on the status when they rejoin and the body goes on", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      declare function setFound(found: boolean): void;
      declare function setLoading(loading: boolean): void;
      export async function lookUpWidget(id: string) {
        const res = await fetch("/widgets/" + id);
        switch (res.status) {
          case 404:
            setFound(false);
            break;
          default:
            setFound(true);
        }
        setLoading(false);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [{ ...fetchPackWithSemantics, terminals: [] }],
    });
    const [summary] = await adapter.extractAll();
    const conditions = (summary?.transitions ?? []).map((t) =>
      JSON.stringify(t.conditions),
    );

    expect(conditions).toHaveLength(3);
    expect(conditions.filter((c) => c.includes('"status"'))).toHaveLength(2);
    expect(conditions).toContain("[]");
  });

  it("does not resolve when pack has no responseSemantics", async () => {
    const { responseSemantics: _, ...packWithoutSemantics } =
      fetchPackWithSemantics;
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function loadUser() {
        const res = await fetch("/users/1");
        if (res.ok) {
          return res.json();
        }
        throw new Error("failed");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [packWithoutSemantics],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);

    const s = summaries[0];
    const hasTruthiness = s.transitions.some((t) =>
      t.conditions.some((c) => c.type === "truthinessCheck"),
    );
    expect(hasTruthiness).toBe(true);
  });

  describe("a client's throw into the catch around it", () => {
    /** Each transition as its output, line, condition kinds and the calls on it. */
    async function outlineOf(source: string): Promise<string[]> {
      const project = createTestProject();
      project.createSourceFile("consumer.ts", source);
      const adapter = createTypeScriptAdapter({
        project,
        frameworks: [fetchPackWithSemantics],
      });
      const [summary] = await adapter.extractAll();
      return (summary?.transitions ?? []).map((t) => {
        const output =
          t.output.type === "throw"
            ? `throw ${t.output.exceptionType ?? "?"}`
            : t.output.type;
        const conditions = t.conditions.map((c) => c.type).join(",");
        const calls = t.effects.flatMap((e) =>
          e.type === "invocation" ? [e.callee] : [],
        );
        return `${output} @${t.location.start} [${conditions}] ${calls.join(",")}`;
      });
    }

    it("ends the failed response on the catch's return, without the reads the throw skipped", async () => {
      const outline = await outlineOf(`
      export async function loadUser() {
        try {
          const res = await fetch("/users/1");
          if (!res.ok) {
            throw new Error("request failed");
          }
          return await res.json();
        } catch {
          return null;
        }
      }
    `);

      expect(outline).toEqual([
        "return @8 [negation] fetch,res.json",
        "return @10 [opaque] fetch,res.json",
        "return @10 [negation] fetch",
      ]);
    });

    it("gives a rethrow of what was caught the class of the throw that reached the catch", async () => {
      const outline = await outlineOf(`
      class NotFound extends Error {}
      export async function loadUser() {
        try {
          const res = await fetch("/users/1");
          if (res.status === 404) {
            throw new NotFound("missing");
          }
          return await res.json();
        } catch (error) {
          console.error(error);
          throw error;
        }
      }
    `);

      expect(outline).toEqual([
        "return @9 [negation] fetch,res.json",
        "throw error @12 [opaque] fetch,res.json,console.error",
        "throw NotFound @12 [comparison] fetch,console.error",
      ]);
    });
  });
});

describe("a client called as a function with one config object", () => {
  const CLIENT = imported({ from: ["config-client"], named: ["default"] });
  const configCallPack: PatternPack = {
    name: "config-client",
    protocol: "http",
    languages: ["typescript"],
    discovery: [],
    requestRecognizers: requestRecognizersOf([
      httpRequests({ client: anyOf(CLIENT, returnedBy("create", CLIENT)) })
        .methods({ request: CONFIG_CALL })
        .calls(CONFIG_CALL),
    ]),
    terminals: [
      { kind: "return", match: { type: "returnStatement" }, extraction: {} },
    ],
    inputMapping: { type: "positionalParams", params: [] },
  };

  it("reads method and url off the object, on the import and on an instance", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      import client from "config-client";

      const api = client.create();

      export function createUser() {
        return client({ url: "/users", method: "post" });
      }

      export function loadUser() {
        return api({ url: "/users/1" });
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [configCallPack],
    });
    const summaries = await adapter.extractAll();
    const bindings = summaries
      .filter((s) => s.kind === "client")
      .map((s) => `${restMethodOf(s)} ${restPathOf(s)}`)
      .sort();
    expect(bindings).toEqual(["GET /users/1", "POST /users"]);
  });
});

describe("a clientCall pattern whose binding reads no contract", () => {
  // A clientCall unit's method and path come from the contract, so a
  // binding that says otherwise claims neither, and no binding claims
  // no route at all.
  const contractless: PatternPack = {
    name: "sendkit",
    protocol: "http",
    languages: ["typescript"],
    discovery: [
      {
        kind: "client",
        match: {
          type: "clientCall",
          importModule: "sendkit",
          importName: "poster",
        },
        bindingExtraction: {
          method: { type: "literal", value: "POST" },
          path: { type: "fromArgument", position: 0 },
        },
      },
      {
        kind: "client",
        match: {
          type: "clientCall",
          importModule: "sendkit",
          importName: "pinger",
        },
      },
    ],
    terminals: [
      { kind: "return", match: { type: "returnStatement" }, extraction: {} },
    ],
    inputMapping: { type: "positionalParams", params: [] },
  };

  it("claims no method or path off the call, and gives a pattern with no binding none", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      import { pinger, poster } from "sendkit";

      export function save() {
        return poster.go("/orders");
      }

      export function ping() {
        return pinger.ping();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [contractless],
    });
    const summaries = await adapter.extractAll();
    const bindings = summaries
      .filter((s) => s.kind === "client")
      .map((s) => {
        const semantics = s.identity.boundaryBinding?.semantics;
        return semantics?.name === "rest"
          ? `${s.identity.name} ${semantics.method} ${semantics.path}`
          : `${s.identity.name} no binding`;
      })
      .sort();
    expect(bindings).toEqual(["ping no binding", "save null null"]);
  });
});

describe("client-side contract resolution via fromClientMethod", () => {
  const tsRestClientPack: PatternPack = {
    name: "ts-rest",
    protocol: "http",
    languages: ["typescript"],
    discovery: [
      {
        kind: "client",
        match: {
          type: "clientCall",
          importModule: "@ts-rest/core",
          importName: "initClient",
        },
        bindingExtraction: {
          method: { type: "fromClientMethod" },
          path: { type: "fromClientMethod" },
        },
      },
    ],
    terminals: [
      { kind: "return", match: { type: "returnStatement" }, extraction: {} },
    ],
    contractReading: {
      discovery: {
        importModule: "@ts-rest/core",
        importName: "initContract",
        registrationChain: [".router"],
      },
      responseExtraction: { property: "responses" },
      methodProperty: "method",
      pathProperty: "path",
      paramsExtraction: { property: "pathParams" },
    },
    inputMapping: { type: "positionalParams", params: [] },
  };

  it("resolves method+path on a client.method() call by walking back to the contract", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      import { initClient, initContract } from "@ts-rest/core";

      const c = initContract();
      const contract = c.router({
        getUser: {
          method: "GET",
          path: "/users/:id",
          responses: { 200: null as any, 404: null as any },
        },
      });

      const client = initClient(contract, { baseUrl: "" });

      export async function loadUser(id: string) {
        return client.getUser({ params: { id } });
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestClientPack],
    });
    const summaries = await adapter.extractAll();
    const consumer = summaries.find((s) => s.identity.name === "loadUser");
    expect(consumer).toBeDefined();
    expect(consumer?.kind).toBe("client");
    expect(consumer?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/users/:id" },
      recognition: "ts-rest",
    });
  });

  it("returns no binding when the called method isn't in the contract", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      import { initClient, initContract } from "@ts-rest/core";

      const c = initContract();
      const contract = c.router({
        getUser: {
          method: "GET",
          path: "/users/:id",
          responses: { 200: null as any },
        },
      });

      const client = initClient(contract, { baseUrl: "" });

      export async function ping() {
        return client.healthCheck();
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestClientPack],
    });
    const summaries = await adapter.extractAll();
    const consumer = summaries.find((s) => s.identity.name === "ping");
    expect(consumer?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: null, path: null },
      recognition: "ts-rest",
    });
  });

  it("resolves the contract when the client is set up in another module", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/api.ts",
      `
      import { initClient, initContract } from "@ts-rest/core";

      const c = initContract();
      export const contract = c.router({
        getUser: {
          method: "GET",
          path: "/users/:id",
          responses: { 200: null as any },
        },
      });

      export const client = initClient(contract, { baseUrl: "" });
      `,
    );
    project.createSourceFile(
      "/consumer.ts",
      `
      import { client } from "./api";

      export async function loadUser(id: string) {
        return client.getUser({ params: { id } });
      }
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [tsRestClientPack],
    });
    const summaries = await adapter.extractAll();
    const consumer = summaries.find((s) => s.identity.name === "loadUser");
    expect(restPathOf(consumer)).toBe("/users/:id");
    expect(restMethodOf(consumer)).toBe("GET");
  });
});

describe("the base an instance sends every request under", () => {
  const basedPack: PatternPack = {
    name: "axios",
    protocol: "http",
    languages: ["typescript"],
    discovery: [],
    requestRecognizers: requestRecognizersOf([
      httpRequests({ client: AXIOS_LIKE })
        .methods({
          get: { sends: "GET", url: { at: 0 } },
          request: CONFIG_CALL,
        })
        .baseUrl({ at: 0, property: ["baseURL"], joins: "appended" }),
    ]),
    terminals: [
      { kind: "return", match: { type: "returnStatement" }, extraction: {} },
      { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
    ],
    inputMapping: { type: "positionalParams", params: [] },
    responseSemantics: [
      { name: "data", access: "property", semantics: { type: "body" } },
      { name: "status", access: "property", semantics: { type: "statusCode" } },
    ],
  };

  async function pathsOf(
    files: Record<string, string>,
  ): Promise<Record<string, string | null>> {
    const project = createTestProject();
    for (const [name, text] of Object.entries(files)) {
      project.createSourceFile(name, text);
    }
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [basedPack],
    });
    const summaries = await adapter.extractAll();
    return Object.fromEntries(
      summaries.map((s) => [s.identity.name, restPathOf(s)]),
    );
  }

  it("puts a literal base in front of the path the call writes", async () => {
    const found = await pathsOf({
      "consumer.ts": `
        import axios from "axios";
        const api = axios.create({ baseURL: "/api/v3" });
        export async function getPet(id: number) {
          return api.get(\`/pet/\${id}\`);
        }
      `,
    });
    expect(found.getPet).toBe("/api/v3/pet/{id}");
  });

  it("keeps only the path of an absolute base URL", async () => {
    const found = await pathsOf({
      "consumer.ts": `
        import axios from "axios";
        const api = axios.create({ baseURL: "https://petstore3.swagger.io/api/v3" });
        export async function getPet() {
          return api.get("/pet/1");
        }
      `,
    });
    expect(found.getPet).toBe("/api/v3/pet/1");
  });

  it("keeps the host of the base, and lets an absolute URL replace the base", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
        import axios from "axios";
        const api = axios.create({ baseURL: "https://pets.example.net/api/v3" });
        export async function getPet() {
          return api.get("/pet/1");
        }
        export async function getMirror() {
          return api.get("https://mirror.example.org/pet/1");
        }
        export async function getRelative() {
          return axios.get("/pet/1");
        }
      `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [basedPack],
    });
    const summaries = await adapter.extractAll();
    const targets = Object.fromEntries(
      summaries.map((s) => {
        const semantics = s.identity.boundaryBinding?.semantics;
        return [
          s.identity.name,
          semantics?.name === "rest"
            ? [semantics.path, semantics.host ?? null]
            : null,
        ];
      }),
    );
    expect(targets).toEqual({
      getPet: ["/api/v3/pet/1", "pets.example.net"],
      getMirror: ["/pet/1", "mirror.example.org"],
      getRelative: ["/pet/1", null],
    });
  });

  it("joins a base written with a trailing slash without doubling it", async () => {
    const found = await pathsOf({
      "consumer.ts": `
        import axios from "axios";
        const api = axios.create({ baseURL: "/api/v3/" });
        export async function getPet() {
          return api.get("/pet/1");
        }
      `,
    });
    expect(found.getPet).toBe("/api/v3/pet/1");
  });

  it("reads a base the evaluator follows to a constant in another file", async () => {
    const found = await pathsOf({
      "config.ts": `export const BASE = "/api/v3";`,
      "client.ts": `
        import axios from "axios";
        import { BASE } from "./config";
        export const api = axios.create({ baseURL: BASE });
      `,
      "consumer.ts": `
        import { api } from "./client";
        export async function getPet() {
          return api.get("/pet/1");
        }
      `,
    });
    expect(found.getPet).toBe("/api/v3/pet/1");
  });

  it("reads a base off a config object the factory call is handed by name", async () => {
    const found = await pathsOf({
      "consumer.ts": `
        import axios from "axios";
        const defaults = { baseURL: "/api/v3", timeout: 1000 };
        const api = axios.create(defaults);
        export async function getPet() {
          return api.get("/pet/1");
        }
      `,
    });
    expect(found.getPet).toBe("/api/v3/pet/1");
  });

  it('adds nothing for a base of "/"', async () => {
    const found = await pathsOf({
      "consumer.ts": `
        import axios from "axios";
        const api = axios.create({ baseURL: "/" });
        export async function getPet() {
          return api.get("/pet/1");
        }
      `,
    });
    expect(found.getPet).toBe("/pet/1");
  });

  it("adds nothing when the call is on the import itself", async () => {
    const found = await pathsOf({
      "consumer.ts": `
        import axios from "axios";
        const api = axios.create({ baseURL: "/api/v3" });
        export async function getPet() {
          return axios.get("/pet/1");
        }
        export async function getStore() {
          return api.get("/store/1");
        }
      `,
    });
    expect(found).toEqual({ getPet: "/pet/1", getStore: "/api/v3/store/1" });
  });

  it("adds nothing when the base is only known at runtime", async () => {
    const found = await pathsOf({
      "consumer.ts": `
        import axios from "axios";
        const api = axios.create({ baseURL: process.env.API_URL });
        const built = axios.create({ baseURL: \`\${process.env.HOST}/api\` });
        export async function getPet() {
          return api.get("/pet/1");
        }
        export async function getStore() {
          return built.get("/store/1");
        }
      `,
    });
    expect(found).toEqual({ getPet: "/pet/1", getStore: "/store/1" });
  });

  it("adds nothing when the factory call states no base at all", async () => {
    const found = await pathsOf({
      "consumer.ts": `
        import axios from "axios";
        const bare = axios.create();
        const other = axios.create({ timeout: 1000 });
        export async function getPet() {
          return bare.get("/pet/1");
        }
        export async function getStore() {
          return other.get("/store/1");
        }
      `,
    });
    expect(found).toEqual({ getPet: "/pet/1", getStore: "/store/1" });
  });

  it("puts the base in front of a request written as one config object", async () => {
    const found = await pathsOf({
      "consumer.ts": `
        import axios from "axios";
        const api = axios.create({ baseURL: "/api/v3" });
        export async function getPet() {
          return api.request({ url: "/pet/1" });
        }
      `,
    });
    expect(found.getPet).toBe("/api/v3/pet/1");
  });

  it("puts the base in front of every route a class states per construction", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "consumer.ts",
      `
      import axios, { AxiosInstance } from "axios";

      export class Resource {
        client: AxiosInstance;
        constructor(private base: string) {
          this.client = axios.create({ baseURL: "/api/v3" });
        }
        list() { return this.client.get(this.base); }
      }

      export const pets = new Resource("/pet");
      export const stores = new Resource("/store");
      `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [basedPack],
    });
    const summaries = await adapter.extractAll();
    const paths = summaries
      .filter((one) => one.identity.name === "list")
      .map((one) => restPathOf(one))
      .sort();
    expect(paths).toEqual(["/api/v3/pet", "/api/v3/store"]);
  });

  it("leaves a forwarding wrapper stating no route and sends its callers under the base", async () => {
    const found = await pathsOf({
      "api.ts": `
        import axios from "axios";
        const api = axios.create({ baseURL: "/api/v3" });
        export async function getJson<T>(path: string): Promise<T> {
          const { data } = await api.get(path);
          return data;
        }
      `,
      "consumer.ts": `
        import { getJson } from "./api";
        export async function getPet(id: number) {
          return getJson<unknown>(\`/pet/\${id}\`);
        }
        export async function listPets() {
          return getJson<unknown>("/pet/findByStatus");
        }
      `,
    });
    expect(found).toEqual({
      getJson: null,
      getPet: "/api/v3/pet/{id}",
      listPets: "/api/v3/pet/findByStatus",
    });
  });

  it("keeps a path of holes at a host it read, and still reads each caller's request", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "api.ts",
      `
      import axios from "axios";
      const keys = axios.create({ baseURL: "https://keys.example.com/v1" });

      export async function getKey(kid: string) {
        const { data } = await keys.get(\`/\${kid}\`);
        return data;
      }

      export async function getMirrored(kid: string) {
        const { data } = await axios.get(\`https://mirror.example.com/\${kid}\`);
        return data;
      }

      export async function getAnywhere(base: string, kid: string) {
        const { data } = await axios.get(\`\${base}/\${kid}\`);
        return data;
      }
    `,
    );
    project.createSourceFile(
      "client.ts",
      `
      import { getKey, getMirrored } from "./api";

      export async function first() {
        return getKey("one");
      }

      export async function second() {
        return getKey("two");
      }

      export async function mirrored() {
        return getMirrored("one");
      }

      export async function mirroredAgain() {
        return getMirrored("two");
      }
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [basedPack],
    });
    const summaries = await adapter.extractAll();
    const request = (name: string): string[] =>
      summaries
        .filter((s) => s.identity.name === name)
        .map((s) => {
          const semantics = s.identity.boundaryBinding?.semantics;
          return semantics?.name === "rest"
            ? `${semantics.host ?? ""}${semantics.path ?? "(no path)"}`
            : "";
        });

    expect(request("getKey")).toEqual(["keys.example.com/v1/{kid}"]);
    expect(request("getMirrored")).toEqual(["mirror.example.com/{kid}"]);
    expect(request("getAnywhere")).toEqual(["(no path)"]);
    expect([...request("first"), ...request("second")]).toEqual([
      "keys.example.com/v1/one",
      "keys.example.com/v1/two",
    ]);
    expect([...request("mirrored"), ...request("mirroredAgain")]).toEqual([
      "mirror.example.com/one",
      "mirror.example.com/two",
    ]);
  });
});

describe("wrapper expansion", () => {
  const axiosLikePack: PatternPack = {
    name: "axios",
    protocol: "http",
    languages: ["typescript"],
    discovery: [],
    requestRecognizers: requestRecognizersOf([
      httpRequests({ client: AXIOS_LIKE }).methods({
        get: { sends: "GET", url: { at: 0 } },
      }),
    ]),
    terminals: [
      { kind: "return", match: { type: "returnStatement" }, extraction: {} },
      { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
    ],
    inputMapping: { type: "positionalParams", params: [] },
    responseSemantics: [
      { name: "data", access: "property", semantics: { type: "body" } },
      { name: "status", access: "property", semantics: { type: "statusCode" } },
    ],
  };

  function makeProject(): Project {
    return createTestProject();
  }

  it("synthesises a caller summary for a single-hop path-passthrough wrapper", async () => {
    const project = makeProject();
    project.createSourceFile(
      "api.ts",
      `
      import axios from "axios";
      const api = axios.create({ baseURL: "/api" });

      export async function getJson<T>(path: string): Promise<T> {
        const { data } = await api.get(path);
        return data;
      }
    `,
    );
    project.createSourceFile(
      "client.ts",
      `
      import { getJson } from "./api";

      export async function getPet(id: number) {
        return getJson<unknown>(\`/pet/\${id}\`);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosLikePack],
    });
    const summaries = await adapter.extractAll();

    // A parameter with one caller has that caller's value, so the wrapper
    // makes the same request the caller's summary does.
    const wrapper = summaries.find((s) => s.identity.name === "getJson");
    expect(wrapper).toBeDefined();
    expect(restPathOf(wrapper)).toBe("/pet/{id}");

    const caller = summaries.find((s) => s.identity.name === "getPet");
    expect(caller).toBeDefined();
    expect(caller?.kind).toBe("client");
    expect(caller?.identity.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/pet/{id}" },
      recognition: "axios",
    });
    expect(caller?.confidence.level).toBe("low");
    expect(
      (caller?.metadata as { derivedFromWrapper?: { name: string } })
        ?.derivedFromWrapper?.name,
    ).toBe("getJson");
  });

  it("gives a summary to each caller when two files call the wrapper at the same position", async () => {
    const project = makeProject();
    project.createSourceFile(
      "api.ts",
      `
      import axios from "axios";
      const api = axios.create({ baseURL: "/api" });

      export async function getJson<T>(path: string): Promise<T> {
        const { data } = await api.get(path);
        return data;
      }
    `,
    );
    for (const name of ["users", "orders"]) {
      project.createSourceFile(
        `${name}.ts`,
        `
        import { getJson } from "./api";

        export const list = () => getJson<unknown>("/${name}");
      `,
      );
    }

    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [axiosLikePack],
    }).extractAll();

    expect(
      summaries
        .filter((s) => s.identity.name === "list")
        .map(restPathOf)
        .sort(),
    ).toEqual(["/orders", "/users"]);
  });

  it("names a wrapper's caller written under a quoted key by the key, without its quotes", async () => {
    const project = makeProject();
    project.createSourceFile(
      "api.ts",
      `
      import axios from "axios";
      const api = axios.create({ baseURL: "/api" });

      export async function getJson<T>(path: string): Promise<T> {
        const { data } = await api.get(path);
        return data;
      }
    `,
    );
    project.createSourceFile(
      "client.ts",
      `
      import { getJson } from "./api";

      export class Pets {
        async "get-pet"(id: number) {
          return getJson<unknown>(\`/pet/\${id}\`);
        }
      }
      export const lists = {
        "list-pets": () => getJson<unknown>("/pets"),
      };
    `,
    );

    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [axiosLikePack],
    }).extractAll();

    expect(
      summaries
        .filter((s) => s.kind === "client" && s.identity.name !== "getJson")
        .map((s) => s.identity.name)
        .sort(),
    ).toEqual(["get-pet", "list-pets"]);
  });

  it("reads no request from a test calling the wrapper, since a test passes a stand-in", async () => {
    const project = makeProject();
    project.createSourceFile(
      "api.ts",
      `
      import axios from "axios";
      const api = axios.create({ baseURL: "/api" });

      export async function getJson<T>(path: string): Promise<T> {
        const { data } = await api.get(path);
        return data;
      }
    `,
    );
    project.createSourceFile(
      "client.ts",
      `
      import { getJson } from "./api";

      export async function getPet(id: number) {
        return getJson<unknown>(\`/pet/\${id}\`);
      }
    `,
    );
    project.createSourceFile(
      "client.test.ts",
      `
      import { getJson } from "./api";

      export async function fetchesAStandIn() {
        return getJson<unknown>("/stand-in");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosLikePack],
    });
    const summaries = await adapter.extractAll();

    expect(summaries.find((s) => s.identity.name === "getPet")?.kind).toBe(
      "client",
    );
    expect(
      summaries.find((s) => s.identity.name === "fetchesAStandIn"),
    ).toBeUndefined();
  });

  it("tells a wrapper's caller how the client delivers failures and redirects", async () => {
    const throwingPack: PatternPack = {
      ...axiosLikePack,
      failureDelivery: "exception",
      redirectDelivery: "followed",
    };
    const project = makeProject();
    project.createSourceFile(
      "api.ts",
      `
      import axios from "axios";
      const api = axios.create({ baseURL: "/api" });

      export async function getJson<T>(path: string): Promise<T> {
        const { data } = await api.get(path);
        return data;
      }

      export async function getQuietly<T>(path: string): Promise<T | null> {
        try {
          const { data } = await api.get(path);
          return data;
        } catch {
          return null;
        }
      }
    `,
    );
    project.createSourceFile(
      "client.ts",
      `
      import { getJson, getQuietly } from "./api";

      export async function getPet(id: number) {
        return getJson<unknown>(\`/pet/\${id}\`);
      }

      export async function getOwner(id: number) {
        return getQuietly<unknown>(\`/owner/\${id}\`);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [throwingPack],
    });
    const summaries = await adapter.extractAll();
    const httpOf = (name: string) =>
      readHttpMetadata(
        summaries.find((s) => s.identity.name === name) as BehavioralSummary,
      );

    // The wrapper reads the body itself, so its accessors stay behind.
    expect(httpOf("getPet")).toEqual({
      failureDelivery: "exception",
      redirectDelivery: "followed",
    });
    // A wrapper that catches the failure never lets it reach the caller.
    expect(httpOf("getOwner")).toEqual({ redirectDelivery: "followed" });
  });

  it("emits a synthetic summary for every distinct caller", async () => {
    const project = makeProject();
    project.createSourceFile(
      "api.ts",
      `
      import axios from "axios";
      const api = axios.create({ baseURL: "/api" });

      export async function getJson<T>(path: string): Promise<T> {
        const { data } = await api.get(path);
        return data;
      }
    `,
    );
    project.createSourceFile(
      "client.ts",
      `
      import { getJson } from "./api";

      export async function getPet(id: number) {
        return getJson<unknown>(\`/pet/\${id}\`);
      }

      export async function listPets() {
        return getJson<unknown>("/pet/findByStatus");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosLikePack],
    });
    const summaries = await adapter.extractAll();

    const callerPaths = summaries
      .filter(
        (s) =>
          (s.metadata as { derivedFromWrapper?: unknown } | undefined)
            ?.derivedFromWrapper !== undefined,
      )
      .map((s) => restPathOf(s))
      .sort();
    expect(callerPaths).toEqual(["/pet/findByStatus", "/pet/{id}"]);
  });

  it("does not synthesise a caller summary when the call site has no literal path", async () => {
    const project = makeProject();
    project.createSourceFile(
      "api.ts",
      `
      import axios from "axios";
      const api = axios.create({ baseURL: "/api" });

      export async function getJson<T>(path: string): Promise<T> {
        const { data } = await api.get(path);
        return data;
      }
    `,
    );
    project.createSourceFile(
      "client.ts",
      `
      import { getJson } from "./api";

      export async function getMystery(p: string) {
        // Path is a parameter in the caller too, so nothing is literal.
        return getJson<unknown>(p);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosLikePack],
    });
    const summaries = await adapter.extractAll();

    const synthesised = summaries.filter(
      (s) =>
        (s.metadata as { derivedFromWrapper?: unknown } | undefined)
          ?.derivedFromWrapper !== undefined,
    );
    expect(synthesised).toHaveLength(0);
  });

  it("resolves caller args even when the wrapper is a sibling export", async () => {
    const project = makeProject();
    project.createSourceFile(
      "api.ts",
      `
      import axios from "axios";
      const api = axios.create({ baseURL: "/api" });

      export async function getJson<T>(path: string): Promise<T> {
        const { data } = await api.get(path);
        return data;
      }
    `,
    );
    project.createSourceFile(
      "client.ts",
      `
      import { getJson } from "./api";

      export async function getCount() {
        return getJson<number>("/count");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosLikePack],
    });
    const summaries = await adapter.extractAll();
    const caller = summaries.find((s) => s.identity.name === "getCount");
    expect(restPathOf(caller)).toBe("/count");
  });

  it("respects export-keyword boundary on enclosing function lookup", async () => {
    const project = makeProject();
    project.createSourceFile(
      "api.ts",
      `
      import axios from "axios";
      const api = axios.create({ baseURL: "/api" });

      export async function getJson<T>(path: string): Promise<T> {
        const { data } = await api.get(path);
        return data;
      }
    `,
    );
    project.createSourceFile(
      "client.ts",
      `
      import { getJson } from "./api";

      export async function fetchAndProcess() {
        const internal = await getJson<unknown>("/internal");
        return internal;
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosLikePack],
    });
    const summaries = await adapter.extractAll();
    expect(
      summaries.find((s) => s.identity.name === "fetchAndProcess"),
    ).toBeDefined();
  });

  it("populates expectedInput with every field the caller reads off the wrapper return, `status` included", async () => {
    const project = makeProject();
    project.createSourceFile(
      "api.ts",
      `
      import axios from "axios";
      const api = axios.create({ baseURL: "/api" });

      export async function getJson<T>(path: string): Promise<T> {
        const { data } = await api.get(path);
        return data;
      }
    `,
    );
    project.createSourceFile(
      "client.ts",
      `
      import { getJson } from "./api";

      export async function describePet(petId: number) {
        const pet = await getJson<{ id: number; status: string }>(\`/pet/\${petId}\`);
        return \`\${pet.id}:\${pet.status}\`;
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosLikePack],
    });
    const summaries = await adapter.extractAll();

    const caller = summaries.find((s) => s.identity.name === "describePet");
    expect(caller).toBeDefined();
    const withInput = caller?.transitions.find(
      (t) => t.expectedInput?.type === "record",
    );
    expect(withInput).toBeDefined();
    if (withInput?.expectedInput?.type === "record") {
      expect(withInput.expectedInput.properties).toHaveProperty("id");
      expect(withInput.expectedInput.properties).toHaveProperty("status");
    } else {
      throw new Error("expected record expectedInput on wrapper-call branch");
    }
  });

  it("reads each caller of a fetch wrapper that passes no options, with the fields it reads off the body", async () => {
    const project = makeProject();
    project.createSourceFile(
      "api.ts",
      `
      export async function getJson<T>(path: string): Promise<T> {
        const res = await fetch(path);
        return res.json();
      }

      export async function loadInvoice(id: string) {
        const invoice = await getJson<{ payerName: string }>(\`/invoices/\${id}\`);
        return invoice.payerName;
      }

      export async function loadHealth() {
        const health = await getJson<{ up: boolean }>("/health");
        return health.up;
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [
        {
          ...axiosLikePack,
          name: "fetch",
          requestRecognizers: fetchRequests(),
          responseSemantics: [
            { name: "json", access: "method", semantics: { type: "body" } },
          ],
        },
      ],
    });
    const summaries = await adapter.extractAll();

    const read = summaries
      .filter((s) => s.identity.name !== "getJson")
      .map((s) => {
        const fields = s.transitions.flatMap((t) =>
          t.expectedInput?.type === "record"
            ? Object.keys(t.expectedInput.properties)
            : [],
        );
        return `${s.identity.name} ${restPathOf(s)}: ${fields.join(",")}`;
      })
      .sort();
    expect(read).toEqual([
      "loadHealth /health: up",
      "loadInvoice /invoices/{id}: payerName",
    ]);
  });

  it("follows a wrapper whose own caller is a wrapper", async () => {
    const project = makeProject();
    project.createSourceFile(
      "api.ts",
      `
      import axios from "axios";
      const api = axios.create({ baseURL: "/api" });

      export async function getJson<T>(path: string): Promise<T> {
        const { data } = await api.get(path);
        return data;
      }
    `,
    );
    project.createSourceFile(
      "middle.ts",
      `
      import { getJson } from "./api";

      export async function fetchPath(p: string) {
        return getJson<unknown>(p);
      }
    `,
    );
    project.createSourceFile(
      "client.ts",
      `
      import { fetchPath } from "./middle";

      export async function getPet() {
        return fetchPath("/pet/1");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosLikePack],
    });
    const summaries = await adapter.extractAll();

    expect(
      restPathOf(summaries.find((s) => s.identity.name === "getPet")),
    ).toBe("/pet/1");
    expect(
      summaries.filter((s) => s.identity.name === "fetchPath").map(restPathOf),
    ).toEqual([null]);
  });

  it("gives up on a wrapper whose callers call each other", async () => {
    const project = makeProject();
    project.createSourceFile(
      "api.ts",
      `
      import axios from "axios";
      const api = axios.create({ baseURL: "/api" });

      export async function getJson<T>(path: string): Promise<T> {
        const { data } = await api.get(path);
        return data;
      }
    `,
    );
    project.createSourceFile(
      "loop.ts",
      `
      import { getJson } from "./api";

      export async function first(p: string): Promise<unknown> {
        return second(p);
      }

      export async function second(p: string): Promise<unknown> {
        return getJson<unknown>(p) ?? first(p);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosLikePack],
    });
    const summaries = await adapter.extractAll();

    expect(
      summaries.filter(
        (s) =>
          (s.metadata as { derivedFromWrapper?: unknown } | undefined)
            ?.derivedFromWrapper !== undefined,
      ),
    ).toHaveLength(0);
  });
});

describe("wrapper expansion over a config object", () => {
  const configPack: PatternPack = {
    name: "axios",
    protocol: "http",
    languages: ["typescript"],
    discovery: [],
    requestRecognizers: requestRecognizersOf([
      httpRequests({ client: AXIOS_LIKE })
        .methods({ request: CONFIG_CALL })
        .calls(CONFIG_CALL),
    ]),
    terminals: [
      { kind: "return", match: { type: "returnStatement" }, extraction: {} },
      { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
    ],
    inputMapping: { type: "positionalParams", params: [] },
    responseSemantics: [
      { name: "data", access: "property", semantics: { type: "body" } },
    ],
  };

  const verbsOnAnObject = `
    import axios from "axios";
    const instance = axios.create();

    export const client = {
      get: (o: any) => instance({ ...o, method: "GET" }),
      post: (o: any) => instance({ ...o, method: "POST" }),
    };
  `;

  it("reads the verb a method on an object literal writes, for each of its callers", async () => {
    const project = createTestProject();
    project.createSourceFile("client.ts", verbsOnAnObject);
    project.createSourceFile(
      "sdk.ts",
      `
      import { client } from "./client";

      export function readUsers() {
        return client.get({ url: "/api/v1/users/" });
      }

      export function createUser() {
        return client.post({ url: "/api/v1/users/" });
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [configPack],
    });
    const summaries = await adapter.extractAll();

    expect(
      summaries.find((s) => s.identity.name === "readUsers")?.identity
        .boundaryBinding?.semantics,
    ).toEqual({ name: "rest", method: "GET", path: "/api/v1/users/" });
    expect(
      summaries.find((s) => s.identity.name === "createUser")?.identity
        .boundaryBinding?.semantics,
    ).toEqual({ name: "rest", method: "POST", path: "/api/v1/users/" });
  });

  it("reads a caller whose receiver is written as a fallback to the module's client", async () => {
    const project = createTestProject();
    project.createSourceFile("client.ts", verbsOnAnObject);
    project.createSourceFile(
      "sdk.ts",
      `
      import { client } from "./client";

      export function readUsers(options?: any) {
        return (options?.client ?? client).get({
          url: "/api/v1/users/",
          ...options,
        });
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [configPack],
    });
    const summaries = await adapter.extractAll();

    expect(
      summaries.find((s) => s.identity.name === "readUsers")?.identity
        .boundaryBinding?.semantics,
    ).toEqual({ name: "rest", method: "GET", path: "/api/v1/users/" });
  });

  it("takes the method from each caller's own object, two layers down", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "client.ts",
      `
      import axios from "axios";
      const instance = axios.create();

      function request(opts: any) {
        return instance({ ...opts, url: opts.url });
      }

      export const client = {
        get: (o: any) => request({ ...o, method: "GET" }),
        post: (o: any) => request({ ...o, method: "POST" }),
      };
    `,
    );
    project.createSourceFile(
      "sdk.ts",
      `
      import { client } from "./client";

      export function readUsers() {
        return client.get({ url: "/api/v1/users/" });
      }

      export function createUser() {
        return client.post({ url: "/api/v1/users/" });
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [configPack],
    });
    const summaries = await adapter.extractAll();

    // The pack's own reading of the wrapper leaves the path open, which
    // is what starts the expansion.
    expect(
      restPathOf(summaries.find((s) => s.identity.name === "request")),
    ).toBeNull();
    expect(
      restMethodOf(summaries.find((s) => s.identity.name === "readUsers")),
    ).toBe("GET");
    expect(
      restMethodOf(summaries.find((s) => s.identity.name === "createUser")),
    ).toBe("POST");
    expect(
      restPathOf(summaries.find((s) => s.identity.name === "createUser")),
    ).toBe("/api/v1/users/");
  });
});

describe("subUnits plumbing", () => {
  function makeProject() {
    return createTestProject();
  }

  const testPack: PatternPack = {
    name: "test-pack",
    protocol: "in-process",
    languages: ["typescript"],
    discovery: [
      { kind: "handler", match: { type: "namedExport", names: ["default"] } },
    ],
    terminals: [
      { kind: "return", match: { type: "returnStatement" }, extraction: {} },
    ],
    inputMapping: { type: "positionalParams", params: [] },
    subUnits: (parent) => {
      return [
        {
          func: parent.func,
          kind: "handler",
          name: `${parent.name}.synthetic`,
          metadata: { custom: { note: "from-subUnits" } },
        },
      ];
    },
  };

  it("calls pack.subUnits and produces a summary per returned unit", async () => {
    const project = makeProject();
    project.createSourceFile(
      "/Subject.ts",
      `
        export default function subject() {
          return 42;
        }
      `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [testPack],
    });
    const summaries = await adapter.extractAll();

    const synthetic = summaries.find((s) =>
      s.identity.name.endsWith(".synthetic"),
    );
    expect(synthetic).toBeDefined();
    expect(synthetic?.kind).toBe("handler");
    const meta = synthetic?.metadata?.custom as { note?: string } | undefined;
    expect(meta?.note).toBe("from-subUnits");
  });

  it("sub-unit summaries inherit the parent's boundary binding", async () => {
    const project = makeProject();
    project.createSourceFile(
      "/Subject.ts",
      `
        export default function subject() { return 42; }
      `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [testPack],
    });
    const summaries = await adapter.extractAll();

    const parent = summaries.find((s) => s.identity.name === "subject");
    const sub = summaries.find((s) => s.identity.name === "subject.synthetic");
    expect(sub?.identity.boundaryBinding).toEqual(
      parent?.identity.boundaryBinding,
    );
  });

  it("does not make a callback inside a client a caller of the client's request", async () => {
    const clientPack: PatternPack = {
      name: "fetch",
      protocol: "http",
      languages: ["typescript"],
      discovery: [],
      requestRecognizers: fetchRequests({ sends: "POST", url: { at: 0 } }),
      terminals: [
        { kind: "return", match: { type: "returnStatement" }, extraction: {} },
      ],
      inputMapping: { type: "positionalParams", params: [] },
      responseSemantics: [
        {
          name: "status",
          access: "property",
          semantics: { type: "statusCode" },
        },
      ],
      redirectDelivery: "followed",
      subUnits: (parent) =>
        (parent.func as Node)
          .getDescendants()
          .filter((node: Node) => Node.isArrowFunction(node))
          .map((callback: Node, index: number) => ({
            func: callback,
            kind: "scheduled-callback",
            name: `${parent.name}.setTimeout#${index}`,
          })),
    };
    const project = makeProject();
    project.createSourceFile(
      "/generate.ts",
      `
        export function generate(prompt: string, onTimeout: () => void) {
          setTimeout(() => {
            onTimeout();
          }, 35000);
          return fetch("/generations", { method: "POST", body: prompt });
        }
      `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [clientPack],
    });
    const summaries = await adapter.extractAll();

    const parent = summaries.find((s) => s.identity.name === "generate");
    const timeout = summaries.find(
      (s) => s.identity.name === "generate.setTimeout#0",
    );
    expect(parent?.identity.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "POST",
      path: "/generations",
    });
    expect(readHttpMetadata(parent as BehavioralSummary)).toEqual({
      statusAccessors: ["status"],
      redirectDelivery: "followed",
      handsResponseToCaller: true,
    });
    // Internal code with nothing to pair on, like a reachable function.
    expect(timeout?.identity.boundaryBinding).toEqual({
      transport: "in-process",
      semantics: { name: "function-call" },
      recognition: "reachable",
    });
  });

  /** Express routes, with every arrow inside a handler claimed as a timer. */
  const timerRoutePack: PatternPack = {
    name: "express",
    protocol: "http",
    languages: ["typescript"],
    discovery: httpRouteDiscovery({
      importModule: "express",
      importNames: ["express"],
      methods: [".get"],
    }),
    terminals: [
      { kind: "return", match: { type: "returnStatement" }, extraction: {} },
    ],
    inputMapping: { type: "positionalParams", params: [] },
    subUnits: (parent) =>
      (parent.func as Node)
        .getDescendants()
        .filter((node: Node) => Node.isArrowFunction(node))
        .map((callback: Node, index: number) => ({
          func: callback,
          kind: "scheduled-callback",
          name: `${parent.name}.setTimeout#${index}`,
        })),
  };

  it("does not make a timer callback inside a route handler a client of the route", async () => {
    const project = makeProject();
    project.createSourceFile(
      "/later.ts",
      `
        import express from "express";
        const app = express();
        app.get("/later", (req: any, res: any) => {
          setTimeout(() => {
            console.log("later");
          }, 10);
          return res.json({ ok: true });
        });
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [timerRoutePack],
    }).extractAll();
    const handler = summaries.find((s) => s.kind === "handler");

    expect(handler?.identity.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: "/later",
    });
    expect(
      summaries.find(
        (s) => s.identity.name === `${handler?.identity.name}.setTimeout#0`,
      )?.identity.boundaryBinding,
    ).toEqual({
      transport: "in-process",
      semantics: { name: "function-call" },
      recognition: "reachable",
    });
  });

  it("keeps each handler's route in the id of the timer it claims, with two routes in one file", async () => {
    const project = makeProject();
    project.createSourceFile(
      "/later.ts",
      `
        import express from "express";
        const app = express();
        app.get("/first", (req: any, res: any) => {
          setTimeout(() => {
            console.log("first");
          }, 10);
          return res.json({ ok: true });
        });
        app.get("/second", (req: any, res: any) => {
          setTimeout(() => {
            console.log("second");
          }, 10);
          return res.json({ ok: true });
        });
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [timerRoutePack],
    }).extractAll();

    expect(
      summaries
        .filter((s) => s.kind === "scheduled-callback")
        .map((s) => s.identity.id?.split("::").at(-1)),
    ).toEqual(["get.setTimeout#0#GET /first", "get.setTimeout#0#GET /second"]);
  });

  it("packs without subUnits produce no sub-units", async () => {
    const { subUnits: _omit, ...rest } = testPack;
    const noSubUnitsPack: PatternPack = rest;
    const project = makeProject();
    project.createSourceFile(
      "/Subject.ts",
      `
        export default function subject() { return 42; }
      `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [noSubUnitsPack],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);
  });

  it("sub-unit terminals default to `return` + `throw` when unset", async () => {
    const project = makeProject();
    project.createSourceFile(
      "/Subject.ts",
      `
        export default function subject() {
          if (true) { throw new Error("bad"); }
          return 42;
        }
      `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [testPack],
    });
    const summaries = await adapter.extractAll();
    const sub = summaries.find((s) => s.identity.name === "subject.synthetic");
    const outputTypes = new Set(sub?.transitions.map((t) => t.output.type));
    expect(outputTypes.has("throw")).toBe(true);
    expect(outputTypes.has("return")).toBe(true);
  });

  it("sub-unit custom terminals / inputMapping override the adapter defaults", async () => {
    const customPack: PatternPack = {
      ...testPack,
      subUnits: (parent) => [
        {
          func: parent.func,
          kind: "handler",
          name: `${parent.name}.custom`,
          terminals: [
            {
              kind: "return",
              match: { type: "returnStatement" },
              extraction: {},
            },
          ],
          inputMapping: {
            type: "positionalParams",
            params: [{ position: 0, role: "first" }],
          },
        },
      ],
    };
    const project = makeProject();
    project.createSourceFile(
      "/Subject.ts",
      `
        export default function subject(x: number) {
          if (x < 0) { throw new Error("bad"); }
          return x;
        }
      `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [customPack],
    });
    const summaries = await adapter.extractAll();
    const sub = summaries.find((s) => s.identity.name === "subject.custom");
    expect(sub).toBeDefined();
    expect(sub?.transitions.some((t) => t.output.type === "throw")).toBe(false);
    const input = sub?.inputs[0];
    if (input !== undefined && input.type === "parameter") {
      expect(input.role).toBe("first");
    } else {
      throw new Error("expected parameter input");
    }
  });
});

describe("inline JSX conditional decomposition", () => {
  const reactPack: PatternPack = {
    name: "react",
    protocol: "in-process",
    languages: ["typescript"],
    discovery: [
      { kind: "component", match: { type: "namedExport", names: ["default"] } },
    ],
    terminals: [
      { kind: "render", match: { type: "jsxReturn" }, extraction: {} },
      { kind: "return", match: { type: "returnStatement" }, extraction: {} },
    ],
    inputMapping: { type: "componentProps", paramPosition: 0 },
  };

  function makeProject() {
    return createTestProject();
  }

  function rootOf(summaries: ReturnType<typeof Array.prototype.at>) {
    return summaries;
  }
  void rootOf; // silence unused-lint if we don't reach the helper path

  it("expression that isn't a JSX pattern stays as an opaque `expression` node", async () => {
    const project = makeProject();
    project.createSourceFile(
      "/Map.tsx",
      `
        export default function Map(props: { items: string[] }) {
          return <ul>{props.items.map((i) => i)}</ul>;
        }
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [reactPack],
    }).extractAll();
    const comp =
      summaries.find((s) => s.identity.name === "Map") ??
      raise("Map summary not found");
    const out = comp.transitions[0].output;
    if (out.type !== "render") {
      throw new Error("expected render");
    }
    const root = out.root;
    if (root?.type !== "element") {
      throw new Error("expected element root");
    }
    expect(root.children[0].type).toBe("expression");
  });

  it("`{x || <Fallback/>}` stays opaque: `||` is not decomposed", async () => {
    const project = makeProject();
    project.createSourceFile(
      "/Or.tsx",
      `
        export default function Or(props: { label: string }) {
          return <div>{props.label || <span>fallback</span>}</div>;
        }
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [reactPack],
    }).extractAll();
    const comp =
      summaries.find((s) => s.identity.name === "Or") ??
      raise("Or summary not found");
    const out = comp.transitions[0].output;
    if (out.type !== "render") {
      throw new Error("expected render");
    }
    const root = out.root;
    if (root?.type !== "element") {
      throw new Error("expected element root");
    }
    expect(root.children[0].type).toBe("expression");
  });

  it("`{cond ? nonJsx : <Fallback/>}` negates the condition and promotes the JSX branch", async () => {
    const project = makeProject();
    project.createSourceFile(
      "/Neg.tsx",
      `
        export default function Neg(props: { label: string; has: boolean }) {
          return <div>{props.has ? props.label : <span>empty</span>}</div>;
        }
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [reactPack],
    }).extractAll();
    const comp =
      summaries.find((s) => s.identity.name === "Neg") ??
      raise("Neg summary not found");
    const out = comp.transitions[0].output;
    if (out.type !== "render") {
      throw new Error("expected render");
    }
    const root = out.root;
    if (root?.type !== "element") {
      throw new Error("expected element root");
    }
    const child = root.children[0];
    if (child.type !== "conditional") {
      throw new Error("expected conditional with negated condition");
    }
    expect(child.condition).toBe("!(props.has)");
    expect(child.whenFalse).toBeNull();
    if (child.whenTrue.type !== "element") {
      throw new Error("expected element whenTrue");
    }
    expect(child.whenTrue.tag).toBe("span");
  });

  it("`undefined` identifier in a ternary branch reads as no-render", async () => {
    const project = makeProject();
    project.createSourceFile(
      "/Undef.tsx",
      `
        export default function Undef(props: { show: boolean }) {
          return <div>{props.show ? <span>hi</span> : undefined}</div>;
        }
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [reactPack],
    }).extractAll();
    const comp =
      summaries.find((s) => s.identity.name === "Undef") ??
      raise("Undef summary not found");
    const out = comp.transitions[0].output;
    if (out.type !== "render") {
      throw new Error("expected render");
    }
    const root = out.root;
    if (root?.type !== "element") {
      throw new Error("expected element root");
    }
    const child = root.children[0];
    if (child.type !== "conditional") {
      throw new Error("expected conditional");
    }
    expect(child.condition).toBe("props.show");
    expect(child.whenFalse).toBeNull();
  });

  it("`cond && <nonJsx>` stays opaque when the right side isn't statically JSX", async () => {
    const project = makeProject();
    project.createSourceFile(
      "/AndNonJsx.tsx",
      `
        export default function AndNonJsx(props: { show: boolean; label: string }) {
          return <div>{props.show && props.label}</div>;
        }
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [reactPack],
    }).extractAll();
    const comp =
      summaries.find((s) => s.identity.name === "AndNonJsx") ??
      raise("AndNonJsx summary not found");
    const out = comp.transitions[0].output;
    if (out.type !== "render") {
      throw new Error("expected render");
    }
    const root = out.root;
    if (root?.type !== "element") {
      throw new Error("expected element root");
    }
    expect(root.children[0].type).toBe("expression");
  });

  it("ternary with neither branch statically JSX stays opaque", async () => {
    const project = makeProject();
    project.createSourceFile(
      "/DataTernary.tsx",
      `
        export default function DataTernary(props: { show: boolean; a: string; b: string }) {
          return <div>{props.show ? props.a : props.b}</div>;
        }
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [reactPack],
    }).extractAll();
    const comp =
      summaries.find((s) => s.identity.name === "DataTernary") ??
      raise("DataTernary summary not found");
    const out = comp.transitions[0].output;
    if (out.type !== "render") {
      throw new Error("expected render");
    }
    const root = out.root;
    if (root?.type !== "element") {
      throw new Error("expected element root");
    }
    expect(root.children[0].type).toBe("expression");
  });

  it("`false` literal in a ternary branch reads as no-render", async () => {
    const project = makeProject();
    project.createSourceFile(
      "/FalseLit.tsx",
      `
        export default function FalseLit(props: { show: boolean }) {
          return <div>{props.show ? <span>hi</span> : false}</div>;
        }
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [reactPack],
    }).extractAll();
    const comp =
      summaries.find((s) => s.identity.name === "FalseLit") ??
      raise("FalseLit summary not found");
    const out = comp.transitions[0].output;
    if (out.type !== "render") {
      throw new Error("expected render");
    }
    const root = out.root;
    if (root?.type !== "element") {
      throw new Error("expected element root");
    }
    const child = root.children[0];
    if (child.type !== "conditional") {
      throw new Error("expected conditional");
    }
    expect(child.condition).toBe("props.show");
    expect(child.whenFalse).toBeNull();
  });

  it("parenthesised JSX inside a conditional unwraps correctly", async () => {
    const project = makeProject();
    project.createSourceFile(
      "/Paren.tsx",
      `
        export default function Paren(props: { ok: boolean }) {
          return <div>{props.ok && (<span>yes</span>)}</div>;
        }
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [reactPack],
    }).extractAll();
    const comp = summaries.find((s) => s.identity.name === "Paren");
    if (!comp) {
      throw new Error("Paren summary missing");
    }
    const out = comp.transitions[0].output;
    if (out.type !== "render") {
      throw new Error("expected render");
    }
    const root = out.root;
    if (root?.type !== "element") {
      throw new Error("expected element root");
    }
    const child = root.children[0];
    if (child.type !== "conditional") {
      throw new Error("expected conditional");
    }
    expect(child.condition).toBe("props.ok");
    if (child.whenTrue.type !== "element") {
      throw new Error("expected element whenTrue");
    }
    expect(child.whenTrue.tag).toBe("span");
  });
});

const expressResPack: PatternPack = {
  name: "express",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    { kind: "handler", match: { type: "namedExport", names: ["handleUser"] } },
  ],
  terminals: [
    {
      kind: "response",
      match: {
        type: "parameterMethodCall",
        parameterPosition: 1,
        methodChain: ["json"],
      },
      extraction: {
        body: { from: "argument", position: 0 },
        defaultStatusCode: 200,
      },
    },
  ],
  inputMapping: {
    type: "positionalParams",
    params: [
      { position: 0, role: "request" },
      { position: 1, role: "response" },
    ],
  },
};

/** The functions written in place as the first argument of each `defer` call the parent runs, read off the context's call ops. */
function deferredIn(
  parent: DiscoveredSubUnitParent,
  ctx: SubUnitOpsCarrier,
): unknown[] {
  return (ctx.calls?.(parent) ?? []).flatMap((call) => {
    const value = call.calleeText() === "defer" ? call.valueAt(0) : null;
    return value?.form?.() === "function"
      ? [(value as AstCapableValueOps).ast()]
      : [];
  });
}

describe("walker descent", () => {
  it("(a) finds a handler's terminal produced inside a Promise executor", () => {
    const project = createTestProject();
    const source = `
      declare function loadUser(id: string): { name: string };
      export function handleUser(req: any, res: any) {
        new Promise<void>((resolve) => {
          const user = loadUser(req.params.id);
          res.json({ name: user.name });
          resolve();
        });
      }
    `;
    const file = project.createSourceFile("handler.ts", source);
    const units = discoverUnits(file, expressResPack.discovery);
    const raw = extractCodeStructure(units[0], expressResPack);

    const responseBranches = raw.branches.filter(
      (b) => b.terminal.kind === "response",
    );
    expect(responseBranches).toHaveLength(1);
    const shape = responseBranches[0].terminal.body?.shape;
    expect(shape?.type).toBe("record");
    if (shape?.type === "record") {
      expect(Object.keys(shape.properties)).toContain("name");
    }

    const summary = assembleSummary(raw);
    const responses = summary.transitions.filter(
      (t) => t.output.type === "response",
    );
    expect(responses).toHaveLength(1);
    const out = responses[0].output;
    if (out.type !== "response") {
      throw new Error("expected response output");
    }
    expect(out.statusCode).toEqual({ type: "literal", value: 200 });
  });

  it("(c) descends a class method's nested arrow to find the terminal", () => {
    const project = createTestProject();
    const source = `
      declare function loadUser(id: string): Promise<{ name: string }>;
      export class UserController {
        getUser(req: any, res: any) {
          loadUser(req.params.id).then((user) => {
            res.json({ name: user.name });
          });
        }
      }
    `;
    const file = project.createSourceFile("controller.ts", source);
    const method = file
      .getClassOrThrow("UserController")
      .getMethodOrThrow("getUser");
    const unit: DiscoveredUnit = {
      func: method as FunctionRoot,
      kind: "handler",
      name: "UserController.getUser",
    };
    const raw = extractCodeStructure(unit, expressResPack);

    const responseBranches = raw.branches.filter(
      (b) => b.terminal.kind === "response",
    );
    expect(responseBranches).toHaveLength(1);
    const shape = responseBranches[0].terminal.body?.shape;
    expect(shape?.type).toBe("record");
    if (shape?.type === "record") {
      expect(Object.keys(shape.properties)).toContain("name");
    }

    const summary = assembleSummary(raw);
    expect(summary.transitions).not.toHaveLength(0);
    expect(summary.transitions.some((t) => t.output.type === "response")).toBe(
      true,
    );
  });

  it("attributes an effect inside a `.then` callback to the enclosing unit", () => {
    const project = createTestProject();
    const source = `
      declare const audit: { record(msg: string): void };
      declare function loadUser(id: string): Promise<{ name: string }>;
      export function handleUser(req: any, res: any) {
        loadUser(req.params.id).then((user) => {
          audit.record("loaded");
          res.json({ name: user.name });
        });
      }
    `;
    const file = project.createSourceFile("handler.ts", source);
    const units = discoverUnits(file, expressResPack.discovery);
    const raw = extractCodeStructure(units[0], expressResPack);

    const defaultBranch = raw.branches.find((b) => b.isDefault);
    const callees = (defaultBranch?.effects ?? []).flatMap((e) =>
      e.type === "invocation" ? [e.callee] : [],
    );
    expect(callees).toContain("audit.record");
  });

  it("stops descent at a pack-declared sub-unit boundary", () => {
    const deferPack: PatternPack = {
      ...expressResPack,
      name: "defer-pack",
      subUnits: (parent, ctx) =>
        deferredIn(parent, ctx).map((func) => ({
          func,
          kind: "handler",
          name: `${parent.name}.defer`,
        })),
    };

    const project = createTestProject();
    const source = `
      declare function defer(cb: () => void): void;
      declare const audit: { record(msg: string): void };
      export function handleUser(req: any, res: any) {
        defer(() => {
          audit.record("deferred");
        });
        res.json({ ok: true });
      }
    `;
    project.createSourceFile("handler.ts", source);
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [deferPack],
      includeReachable: false,
    });

    return adapter.extractAll().then((summaries) => {
      const parent = summaries.find((s) => s.identity.name === "handleUser");
      expect(parent).toBeDefined();
      const parentCallees = (parent?.transitions ?? []).flatMap((t) =>
        t.effects.flatMap((e) => (e.type === "invocation" ? [e.callee] : [])),
      );
      expect(parentCallees).not.toContain("audit.record");
      const sub = summaries.find((s) => s.identity.name === "handleUser.defer");
      expect(sub).toBeDefined();
      const subCallees = (sub?.transitions ?? []).flatMap((t) =>
        t.effects.flatMap((e) => (e.type === "invocation" ? [e.callee] : [])),
      );
      expect(subCallees).toContain("audit.record");
    });
  });

  const nestedDeferPack: PatternPack = {
    ...expressResPack,
    name: "nested-defer-pack",
    subUnits: (parent, ctx) =>
      deferredIn(parent, ctx).map((func, index) => ({
        func,
        kind: "handler",
        name: `${parent.name}.defer#${index}`,
      })),
  };

  it("notes a call it could not follow only on the sub-unit that makes it", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "handler.ts",
      `
        declare function defer(cb: () => void): void;
        declare function work(): void;
        declare function prepare(): void;
        export function handleUser(req: any, res: any, done: () => void) {
          prepare();
          defer(() => {
            work();
            done();
          });
          res.json({ ok: true });
        }
      `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [nestedDeferPack],
    });
    const summaries = await adapter.extractAll();

    const notedBy = (name: string) =>
      summaries
        .find((s) => s.identity.name === name)
        ?.gaps.flatMap((gap) =>
          gap.type === "unfollowedCall" ? [gap.callee] : [],
        );
    expect(notedBy("handleUser")).toEqual(["prepare", "defer"]);
    expect(notedBy("handleUser.defer#0")).toEqual(["work", "done"]);
  });

  it("reads a sub-unit written inside another sub-unit only on its own summary", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "handler.ts",
      `
        declare function defer(cb: () => void): void;
        declare const audit: { record(msg: string): void };
        export function handleUser(req: any, res: any) {
          defer(() => {
            audit.record("outer");
            defer(() => {
              audit.record(req.params.id);
            });
          });
          res.json({ ok: true });
        }
      `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [nestedDeferPack],
      includeReachable: false,
    });
    const summaries = await adapter.extractAll();

    const recordedBy = (name: string) =>
      summaries
        .find((s) => s.identity.name === name)
        ?.transitions.flatMap((t) =>
          t.effects.flatMap((e) =>
            e.type === "invocation" && e.callee === "audit.record"
              ? [e.args[0]]
              : [],
          ),
        );
    expect(recordedBy("handleUser.defer#0")).toEqual([
      { kind: "string", value: "outer" },
    ]);
    expect(recordedBy("handleUser.defer#1")).toHaveLength(1);
    const readsOf = (name: string) =>
      summaries
        .find((s) => s.identity.name === name)
        ?.inputReads?.map((read) => read.input);
    expect(readsOf("handleUser.defer#0") ?? []).not.toContain("req");
    expect(readsOf("handleUser.defer#1")).toContain("req");
  });
});

describe("a route handler written inside an exported function", () => {
  it("notes a call through the function's parameter on the handler that makes it", async () => {
    const pack: PatternPack = {
      ...expressResPack,
      discovery: [
        ...httpRouteDiscovery({
          importModule: "express",
          importNames: ["express"],
          methods: [".get"],
        }),
        { kind: "handler", match: { type: "namedExport", names: ["mount"] } },
      ],
    };
    const project = createTestProject();
    project.createSourceFile(
      "routes.ts",
      `
        import express from "express";
        const app = express();
        export function mount(audit: () => void) {
          app.get("/x", (req: any, res: any) => {
            audit();
            res.json({ ok: true });
          });
        }
      `,
    );
    const adapter = createTypeScriptAdapter({ project, frameworks: [pack] });
    const summaries = await adapter.extractAll();

    const mount = summaries.find((s) => s.identity.name === "mount");
    const handler = summaries.find((s) => s.identity.name === "get");
    const noted = (summary: BehavioralSummary | undefined) =>
      (summary?.gaps ?? []).flatMap((gap) =>
        gap.type === "unfollowedCall" ? [gap.callee] : [],
      );
    expect(noted(mount)).not.toContain("audit");
    expect(noted(handler)).toContain("audit");
  });
});

const graphqlClientPack: PatternPack = {
  name: "apollo-client",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    {
      kind: "client",
      match: {
        type: "graphqlHookCall",
        importModule: "@apollo/client",
        hooks: [{ hookName: "useQuery", operationType: "query" }],
        clientOption: { argument: 1, property: "client" },
      },
    },
  ],
  graphqlClients: [
    {
      importModule: "@apollo/client",
      importName: "ApolloClient",
      uriProperty: "uri",
      linkProperty: "link",
    },
  ],
  graphqlClientBindings: { "https://two.example.com": "two-api" },
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
  ],
  inputMapping: { type: "positionalParams", params: [] },
};

describe("the client a GraphQL operation's call passes", () => {
  it("records the client each caller of a project hook picks", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "clients.ts",
      `
      import { ApolloClient } from "@apollo/client";
      export const one = new ApolloClient({ uri: "https://one.example.com" });
      export const two = new ApolloClient({ uri: "https://two.example.com" });
      `,
    );
    project.createSourceFile(
      "hooks.ts",
      `
      import { useQuery } from "@apollo/client";
      import { one, two } from "./clients.js";
      export function useAppQuery(doc: unknown, { next, ...rest }: { next?: boolean } = {}) {
        const client = next ? two : one;
        return useQuery(doc as never, { ...rest, client } as never);
      }
      `,
    );
    project.createSourceFile(
      "pages.ts",
      `
      import { gql } from "@apollo/client";
      import { useAppQuery } from "./hooks.js";
      declare const flag: boolean;
      const Next = gql\`query Next { next { id } }\`;
      const Either = gql\`query Either { either { id } }\`;
      export function NextPage() { return useAppQuery(Next, { next: true }); }
      export function EitherPage() { return useAppQuery(Either, { next: flag }); }
      `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [graphqlClientPack],
    });
    const summaries = await adapter.extractAll();
    const metaOf = (name: string) =>
      readGraphqlMetadata(
        summaries.find((s) => s.identity.name === name) as BehavioralSummary,
      );

    expect(metaOf("NextPage.Next")?.client).toEqual({
      uri: "https://two.example.com",
      uriRef: null,
      chosenAtCall: true,
      workspace: "two-api",
    });
    expect(metaOf("EitherPage.Either")?.unresolvedClient?.reason).toBe(
      "the client it passes, next ? two : one, can be any of 2 clients, and what the call passes doesn't say which",
    );
  });
});

describe("a client that ends the process", () => {
  it("records the exit as an outcome and leaves the exit call out of its effects", async () => {
    const exitingClientPack: PatternPack = {
      name: "fetch",
      protocol: "http",
      languages: ["typescript"],
      discovery: [],
      requestRecognizers: fetchRequests({ sends: "GET", url: { at: 0 } }),
      terminals: [
        { kind: "return", match: { type: "returnStatement" }, extraction: {} },
        {
          kind: "exit",
          match: { type: "functionCall", functionName: "process.exit" },
          extraction: { statusCode: { from: "argument", position: 0 } },
        },
      ],
      inputMapping: { type: "positionalParams", params: [] },
      responseSemantics: [
        {
          name: "ok",
          access: "property",
          semantics: { type: "statusRange", min: 200, max: 299 },
        },
      ],
    };
    const project = createTestProject();
    project.createSourceFile(
      "/health.ts",
      `
        export async function checkHealth() {
          const response = await fetch("/health");
          if (!response.ok) {
            process.exit(1);
          }
          return response;
        }
      `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [exitingClientPack],
      includeReachable: false,
    });
    const summaries = await adapter.extractAll();

    const client = summaries.find((s) => s.identity.name === "checkHealth");
    expect(client?.transitions.map((t) => t.output.type).sort()).toEqual([
      "exit",
      "return",
    ]);
    const callees = (client?.transitions ?? []).flatMap((t) =>
      t.effects.flatMap((e) => (e.type === "invocation" ? [e.callee] : [])),
    );
    expect(callees).toContain("fetch");
    expect(callees).not.toContain("process.exit");
  });
});

describe("routes sending pre-serialized JSON text with a JSON Content-Type", () => {
  it("clears text response body shapes when a route decorator or response call sets a JSON content type", async () => {
    const decoratedJsonPack: PatternPack = {
      name: "acme-rest",
      protocol: "http",
      languages: ["typescript"],
      discovery: [
        {
          kind: "handler",
          match: {
            type: "decoratedRoute",
            importModule: "@acme/rest",
            classDecorators: ["Controller"],
            methodDecoratorRouteMap: { Get: "GET" },
            headerDecorator: "Header",
          },
        },
      ],
      terminals: [
        {
          kind: "response",
          match: { type: "returnStatement" },
          extraction: { defaultStatusCode: 200 },
          whenFrameworkResponds: true,
        },
      ],
      platforms: [
        {
          dependency: "@acme/platform",
          terminals: [
            {
              kind: "response",
              match: {
                type: "parameterMethodCall",
                parameterRole: "response",
                methodChain: ["send"],
                passThroughMethods: ["type"],
              },
              extraction: {
                defaultStatusCode: 200,
                body: { from: "argument", position: 0 },
              },
            },
          ],
          contentTypeWrites: [
            {
              type: "parameterMethodCall",
              parameterRole: "response",
              method: "type",
              mimeArgument: 0,
              shorthands: ["json"],
            },
          ],
        },
      ],
      inputMapping: {
        type: "decoratedParams",
        decoratorRoleMap: { Res: "response" },
        takesResponse: { roles: ["response"] },
      },
    };
    const project = createTestProject();
    project.createSourceFile(
      "/package.json",
      JSON.stringify({ dependencies: { "@acme/platform": "1.0.0" } }),
    );
    project.createSourceFile(
      "/node_modules/@acme/rest/index.d.ts",
      `export declare function Controller(prefix?: string): ClassDecorator;
       export declare function Get(path?: string): MethodDecorator;
       export declare function Header(name: string, value: string): MethodDecorator;
       export declare function Res(): ParameterDecorator;`,
    );
    project.createSourceFile(
      "/timeline.ts",
      `import { Controller, Get, Header, Res } from "@acme/rest";
       declare function serializeBucket(): Promise<string>;
       @Controller("timeline")
       export class TimelineController {
         @Get("json-text")
         @Header("Content-Type", "application/json")
         getJsonText(): Promise<string> {
           return serializeBucket();
         }

         @Get("plain-text")
         getPlainText(): Promise<string> {
           return serializeBucket();
         }

         @Get("res-type-json")
         sendViaRes(@Res() res: { type(m: string): { send(b: string): void } }) {
           res.type("json").send('{"id":"1"}');
         }
       }`,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [decoratedJsonPack],
      includeReachable: false,
    });
    const summaries = await adapter.extractAll();
    const bodyOf = (name: string) => {
      const out = summaries.find((s) => s.identity.name === name)
        ?.transitions[0]?.output;
      return out?.type === "response" ? out.body : undefined;
    };

    expect(bodyOf("TimelineController.getJsonText")).toBeNull();
    expect(bodyOf("TimelineController.getPlainText")).toEqual({
      type: "text",
    });
    expect(bodyOf("TimelineController.sendViaRes")).toBeNull();
  });
});
