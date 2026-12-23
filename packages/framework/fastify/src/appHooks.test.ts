/**
 * Hooks registered with `app.addHook()`, on the routes they run for.
 */

import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { createTestProject } from "@suss/test-project";

import { fastifyFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const START = `
  import Fastify from "fastify";
  import fp from "fastify-plugin";
  const app = Fastify();
  const list = async () => ({ ok: true });
  async function requireUser(request: any, reply: any) {
    if (!request.headers.authorization) { return reply.code(401).send({}); }
  }
  async function requireAdmin(request: any, reply: any) {
    if (!request.headers.admin) { return reply.code(403).send({}); }
  }
  async function orders(one: any) { one.get("/orders", list); }
`;

async function summariesOf(
  app: string,
  others: Record<string, string> = {},
): Promise<BehavioralSummary[]> {
  const project = createTestProject();
  for (const [file, text] of Object.entries(others)) {
    project.createSourceFile(file, text);
  }
  project.createSourceFile("app.ts", `${START}\n${app}`);
  return createTypeScriptAdapter({
    project,
    frameworks: [fastifyFramework()],
  }).extractAll();
}

async function routesOf(
  app: string,
  others?: Record<string, string>,
): Promise<BehavioralSummary[]> {
  const summaries = await summariesOf(app, others);
  return summaries.filter(
    (one) => one.identity.boundaryBinding?.semantics.name === "rest",
  );
}

/** Each route's path and statuses, `/orders 200,401`. */
async function statusesIn(
  app: string,
  others?: Record<string, string>,
): Promise<string[]> {
  const routes = await routesOf(app, others);
  return routes
    .map((route) => {
      const semantics = route.identity.boundaryBinding?.semantics;
      const statuses = route.transitions.flatMap(({ output }) =>
        output.type === "response" && output.statusCode?.type === "literal"
          ? [output.statusCode.value]
          : [],
      );
      const path = (semantics as { path: string }).path;
      return `${path} ${[...new Set(statuses)].sort().join(",")}`;
    })
    .sort();
}

describe("app.addHook()", () => {
  it.each([
    [
      "covers a route written before it",
      `app.get("/a", list); app.addHook("preHandler", requireUser);`,
      ["/a 200,401"],
    ],
    [
      "covers the routes in a plugin registered before it",
      `app.register(orders, { prefix: "/v1" }); app.addHook("onRequest", requireUser);`,
      ["/v1/orders 200,401"],
    ],
    [
      "stays in its own plugin",
      `app.register(async (one) => { one.addHook("onRequest", requireUser); one.get("/a", list); });
       app.register(orders); app.get("/b", list);`,
      ["/a 200,401", "/b 200", "/orders 200"],
    ],
    [
      "reaches the whole app from a plugin fastify-plugin wraps",
      `const auth = async (one: any) => { one.addHook("onRequest", requireUser); };
       app.register(fp(auth)); app.register(orders); app.get("/a", list);`,
      ["/a 200,401", "/orders 200,401"],
    ],
    [
      "doesn't reach them from the same plugin without fastify-plugin",
      `const auth = async (one: any) => { one.addHook("onRequest", requireUser); };
       app.register(auth); app.register(orders); app.get("/a", list);`,
      ["/a 200", "/orders 200"],
    ],
    [
      "adds up through nested plugins",
      `app.addHook("onRequest", requireUser);
       app.register(async (one) => { one.addHook("preHandler", requireAdmin); one.register(orders); });`,
      ["/orders 200,401,403"],
    ],
    [
      "doesn't add what runs once the response is gone",
      `app.addHook("onResponse", async (request, reply) => { reply.code(500); }); app.addHook("onClose", async () => {});
       app.get("/a", list);`,
      ["/a 200"],
    ],
    [
      "takes a callback in place of a promise",
      `app.addHook("preHandler", (request, reply, done) => { if (!request.query.k) { reply.code(400).send({}); return; } done(); });
       app.get("/a", list);`,
      ["/a 200,400"],
    ],
  ])("%s", async (_case, app, expected) => {
    expect(await statusesIn(app)).toEqual(expected);
  });

  it("reads a hook from another file", async () => {
    expect(
      await statusesIn(
        `import { guard } from "./guard"; app.addHook("preHandler", guard); app.get("/a", list);`,
        {
          "guard.ts": `export async function guard(request: any, reply: any) {
            if (!request.user) { return reply.code(401).send({}); }
          }`,
        },
      ),
    ).toEqual(["/a 200,401"]);
  });

  it("adds an error thrown by a hook that runs after the handler", async () => {
    const [route] = await routesOf(`
      app.addHook("onSend", async (request, reply, payload) => { if (!payload) { throw new Error("no"); } });
      app.get("/a", list);
    `);
    expect(route?.transitions.map((one) => one.output.type).sort()).toEqual([
      "response",
      "throw",
    ]);
  });

  it.each([
    ["a returned payload", "async (request, reply, payload) => payload"],
    [
      "a call to done",
      "(request, reply, payload, done) => { done(null, payload); }",
    ],
  ])("takes %s as going on, with no gap", async (_case, onSend) => {
    const summaries = await summariesOf(`
      app.addHook("onSend", ${onSend});
      app.get("/a", list);
    `);
    const hook = summaries.find((one) => one.kind === "middleware");
    const route = summaries.find((one) => one.kind === "handler");
    expect(hook?.confidence.level).toBe("high");
    expect(hook?.gaps).toEqual([]);
    expect(route?.transitions).toHaveLength(1);
  });

  it.each([
    [
      "a method a package put on the request",
      `app.addHook("onRequest", async (request) => { await request.jwtVerify(); });`,
      ["request.jwtVerify"],
    ],
    [
      "one it catches",
      `app.addHook("onRequest", async (request, reply) => { try { await request.jwtVerify(); } catch (err) { reply.send(err); } });`,
      ["request.jwtVerify"],
    ],
    [
      "one in a helper",
      `async function verify(req: any) { await req.jwtVerify(); }
       app.addHook("onRequest", async (request) => { await verify(request); });`,
      ["req.jwtVerify"],
    ],
    [
      "a package's function the request is passed to",
      `app.addHook("onRequest", async (request, reply) => { await check(request, reply); });`,
      ["check"],
    ],
    [
      "one on the app",
      `app.addHook("onRequest", async (request, reply) => { await app.authenticate(request, reply); });`,
      ["app.authenticate"],
    ],
    [
      "Fastify's own methods, and calls that aren't given the request",
      `app.addHook("onRequest", async (request, reply) => { request.log.info("x"); reply.header("a", "b"); await track("seen"); });`,
      [],
    ],
    [
      "one that runs once the response is gone",
      `app.addHook("onResponse", async (request) => { await check(request); });`,
      [],
    ],
  ])(
    "says which call in a hook may end the request: %s",
    async (_case, hook, expected) => {
      const [route] = await routesOf(`
      import { check, track } from "some-package";
      ${hook}
      app.get("/a", list);
    `);
      expect(
        route?.gaps.map((gap) =>
          gap.type === "unfollowedCall" ? gap.callee : gap.type,
        ),
      ).toEqual(expected);
    },
  );

  it("says it on a route whose own options set the hook", async () => {
    const [route] = await routesOf(`
      async function verify(request: any) { await request.jwtVerify(); }
      app.get("/a", { onRequest: verify }, list);
    `);
    expect(route?.gaps.map((gap) => gap.description)).toEqual([
      expect.stringContaining("The call to request.jwtVerify at app.ts:"),
    ]);
  });

  it("lists hooks in the order Fastify runs them", async () => {
    const [route] = await routesOf(`
      async function appBefore() {} async function appFirst() {}
      async function pluginFirst() {} async function routeFirst() {}
      async function routeBefore() {}
      app.addHook("preHandler", appBefore);
      app.addHook("onRequest", appFirst);
      app.register(async (one) => {
        one.addHook("onRequest", pluginFirst);
        one.get("/a", { preHandler: routeBefore, onRequest: routeFirst }, list);
      });
    `);
    const { applied } = route?.metadata?.wrappers as {
      applied: { name: string }[];
    };
    expect(applied.map((one) => one.name)).toEqual([
      "appFirst",
      "pluginFirst",
      "routeFirst",
      "appBefore",
      "routeBefore",
    ]);
  });
});
