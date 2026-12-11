/**
 * rejectionReach.test.ts, end to end through createTypeScriptAdapter:
 * what an async route says of its rejections, from the version the
 * project declares, a patch it imports, and what the route is passed
 * through before it is registered.
 */

import path from "node:path";

import { describe, expect, it } from "vitest";

import { readWrapperMetadata } from "@suss/behavioral-ir";
import { createTestProject } from "@suss/test-project";

import { createTypeScriptAdapter } from "./adapter.js";

import type { RejectionReach } from "@suss/behavioral-ir";
import type { PatternPack } from "@suss/extractor";

const pack: PatternPack = {
  name: "express",
  protocol: "http",
  languages: ["typescript"],
  asyncRejections: {
    package: "express",
    handledFrom: 5,
    patchedBy: ["express-async-errors"],
    handedOnBy: [{ module: "express-async-handler", name: "default" }],
    continuationParam: 2,
  },
  transparentWrappers: [
    { module: "express-async-handler", name: "default", argument: 0 },
  ],
  discovery: [
    {
      kind: "handler",
      match: {
        type: "registrationCall",
        importModule: "express",
        importName: "express",
        registrationChain: [".get"],
      },
      bindingExtraction: {
        method: { type: "fromRegistration", position: "methodName" },
        path: { type: "fromArgument", position: 0 },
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
      extraction: {
        body: { from: "argument", position: 0 },
        defaultStatusCode: 200,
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

const ASYNC_ROUTE = `async (req: any, res: any) => {
  if (req.params.id === "old") { throw new Error("gone"); }
  res.json({ id: req.params.id });
}`;

interface ReachOptions {
  /** The Express range the root package.json declares. */
  range?: string;
  /** The Express range each package.json declares, by its directory. */
  manifests?: Record<string, string>;
  files?: Record<string, string>;
  appPath?: string;
}

/** What the route at /items says of its rejections, from the app file and the other files given. */
async function reachOf(
  app: string,
  options: ReachOptions = {},
): Promise<RejectionReach | undefined> {
  const project = createTestProject();
  const manifests = {
    ...(options.range === undefined ? {} : { "/": options.range }),
    ...options.manifests,
  };
  for (const [dir, range] of Object.entries(manifests)) {
    project
      .getFileSystem()
      .writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({ dependencies: { express: range } }),
      );
  }
  for (const [name, text] of Object.entries(options.files ?? {})) {
    project.createSourceFile(name, text);
  }
  project.createSourceFile(options.appPath ?? "app.ts", app);
  const adapter = createTypeScriptAdapter({ project, frameworks: [pack] });
  const summaries = await adapter.extractAll();
  const route = summaries.find(
    (one) =>
      (one.identity.boundaryBinding?.semantics as { path?: string })?.path ===
      "/items",
  );
  expect(route, "no route at /items").toBeDefined();
  return route === undefined
    ? undefined
    : readWrapperMetadata(route)?.rejections;
}

describe("what an async route says of its rejections", () => {
  it("says nothing on a version that hands rejections on", async () => {
    const reach = await reachOf(
      `
      import express from "express";
      const app = express();
      app.get("/items", ${ASYNC_ROUTE});
    `,
      { range: "^5.1.0" },
    );
    expect(reach).toBeUndefined();
  });

  it("says nothing for a route that isn't async", async () => {
    const reach = await reachOf(
      `
      import express from "express";
      const app = express();
      app.get("/items", (req: any, res: any) => { res.json({}); });
    `,
      { range: "^4.18.2" },
    );
    expect(reach).toBeUndefined();
  });

  it.each([
    ["registered as written", `app.get("/items", ${ASYNC_ROUTE});`],
    [
      "registered by name",
      `const show = ${ASYNC_ROUTE};
      app.get("/items", show);`,
    ],
    [
      "registered as a method of an object",
      `const handlers = { async show(req: any, res: any) { res.json({}); } };
      app.get("/items", handlers.show);`,
    ],
    [
      "a project function builds and returns",
      `function showFor(label: string) { return ${ASYNC_ROUTE}; }
      app.get("/items", showFor("item"));`,
    ],
  ])(
    "says a rejection reaches no handler on Express 4 for a route %s",
    async (_how, registration) => {
      const reach = await reachOf(
        `
      import express from "express";
      const app = express();
      ${registration}
    `,
        { range: "^4.18.2" },
      );
      expect(reach).toEqual({
        reachHandlers: "no",
        reason: expect.stringContaining("^4.18.2"),
      });
    },
  );

  it.each([
    [
      "a side-effect import in another file",
      { "patch.ts": `import "express-async-errors";` },
    ],
    [
      "a require statement in another file",
      { "patch.ts": `require("express-async-errors");` },
    ],
  ])(
    "says nothing on Express 4 where the project patches it with %s",
    async (_how, files) => {
      const reach = await reachOf(
        `
      import express from "express";
      const app = express();
      app.get("/items", ${ASYNC_ROUTE});
    `,
        { range: "^4.18.2", files },
      );
      expect(reach).toBeUndefined();
    },
  );

  it.each([
    ["ignores a patch another package imports", "/worker/patch.ts", "no"],
    [
      "counts a patch the route's own package imports",
      "/server/patch.ts",
      undefined,
    ],
  ])(
    "in a workspace of two Express 4 packages, %s",
    async (_how, patchPath, reachHandlers) => {
      const reach = await reachOf(
        `
      import express from "express";
      const app = express();
      app.get("/items", ${ASYNC_ROUTE});
    `,
        {
          manifests: { "/server": "^4.18.2", "/worker": "^4.18.2" },
          appPath: "/server/app.ts",
          files: { [patchPath]: `import "express-async-errors";` },
        },
      );
      expect(reach?.reachHandlers).toBe(reachHandlers);
    },
  );

  it("says nothing on Express 4 for a route inside express-async-handler", async () => {
    const reach = await reachOf(
      `
      import express from "express";
      import asyncHandler from "express-async-handler";
      const app = express();
      app.get("/items", asyncHandler(${ASYNC_ROUTE}));
    `,
      { range: "^4.18.2" },
    );
    expect(reach).toBeUndefined();
  });

  it.each([
    [
      "catches with next",
      `const settle = (fn: any) => (req: any, res: any, next: any) =>
        fn(req, res, next).catch(next);`,
    ],
    [
      "passes the rejection to next in a callback",
      `const settle = (fn: any) => (req: any, res: any, next: any) =>
        fn(req, res, next).then(undefined, (err: any) => next(err));`,
    ],
    [
      "returns a function whose catch block calls next",
      `function settle(fn: any) {
        return async function (req: any, res: any, next: any) {
          try { await fn(req, res, next); } catch (err) { next(err); }
        };
      }`,
    ],
  ])(
    "says nothing on Express 4 for a route inside a project wrapper that %s",
    async (_how, wrapper) => {
      const reach = await reachOf(
        `
      import express from "express";
      ${wrapper}
      const app = express();
      app.get("/items", settle(${ASYNC_ROUTE}));
    `,
        { range: "^4.18.2" },
      );
      expect(reach).toBeUndefined();
    },
  );

  it.each(["^4.18.2", "^5.1.0"])(
    "says a rejection may not reach the handlers inside a wrapper not seen to pass it on, on Express %s",
    async (range) => {
      const reach = await reachOf(
        `
      import express from "express";
      const timed = (fn: any) => (req: any, res: any, next: any) => {
        console.time("route");
        return fn(req, res, next);
      };
      const app = express();
      app.get("/items", timed(${ASYNC_ROUTE}));
    `,
        { range },
      );
      expect(reach).toEqual({
        reachHandlers: "maybe",
        reason: expect.stringContaining("timed"),
      });
    },
  );

  it("says a rejection may not reach the handlers inside a wrapper that responds to it, where the project patches Express", async () => {
    const reach = await reachOf(
      `
      import express from "express";
      import "express-async-errors";
      const send = (fn: any) => async (req: any, res: any) => {
        try { await fn(req, res); } catch (e) { res.status(400).json({}); }
      };
      const app = express();
      app.get("/items", send(${ASYNC_ROUTE}));
    `,
      { range: "^4.18.2" },
    );
    expect(reach).toEqual({
      reachHandlers: "maybe",
      reason: expect.stringContaining("send"),
    });
  });

  it("says a rejection may not reach the handlers where the version is unknown", async () => {
    const reach = await reachOf(`
      import express from "express";
      const app = express();
      app.get("/items", ${ASYNC_ROUTE});
    `);
    expect(reach).toEqual({
      reachHandlers: "maybe",
      reason: expect.stringContaining("5 and later"),
    });
  });
});
