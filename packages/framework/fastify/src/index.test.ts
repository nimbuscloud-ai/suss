import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { createFixtureProject, createTestProject } from "@suss/test-project";

import { fastifyFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

// ---------------------------------------------------------------------------
// Fixture project: adds fixtures/fastify/*.ts to an in-memory ts-morph project
// ---------------------------------------------------------------------------

const fixturesDir = path.resolve(__dirname, "../../../../fixtures/fastify");

async function runAdapter(): Promise<BehavioralSummary[]> {
  const project = createFixtureProject(fixturesDir, "*.ts");

  const adapter = createTypeScriptAdapter({
    project,
    frameworks: [fastifyFramework()],
  });

  return await adapter.extractAll();
}

// ---------------------------------------------------------------------------
// Structural sanity checks
// ---------------------------------------------------------------------------

describe("fastifyFramework: pack shape", () => {
  it("exposes the expected discovery, terminals, and inputMapping keys", () => {
    const pack = fastifyFramework();
    expect(pack.name).toBe("fastify");
    expect(pack.languages).toEqual(["typescript", "javascript"]);
    // For the default and the named import, the verb calls, `.route` and
    // `.addHook`, plus the loop pattern every HTTP pack gets.
    expect(pack.discovery).toHaveLength(7);
    expect(pack.contractReading).toBeUndefined();
    expect(pack.inputMapping.type).toBe("positionalParams");
  });

  it("registers all standard HTTP method verbs", () => {
    const pack = fastifyFramework();
    const calls = pack.discovery.filter(
      (one) =>
        one.match.type === "registrationCall" &&
        one.wraps === undefined &&
        !one.match.registrationChain.includes(".route"),
    );
    expect(calls.length).toBeGreaterThan(0);
    for (const discovery of calls) {
      expect(discovery.match.type).toBe("registrationCall");
      if (discovery.match.type !== "registrationCall") {
        continue;
      }
      expect(discovery.match.registrationChain).toEqual([
        ".get",
        ".post",
        ".put",
        ".delete",
        ".patch",
        ".head",
        ".options",
        ".all",
      ]);
    }
  });
});

// ---------------------------------------------------------------------------
// Integration: run the adapter against the fastify fixture
// ---------------------------------------------------------------------------

describe("fastifyFramework: integration", () => {
  let summaries: BehavioralSummary[];
  beforeAll(async () => {
    summaries = await runAdapter();
  }, 90_000);

  it("discovers every app.<method> handler in the fixture", () => {
    expect(summaries).toHaveLength(6);
    for (const s of summaries) {
      expect(s.kind).toBe("handler");
      expect(s.identity.name).toBe("get");
      expect(s.identity.boundaryBinding?.transport).toBe("http");
      expect(s.identity.boundaryBinding?.recognition).toBe("fastify");
      expect(s.identity.boundaryBinding?.semantics.name).toBe("rest");
    }
    // The (method, path) on each binding should reflect the literal
    // registration call: `bindingExtraction` on the Fastify pack
    // routes the registration method name into `method` and arg 0
    // into `path`, so every handler ends up with the route it was
    // declared at.
    const paths = summaries
      .map((s) => {
        const sem = s.identity.boundaryBinding?.semantics;
        return sem?.name === "rest" ? sem.path : null;
      })
      .filter((p): p is string => p !== null)
      .sort();
    expect(paths).toEqual([
      "/defaults",
      "/lookup/:id",
      "/me",
      "/moved",
      "/old-profile",
      "/users/:id",
    ]);
  });

  it("maps positional params (request, reply) to framework roles", () => {
    const main = summaries.find((s) => s.transitions.length === 4);
    expect(main).toBeDefined();
    const roles = main?.inputs
      .filter((i) => i.type === "parameter")
      .map((i) => (i.type === "parameter" ? i.role : null));
    expect(roles).toEqual(["request", "reply"]);
  });

  it("assembles the /users/:id guard chain into four response transitions", () => {
    const main = summaries.find((s) => s.transitions.length === 4);
    expect(main).toBeDefined();

    // Branch order:
    //   1. !id                       → reply.code(400).send(...)   → 400
    //   2. !user                     → reply.code(404).send(...)   → 404
    //   3. user.role === "admin"     → reply.send(...)             → 200 (default)
    //   4. default                   → reply.send(user)            → 200 (default)
    const statusCodes = main?.transitions.map((t) =>
      t.output.type === "response" ? t.output.statusCode : "not-response",
    );
    expect(statusCodes).toEqual([
      { type: "literal", value: 400 },
      { type: "literal", value: 404 },
      { type: "literal", value: 200 },
      { type: "literal", value: 200 },
    ]);

    expect(main?.transitions.map((t) => t.isDefault)).toEqual([
      false,
      false,
      false,
      true,
    ]);

    if (!main) {
      throw new Error("main summary missing");
    }
    for (const t of main.transitions) {
      expect(t.output.type).toBe("response");
    }
  });

  it("redirect(url) → 1-arg form falls back to default 302", () => {
    const oneArg = summaries.find((s) => {
      if (s.transitions.length !== 1) {
        return false;
      }
      const out = s.transitions[0].output;
      return (
        out.type === "response" &&
        out.statusCode?.type === "literal" &&
        out.statusCode.value === 302
      );
    });
    expect(oneArg).toBeDefined();
  });

  it("redirect(N, url) → 2-arg form extracts the status code from arg 0", () => {
    const twoArg = summaries
      .filter((s) => s.transitions.length === 1)
      .find((s) => {
        const out = s.transitions[0].output;
        return (
          out.type === "response" &&
          out.statusCode?.type === "literal" &&
          out.statusCode.value === 301
        );
      });
    expect(twoArg).toBeDefined();
  });

  it("has no unhandled-case gaps when there is no contract", () => {
    for (const s of summaries) {
      expect(s.gaps.filter((g) => g.type === "unhandledCase")).toEqual([]);
    }
  });

  it("matches bare returns as 200 responses without double-firing on `return reply.send(...)`", () => {
    // /me has three transitions: 401 (early return reply.code(401).send(...)),
    // 404 (early return reply.code(404).send(...)), and a default 200 from
    // bare `return user`. The two `return reply.code(...).send(...)` paths
    // must each produce exactly ONE response transition: the inner
    // parameterMethodCall: not also a second from the wrapping return.
    const meHandler = summaries.find((s) => s.transitions.length === 3);
    expect(meHandler).toBeDefined();
    if (!meHandler) {
      throw new Error("/me handler not found");
    }
    const statuses = meHandler.transitions.map((t) =>
      t.output.type === "response" && t.output.statusCode?.type === "literal"
        ? t.output.statusCode.value
        : null,
    );
    expect(statuses.sort()).toEqual([200, 401, 404]);
    // The 200 default-branch transition should get a body shape worked out
    // from the returned identifier (`user`).
    const defaultTxn = meHandler.transitions.find((t) => t.isDefault);
    expect(defaultTxn?.output.type).toBe("response");
    if (defaultTxn?.output.type !== "response") {
      return;
    }
    expect(defaultTxn.output.statusCode).toEqual({
      type: "literal",
      value: 200,
    });
    expect(defaultTxn.output.body).not.toBeNull();
  });

  it("matches `return await db.find(id)` as a 200 response (not excluded by the call-return guard)", () => {
    // /lookup/:id has two transitions:
    //   1. !id                      → reply.code(400).send(...)        → 400
    //   2. default                  → return await db.findById(id)     → 200
    // The trailing `return await db.findById(id)` must NOT be skipped
    // by `excludeCallReturns`. That guard exists to suppress the
    // `return reply.X(...)` double-fire: calls on parameters that the
    // parameterMethodCall matcher already captures. A free call on a
    // non-parameter (`db.findById`) should fall through to the
    // returnStatement matcher and produce a 200 response.
    const lookup = summaries.find((s) => {
      if (s.transitions.length !== 2) {
        return false;
      }
      const statuses = s.transitions
        .map((t) =>
          t.output.type === "response" &&
          t.output.statusCode?.type === "literal"
            ? t.output.statusCode.value
            : null,
        )
        .sort();
      return statuses[0] === 200 && statuses[1] === 400;
    });
    expect(lookup).toBeDefined();
    const defaultTxn = lookup?.transitions.find((t) => t.isDefault);
    expect(defaultTxn?.output.type).toBe("response");
    if (defaultTxn?.output.type !== "response") {
      return;
    }
    expect(defaultTxn.output.statusCode).toEqual({
      type: "literal",
      value: 200,
    });
  });

  it("matches bare object-literal returns and surfaces the literal shape", () => {
    // /defaults returns an inline `{ theme, locale }`. The returnStatement
    // match should fire and the body should reflect the object literal.
    const defaultsHandler = summaries.find((s) => {
      const t = s.transitions[0];
      if (s.transitions.length !== 1 || t.output.type !== "response") {
        return false;
      }
      const body = t.output.body;
      if (body === null || body.type !== "record") {
        return false;
      }
      return "theme" in body.properties && "locale" in body.properties;
    });
    expect(defaultsHandler).toBeDefined();
  });
});

describe("fastifyFramework: a code set before the reply is sent", () => {
  it("sends the code set on a line of its own from reply.send and from a returned value", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "app.ts",
      `
        import Fastify from "fastify";
        const app = Fastify();
        app.get("/send", async (request, reply) => {
          reply.code(404);
          return reply.send({ missing: true });
        });
        app.get("/returned", async (request, reply) => {
          reply.status(201);
          return { created: true };
        });
        app.get("/property", async (request, reply) => {
          reply.statusCode = 202;
          return reply.send({ accepted: true });
        });
      `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fastifyFramework()],
    });
    const summaries = await adapter.extractAll();
    const statuses = summaries.map((s) =>
      s.transitions.map((t) =>
        t.output.type === "response" && t.output.statusCode?.type === "literal"
          ? t.output.statusCode.value
          : null,
      ),
    );
    expect(statuses).toEqual([[404], [201], [202]]);
  });
});

describe("fastifyFramework: a project function the handler hands the reply to", () => {
  it("reads the function's reply before the catch-all return takes the call as a 200", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "app.ts",
      `
        import Fastify from "fastify";
        function notFound(reply: any) {
          return reply.code(404).send({ error: "not found" });
        }
        const app = Fastify();
        app.get("/missing", async (request, reply) => {
          return notFound(reply);
        });
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [fastifyFramework()],
    }).extractAll();
    const route = summaries.filter((one) => one.kind === "handler");
    expect(
      route.flatMap((one) =>
        one.transitions.map((t) =>
          t.output.type === "response" &&
          t.output.statusCode?.type === "literal"
            ? t.output.statusCode.value
            : null,
        ),
      ),
    ).toEqual([404]);
  });
});

describe("fastifyFramework: however a file loads Fastify", () => {
  it.each([
    ['import server from "fastify";', "server()"],
    ['import { fastify } from "fastify";', "fastify()"],
    ['const Fastify = require("fastify");', "Fastify({ logger: true })"],
    ['const server = require("fastify");', "server()"],
    ['const lib = require("fastify");', "lib.fastify()"],
    ["", 'require("fastify")()'],
    ["", 'require("fastify").fastify()'],
  ])("reads a route after %s with an app from %s", async (load, made) => {
    expect(
      Object.keys(
        await routesIn(`${load}
          const app = ${made};
          app.get("/a", async (request, reply) => reply.send({}));`),
      ),
    ).toEqual(["/a"]);
  });
});

/** What each route sends, by path: its statuses, with the text of one suss didn't read, and its confidence. */
async function routesIn(
  app: string,
): Promise<Record<string, { statuses: unknown[]; level: string }>> {
  const project = createTestProject();
  project.createSourceFile("app.ts", app);
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [fastifyFramework()],
  }).extractAll();
  return Object.fromEntries(
    summaries.flatMap((one) => {
      const semantics = one.identity.boundaryBinding?.semantics;
      if (semantics?.name !== "rest") {
        return [];
      }
      const statuses = one.transitions.flatMap((t) => {
        const status =
          t.output.type === "response" ? t.output.statusCode : null;
        if (status?.type === "literal") {
          return [status.value];
        }
        return status !== null && "sourceText" in status
          ? [status.sourceText]
          : [];
      });
      return [[semantics.path, { statuses, level: one.confidence.level }]];
    }),
  );
}

describe("fastifyFramework: a reply sent somewhere else", () => {
  it("keeps only the 401 on a guarded path that returns the reply after sending", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "app.ts",
      `
        import Fastify from "fastify";
        const app = Fastify();
        app.get("/guarded", async (request, reply) => {
          if (!request.headers.authorization) {
            reply.code(401).send({ error: "auth" });
            return reply;
          }
          return { ok: true };
        });
      `,
    );
    const [route] = await createTypeScriptAdapter({
      project,
      frameworks: [fastifyFramework()],
    }).extractAll();
    expect(
      route?.transitions.map((t) => [
        t.output.type === "response" && t.output.statusCode?.type === "literal"
          ? t.output.statusCode.value
          : null,
        t.output.type === "response" ? t.output.body?.type : null,
        t.conditions.length,
      ]),
    ).toEqual([
      [401, "record", 1],
      [200, "record", 1],
    ]);
    expect(route?.confidence.level).toBe("high");
  });

  it("adds nothing for a reply returned or awaited after a send", async () => {
    const routes = await routesIn(`
      import Fastify from "fastify";
      const app = Fastify();
      app.get("/returned", async (request, reply) => {
        reply.code(404).send({ error: "missing" });
        return reply;
      });
      app.get("/returned-await", async (request, reply) => {
        reply.code(409).send({ error: "taken" });
        return await reply;
      });
      app.get("/awaited", async (request, reply) => {
        reply.code(202).send({ queued: true });
        await reply;
      });
    `);
    expect(routes).toEqual({
      "/returned": { statuses: [404], level: "high" },
      "/returned-await": { statuses: [409], level: "high" },
      "/awaited": { statuses: [202], level: "high" },
    });
  });

  it("reads the sends in a callback before the reply is returned", async () => {
    const routes = await routesIn(`
      import { readFile } from "node:fs";
      import Fastify from "fastify";
      const app = Fastify();
      app.get("/file", async (request, reply) => {
        readFile("a.txt", (err, data) => {
          if (err) {
            reply.code(500).send({ error: "read" });
            return;
          }
          reply.send(data);
        });
        return reply;
      });
    `);
    expect(routes["/file"]).toEqual({ statuses: [500, 200], level: "high" });
  });

  it("leaves the response unread where the reply goes out elsewhere and nothing was sent", async () => {
    const routes = await routesIn(`
      import Fastify from "fastify";
      const app = Fastify();
      app.get("/returned", async (request, reply) => {
        return reply;
      });
      app.get("/awaited", async (request, reply) => {
        await reply;
      });
      app.get("/hijacked", async (request, reply) => {
        reply.hijack();
      });
      app.get("/marked-sent", async (request, reply) => {
        reply.sent = true;
      });
    `);
    expect(routes).toEqual({
      "/returned": { statuses: ["reply"], level: "low" },
      "/awaited": { statuses: ["await reply"], level: "low" },
      "/hijacked": { statuses: ["reply.hijack()"], level: "low" },
      "/marked-sent": { statuses: ["reply.sent = true"], level: "low" },
    });
  });

  it("reads a send through reply.raw after the handler takes the reply over", async () => {
    const routes = await routesIn(`
      import Fastify from "fastify";
      const app = Fastify();
      app.get("/hijacked", async (request, reply) => {
        reply.hijack();
        reply.raw.end("done");
      });
      app.get("/marked-sent", async (request, reply) => {
        reply.sent = true;
        reply.raw.writeHead(201);
        reply.raw.end("made");
      });
    `);
    expect(routes).toEqual({
      "/hijacked": { statuses: [200], level: "high" },
      "/marked-sent": { statuses: [201], level: "high" },
    });
  });

  it("reads a stream piped into reply.raw, and leaves the response unread where a library takes it", async () => {
    const routes = await routesIn(`
      import { pipeline } from "node:stream/promises";
      import Fastify from "fastify";
      declare const source: NodeJS.ReadableStream;
      declare function someLibrary(req: unknown, res: unknown): void;
      const app = Fastify();
      app.get("/piped", async (request, reply) => {
        source.pipe(reply.raw);
      });
      app.get("/pipeline", async (request, reply) => {
        await pipeline(source, reply.raw);
      });
      app.get("/library", async (request, reply) => {
        someLibrary(request.raw, reply.raw);
      });
    `);
    expect(routes).toEqual({
      "/piped": { statuses: [200], level: "high" },
      "/pipeline": { statuses: [200], level: "high" },
      "/library": {
        statuses: ["someLibrary(request.raw, reply.raw)"],
        level: "low",
      },
    });
  });

  it("reads a project function handed reply.raw with Node's own response methods", async () => {
    const routes = await routesIn(`
      import Fastify from "fastify";
      function made(res: any) {
        res.statusCode = 201;
        res.end("made");
      }
      const app = Fastify();
      app.get("/made", async (request, reply) => {
        made(reply.raw);
      });
    `);
    expect(routes["/made"]).toEqual({ statuses: [201], level: "high" });
  });

  it("keeps one status for the reply and reply.raw, as Fastify's code writes reply.raw.statusCode", async () => {
    const routes = await routesIn(`
      import Fastify from "fastify";
      const app = Fastify();
      app.get("/code-then-raw", async (request, reply) => {
        reply.code(201);
        reply.raw.end();
      });
      app.get("/raw-then-send", async (request, reply) => {
        reply.raw.statusCode = 404;
        return reply.send({ error: "missing" });
      });
    `);
    expect(routes).toEqual({
      "/code-then-raw": { statuses: [201], level: "high" },
      "/raw-then-send": { statuses: [404], level: "high" },
    });
  });
});

describe("fastifyFramework: the calls suss doesn't read", () => {
  async function run(files: Record<string, string>): Promise<{
    routes: BehavioralSummary[];
    unread: string[];
  }> {
    const project = createTestProject();
    const { "package.json": manifest = "{}", ...sources } = files;
    project.getFileSystem().writeFileSync("/shop/package.json", manifest);
    for (const [name, text] of Object.entries(sources)) {
      project.createSourceFile(`/shop/src/${name}`, text);
    }
    let unread: string[] = [];
    const summaries = await createTypeScriptAdapter({
      project,
      projectRoot: "/shop",
      frameworks: [fastifyFramework()],
      onRunUnread: ({ registrationsUnread }) => {
        unread = registrationsUnread.map(
          ({ written, file, line }) => `${written} ${file}:${line}`,
        );
      },
    }).extractAll();
    return {
      routes: summaries.filter(
        (one) => one.identity.boundaryBinding?.semantics.name === "rest",
      ),
      unread,
    };
  }

  const gapsOf = (route: BehavioralSummary | undefined): string[] =>
    (route?.gaps ?? []).map((gap) => gap.description);

  const ORDERS = `
    import type { FastifyInstance } from "fastify";
    export async function orders(app: FastifyInstance) {
      app.get("/:id", async () => ({ ok: true }));
    }
  `;

  it("lists each plugin and hook it couldn't follow, with its file and line", async () => {
    const { routes, unread } = await run({
      "orders.ts": ORDERS,
      "app.ts": `import Fastify from "fastify";
import { orders } from "./orders.js";
const app = Fastify({ logger: true });
app.addHook("preHandler", async (request, reply) => reply.code(401).send({}));
app.addHook("preHandler", app.authenticate);
app.addHook("onClose", app.closeStore);
app.get("/health", async () => ({ ok: true }));
app.route({ method: "GET", url: "/users", handler: async () => [] });
app.register(orders, { prefix: "/v1/orders" });
app.setErrorHandler((error, request, reply) => reply.code(500).send({}));
app.register(import("@fastify/cors"));
app.register(async (inner) => {
  inner.addHook("onRequest", app.authenticate);
});
app.log.info("up");
app.listen({ port: 3000 });
`,
    });

    expect(routes).toHaveLength(3);
    expect([...unread].sort()).toEqual([
      'app.addHook("preHandler") /shop/src/app.ts:5',
      "app.register /shop/src/app.ts:11",
      "app.setErrorHandler /shop/src/app.ts:10",
      'inner.addHook("onRequest") /shop/src/app.ts:13',
    ]);
  });

  it.each([
    [
      "chained on the constructor",
      "const app = Fastify().withTypeProvider<Zod>();",
    ],
    [
      "called on the app",
      "const plain = Fastify(); const app = plain.withTypeProvider<Zod>();",
    ],
    [
      "called after another method",
      "const app = Fastify().withTypeProvider<Zod>().withTypeProvider<Zod>();",
    ],
  ])(
    "reads the routes of an app whose type provider is %s",
    async (_form, built) => {
      const { routes, unread } = await run({
        "orders.ts": ORDERS,
        "app.ts": `import Fastify from "fastify";
import { orders } from "./orders.js";
type Zod = any;
${built}
app.get("/health", async () => ({ ok: true }));
app.withTypeProvider<Zod>().post("/orders", async () => ({ ok: true }));
app.register(orders, { prefix: "/v1/orders" });
`,
      });

      expect(
        routes.map((route) => route.identity.boundaryBinding?.semantics),
      ).toMatchObject([
        { method: "GET", path: "/health" },
        { method: "POST", path: "/orders" },
        { method: "GET", path: "/v1/orders/:id" },
      ]);
      expect(unread).toEqual([]);
    },
  );

  it("reads routes in another file that imports such an app", async () => {
    const { routes } = await run({
      "app.ts": `import Fastify from "fastify";
export const app = Fastify().withTypeProvider<any>();
`,
      "routes.ts": `import type { FastifyInstance } from "fastify";
import { app } from "./app.js";
app.get("/health", async () => ({ ok: true }));
`,
    });

    expect(routes).toHaveLength(1);
  });

  it("leaves out a plugin of a package that adds no route", async () => {
    const { unread } = await run({
      "package.json": JSON.stringify({
        dependencies: { "@fastify/helmet": "13.0.0", "shop-pay": "1.0.0" },
      }),
      "app.ts": `import Fastify from "fastify";
import helmet from "@fastify/helmet";
import pay from "shop-pay";
const app = Fastify();
app.register(helmet);
app.register(pay);
`,
    });

    expect(unread).toEqual(["app.register /shop/src/app.ts:6"]);
  });

  it("lists them for an app with no route of its own", async () => {
    const { routes, unread } = await run({
      "app.ts": `import { fastify } from "fastify";
import autoload from "@fastify/autoload";
export function build() {
  const app = fastify();
  app.register(autoload, { dir: "plugins" });
  return app;
}
`,
    });

    expect(routes).toEqual([]);
    expect(unread).toEqual(["app.register /shop/src/app.ts:5"]);
  });

  it("says on each route that a hook on its app may respond first", async () => {
    const { routes } = await run({
      "app.ts": `import Fastify from "fastify";
const app = Fastify();
const other = Fastify();
const event = process.env.EVENT;
app.get("/a", async () => ({ ok: true }));
other.get("/b", async () => ({ ok: true }));
app.addHook("onRequest", app.authenticate);
app.addHook("onResponse", app.record);
app.addHook(event as any, async () => {});
`,
    });

    const says =
      "registers a hook that may change what this route sends, and suss couldn't read it. Any response it sends is missing from this summary";
    expect(gapsOf(routes[0])).toEqual([
      `The call to app.addHook("onRequest") at app.ts:7 ${says}`,
      `The call to app.addHook(event as any) at app.ts:9 ${says}`,
    ]);
    expect(gapsOf(routes[1])).toEqual([]);
  });

  it("doesn't list anything for an app whose every route it reads", async () => {
    const { routes, unread } = await run({
      "app.ts": `import Fastify from "fastify";
const app = Fastify();
app.decorate("store", new Map());
app.get("/a", async () => ({ ok: true }));
await app.ready();
await app.listen({ port: 3000 });
`,
    });

    expect(unread).toEqual([]);
    expect(routes.map(gapsOf)).toEqual([[]]);
  });
});
