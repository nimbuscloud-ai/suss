/**
 * Which routes `app.use` covers, by where it's called. The expected
 * statuses are the ones the same apps sent on Hono 4.0.0 and 4.13.4,
 * without a user and with one.
 */
import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { createTestProject } from "@suss/test-project";

import { honoFramework } from "./index.js";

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
async function statuses(files: Record<string, string>) {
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

function statusOf({
  output,
  confidence,
}: {
  output: { type: string; statusCode?: { type: string; value?: unknown } };
  confidence?: { level: string };
}): unknown {
  const status =
    output.type === "response" ? output.statusCode?.value : output.type;
  return confidence?.level === "low" ? `${status} low` : status;
}

describe("honoFramework, middleware in the order it's registered", () => {
  it.each<[string, string, unknown[]]>([
    ["on every path, before the mount", 'app.use("*", requireUser);', [401]],
    ["without a path, before the mount", "app.use(requireUser);", [401]],
    [
      "on the mounted path, before the mount",
      'app.use("/orders/*", requireUser);',
      [401],
    ],
    ["on another path", 'app.use("/users/*", requireUser);', []],
  ])(
    "gives a mounted app's route %s its own statuses",
    async (_name, use, sent) => {
      const source = `${SETUP}${LIST}\n${use}\n${MOUNT}`;
      expect(await statuses({ "/app.ts": source })).toEqual({
        "/orders/list": [...sent, 200],
      });
    },
  );

  it.each([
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
