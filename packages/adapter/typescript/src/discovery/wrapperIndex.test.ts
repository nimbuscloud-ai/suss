/**
 * wrapperIndex.test.ts, end to end through createTypeScriptAdapter: a
 * wrapper registered on an app becomes a summary of its own, every
 * route on that app points at it whether it is written in the same file
 * or imported from another one, and what it produces is reported as
 * part of what those routes produce.
 */

import { describe, expect, it } from "vitest";

import { readWrapperMetadata } from "@suss/behavioral-ir";
import { createTestProject } from "@suss/test-project";

import { createTypeScriptAdapter } from "../adapter.js";

import type { BehavioralSummary, WrapperMetadata } from "@suss/behavioral-ir";
import type { PatternPack } from "@suss/extractor";

// Same shape @suss/framework-express ships, minus the terminals this
// test doesn't need.
const expressLikePack: PatternPack = {
  name: "express",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    {
      kind: "handler",
      match: {
        type: "registrationCall",
        importModule: "express",
        importName: "express",
        registrationChain: [".get", ".post"],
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
        importName: "express",
        registrationChain: [],
      },
      wraps: {
        method: "use",
        targetPosition: 0,
        continuationParam: 2,
        runs: "whereverWritten",
      },
      requiresImport: ["express"],
    },
    {
      kind: "middleware",
      match: {
        type: "registrationCall",
        importModule: "express",
        importName: "express",
        registrationChain: [],
      },
      wraps: {
        method: "use",
        targetPosition: 0,
        continuationParam: 3,
        throwParam: 0,
        arity: 4,
        runs: "whereverWritten",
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
        methodChain: ["status", "json"],
      },
      extraction: {
        statusCode: { from: "argument", position: 0 },
        body: { from: "argument", position: 0 },
      },
    },
    { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
  ],
  inputMapping: {
    type: "positionalParams",
    params: [
      { position: 0, role: "request" },
      { position: 1, role: "response" },
    ],
  },
};

// A second pack whose routable is built by a different constructor, so
// an Express `.use` has nothing of its to wrap.
const honoLikePack: PatternPack = {
  name: "hono",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    {
      kind: "handler",
      match: {
        type: "registrationCall",
        importModule: "hono",
        importName: "Hono",
        registrationChain: [".get"],
      },
      bindingExtraction: {
        method: { type: "fromRegistration", position: "methodName" },
        path: { type: "fromArgument", position: 0 },
      },
      mount: { method: "route", prefixPosition: 0, targetPosition: 1 },
      requiresImport: ["hono"],
    },
    {
      kind: "middleware",
      match: {
        type: "registrationCall",
        importModule: "hono",
        importName: "Hono",
        registrationChain: [],
      },
      wraps: {
        method: "use",
        scopePosition: 0,
        targetPosition: 1,
        continuationParam: 1,
        runs: "whereverWritten",
      },
      requiresImport: ["hono"],
    },
    {
      kind: "middleware",
      match: {
        type: "registrationCall",
        importModule: "hono",
        importName: "Hono",
        registrationChain: [],
      },
      wraps: {
        constructorOption: "defaultHook",
        targetPosition: 0,
        resultParam: 0,
      },
      requiresImport: ["hono"],
    },
  ],
  terminals: [
    {
      kind: "response",
      match: {
        type: "parameterMethodCall",
        parameterPosition: 0,
        methodChain: ["json"],
      },
      extraction: {
        statusCode: { from: "argument", position: 1 },
        body: { from: "argument", position: 0 },
        defaultStatusCode: 200,
      },
    },
  ],
  inputMapping: {
    type: "positionalParams",
    params: [{ position: 0, role: "context" }],
  },
};

function summaryFor(
  summaries: BehavioralSummary[],
  path: string,
): BehavioralSummary {
  const summary = summaries.find((one) => {
    const semantics = one.identity.boundaryBinding?.semantics;
    return semantics?.name === "rest" && semantics.path === path;
  });
  expect(summary, `no summary for ${path}`).toBeDefined();
  return summary as BehavioralSummary;
}

function wrappersOf(
  summaries: BehavioralSummary[],
  path: string,
): WrapperMetadata["applied"] {
  return readWrapperMetadata(summaryFor(summaries, path))?.applied ?? [];
}

/** The calls a route says it was read without, as callee and sentence. */
function unfollowedOn(
  summaries: BehavioralSummary[],
  path: string,
): Array<{ callee: string; description: string }> {
  return summaryFor(summaries, path).gaps.flatMap((gap) =>
    gap.type === "unfollowedCall" && gap.callee !== undefined
      ? [{ callee: gap.callee, description: gap.description }]
      : [],
  );
}

function statusesOf(summary: BehavioralSummary): unknown[] {
  return summary.transitions.flatMap((transition) => {
    const output = transition.output;
    if (output.type !== "response" || output.statusCode?.type !== "literal") {
      return [];
    }
    return [output.statusCode.value];
  });
}

function summaryNamed(
  summaries: BehavioralSummary[],
  name: string,
): BehavioralSummary {
  const summary = summaries.find((one) => one.identity.name === name);
  expect(summary, `no summary named ${name}`).toBeDefined();
  return summary as BehavioralSummary;
}

/** The wrapper a factory returns shares the factory's name, so its line tells the two apart. */
function summaryNamedAt(
  summaries: BehavioralSummary[],
  name: string,
  line: number,
): BehavioralSummary {
  const summary = summaries.find(
    (one) => one.identity.name === name && one.location.range.start === line,
  );
  expect(summary, `no summary named ${name} at line ${line}`).toBeDefined();
  return summary as BehavioralSummary;
}

describe("wrapper registrations, end to end", () => {
  it("records middleware written in the same file as the route", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        const app = express();
        app.use((req, res, next) => { next(); });
        app.get("/orders", (req, res) => { res.json({}); });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/orders")).toEqual([
      { file: "/app.ts", name: "use", line: 4 },
    ]);
  });

  it("follows middleware imported from another file", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/requireCaller.ts",
      `
        export const requireCaller = (req, res, next) => { next(); };
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        import { requireCaller } from "./requireCaller";
        const app = express();
        app.use(requireCaller);
        app.get("/orders", (req, res) => { res.json({}); });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/orders")).toEqual([
      { file: "/requireCaller.ts", name: "requireCaller" },
    ]);
  });

  it("summarizes the middleware itself, where what it does is written", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/requireCaller.ts",
      `
        export const requireCaller = (req, res, next) => {
          if (!req.headers.authorization) {
            res.status(401).json({ error: "unauthorized" });
            return;
          }
          next();
        };
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        import { requireCaller } from "./requireCaller";
        const app = express();
        app.use(requireCaller);
        app.get("/orders", (req, res) => { res.status(200).json({}); });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    const wrapper = summaryNamed(summaries, "requireCaller");
    expect(wrapper.kind).toBe("middleware");
    expect(statusesOf(wrapper)).toEqual([401]);
  });

  it("ends a middleware's pass-through path at the call that hands control on", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        const app = express();
        app.use((req, res, next) => {
          if (!req.headers.authorization) {
            res.status(401).json({ error: "unauthorized" });
            return;
          }
          next();
        });
        app.get("/orders", (req, res) => { res.status(200).json({}); });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    const wrapper = summaryNamed(summaries, "use");
    expect(wrapper.transitions.map((t) => t.output.type)).toEqual([
      "response",
      "delegate",
    ]);
  });

  it("reports what the middleware produces as part of the route's own behaviour", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/requireCaller.ts",
      `
        export const requireCaller = (req, res, next) => {
          if (!req.headers.authorization) {
            res.status(401).json({ error: "unauthorized" });
            return;
          }
          next();
        };
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        import { requireCaller } from "./requireCaller";
        const app = express();
        app.use(requireCaller);
        app.get("/orders", (req, res) => { res.status(200).json({}); });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    const route = summaries.find(
      (one) => one.identity.boundaryBinding?.semantics.name === "rest",
    ) as BehavioralSummary;
    expect(statusesOf(route)).toEqual([401, 200]);
    expect(
      route.transitions.map((t) => readWrapperMetadata(t)?.from?.name),
    ).toEqual(["requireCaller", undefined]);
  });

  it("lists each middleware's response once, whatever its pass-through branches", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/middleware.ts",
      `
        export const tagRequest = (req, res, next) => {
          if (req.headers["x-trace"]) {
            trace(req);
          } else {
            count(req);
          }
          next();
        };
        export const requireCaller = (req, res, next) => {
          if (!req.headers.authorization) {
            res.status(401).json({ error: "unauthorized" });
            return;
          }
          if (req.headers["x-tenant"]) {
            loadTenant(req);
          } else {
            loadDefault(req);
          }
          next();
        };
        function trace(req) {}
        function count(req) {}
        function loadTenant(req) {}
        function loadDefault(req) {}
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        import { requireCaller, tagRequest } from "./middleware";
        const app = express();
        app.use(tagRequest);
        app.use(requireCaller);
        app.get("/orders", (req, res) => {
          if (!req.query.id) {
            res.status(404).json({});
            return;
          }
          res.status(200).json({});
        });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    const route = summaries.find(
      (one) => one.identity.boundaryBinding?.semantics.name === "rest",
    ) as BehavioralSummary;
    // Pairing two branching pass-throughs off against the route would
    // give four copies of each of its own two outcomes.
    expect(statusesOf(route)).toEqual([401, 404, 200]);
    expect(
      route.transitions.map((t) => readWrapperMetadata(t)?.from?.name),
    ).toEqual(["requireCaller", undefined, undefined]);
  });

  it("reports the error handler's response beside the throw it covers", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        const app = express();
        app.use((err, req, res, next) => {
          res.status(500).json({ error: "unavailable" });
        });
        app.get("/orders", (req, res) => {
          if (!req.query.id) {
            throw new Error("id is required");
          }
          res.status(200).json({});
        });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    const route = summaries.find(
      (one) => one.identity.boundaryBinding?.semantics.name === "rest",
    ) as BehavioralSummary;
    expect(statusesOf(route)).toEqual([200, 500]);
    expect(route.transitions.map((t) => t.output.type)).toEqual([
      "throw",
      "response",
      "response",
    ]);
  });

  it("reads an error handler's own body past the thrown value it is handed", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        const app = express();
        app.use((err, req, res, next) => {
          res.status(500).json({ error: "unavailable" });
        });
        app.get("/orders", (req, res) => { res.status(200).json({}); });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    const wrapper = summaryNamed(summaries, "use");
    expect(statusesOf(wrapper)).toEqual([500]);
  });

  it("follows middleware a project factory returns, named after the factory", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/requireCaller.ts",
      `
        export function requireCaller(config: { header: string }) {
          return (req, res, next) => {
            if (!req.headers[config.header]) {
              res.status(401).json({ error: "unauthorized" });
              return;
            }
            next();
          };
        }
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        import { requireCaller } from "./requireCaller";
        const app = express();
        app.use(requireCaller({ header: "authorization" }));
        app.get("/orders", (req, res) => { res.status(200).json({}); });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/orders")).toEqual([
      { file: "/requireCaller.ts", name: "requireCaller", line: 3 },
    ]);
    expect(statusesOf(summaryNamedAt(summaries, "requireCaller", 3))).toEqual([
      401,
    ]);
    expect(unfollowedOn(summaries, "/orders")).toEqual([]);
  });

  it.each([
    ["module.exports = MIDDLEWARE;", "default"],
    ["module.exports = function guard GUARD;", "guard"],
    ["exports.guard = MIDDLEWARE;", "guard"],
    ["exports.guard = function check GUARD;", "guard"],
    ["exports['guard'] = MIDDLEWARE;", "guard"],
    ["module.exports = { guard: MIDDLEWARE };", "guard"],
  ])(
    "gives middleware the same name as any other function in %s",
    async (spelling, name) => {
      const body =
        "{ if (!req.user) { res.status(401).json({}); return; } next(); }";
      const project = createTestProject();
      project.createSourceFile(
        "/guard.js",
        spelling
          .replace("MIDDLEWARE", `(req, res, next) => ${body}`)
          .replace("GUARD", `(req, res, next) ${body}`),
      );
      project.createSourceFile(
        "/app.js",
        `
        const express = require("express");
        const loaded = require("./guard");
        const app = express();
        app.use(${spelling.startsWith("module.exports = {") || spelling.startsWith("exports") ? "loaded.guard" : "loaded"});
        app.get("/orders", (req, res) => { res.status(200).json({}); });
      `,
      );
      const summaries = await createTypeScriptAdapter({
        project,
        frameworks: [expressLikePack],
        cacheDir: null,
      }).extractAll();

      expect(wrappersOf(summaries, "/orders")).toEqual([
        { file: "/guard.js", name, line: 1 },
      ]);
      expect(statusesOf(summaryNamedAt(summaries, name, 1))).toEqual([401]);
    },
  );

  it("leaves a gap on each route when the factory has no body to follow", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        declare function pickMiddleware(): unknown;
        const app = express();
        app.use(pickMiddleware());
        app.get("/orders", (req, res) => { res.json({}); });
        app.get("/items", (req, res) => { res.json({}); });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/orders")).toEqual([]);
    for (const path of ["/orders", "/items"]) {
      expect(unfollowedOn(summaries, path)).toEqual([
        {
          callee: "pickMiddleware",
          description: expect.stringContaining(
            "The call to pickMiddleware registers middleware suss couldn't follow to one function",
          ),
        },
      ]);
    }
  });

  it("leaves nothing for a factory in a dependency", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/node_modules/cors/index.d.ts",
      "export default function cors(options?: unknown): unknown;",
    );
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        import cors from "cors";
        const app = express();
        app.use(cors());
        app.get("/orders", (req, res) => { res.json({}); });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/orders")).toEqual([]);
    expect(unfollowedOn(summaries, "/orders")).toEqual([]);
  });

  it("marks a four-argument function as running on a throw, and not as middleware too", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        const app = express();
        app.use((err, req, res, next) => { res.status(500).json({}); });
        app.get("/orders", (req, res) => { res.json({}); });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/orders")).toEqual([
      { file: "/app.ts", name: "use", line: 4, onThrow: true },
    ]);
  });

  it("records the path pattern a scoped registration narrows itself to", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        const app = new Hono();
        app.use("/v1/*", async (c, next) => { await next(); });
        app.get("/v1/orders", (c) => c.json({}));
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [honoLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/v1/orders")).toEqual([
      { file: "/app.ts", name: "use", line: 4, scope: "/v1/*" },
    ]);
  });

  it("composes the prefix its router was mounted under into a scope", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        const api = new Hono();
        api.use("/v1/*", async (c, next) => { await next(); });
        api.get("/v1/orders", (c) => c.json({}));
        const root = new Hono();
        root.route("/api", api);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [honoLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/api/v1/orders")).toEqual([
      { file: "/app.ts", name: "use", line: 4, scope: "/api/v1/*" },
    ]);
  });

  it("composes every prefix a two-deep mount chain gives", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        const inner = new Hono();
        inner.use("/v1/*", async (c, next) => { await next(); });
        inner.get("/v1/orders", (c) => c.json({}));
        const mid = new Hono();
        mid.route("/svc", inner);
        const root = new Hono();
        root.route("/api", mid);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [honoLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/api/svc/v1/orders")).toEqual([
      { file: "/app.ts", name: "use", line: 4, scope: "/api/svc/v1/*" },
    ]);
  });

  it("applies a scope under each path of a router mounted twice", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        const api = new Hono();
        api.use("/v1/*", async (c, next) => { await next(); });
        api.get("/v1/orders", (c) => c.json({}));
        const root = new Hono();
        root.route("/api", api);
        root.route("/other", api);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [honoLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/api/v1/orders")).toEqual([
      { file: "/app.ts", name: "use", line: 4, scope: "/api/v1/*" },
    ]);
    expect(wrappersOf(summaries, "/other/v1/orders")).toEqual([
      { file: "/app.ts", name: "use", line: 4, scope: "/other/v1/*" },
    ]);
  });

  it("leaves a route alone when another pack's app registered the wrapper", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/honoApp.ts",
      `
        import { Hono } from "hono";
        export const honoApp = new Hono();
        honoApp.get("/ping", (c) => c.json({}));
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        const app = express();
        app.use((req, res, next) => { next(); });
        app.get("/orders", (req, res) => { res.json({}); });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack, honoLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/ping")).toEqual([]);
    expect(wrappersOf(summaries, "/orders")).toHaveLength(1);
  });

  it("follows a hook handed to the constructor onto every route on that app", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/validationHook.ts",
      `
        export const validationHook = (result, c) => {
          if (!result.success) {
            return c.json({ error: "invalid" }, 400);
          }
        };
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        import { validationHook } from "./validationHook";
        const app = new Hono({ defaultHook: validationHook });
        app.get("/orders", (c) => c.json({}, 200));
        app.get("/items", (c) => c.json({}, 200));
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [honoLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    for (const path of ["/orders", "/items"]) {
      expect(wrappersOf(summaries, path)).toEqual([
        { file: "/validationHook.ts", name: "validationHook" },
      ]);
      expect(statusesOf(summaryFor(summaries, path))).toEqual([400, 200]);
    }
    expect(statusesOf(summaryNamed(summaries, "validationHook"))).toEqual([
      400,
    ]);
  });

  it("reads the hook out of an options object the constructor is handed by name", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        const shared = { strict: false };
        const options = {
          ...shared,
          defaultHook(result, c) {
            if (!result.success) {
              return c.json({ error: "invalid" }, 422);
            }
          },
        };
        const app = new Hono(options);
        app.get("/orders", (c) => c.json({}, 200));
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [honoLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/orders")).toEqual([
      { file: "/app.ts", name: "defaultHook", line: 6 },
    ]);
    expect(statusesOf(summaryFor(summaries, "/orders"))).toEqual([422, 200]);
  });

  it("leaves a gap on each route when the hook comes from a factory with no body", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        declare function buildHook(): unknown;
        const app = new Hono({ defaultHook: buildHook() });
        app.get("/orders", (c) => c.json({}, 200));
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [honoLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/orders")).toEqual([]);
    expect(unfollowedOn(summaries, "/orders")).toEqual([
      {
        callee: "buildHook",
        description: expect.stringContaining("The call to buildHook"),
      },
    ]);
  });

  it("reads a hook once when the app is also passed to a helper in the same file", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        const app = new Hono({ defaultHook: (result, c) => c.json({}, 400) });
        function registerOrders(target: Hono) {
          target.get("/orders", (c) => c.json({}, 200));
        }
        registerOrders(app);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [honoLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/orders")).toEqual([
      { file: "/app.ts", name: "defaultHook", line: 3 },
    ]);
  });

  it("reads a wrapper onto routes another file registers on the app it was handed", async () => {
    // The layout #726 was blocked on: the app is built and wrapped in
    // one file, and every route comes from another file that takes it
    // as a parameter.
    const project = createTestProject();
    project.createSourceFile(
      "/handlers.ts",
      `
        import type { Hono } from "hono";
        export function registerTenantHandlers(app: Hono) {
          app.get("/v1/tenants", (c) => c.json({}, 200));
          app.post("/v1/tenants", (c) => c.json({}, 201));
        }
      `,
    );
    project.createSourceFile(
      "/mw.ts",
      `
        export function requireCaller(header: string) {
          return async (c, next) => {
            if (c.req.header(header) === undefined) {
              return c.json({ error: "no caller" }, 401);
            }
            await next();
          };
        }
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        import { registerTenantHandlers } from "./handlers";
        import { requireCaller } from "./mw";
        const app = new Hono();
        app.use("/v1/*", requireCaller("x-caller"));
        registerTenantHandlers(app);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [honoLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    for (const route of ["/v1/tenants"]) {
      expect(wrappersOf(summaries, route)).toEqual([
        { file: "/mw.ts", name: "requireCaller", line: 3, scope: "/v1/*" },
      ]);
    }
    expect(statusesOf(summaryNamedAt(summaries, "requireCaller", 3))).toEqual([
      401,
    ]);
  });

  it("leaves a mount alone, since the mounted value is a router and not a function", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        const app = express();
        const orders = express();
        orders.get("/list", (req, res) => { res.json({}); });
        app.use("/orders", orders);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/orders/list")).toEqual([]);
  });
});

describe("middleware listed on the route itself", () => {
  it("points the route at each function listed before its handler, in order", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/requireCaller.ts",
      `
        export const requireCaller = (req, res, next) => {
          if (!req.headers.authorization) {
            res.status(401).json({ error: "unauthorized" });
            return;
          }
          next();
        };
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        import { requireCaller } from "./requireCaller";
        const app = express();
        app.get("/orders", requireCaller, (req, res, next) => {
          if (!req.query.id) {
            res.status(400).json({ error: "id is required" });
            return;
          }
          next();
        }, (req, res) => { res.status(200).json({}); });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/orders")).toEqual([
      { file: "/requireCaller.ts", name: "requireCaller" },
      { file: "/app.ts", name: "get@GET /orders" },
    ]);
    const route = summaryFor(summaries, "/orders");
    expect(statusesOf(route)).toEqual([401, 400, 200]);
    expect(
      route.transitions.map((t) => readWrapperMetadata(t)?.from?.name),
    ).toEqual(["requireCaller", "get@GET /orders", undefined]);
  });

  it("runs the route's own middleware inside what the app registers", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        const app = express();
        app.use((req, res, next) => { next(); });
        app.get("/orders", (req, res, next) => { next(); }, (req, res) => { res.json({}); });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/orders")).toEqual([
      { file: "/app.ts", name: "use", line: 4 },
      { file: "/app.ts", name: "get@GET /orders" },
    ]);
  });

  it("reads a middleware a project factory returns, and the handler after it", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/asyncHandler.ts",
      `
        export const asyncHandler = (fn) => (req, res, next) =>
          Promise.resolve(fn(req, res, next)).catch(next);
      `,
    );
    project.createSourceFile(
      "/respond.ts",
      `
        export function respond(req, res) { res.status(200).json(res.locals.payload); }
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        import { asyncHandler } from "./asyncHandler";
        import { respond } from "./respond";
        const app = express();
        app.post("/login", asyncHandler(async (req, res, next) => {
          if (!req.body.password) {
            res.status(400).json({ error: "password is required" });
            return;
          }
          res.locals.payload = { data: { token: "t" } };
          return next();
        }), respond);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/login")).toEqual([
      { file: "/app.ts", name: "asyncHandler@POST /login" },
    ]);
    expect(statusesOf(summaryFor(summaries, "/login"))).toEqual([400, 200]);
  });

  it("keeps two anonymous middleware on different routes in one file apart", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        const app = express();
        app.get("/orders", (req, res, next) => {
          if (!req.query.id) { res.status(400).json({}); return; }
          next();
        }, (req, res) => { res.status(200).json({}); });
        app.get("/items", (req, res, next) => {
          if (!req.query.id) { res.status(404).json({}); return; }
          next();
        }, (req, res) => { res.status(200).json({}); });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(statusesOf(summaryFor(summaries, "/orders"))).toEqual([400, 200]);
    expect(statusesOf(summaryFor(summaries, "/items"))).toEqual([404, 200]);
  });

  it("reads an array of middleware in order", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        const app = express();
        const first = (req, res, next) => { next(); };
        const second = (req, res, next) => { next(); };
        app.get("/orders", [first, second], (req, res) => { res.json({}); });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/orders")).toEqual([
      { file: "/app.ts", name: "first" },
      { file: "/app.ts", name: "second" },
    ]);
  });

  it("leaves a gap for a project factory it cannot follow, and nothing for a dependency's", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/node_modules/passport/index.d.ts",
      "export function authenticate(strategy: string): unknown;",
    );
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        import { authenticate } from "passport";
        declare function pickMiddleware(): unknown;
        const app = express();
        app.get("/orders", authenticate("jwt"), pickMiddleware(), (req, res) => { res.json({}); });
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(wrappersOf(summaries, "/orders")).toEqual([]);
    expect(unfollowedOn(summaries, "/orders")).toEqual([
      {
        callee: "pickMiddleware",
        description: expect.stringContaining("pickMiddleware"),
      },
    ]);
  });
});

type PathCovers = "everythingBelow" | "whatItMatches";

/** Express's `use(path?, ...fns)`, run in registration order, on an app or a router. */
function orderedPatterns(
  importName: string,
  pathCovers: PathCovers,
): NonNullable<PatternPack["discovery"]> {
  const match = {
    type: "registrationCall" as const,
    importModule: "express",
    importName,
  };
  const use = {
    method: "use",
    targetPosition: 0,
    variadic: { pathCovers },
    runs: "inOrder" as const,
  };
  return [
    {
      kind: "handler",
      match: { ...match, registrationChain: [".get"] },
      bindingExtraction: {
        method: { type: "fromRegistration", position: "methodName" },
        path: { type: "fromArgument", position: 0 },
      },
      mount: { method: "use", prefixPosition: 0, targetPosition: 1 },
      requiresImport: ["express"],
    },
    {
      kind: "middleware",
      match: { ...match, registrationChain: [] },
      wraps: { ...use, continuationParam: 2 },
      requiresImport: ["express"],
    },
    {
      kind: "middleware",
      match: { ...match, registrationChain: [] },
      wraps: { ...use, continuationParam: 3, throwParam: 0, arity: 4 },
      requiresImport: ["express"],
    },
  ];
}

const orderedPack = (pathCovers: PathCovers): PatternPack => ({
  ...expressLikePack,
  discovery: ["express", "Router"].flatMap((name) =>
    orderedPatterns(name, pathCovers),
  ),
});

describe("wrappers in registration order", () => {
  const HANDLER =
    "(err: any, req: any, res: any, next: any) => { res.status(500).json({}); }";
  const MIDDLEWARE = "(req: any, res: any, next: any) => { next(); }";
  const ROUTE = "(req: any, res: any) => { res.status(200).json({}); }";

  /** The wrappers on the route at `path`, each as its kind, its line and what else it records. */
  async function aroundRoute(
    code: string,
    path: string,
    pack: PatternPack = orderedPack("everythingBelow"),
  ): Promise<Array<Record<string, unknown>>> {
    const project = createTestProject();
    project.createSourceFile("/app.ts", code);
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [pack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();
    return (wrappersOf(summaries, path) ?? []).map(
      ({ file: _file, name: _name, onThrow, line, ...rest }) => ({
        kind: onThrow === true ? "handler" : "middleware",
        line,
        ...rest,
      }),
    );
  }

  it("runs middleware registered before the route and an error handler registered after it", async () => {
    const wrappers = await aroundRoute(
      `
        import express from "express";
        const app = express();
        app.use(${MIDDLEWARE});
        app.use(${HANDLER});
        app.get("/items", ${ROUTE});
        app.use(${MIDDLEWARE});
        app.use(${HANDLER});
      `,
      "/items",
    );
    expect(wrappers).toEqual([
      { kind: "middleware", line: 4 },
      { kind: "handler", line: 8 },
    ]);
  });

  it("applies an app's wrappers to a mounted router's route by where the mount is", async () => {
    const wrappers = await aroundRoute(
      `
        import express, { Router } from "express";
        const router = Router();
        router.get("/items", ${ROUTE});
        const app = express();
        app.use(${MIDDLEWARE});
        app.use("/api", router);
        app.use(${MIDDLEWARE});
        app.use(${HANDLER});
      `,
      "/api/items",
    );
    expect(wrappers).toEqual([
      { kind: "middleware", line: 6 },
      { kind: "handler", line: 9 },
    ]);
  });

  it("reads a handler listed after the router in the mount call as covering the whole mount", async () => {
    const wrappers = await aroundRoute(
      `
        import express, { Router } from "express";
        const router = Router();
        router.get("/items", ${ROUTE});
        const app = express();
        app.use("/api", router, ${HANDLER});
      `,
      "/api/items",
    );
    expect(wrappers).toEqual([{ kind: "handler", line: 6 }]);
  });

  it.each(["/admin", "/admin/items"])(
    "runs every function after a path for a route at %s, under that path",
    async (path) => {
      const wrappers = await aroundRoute(
        `
        import express from "express";
        const app = express();
        app.use("/admin", ${MIDDLEWARE}, ${MIDDLEWARE});
        app.get("${path}", ${ROUTE});
      `,
        path,
      );
      expect(wrappers).toEqual([
        { kind: "middleware", line: 4, scope: "/admin/*" },
        { kind: "middleware", line: 4, scope: "/admin/*" },
      ]);
    },
  );

  it.each([
    ["/admin", "/admin", ["/admin"]],
    ["/admin", "/admin/items", []],
    ["/admin/*", "/admin/items", ["/admin/*"]],
  ])(
    "takes a function on %s for the route at %s by what the path matches, when the pack says so",
    async (scope, path, expected) => {
      const wrappers = await aroundRoute(
        `
        import express from "express";
        const app = express();
        app.use("${scope}", ${MIDDLEWARE});
        app.get("${path}", ${ROUTE});
      `,
        path,
        orderedPack("whatItMatches"),
      );
      expect(wrappers.map((wrapper) => wrapper.scope)).toEqual(expected);
    },
  );

  it.each([
    [
      "in order and with any number of functions",
      "/admin",
      { variadic: true, inStackOrder: true, targetPosition: 0 } as const,
      [{ kind: "middleware", line: 4, scope: "/admin/*" }],
    ],
    [
      "in order",
      "/admin/*",
      { inStackOrder: true, scopePosition: 0, targetPosition: 1 } as const,
      [{ kind: "middleware", line: 4, scope: "/admin/*" }],
    ],
    [
      "wherever they're written",
      "/admin/*",
      { scopePosition: 0, targetPosition: 1 } as const,
      [
        { kind: "middleware", line: 4, scope: "/admin/*" },
        { kind: "middleware", line: 6, scope: "/admin/*" },
      ],
    ],
  ])(
    "reads a 0.42.4 pack that registers functions %s",
    async (_how, path, older, expected) => {
      const pack = orderedPack("everythingBelow");
      const wraps = { method: "use", continuationParam: 2, ...older };
      const wrappers = await aroundRoute(
        `
        import express from "express";
        const app = express();
        app.use("${path}", ${MIDDLEWARE});
        app.get("/admin/items", ${ROUTE});
        app.use("${path}", ${MIDDLEWARE});
      `,
        "/admin/items",
        {
          ...pack,
          discovery: pack.discovery.flatMap((one) => {
            if (one.wraps === undefined) {
              return [one];
            }
            return "arity" in one.wraps ? [] : [{ ...one, wraps }];
          }),
        },
      );
      expect(wrappers).toEqual(expected);
    },
  );

  it("leaves a path-scoped function off a route outside the path", async () => {
    const wrappers = await aroundRoute(
      `
        import express from "express";
        const app = express();
        app.use("/admin", ${MIDDLEWARE});
        app.get("/administrators", ${ROUTE});
      `,
      "/administrators",
    );
    expect(wrappers).toEqual([]);
  });

  it("marks an error handler only one of a router's two mounts registers", async () => {
    const wrappers = await aroundRoute(
      `
        import express, { Router } from "express";
        const router = Router();
        router.get("/items", ${ROUTE});
        const app = express();
        app.use(router);
        app.use(${HANDLER});
        app.use(router);
      `,
      "/items",
    );
    expect(wrappers).toEqual([
      {
        kind: "handler",
        line: 7,
        mayNotRun: expect.stringContaining("error handler"),
      },
    ]);
  });
});
