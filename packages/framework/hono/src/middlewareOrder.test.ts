/**
 * Which routes `app.use` covers, by where it's called. The expected
 * statuses are the ones the same apps sent on Hono 4.0.0 and 4.13.4,
 * without a user and with one.
 */
import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { createTestProject } from "@suss/test-project";

import { honoFramework } from "./index.js";

import type { Transition } from "@suss/behavioral-ir";

const SETUP = `
  import { Hono } from "hono";

  async function requireUser(c: any, next: any) {
    if (!c.req.header("authorization")) {
      return c.json({}, 401);
    }
    await next();
  }

  const app = new Hono();
  const orders = new Hono();
`;

const LIST = `orders.get("/list", (c: any) => c.json([]));`;
const MOUNT = `app.route("/orders", orders);`;

/** The statuses of each route, for one source file or for several. */
async function statuses(
  files: Record<string, string>,
): Promise<Record<string, unknown[]>> {
  const project = createTestProject();
  for (const [name, text] of Object.entries(files)) {
    project.createSourceFile(name, text);
  }
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [honoFramework()],
    cacheDir: null,
  }).extractAll();
  const routes = summaries.flatMap((one) => {
    const semantics = one.identity.boundaryBinding?.semantics;
    return semantics?.name === "rest"
      ? [[semantics.path, one.transitions.map(statusOf)]]
      : [];
  });
  return Object.fromEntries(routes);
}

/** The status a response has at high confidence, and otherwise what suss says in its place. */
function statusOf({ output, confidence }: Transition): unknown {
  return output.type === "response" &&
    output.statusCode?.type === "literal" &&
    confidence?.level !== "low"
    ? output.statusCode.value
    : { output, confidence };
}

describe("honoFramework, middleware in the order it's registered", () => {
  it.each([
    ["every path", 'app.use("*", requireUser);'],
    ["no path", "app.use(requireUser);"],
    ["the mounted path", 'app.use("/orders/*", requireUser);'],
  ])(
    "reaches the routes of an app mounted after it, on %s",
    async (_name, use) => {
      const source = `${SETUP}${LIST}\n${use}\n${MOUNT}`;
      expect(await statuses({ "/app.ts": source })).toEqual({
        "/orders/list": [401, 200],
      });
    },
  );

  it.each([
    [
      "the app, on another path",
      `${LIST}\napp.use("/users/*", requireUser);\n${MOUNT}`,
    ],
    [
      "the app, after the mount",
      `${LIST}\n${MOUNT}\napp.use("*", requireUser);`,
    ],
    [
      "the mounted app, after its route",
      `${LIST}\norders.use(requireUser);\n${MOUNT}`,
    ],
  ])("doesn't reach a route when it's on %s", async (_name, wired) => {
    expect(await statuses({ "/app.ts": `${SETUP}${wired}` })).toEqual({
      "/orders/list": [200],
    });
  });

  it("covers only the routes after it on one app", async () => {
    const source = `${SETUP}
      app.get("/health", (c: any) => c.json([]));
      app.use(requireUser);
      app.get("/users", (c: any) => c.json([]));
    `;
    expect(await statuses({ "/app.ts": source })).toEqual({
      "/health": [200],
      "/users": [401, 200],
    });
  });

  it("reaches an app that is mounted from another file", async () => {
    const files = {
      "/orders.ts": `
        import { Hono } from "hono";
        export const orders = new Hono();
        orders.get("/list", (c: any) => c.json([]));
      `,
      "/app.ts": `
        import { Hono } from "hono";
        import { orders } from "./orders";
        const app = new Hono();
        app.use("*", async (c: any, next: any) => {
          if (!c.req.header("authorization")) {
            return c.json({}, 401);
          }
          await next();
        });
        app.route("/orders", orders);
      `,
    };
    expect(await statuses(files)).toEqual({ "/orders/list": [401, 200] });
  });

  it("reaches a route two mounts below", async () => {
    const source = `${SETUP}${LIST}
      const v1 = new Hono();
      v1.route("/orders", orders);
      app.use("/v1/*", requireUser);
      app.route("/v1", v1);
    `;
    expect(await statuses({ "/app.ts": source })).toEqual({
      "/v1/orders/list": [401, 200],
    });
  });
});

describe("honoFramework, the routes that app.use covers", () => {
  const ROUTES = `
    async function log(_c: any, next: any) { await next(); }

    app.get("/users", (c: any) => c.json([]));
    app.get("/users/:id", (c: any) => c.json([]));
    app.get("/users/:id/notes", (c: any) => c.json([]));
    app.get("/health", (c: any) => c.json([]));
  `;

  it.each<[string, string[]]>([
    [
      'app.use("*", log, requireUser)',
      ["/users", "/users/:id", "/users/:id/notes", "/health"],
    ],
    [
      "app.use(log, requireUser)",
      ["/users", "/users/:id", "/users/:id/notes", "/health"],
    ],
    [
      'app.use("/users/*", log, requireUser)',
      ["/users", "/users/:id", "/users/:id/notes"],
    ],
    ['app.use("/users", log, requireUser)', ["/users"]],
    ['app.use("/users/:id", requireUser)', ["/users/:id"]],
  ])("reads every function and the path of %s", async (use, covered) => {
    const found = await statuses({ "/app.ts": `${SETUP}${use};${ROUTES}` });
    const guarded = Object.entries(found)
      .filter(([, sent]) => sent.includes(401))
      .map(([path]) => path);
    expect(guarded).toEqual(covered);
  });
});
