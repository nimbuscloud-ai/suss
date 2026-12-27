import path from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { readHttpMetadata, readWrapperMetadata } from "@suss/behavioral-ir";
import { createFixtureProject, createTestProject } from "@suss/test-project";

import { honoFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../fixtures/hono/api.ts",
);

describe("honoFramework", () => {
  it("registers routes off a constructed app", () => {
    const pack = honoFramework();
    expect(pack.name).toBe("hono");
    expect(pack.protocol).toBe("http");
    // Two import sources times the verb list, plus app.openapi.
    // Two spreads of two call patterns each, plus the loop pattern
    // each spread of httpRouteDiscovery emits, the zod-openapi
    // registration, and one wrapper pattern per app per wrapper shape.
    expect(pack.discovery).toHaveLength(13);
    expect(pack.discovery[0]?.requiresImport).toEqual(["hono"]);
  });

  it("reads the context at parameter 0, not a response object at 1", () => {
    // Express hands the handler a response object as its second
    // parameter; Hono hands one context as its first and the handler
    // returns from it. Reading position 1 here would find nothing.
    const responses = honoFramework().terminals.filter(
      (t) => t.match.type === "parameterMethodCall",
    );
    expect(responses.length).toBeGreaterThan(0);
    for (const terminal of responses) {
      expect(
        terminal.match.type === "parameterMethodCall"
          ? terminal.match.parameterPosition
          : null,
      ).toBe(0);
    }
  });
});

describe("honoFramework: extraction", () => {
  let summaries: BehavioralSummary[];

  beforeAll(async () => {
    const adapter = createTypeScriptAdapter({
      frameworks: [honoFramework()],
      cacheDir: null,
    });
    adapter.tsProject.addSourceFileAtPath(FIXTURE);
    summaries = await adapter.extractAll();
  });

  function boundary(method: string, routePath: string) {
    return summaries.find((s) => {
      const semantics = s.identity.boundaryBinding?.semantics;
      return (
        semantics?.name === "rest" &&
        semantics.method === method &&
        semantics.path === routePath
      );
    });
  }

  function statuses(summary: BehavioralSummary | undefined): unknown[] {
    return (summary?.transitions ?? [])
      .map((t) => (t.output.type === "response" ? t.output.statusCode : null))
      .map((code) => (code?.type === "literal" ? code.value : code?.type))
      .sort();
  }

  it("finds every registered route", () => {
    expect(boundary("GET", "/users/:id")).toBeDefined();
    expect(boundary("POST", "/users")).toBeDefined();
    expect(boundary("GET", "/legacy/:id")).toBeDefined();
  });

  it("reads each guard's status from the second argument", () => {
    expect(statuses(boundary("GET", "/users/:id"))).toEqual([200, 404, 410]);
  });

  it("defaults to 200 when the handler passes no status", () => {
    const ok = boundary("GET", "/users/:id")?.transitions.find(
      (t) =>
        t.output.type === "response" &&
        t.output.statusCode?.type === "literal" &&
        t.output.statusCode.value === 200,
    );
    const body = ok?.output.type === "response" ? ok.output.body : null;
    expect(
      Object.keys((body as { properties?: object })?.properties ?? {}),
    ).toEqual(expect.arrayContaining(["id", "name"]));
  });

  it("reads a text response and its status", () => {
    expect(statuses(boundary("POST", "/users"))).toEqual([201, 400]);
  });

  it("does not read a status off a class the map never names", () => {
    const retries = boundary("POST", "/users/:id/retries");
    expect(statuses(retries)).not.toContain(503);
  });

  it("reads the status off HTTPException's first argument", () => {
    const del = boundary("DELETE", "/users/:id");
    expect(statuses(del)).toContain(404);
  });

  it("gives a redirect Hono's default status", () => {
    expect(statuses(boundary("GET", "/legacy/:id"))).toEqual([302]);
  });
});

describe("honoFramework, a response a package's function builds", () => {
  it("keeps the path to it, with its calls, and leaves its status unread", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        import { render } from "a-renderer";
        const app = new Hono();
        app.get("/orders", async (c) => {
          const found = await fetch("https://orders.example.com/all");
          if (!found.ok) {
            return c.json({ error: "orders" }, 502);
          }
          const listed = await fetch("https://prices.example.com/all");
          return render(listed);
        });
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [honoFramework()],
      cacheDir: null,
    }).extractAll();
    const route = summaries.find((s) => s.kind === "handler");

    expect(
      route?.transitions.map(({ output, effects }) => ({
        status: output.type === "response" ? output.statusCode : null,
        calls: effects.flatMap((one) =>
          one.type === "invocation" ? [one.callee] : [],
        ),
      })),
    ).toEqual([
      { status: { type: "literal", value: 502 }, calls: ["fetch"] },
      {
        status: { type: "unresolved", sourceText: "render(listed)" },
        calls: ["fetch", "fetch", "render"],
      },
    ]);
    expect(route?.gaps.map(({ type }) => type)).toContain("unreadOutcome");
  });
});

describe("honoFramework \u2014 zod-openapi registration", () => {
  const dir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../fixtures/hono-openapi",
  );

  let summaries: BehavioralSummary[];
  beforeAll(async () => {
    const project = createFixtureProject(dir, "*.ts");
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [honoFramework()],
    });
    summaries = await adapter.extractAll();
  }, 90_000);

  // The read route is registered through a cast, which the resolution store
  // used to return null for, and the route was lost entirely.
  it("reads the route off the contract object the registration names", () => {
    const routes = summaries
      .map((s) => s.identity.boundaryBinding)
      .filter((b) => b?.semantics.name === "rest")
      .map((b) =>
        b?.semantics.name === "rest"
          ? `${b.semantics.method} ${b.semantics.path}`
          : "",
      )
      .sort();
    expect(routes).toEqual([
      "GET /v1/tenants/{tenantId}",
      "POST /v1/tenants/{tenantId}/provision",
    ]);
  });

  it("reads both outcomes of the provision handler", () => {
    const provision = summaries.find(
      (s) =>
        s.identity.boundaryBinding?.semantics.name === "rest" &&
        s.identity.boundaryBinding.semantics.method === "POST",
    );
    const statuses = provision?.transitions
      .map((t) =>
        t.output.type === "response" && t.output.statusCode?.type === "literal"
          ? t.output.statusCode.value
          : null,
      )
      .sort();
    expect(statuses).toEqual([200, 409]);
  });

  it("reads the declared responses off the registered route object", () => {
    const provision = summaries.find(
      (s) =>
        s.identity.boundaryBinding?.semantics.name === "rest" &&
        s.identity.boundaryBinding.semantics.method === "POST",
    );
    const declared =
      provision === undefined
        ? undefined
        : readHttpMetadata(provision)?.declaredContract;
    expect(declared?.provenance).toBe("independent");
    expect(declared?.responses.map((r) => r.statusCode)).toEqual([200]);
  });

  it("reads the declaration through the cast the read route arrives behind", () => {
    const read = summaries.find(
      (s) =>
        s.identity.boundaryBinding?.semantics.name === "rest" &&
        s.identity.boundaryBinding.semantics.method === "GET",
    );
    const declared =
      read === undefined ? undefined : readHttpMetadata(read)?.declaredContract;
    expect(declared?.responses.map((r) => r.statusCode)).toEqual([200]);
  });
});

describe("honoFramework, an optional parameter", () => {
  it("keeps the ? so the route serves the path with and without it", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        const app = new Hono();
        app.get("/receipts/:id/:format?", (c) => c.json({ ok: true }));
      `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [honoFramework()],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();
    const paths = summaries.map((s) => {
      const sem = s.identity.boundaryBinding?.semantics;
      return sem?.name === "rest" ? sem.path : null;
    });
    expect(paths).toEqual(["/receipts/:id/:format?"]);
  });
});

describe("honoFramework, a path or a method suss can't read", () => {
  it("lists the route with the parts it read and a gap", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        import { OpenAPIHono } from "@hono/zod-openapi";
        import { PATHS, reports } from "@shop/paths";
        const app = new Hono();
        app.get(PATHS.films, (c) => c.json([]));
        app.all(PATHS.shows, (c) => c.json([]));
        const api = new OpenAPIHono();
        api.openapi(reports, (c) => c.json([]));
        api.openapi({ method: "post", path: PATHS.tides, responses: {} }, (c) => c.json([]));
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [honoFramework()],
      cacheDir: null,
    }).extractAll();
    const routes = summaries.map((one) => {
      const semantics = one.identity.boundaryBinding?.semantics;
      const at = semantics?.name === "rest" ? semantics : null;
      return [at?.method, at?.path, ...one.gaps.map((gap) => gap.description)];
    });
    expect(routes).toEqual([
      ["GET", null, expect.stringContaining("the path this route")],
      ["*", null, expect.stringContaining("the path this route")],
      [null, null, expect.stringContaining("the method and path this route")],
      ["POST", null, expect.stringContaining("the path this route")],
    ]);
  });
});

describe("honoFramework, app.route mount prefix", () => {
  it("composes a sub-app's mount prefix into its routes, across a file boundary", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/ordersApp.ts",
      `
        import { Hono } from "hono";
        export const ordersApp = new Hono();
        ordersApp.get("/_health", (c) => c.json({ ok: true }));
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        import { ordersApp } from "./ordersApp";
        const app = new Hono();
        app.route("/api/orders", ordersApp);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [honoFramework()],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    const paths = summaries
      .map((s) => s.identity.boundaryBinding?.semantics)
      .filter(
        (sem): sem is Extract<typeof sem, { name: "rest" }> =>
          sem?.name === "rest",
      )
      .map((sem) => sem.path);
    expect(paths).toEqual(["/api/orders/_health"]);
  });

  it("leaves the path alone when the mount can't be resolved", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        declare function pickSubApp(): unknown;
        const app = new Hono();
        const ordersApp = new Hono();
        ordersApp.get("/_health", (c) => c.json({ ok: true }));
        app.route("/api/orders", pickSubApp());
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [honoFramework()],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    const paths = summaries
      .map((s) => s.identity.boundaryBinding?.semantics)
      .filter(
        (sem): sem is Extract<typeof sem, { name: "rest" }> =>
          sem?.name === "rest",
      )
      .map((sem) => sem.path);
    expect(paths).toEqual(["/_health"]);
  });

  it("composes a mount prefix into a route on a sub-app a project wrapper builds", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/subApps.ts",
      `
        import { Hono } from "hono";
        export function buildOrdersApp() {
          return new Hono();
        }
      `,
    );
    project.createSourceFile(
      "/ordersApp.ts",
      `
        import { buildOrdersApp } from "./subApps";
        export const ordersApp = buildOrdersApp();
        ordersApp.get("/_health", (c) => c.json({ ok: true }));
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        import { ordersApp } from "./ordersApp";
        const app = new Hono();
        app.route("/api/orders", ordersApp);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [honoFramework()],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    const paths = summaries
      .map((s) => s.identity.boundaryBinding?.semantics)
      .filter(
        (sem): sem is Extract<typeof sem, { name: "rest" }> =>
          sem?.name === "rest",
      )
      .map((sem) => sem.path);
    expect(paths).toEqual(["/api/orders/_health"]);
  });
});

/** The routes and the middleware each one runs, for a sub-app at `/files` and its `routes`. */
async function mountedRoutes(
  routes: string,
  mounts = `app.route("/files", files);`,
): Promise<string[]> {
  const project = createTestProject();
  project.createSourceFile(
    "/app.ts",
    `
      import { Hono } from "hono";
      const app = new Hono();
      const files = new Hono();
      const check = async (c, next) => { await next(); };
      const send = (c) => c.json({ ok: true });
      ${routes}
      ${mounts}
    `,
  );
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [honoFramework()],
    cacheDir: null,
  }).extractAll();
  return summaries.flatMap((summary) => {
    const semantics = summary.identity.boundaryBinding?.semantics;
    const applied = readWrapperMetadata(summary)?.applied ?? [];
    return semantics?.name === "rest"
      ? [[semantics.path, ...applied.map(({ name }) => name)].join(" ")]
      : [];
  });
}

// What Hono 4.13.28 serves for each of these when it runs.
describe("honoFramework, a path written without a slash on a sub-app", () => {
  it.each([
    ["*", "/files/*"],
    ["orders", "/files/orders"],
    [":id/lines", "/files/:id/lines"],
    ["/orders", "/files/orders"],
  ])("puts a slash before %s", async (written, path) => {
    expect(await mountedRoutes(`files.get("${written}", send);`)).toEqual([
      path,
    ]);
  });

  it("puts one before a prefix too, at every depth", async () => {
    expect(
      await mountedRoutes(
        `const outer = new Hono(); files.get("*", send);`,
        `outer.route("files", files); app.route("api", outer);`,
      ),
    ).toEqual(["/api/files/*"]);
  });

  it("runs middleware registered at a wildcard for every route on the sub-app", async () => {
    expect(
      await mountedRoutes(`
        files.use("*", check);
        files.get("/orders/recent", send);
      `),
    ).toEqual(["/files/orders/recent check"]);
  });
});

describe("honoFramework, app.use", () => {
  it("applies middleware registered without a path to every route", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        const app = new Hono();
        const requireCaller = async (c, next) => {
          if (c.req.header("authorization") === undefined) {
            return c.json({ error: "unauthorized" }, 401);
          }
          await next();
        };
        app.use(requireCaller);
        app.use("/v1/*", async (c, next) => { await next(); });
        app.get("/health", (c) => c.json({ ok: true }, 200));
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [honoFramework()],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    const health = summaries.find(
      (s) => s.identity.boundaryBinding?.semantics?.name === "rest",
    );
    const wrappers = health?.metadata?.wrappers as
      | { applied: { name: string; scope?: string }[] }
      | undefined;
    expect(wrappers?.applied).toEqual([
      { file: "/app.ts", name: "requireCaller" },
    ]);
  });

  it("reads a middleware the route lists before its handler, inside the app's own", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        const app = new Hono();
        const requireCaller = async (c, next) => {
          if (c.req.header("authorization") === undefined) {
            return c.json({ error: "unauthorized" }, 401);
          }
          await next();
        };
        app.use(async (c, next) => { await next(); });
        app.get("/health", requireCaller, (c) => c.json({ ok: true }, 200));
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [honoFramework()],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    const health = summaries.find(
      (s) => s.identity.boundaryBinding?.semantics?.name === "rest",
    );
    const wrappers = health?.metadata?.wrappers as
      | { applied: { name: string }[] }
      | undefined;
    expect(wrappers?.applied).toEqual([
      { file: "/app.ts", name: "use", line: 10 },
      { file: "/app.ts", name: "requireCaller" },
    ]);
    expect(
      health?.transitions.map((t) =>
        t.output.type === "response" && t.output.statusCode?.type === "literal"
          ? t.output.statusCode.value
          : null,
      ),
    ).toEqual([401, 200]);
  });
});

describe("honoFramework, app.onError", () => {
  /** What `GET /archive` sends, without the throw that the handler caught. */
  async function statusesWith(handled: string) {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        import { HTTPException } from "hono/http-exception";
        import { render } from "a-renderer";
        const app = new Hono();
        app.get("/archive", () => {
          throw new HTTPException(410, { message: "gone" });
        });
        app.onError((err, c) => {
          if (err instanceof HTTPException) {
            return ${handled};
          }
          return c.json({ error: "something went wrong" }, 500);
        });
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [honoFramework()],
      cacheDir: null,
    }).extractAll();
    const route = summaries.find(({ kind }) => kind === "handler");
    return route?.transitions
      .filter((one) => readWrapperMetadata(one)?.caught !== true)
      .map(({ output }) =>
        output.type === "response" ? output.statusCode : output.type,
      );
  }

  it.each(["err.getResponse()", "(err as HTTPException).getResponse()"])(
    "keeps the status of the error where the handler returns %s",
    async (own) => {
      expect(await statusesWith(own)).toEqual([
        { type: "literal", value: 410 },
      ]);
    },
  );

  it.each(["render(err)", "c.getResponse()"])(
    "doesn't keep it where the handler returns %s",
    async (other) => {
      expect(await statusesWith(other)).toEqual([
        { type: "unresolved", sourceText: other },
      ]);
    },
  );
});

describe("honoFramework, defaultHook", () => {
  it("reports the hook's 400 on every route of an OpenAPIHono app", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { OpenAPIHono } from "@hono/zod-openapi";
        const app = new OpenAPIHono({
          defaultHook: (result, c) => {
            if (!result.success) {
              return c.json({ error: "invalid" }, 400);
            }
          },
        });
        app.get("/health", (c) => c.json({ ok: true }, 200));
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [honoFramework()],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    const health = summaries.find(
      (s) => s.identity.boundaryBinding?.semantics?.name === "rest",
    );
    const wrappers = health?.metadata?.wrappers as
      | { applied: { name: string }[] }
      | undefined;
    expect(wrappers?.applied).toEqual([
      { file: "/app.ts", name: "defaultHook", line: 4 },
    ]);
    expect(
      health?.transitions.map((t) =>
        t.output.type === "response" && t.output.statusCode?.type === "literal"
          ? t.output.statusCode.value
          : null,
      ),
    ).toEqual([400, 200]);
  });
});

describe("honoFramework, c.status on a line of its own", () => {
  it("sends the status c.status set from c.json, and leaves a redirect its own", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        const app = new Hono();
        app.post("/items", (c) => {
          c.status(201);
          return c.json({ created: true });
        });
        app.get("/moved", (c) => {
          c.status(201);
          return c.redirect("/elsewhere");
        });
      `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [honoFramework()],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();
    const statuses = summaries.map((s) =>
      s.transitions.map((t) =>
        t.output.type === "response" && t.output.statusCode?.type === "literal"
          ? t.output.statusCode.value
          : null,
      ),
    );
    expect(statuses).toEqual([[201], [302]]);
  });
});

describe("honoFramework, a project function the handler hands the context to", () => {
  it("reads the response the function sends at whichever argument it takes the context", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        function notFound(message: string, c: any) {
          return c.json({ message }, 404);
        }
        const app = new Hono();
        app.get("/orders/:id", (c) => notFound("no such order", c));
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [honoFramework()],
      cacheDir: null,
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

  it.each([
    ["shorthand", "({ c }: any)", "c", "{ c, id: 1 }"],
    ["a property set to it", "({ c }: any)", "c", "{ c: c, id: 1 }"],
    ["a renamed property", "({ ctx }: any)", "ctx", "{ ctx: c }"],
    ["a property after a spread", "({ c }: any)", "c", "{ ...extra, c }"],
    ["shorthand, renamed in the function", "({ c: ctx }: any)", "ctx", "{ c }"],
    ["shorthand, beside a rest", "({ c, ...rest }: any)", "c", "{ c, id: 1 }"],
    ["shorthand, read off the whole object", "(opts: any)", "opts.c", "{ c }"],
  ])(
    "reads the context passed inside an object as %s",
    async (_form, parameter, context, passed) => {
      const project = createTestProject();
      project.createSourceFile(
        "/app.ts",
        `
        import { Hono } from "hono";
        const extra = { id: 1 };
        function notFound${parameter} {
          return ${context}.json({ error: "missing" }, 404);
        }
        const app = new Hono();
        app.get("/orders/:id", (c) => notFound(${passed}));
      `,
      );
      const summaries = await createTypeScriptAdapter({
        project,
        frameworks: [honoFramework()],
        cacheDir: null,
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
    },
  );

  // `c.status(304)` sends nothing, so that path ends unread, under the
  // last call that took the context.
  it("reads the response the function sends when the call passes the context inside an object", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        import type { Context } from "hono";
        import { readSession } from "@example/auth/session";
        import { fetchFile } from "@example/storage";

        const app = new Hono();

        app.get("/files/:id/:version/item.pdf", async (c) => {
          const { id, version } = c.req.param();
          const session = await readSession(c);
          if (!session.user) {
            return c.json({ error: "Not found" }, 404);
          }
          return await sendFile({ c, id, version, cache: "private" });
        });

        export const sendFile = async ({
          c,
          id,
          version,
          cache,
        }: {
          c: Context;
          id: string;
          version: string;
          cache: "private" | "public";
        }) => {
          const etag = id + version;
          if (c.req.header("If-None-Match") === etag) {
            return c.status(304);
          }
          const file = await fetchFile(id).catch(() => null);
          if (!file) {
            return c.json({ error: "Not found" }, 404);
          }
          c.header("ETag", etag);
          c.header("Cache-Control", cache + ", max-age=31536000, immutable");
          return c.body(file);
        };
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [honoFramework()],
      cacheDir: null,
    }).extractAll();
    const [route] = summaries.filter((one) => one.kind === "handler");
    expect(
      route?.transitions.map((t) =>
        t.output.type === "response" && t.output.statusCode?.type === "literal"
          ? t.output.statusCode.value
          : t.output.type === "response" &&
              t.output.statusCode !== null &&
              "sourceText" in t.output.statusCode
            ? t.output.statusCode.sourceText
            : null,
      ),
    ).toEqual([404, 200, 404, "readSession(c)"]);
    expect(route?.confidence.level).toBe("low");
  });
});
