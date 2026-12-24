/**
 * Routes in plugins. The rules for prefixes, nesting and fastify-plugin
 * are the ones Fastify 4.29.1 and 5.12.10 follow when run.
 */

import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { createTestProject } from "@suss/test-project";

import { fastifyFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const APP = `
  import Fastify from "fastify";
  import fp from "fastify-plugin";
  const app = Fastify();
`;

async function summariesOf(
  app: string,
  others: Record<string, string> = {},
): Promise<BehavioralSummary[]> {
  const project = createTestProject();
  for (const [file, text] of Object.entries(others)) {
    project.createSourceFile(file, text);
  }
  project.createSourceFile("app.ts", `${APP}\n${app}`);
  return createTypeScriptAdapter({
    project,
    frameworks: [fastifyFramework()],
  }).extractAll();
}

function pathOf(summary: BehavioralSummary): string[] {
  const semantics = summary.identity.boundaryBinding?.semantics;
  return semantics?.name === "rest"
    ? [`${semantics.method} ${semantics.path || "?"}`]
    : [];
}

async function routesIn(
  app: string,
  others?: Record<string, string>,
): Promise<string[]> {
  return (await summariesOf(app, others)).flatMap(pathOf).sort();
}

const GET_A = `one.get("/a", async () => ({ ok: true }));`;
const PLUGIN = `async function plugin(one: any) { ${GET_A} }`;

describe("where a plugin's routes are served", () => {
  it.each([
    ["with no prefix", "app.register(plugin);", ["GET /a"]],
    ["a prefix", `app.register(plugin, { prefix: "/v1" });`, ["GET /v1/a"]],
    [
      "a prefix with no slash",
      `app.register(plugin, { prefix: "v1" });`,
      ["GET /v1/a"],
    ],
    [
      "a prefix ending in a slash",
      `app.register(plugin, { prefix: "/v1/" });`,
      ["GET /v1/a"],
    ],
    [
      "a path with no slash",
      `const bare = async (one: any) => { one.get("a", async () => ({})); };
       app.register(bare, { prefix: "/v1/" }); app.register(bare, { prefix: "/v2" });`,
      ["GET /v1/a", "GET /v2a"],
    ],
    // Served for /v1, /v1/a and /v1a alike.
    [
      "a wildcard with no slash",
      `app.register(async (one) => { one.get("*", async () => ({})); }, { prefix: "/v1" });`,
      ["GET /v1*"],
    ],
    [
      "a prefix in a variable",
      `const options = { prefix: "/v1" }; app.register(plugin, options);`,
      ["GET /v1/a"],
    ],
    [
      "registered twice",
      `app.register(plugin, { prefix: "/v1" }); app.register(plugin, { prefix: "/v2" });`,
      ["GET /v1/a", "GET /v2/a"],
    ],
    [
      "nested",
      `app.register(async (outer) => { outer.register(plugin, { prefix: "/x" }); }, { prefix: "/v1" });`,
      ["GET /v1/x/a"],
    ],
    [
      "wrapped in fastify-plugin",
      `app.register(fp(plugin), { prefix: "/v1" });`,
      ["GET /a"],
    ],
    [
      "fastify-plugin inside a prefix",
      `app.register(async (outer) => { outer.register(fp(plugin), { prefix: "/no" }); }, { prefix: "/v1" });`,
      ["GET /v1/a"],
    ],
    [
      "fastify-plugin that encapsulates",
      `app.register(fp(plugin, { encapsulate: true }), { prefix: "/v1" });`,
      ["GET /v1/a"],
    ],
    [
      "through a helper",
      `function add(to: any) { to.get("/b", async () => ({})); }
       app.register(async (one) => { add(one); }, { prefix: "/v1" });`,
      ["GET /v1/b"],
    ],
    [
      "route objects",
      `app.register(async (one) => { one.route({ method: ["GET", "PUT"], url: "/b", handler: async () => ({}) }); }, { prefix: "/v1" });`,
      ["GET /v1/b", "PUT /v1/b"],
    ],
    [
      "withTypeProvider in the plugin",
      `app.register(async (one) => { const typed = one.withTypeProvider(); typed.get("/b", async () => ({})); }, { prefix: "/v1" });`,
      ["GET /v1/b"],
    ],
  ])("%s", async (_case, app, expected) => {
    expect(await routesIn(`${PLUGIN}\n${app}`)).toEqual(expected);
  });

  it("keeps apart plugins and an outer app that share a name", async () => {
    expect(
      await routesIn(`
        async function orders(app: any) { app.get("/orders", async () => ({})); }
        async function users(app: any) { app.get("/users", async () => ({})); }
        app.register(orders, { prefix: "/v1" });
        app.register(users, { prefix: "/v2" });
        app.get("/health", async () => ({}));
        app.register(async () => { app.get("/outer", async () => ({})); }, { prefix: "/v3" });
      `),
    ).toEqual(["GET /health", "GET /outer", "GET /v1/orders", "GET /v2/users"]);
  });
});

describe("a plugin in another file", () => {
  const typed = `import type { FastifyInstance } from "fastify";`;
  it.each([
    [
      "imported by name",
      `import { orders } from "./orders"; app.register(orders, { prefix: "/v1" });`,
      `${typed} export async function orders(app: FastifyInstance) { app.get("/a", async () => ({})); }`,
      ["GET /v1/a"],
    ],
    [
      "a default export",
      `import orders from "./orders"; app.register(orders, { prefix: "/v1" });`,
      `${typed} export default async function (app: FastifyInstance) { app.get("/a", async () => ({})); }`,
      ["GET /v1/a"],
    ],
    [
      "a file that doesn't import Fastify",
      `import orders from "./orders"; app.register(orders, { prefix: "/v1" });`,
      `const orders = async (app: any) => { app.get("/a", async () => ({})); }; export default orders;`,
      ["GET /v1/a"],
    ],
    [
      "a dynamic import",
      `app.register(import("./orders"), { prefix: "/v1" });`,
      `${typed} export default async function (app: FastifyInstance) { app.get("/a", async () => ({})); }`,
      ["GET /v1/a"],
    ],
    [
      "wrapped where it's exported",
      `import orders from "./orders"; app.register(orders, { prefix: "/v1" });`,
      `import fp from "fastify-plugin"; export default fp(async (app: any) => { app.get("/a", async () => ({})); });`,
      ["GET /a"],
    ],
  ])("%s", async (_case, app, orders, expected) => {
    expect(await routesIn(app, { "orders.ts": orders })).toEqual(expected);
  });
});

describe("what suss says about a plugin", () => {
  async function gapsOf(app: string): Promise<Record<string, string[]>> {
    const summaries = await summariesOf(`${PLUGIN}\n${app}`);
    return Object.fromEntries(
      summaries.flatMap((one) =>
        pathOf(one).map((path) => [
          path,
          one.gaps.map((gap) => gap.callee ?? gap.description),
        ]),
      ),
    );
  }

  it.each([
    ["a prefix", "{ prefix: config.prefix }"],
    ["options", "config"],
    ["options with a spread", "{ ...config }"],
  ])(
    "keeps the written path at low confidence when it can't read %s",
    async (_part, options) => {
      const [route] = (
        await summariesOf(
          `declare const config: any; ${PLUGIN} app.register(plugin, ${options});`,
        )
      ).filter((one) => pathOf(one).length > 0);
      expect(route === undefined ? [] : pathOf(route)).toEqual(["GET /a"]);
      expect(route?.confidence.level).toBe("low");
    },
  );

  it("gives a route in a helper two plugins call no path, and says so", async () => {
    const summaries = await summariesOf(`
      function add(to: any) { to.get("/b", async () => ({})); }
      app.register(async (one) => { add(one); }, { prefix: "/v1" });
      app.register(async (two) => { add(two); }, { prefix: "/v2" });
    `);
    expect(summaries.flatMap(pathOf)).toEqual(["GET ?"]);
    expect(
      summaries.flatMap((one) => one.gaps.map((gap) => gap.description)),
    ).toEqual([
      expect.stringContaining(
        "The call to to.get is made on a receiver this run reads as 2 different values",
      ),
    ]);
  });

  it("puts a gap for a parent's hook on the plugin's routes", async () => {
    expect(
      await gapsOf(`
        app.register(plugin);
        app.addHook("preHandler", app.authenticate);
      `),
    ).toEqual({ "GET /a": ['app.addHook("preHandler")'] });
  });

  it("keeps a plugin's hook off its siblings, unless fastify-plugin wraps it", async () => {
    const guard = `async (two: any) => { two.addHook("preHandler", two.authenticate); }`;
    expect(
      await gapsOf(`app.register(${guard}); app.register(plugin);`),
    ).toEqual({ "GET /a": [] });
    expect(
      await gapsOf(`app.register(fp(${guard})); app.register(plugin);`),
    ).toEqual({ "GET /a": ['two.addHook("preHandler")'] });
  });
});
