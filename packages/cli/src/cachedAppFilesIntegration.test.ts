/**
 * An app split over files. What a route is served at, and what runs in
 * front of it, comes from files the route's own file doesn't import. After
 * any of them changes, a cached run has to say what a run without a cache
 * says.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { expressFramework } from "@suss/framework-express";
import { fastifyFramework } from "@suss/framework-fastify";
import { honoFramework } from "@suss/framework-hono";

import type { CacheDiagnostic } from "@suss/extractor";

type Files = Readonly<Record<string, string>>;

const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function writeInto(dir: string, files: Files): void {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", name), text);
  }
}

function projectOf(files: Files): string {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-cached-app-files-")),
  );
  dirs.push(dir);
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "orders" }),
  );
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "ES2022",
        moduleResolution: "bundler",
        strict: true,
        types: [],
      },
      include: ["src"],
    }),
  );
  writeInto(dir, files);
  return dir;
}

async function run(
  dir: string,
  cacheDir: string | null,
  diagnostics: CacheDiagnostic[] = [],
): Promise<string> {
  const summaries = await createTypeScriptAdapter({
    tsConfigFilePath: path.join(dir, "tsconfig.json"),
    frameworks: [expressFramework(), honoFramework(), fastifyFramework()],
    cacheDir,
    onCacheDiagnostic: (one) => diagnostics.push(one),
  }).extractAll();
  return JSON.stringify(summaries);
}

/**
 * Makes each edit in turn, and compares the cached run after it with one
 * that has no cache. Before that, it removes a file nothing uses, and no
 * other file may be read again for it.
 */
async function expectSameAfterEach(
  files: Files,
  edits: readonly Files[],
): Promise<void> {
  const dir = projectOf({ ...files, "unrelated.ts": "export const one = 1;" });
  const cacheDir = path.join(dir, ".suss", "cache");
  let before = await run(dir, cacheDir);

  const diagnostics: CacheDiagnostic[] = [];
  fs.rmSync(path.join(dir, "src", "unrelated.ts"));
  await run(dir, cacheDir, diagnostics);
  expect(diagnostics.at(-1)?.partial?.rootsReextracted).toBe(0);

  for (const edit of edits) {
    writeInto(dir, edit);
    const cached = await run(dir, cacheDir);
    const cold = await run(dir, null);

    expect(cold).not.toBe(before);
    expect(JSON.parse(cached)).toEqual(JSON.parse(cold));
    before = cold;
  }
}

/** A Fastify server that registers `orders`, and whatever else is written for it. */
const server = (written: string, importing = ""): Files => ({
  "server.ts": [
    'import Fastify from "fastify";',
    'import fp from "fastify-plugin";',
    'import { orders } from "./orders";',
    importing,
    "const app = Fastify();",
    written,
    "",
  ].join("\n"),
});

const ORDERS: Files = {
  "orders.ts": [
    "export async function orders(one: any) {",
    '  one.get("/orders", async () => ({ ok: true }));',
    "}",
    "",
  ].join("\n"),
};

describe("a cached run after the file that registers a plugin changes", () => {
  it.each<[string, Files, readonly Files[]]>([
    [
      "its prefix",
      server('app.register(orders, { prefix: "/v1" });'),
      [
        server('app.register(orders, { prefix: "/v2" });'),
        server("app.register(orders);"),
      ],
    ],
    [
      "a prefix imported from a third file",
      {
        ...server(
          "app.register(orders, { prefix: PREFIX });",
          'import { PREFIX } from "./prefix";',
        ),
        "prefix.ts": 'export const PREFIX = "/v1";\n',
      },
      [
        { "prefix.ts": 'export const PREFIX = "/v2";\n' },
        { "prefix.ts": "export const PREFIX = process.env.PREFIX;\n" },
      ],
    ],
    [
      "how often it is registered",
      server('app.register(orders, { prefix: "/v1" });'),
      [
        server(
          'app.register(orders, { prefix: "/v2" });\napp.register(orders, { prefix: "/v1" });',
        ),
        server("void orders;"),
        server('app.register(orders, { prefix: "/v1" });'),
      ],
    ],
    [
      "whether fastify-plugin wraps it",
      server('app.register(orders, { prefix: "/v1" });'),
      [
        server('app.register(fp(orders), { prefix: "/v1" });'),
        server('app.register(orders, { prefix: "/v1" });'),
      ],
    ],
    [
      "the plugin that registers it",
      {
        ...server(
          'app.register(api, { prefix: "/api" });\nvoid orders;',
          'import { api } from "./api";',
        ),
        "api.ts": [
          'import { orders } from "./orders";',
          "export async function api(outer: any) {",
          '  outer.register(orders, { prefix: "/v1" });',
          "}",
          "",
        ].join("\n"),
      },
      [
        {
          "api.ts": [
            'import { orders } from "./orders";',
            "export async function api(outer: any) {",
            '  outer.register(orders, { prefix: "/v2" });',
            "}",
            "",
          ].join("\n"),
        },
        { "api.ts": "export async function api(outer: any) {}\n" },
      ],
    ],
  ])("agrees with a run without one for %s", async (_name, files, edits) => {
    await expectSameAfterEach({ ...ORDERS, ...files }, edits);
  });
});

const REGISTERED = 'app.register(orders, { prefix: "/v1" });';
const FROM_GUARD = 'import { guard } from "./guard";';

const guardRunning = (body: string, importing = ""): Files => ({
  "guard.ts": [
    importing,
    "export async function guard(request: any, reply: any) {",
    `  ${body}`,
    "}",
    "",
  ].join("\n"),
});

const refusing = (status: number) =>
  `if (!request.headers.authorization) { return reply.code(${status}).send({ error: "no" }); }`;

const CHECKED = guardRunning(
  "await check(request);",
  'import { check } from "./check";',
);
const check = (body: string): Files => ({
  "check.ts": `export async function check(request: any) {\n  ${body}\n}\n`,
});

/** Two files whose routes set the same hook, so the second one asks for what the first one was told. */
const OWN_HOOKS: Files = Object.fromEntries(
  ["orders", "users"].map((name) => [
    `${name}.ts`,
    [
      FROM_GUARD,
      `export async function ${name}(one: any) {`,
      `  one.get("/${name}", { preHandler: guard }, async () => ({ ok: true }));`,
      "}",
      "",
    ].join("\n"),
  ]),
);
const BOTH = server(
  "app.register(orders);\napp.register(users);",
  'import { users } from "./users";',
);

const FROM_AUDIT = 'import { audit } from "./audit";';
const AUDIT: Files = {
  "audit.ts": `export async function audit(request: any, reply: any) {\n  ${refusing(403)}\n}\n`,
};

describe("a cached run after a hook on the app changes", () => {
  it.each<[string, Files, readonly Files[]]>([
    [
      "whether there is one",
      server(REGISTERED, FROM_GUARD),
      [
        server(`app.addHook("onRequest", guard);\n${REGISTERED}`, FROM_GUARD),
        server(REGISTERED, FROM_GUARD),
      ],
    ],
    [
      "the status it sends",
      server(`app.addHook("onRequest", guard);\n${REGISTERED}`, FROM_GUARD),
      [guardRunning(refusing(403)), guardRunning("")],
    ],
    [
      "a call in it that a package added",
      server(`app.addHook("onRequest", guard);\n${REGISTERED}`, FROM_GUARD),
      [guardRunning("await request.jwtVerify();"), guardRunning(refusing(401))],
    ],
    [
      "a function it passes the request to",
      {
        ...server(
          `app.addHook("onRequest", guard);\n${REGISTERED}`,
          FROM_GUARD,
        ),
        ...CHECKED,
        ...check("return request.id;"),
      },
      [check("await request.jwtVerify();"), check("return request.id;")],
    ],
    [
      "a function the hook of two route files passes the request to",
      { ...BOTH, ...OWN_HOOKS, ...CHECKED, ...check("return request.id;") },
      [check("await request.jwtVerify();"), check("return request.id;")],
    ],
    [
      "its event, for a route with a hook of its own",
      {
        ...OWN_HOOKS,
        ...AUDIT,
        ...server(
          'app.addHook("onRequest", audit);\napp.register(orders);',
          FROM_AUDIT,
        ),
      },
      [
        server(
          'app.addHook("preSerialization", audit);\napp.register(orders);',
          FROM_AUDIT,
        ),
      ],
    ],
  ])("agrees with a run without one for %s", async (_name, files, edits) => {
    await expectSameAfterEach(
      { ...ORDERS, ...guardRunning(refusing(401)), ...files },
      edits,
    );
  });
});

interface Framework {
  readonly imported: string;
  readonly app: string;
  readonly route: string;
  /** A function that runs in front of a route and may refuse the request with this status. */
  readonly guard: (name: string, status: number) => string;
  readonly runs: (name: string) => string;
}

const FRAMEWORKS: Record<"express" | "hono" | "fastify", Framework> = {
  express: {
    imported: 'import express from "express";',
    app: "express()",
    route:
      'one.get("/tasks", (req: any, res: any) => { res.status(200).json([]); });',
    guard: (name, status) =>
      `export function ${name}(req: any, res: any, next: any) { if (!req.headers.${name}) { return res.status(${status}).json({}); } next(); }`,
    runs: (name) => `app.use(${name});`,
  },
  hono: {
    imported: 'import { Hono } from "hono";',
    app: "new Hono()",
    route: 'one.get("/tasks", (c: any) => c.json([], 200));',
    guard: (name, status) =>
      `export async function ${name}(c: any, next: any) { if (!c.req.header("${name}")) { return c.json({}, ${status}); } await next(); }`,
    runs: (name) => `app.use(${name});`,
  },
  fastify: {
    imported: 'import Fastify from "fastify";',
    app: "Fastify()",
    route:
      'one.get("/tasks", async (request: any, reply: any) => reply.code(200).send([]));',
    guard: (name, status) =>
      `export async function ${name}(request: any, reply: any) { if (!request.headers.${name}) { return reply.code(${status}).send({}); } }`,
    runs: (name) => `app.addHook("onRequest", ${name});`,
  },
};

describe.each(Object.entries(FRAMEWORKS))(
  "a cached run after the file that builds a %s app changes",
  (_framework, { imported, app, route, guard, runs }) => {
    const building = (written: string, importing = ""): Files => ({
      "server.ts": [
        imported,
        importing,
        `export const app = ${app};`,
        "export const other: any = {};",
        written,
        "",
      ].join("\n"),
    });
    const FROM_TASKS = 'import { tasks } from "./tasks";';
    const TASKS: Files = {
      "tasks.ts": `export function tasks(one: any) {\n  ${route}\n}\n`,
    };

    it("agrees with a run without one when the app is passed to a function, and then isn't", async () => {
      await expectSameAfterEach(
        { ...TASKS, ...building("tasks(app);", FROM_TASKS) },
        [
          building("tasks(other);", FROM_TASKS),
          building("tasks(app);", FROM_TASKS),
        ],
      );
    });

    it("agrees when two functions in front of the routes change places", async () => {
      const inOrder = (...names: string[]) =>
        building(
          [...names.map(runs), "tasks(app);"].join("\n"),
          `${FROM_TASKS}\nimport { login, quota } from "./guards";`,
        );
      await expectSameAfterEach(
        {
          ...TASKS,
          "guards.ts": `${guard("login", 401)}\n${guard("quota", 429)}\n`,
          ...inOrder("login", "quota"),
        },
        [inOrder("quota", "login")],
      );
    });

    it("agrees when a file between the two stops passing it on", async () => {
      const through = (body: string): Files => ({
        "through.ts": `${FROM_TASKS}\nexport function all(given: any) {\n  ${body}\n}\n`,
      });
      await expectSameAfterEach(
        {
          ...TASKS,
          ...building("all(app);", 'import { all } from "./through";'),
          ...through("tasks(given);"),
        },
        [through("tasks({});"), through("tasks(given);")],
      );
    });

    it("agrees when the object a file takes the app off changes", async () => {
      const shared = (value: string): Files => ({
        "shared.ts": `import { app, other } from "./server";\nexport const shared = { app: ${value} };\n`,
      });
      await expectSameAfterEach(
        {
          ...building("void other;"),
          ...shared("app"),
          "tasks.ts": `import { shared } from "./shared";\nconst one = shared.app;\n${route}\n`,
        },
        [shared("other"), shared("app")],
      );
    });
  },
);
