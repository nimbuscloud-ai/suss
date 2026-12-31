import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { readHttpMetadata } from "@suss/behavioral-ir";
import { checkAll } from "@suss/checker";
import { createTestProject } from "@suss/test-project";

import { createTypeScriptAdapter } from "../adapter.js";
import { ResolutionStore } from "../facts/store.js";
import { buildMountPrefixIndex } from "./mountPrefix.js";
import { buildRouteOrderLookup } from "./routeOrder.js";

import type { PatternPack } from "@suss/extractor";

const orderedExpressPack: PatternPack = {
  name: "express",
  protocol: "http",
  languages: ["typescript"],
  routesInOrder: true,
  discovery: [
    {
      kind: "handler",
      match: {
        type: "registrationCall",
        importModule: "express",
        importName: "default",
        registrationChain: [".get", ".post", ".all"],
      },
      bindingExtraction: {
        method: { type: "fromRegistration", position: "methodName" },
        path: { type: "fromArgument", position: 0 },
      },
      mount: { method: "use", prefixPosition: 0, targetPosition: 1 },
      requiresImport: ["express"],
    },
    {
      kind: "handler",
      match: {
        type: "registrationCall",
        importModule: "express",
        importName: "Router",
        registrationChain: [".get", ".post", ".all"],
      },
      bindingExtraction: {
        method: { type: "fromRegistration", position: "methodName" },
        path: { type: "fromArgument", position: 0 },
      },
      mount: { method: "use", prefixPosition: 0, targetPosition: 1 },
      requiresImport: ["express"],
    },
    {
      kind: "middleware",
      match: {
        type: "registrationCall",
        importModule: "express",
        importName: "default",
        registrationChain: [],
      },
      wraps: {
        method: "use",
        targetPosition: 0,
        continuationParam: 2,
        runs: "inOrder",
      },
      requiresImport: ["express"],
    },
  ],
  terminals: [
    {
      kind: "response",
      match: {
        type: "parameterMethodCall",
        parameterPosition: 1,
        methodChain: ["json"],
      },
      extraction: { defaultStatusCode: 200 },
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

const specificityPack: PatternPack = {
  ...orderedExpressPack,
  name: "fastify",
  routesInOrder: false,
};

describe("routeOrder", () => {
  it("stamps registration order across an app and mounted sub-routers, and skips packs without routesInOrder", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/sub.ts",
      `
        import { Router } from "express";
        export const sub = Router();
        sub.get("/first", (_req, res) => { res.json({ which: "first" }); });
        sub.get("/second", (_req, res) => { res.json({ which: "second" }); });
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        import { sub } from "./sub";
        const other = { get: (_p: string, _fn: () => void) => {} };
        other.get("/ignored", () => {});
        const app = express();
        app.get("env");
        app.get("/items/:id", (_req, res) => { res.json({ which: "param" }); });
        app.use("/sub", sub);
        app.get("/items/special", (_req, res) => { res.json({ which: "special" }); });
      `,
    );
    project.createSourceFile(
      "/unmounted.ts",
      `
        import express from "express";
        const solo = express();
        solo.get("/only", (_req, res) => { res.json({}); });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [orderedExpressPack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();
    const routes = summaries.filter((s) => s.kind === "handler");
    const byPath = new Map(
      routes.map((r) => [
        r.identity.boundaryBinding?.semantics.name === "rest"
          ? r.identity.boundaryBinding.semantics.path
          : null,
        readHttpMetadata(r)?.routeOrder,
      ]),
    );

    const paramOrder = byPath.get("/items/:id");
    const subFirstOrder = byPath.get("/sub/first");
    const subSecondOrder = byPath.get("/sub/second");
    const specialOrder = byPath.get("/items/special");

    expect(paramOrder).toBeDefined();
    expect(subFirstOrder?.router).toBe(paramOrder?.router);
    expect(subSecondOrder?.router).toBe(paramOrder?.router);
    expect(specialOrder?.router).toBe(paramOrder?.router);
    expect([
      paramOrder?.at,
      subFirstOrder?.at,
      subSecondOrder?.at,
      specialOrder?.at,
    ]).toEqual([0, 1, 2, 3]);

    // A router with only one route needs no order metadata.
    expect(byPath.get("/only")).toBeUndefined();

    // Specificity packs leave routeOrder unset.
    const fastifyAdapter = createTypeScriptAdapter({
      project,
      frameworks: [specificityPack],
      cacheDir: null,
    });
    const fastifySummaries = await fastifyAdapter.extractAll();
    expect(
      fastifySummaries.every(
        (s) => readHttpMetadata(s)?.routeOrder === undefined,
      ),
    ).toBe(true);
  });

  it("keeps cross-file registrations with unknown relative order in separate groups and skips duplicate-prefix mounts", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/shared.ts",
      `
        import express, { Router } from "express";
        export const app = express();
        export const dup = Router();
        dup.get("/x", (_req, res) => { res.json({}); });
        app.use("/dup", dup);
        app.use("/dup", dup);
      `,
    );
    project.createSourceFile(
      "/a.ts",
      `
        import { app } from "./shared";
        app.get("/a/:id", (_req, res) => { res.json({}); });
        app.get("/a/special", (_req, res) => { res.json({}); });
      `,
    );
    project.createSourceFile(
      "/b.ts",
      `
        import { app } from "./shared";
        export function registerAnnounced(h: (req: unknown, res: unknown) => void) {
          app.get("/b/first", h);
          app.get("/b/second", (_req, res) => { res.json({}); });
        }
      `,
    );
    project.createSourceFile("/unused.ts", "export const x = 1;");

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [orderedExpressPack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();
    const byPath = new Map(
      summaries
        .filter((s) => s.kind === "handler")
        .map((r) => [
          r.identity.boundaryBinding?.semantics.name === "rest"
            ? r.identity.boundaryBinding.semantics.path
            : null,
          readHttpMetadata(r)?.routeOrder,
        ]),
    );

    // Within a.ts, /a/:id comes before /a/special on one router group.
    expect(byPath.get("/a/:id")?.router).toBe(byPath.get("/a/special")?.router);
    expect(byPath.get("/a/:id")?.at).toBe(0);
    expect(byPath.get("/a/special")?.at).toBe(1);

    // Within b.ts, announced /b/first comes before /b/second on a distinct group from a.ts.
    expect(byPath.get("/b/first")?.router).toBe(
      byPath.get("/b/second")?.router,
    );
    expect(byPath.get("/b/first")?.router).not.toBe(
      byPath.get("/a/:id")?.router,
    );

    // A router mounted twice at the same prefix has no unique place in the stack.
    expect(byPath.get("/dup/x")).toBeUndefined();

    // A pack with only singleton routers yields an empty lookup.
    const soloProject = createTestProject();
    soloProject.createSourceFile(
      "/solo.ts",
      `
        import express from "express";
        const app = express();
        app.get("/one", (_req, res) => { res.json({}); });
      `,
    );
    const soloStore = new ResolutionStore();
    const soloPacks = new Map(
      soloProject
        .getSourceFiles()
        .map((sf) => [sf, [orderedExpressPack] as readonly PatternPack[]]),
    );
    expect(buildRouteOrderLookup(soloPacks, soloStore)({})).toBeUndefined();

    // Direct lookup guards handle missing subject/call and unindexed subjects.
    const freshProject = createTestProject();
    freshProject.createSourceFile("/unused.ts", "export const x = 1;");
    const freshA = freshProject.createSourceFile(
      "/a.ts",
      `
        import express from "express";
        const app = express();
        app.get("/one", (_req, res) => { res.json({}); });
        app.get("/two", (_req, res) => { res.json({}); });
      `,
    );
    const store = new ResolutionStore();
    const packsByFile = new Map(
      freshProject
        .getSourceFiles()
        .map((sf) => [sf, [orderedExpressPack] as readonly PatternPack[]]),
    );
    const mounts = buildMountPrefixIndex(packsByFile, store);
    const lookup = buildRouteOrderLookup(packsByFile, store, mounts);
    expect(lookup({})).toBeUndefined();
    const arbitraryCall = freshA.getFirstDescendantByKindOrThrow(
      SyntaxKind.CallExpression,
    );
    expect(
      lookup({
        registrationSubjectId: "nonexistent",
        registeredBy: { call: arbitraryCall, as: "lastArgument" },
      }),
    ).toBeUndefined();

    // Verify end-to-end pairing uses routeOrder on /a/special.
    const checkResult = checkAll([
      ...summaries,
      {
        kind: "client",
        location: {
          file: "/caller.ts",
          range: { start: 1, end: 2 },
          exportName: "callSpecial",
        },
        identity: {
          name: "callSpecial",
          exportPath: ["callSpecial"],
          boundaryBinding: {
            transport: "http",
            recognition: "fetch",
            semantics: { name: "rest", method: "GET", path: "/a/special" },
          },
        },
        inputs: [],
        transitions: [],
        gaps: [],
        confidence: { source: "inferred_static", level: "high" },
      },
    ]);
    expect(checkResult.pairs).toHaveLength(1);
    expect(checkResult.pairs[0]?.provider).toContain("a.ts");
  });
});
