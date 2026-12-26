import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import {
  type BehavioralSummary,
  readHttpMetadata,
  readWrapperMetadata,
  servingMethods,
} from "@suss/behavioral-ir";
import { createFixtureProject, createTestProject } from "@suss/test-project";

import { expressFramework } from "./index.js";

// ---------------------------------------------------------------------------
// Fixture project: adds fixtures/express/*.ts to an in-memory ts-morph project
// ---------------------------------------------------------------------------

const fixturesDir = path.resolve(__dirname, "../../../../fixtures/express");

async function runAdapter(): Promise<BehavioralSummary[]> {
  const project = createFixtureProject(fixturesDir, "*.ts");

  const adapter = createTypeScriptAdapter({
    project,
    frameworks: [expressFramework()],
  });

  return await adapter.extractAll();
}

// ---------------------------------------------------------------------------
// Structural sanity checks: cheap, catch accidental changes to exported shape
// ---------------------------------------------------------------------------

describe("expressFramework: pack shape", () => {
  it("exposes the expected discovery, terminals, and inputMapping keys", () => {
    const pack = expressFramework();
    expect(pack.name).toBe("express");
    expect(pack.languages).toEqual(["typescript", "javascript"]);
    // A registration-call pattern per routable (Router, default, Express,
    // Application), the registration-loop pattern every HTTP pack gets,
    // and one wrapper pattern per routable per wrapper shape.
    expect(pack.discovery).toHaveLength(13);
    expect(pack.contractReading).toBeUndefined();
    expect(pack.inputMapping.type).toBe("positionalParams");
  });
});

// ---------------------------------------------------------------------------
// Integration: run the adapter against the express fixture
// ---------------------------------------------------------------------------

describe("expressFramework: a handler for every method", () => {
  it("says where it reads the method, so its responses split by it", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "app.ts",
      `
        import express from "express";
        const app = express();
        app.all("/orders", (req, res) => {
          if (req.method === "POST") {
            res.status(201).json({ id: 1 });
            return;
          }
          res.json({ orders: [] });
        });
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [expressFramework()],
    }).extractAll();
    const route = summaries.find(
      (one) => one.identity.boundaryBinding?.semantics.name === "rest",
    ) as BehavioralSummary;
    const statuses = (method: string) =>
      servingMethods(route, [method]).transitions.map((t) =>
        t.output.type === "response" ? t.output.statusCode : null,
      );

    expect(statuses("POST")).toEqual([{ type: "literal", value: 201 }]);
    expect(statuses("GET")).toEqual([{ type: "literal", value: 200 }]);
  });
});

describe("expressFramework: a path built by joining strings", () => {
  const pathsOf = (summaries: BehavioralSummary[]): (string | null)[] =>
    summaries
      .map((one) => {
        const semantics = one.identity.boundaryBinding?.semantics;
        return semantics?.name === "rest" ? semantics.path : null;
      })
      .filter((one): one is string => one !== null)
      .sort();

  const extract = async (source: string): Promise<BehavioralSummary[]> => {
    const project = createTestProject();
    project.createSourceFile("app.ts", source);
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressFramework()],
    });
    return await adapter.extractAll();
  };

  it("reads a route whose path is two literals joined", async () => {
    // Every other spelling of the same value already worked: a
    // literal, a const, an import, a template. A concatenation states
    // the same path written the other way.
    const summaries = await extract(`
      import express from "express";
      const app = express();
      app.get("/users" + "/:id", (req: any, res: any) => {
        res.status(200).json({});
      });
    `);
    expect(pathsOf(summaries)).toEqual(["/users/:id"]);
  });

  it("follows a const into either side of the join", async () => {
    const summaries = await extract(`
      import express from "express";
      const app = express();
      const base = "/users";
      const P = base + "/:id";
      app.get(P, (req: any, res: any) => {
        res.status(200).json({});
      });
    `);
    expect(pathsOf(summaries)).toEqual(["/users/:id"]);
  });

  it("reads a side it cannot follow as a hole, the same as a template", async () => {
    const summaries = await extract(`
      import express from "express";
      const app = express();
      export function mount(prefix: string) {
        app.get(prefix + "/:id", (req: any, res: any) => {
          res.status(200).json({});
        });
        app.get(\`\${prefix}/:id/avatar\`, (req: any, res: any) => {
          res.status(200).json({});
        });
      }
    `);
    expect(pathsOf(summaries)).toEqual(["{prefix}/:id", "{prefix}/:id/avatar"]);
  });
});

describe("expressFramework: a route whose path it can't read", () => {
  const HANDLER = "(req: any, res: any) => { res.json([]); }";

  /** Each route the app has, as its method, path and gaps. */
  async function routesIn(app: string): Promise<unknown[]> {
    const project = createTestProject();
    project.createSourceFile(
      "app.ts",
      `
        import express, { type Express } from "express";
        import { PATHS } from "@shop/paths";
        const app = express();
        const admin = express.Router();
        app.use("/admin", admin);
        ${app}
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [expressFramework()],
    }).extractAll();
    return summaries
      .filter((one) => one.kind === "handler")
      .map((one) => {
        const semantics = one.identity.boundaryBinding?.semantics;
        const at = semantics?.name === "rest" ? semantics : null;
        return [
          at?.method,
          at?.path,
          ...one.gaps.map((gap) => gap.description),
        ];
      });
  }

  const UNREAD =
    "suss couldn't read the path this route is registered with, so it doesn't pair with anything";

  it.each([
    [
      "a constant of a package",
      `app.get(PATHS.reports, ${HANDLER});`,
      ["GET", null, UNREAD],
    ],
    [
      "a constant, on a mounted router",
      `admin.post(PATHS.reports, ${HANDLER});`,
      ["POST", null, UNREAD],
    ],
    [
      "a constant, for every method",
      `app.all(PATHS.reports, ${HANDLER});`,
      ["*", null, UNREAD],
    ],
    [
      "a list with a path it can't read",
      `app.get(["/reports", PATHS.reports], ${HANDLER});`,
      ["GET", null, UNREAD],
    ],
    [
      "a constant, through a helper",
      `function register(on: Express, path: string, handler: any) { on.put(path, handler); }
       register(app, PATHS.reports, ${HANDLER});`,
      ["PUT", null, UNREAD],
    ],
    [
      "a constant, in a loop over routes",
      `const routes = [{ method: "patch", path: PATHS.reports, handler: ${HANDLER} }];
       for (const r of routes) { app[r.method](r.path, r.handler); }`,
      ["PATCH", null, UNREAD],
    ],
  ])("lists a route with %s", async (_written, app, route) => {
    expect(await routesIn(app)).toEqual([route]);
  });

  it("lists a route on each of two routers that share a handler", async () => {
    const routes = await routesIn(`
      const list = ${HANDLER};
      app.get(PATHS.reports, list);
      admin.get(PATHS.shows, list);
    `);
    expect(routes).toEqual([
      ["GET", null, UNREAD],
      ["GET", null, UNREAD],
    ]);
  });

  it("keeps the method of a route on a receiver that is one of two apps", async () => {
    const routes = await routesIn(`
      const other = express();
      function onEither(target: Express) { target.delete("/reports", ${HANDLER}); }
      onEither(app);
      onEither(other);
    `);
    expect(routes).toEqual([
      ["DELETE", null, expect.stringContaining("2 different values")],
    ]);
  });
});

describe("expressFramework: however a file loads Express", () => {
  const routesIn = async (files: Record<string, string>): Promise<string[]> => {
    const project = createTestProject();
    for (const [name, text] of Object.entries(files)) {
      project.createSourceFile(name, text);
    }
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [expressFramework()],
    }).extractAll();
    return summaries
      .flatMap((one) => {
        const semantics = one.identity.boundaryBinding?.semantics;
        return semantics?.name === "rest"
          ? [`${semantics.method} ${semantics.path}`]
          : [];
      })
      .sort();
  };

  const handler = "(req, res) => { res.status(201).json({}); }";

  it.each([
    ['import lib from "express";', "lib()"],
    ['import { default as lib } from "express";', "lib()"],
    ['import * as lib from "express";', "lib()"],
    ['import lib from "express";', "lib.Router()"],
    ['import lib from "express"; const { Router } = lib;', "Router()"],
    ['const express = require("express");', "express()"],
    ['const lib = require("express");', "lib()"],
    ['let lib; lib = require("express");', "lib()"],
    ['const { Router: Make } = require("express");', "Make()"],
    ['const lib = require("express"); const { Router } = lib;', "Router()"],
    ['const lib = require("express"); const Make = lib.Router;', "Make()"],
    ["", 'require("express")()'],
    ["", 'require("express").Router()'],
    ["", 'require("express").default()'],
    [
      'const express_1 = __importDefault(require("express"));',
      "(0, express_1.default)()",
    ],
    ['const lib = __importStar(require("express"));', "lib.Router()"],
  ])("reads a route after %s with an app from %s", async (load, made) => {
    expect(
      await routesIn({
        "/forms/app.js": `${load}\nconst app = ${made};\napp.get("/a", ${handler});`,
      }),
    ).toEqual(["GET /a"]);
  });

  it("reads a route in a TypeScript file that uses import = require", async () => {
    expect(
      await routesIn({
        "/equals/app.ts": `import lib = require("express");\nconst app = lib();\napp.get("/a", ${handler});`,
      }),
    ).toEqual(["GET /a"]);
  });

  it("puts a router's routes under the path that mounts it, required in place or through a variable", async () => {
    const router = (path: string): string =>
      `const router = require("express").Router();\nrouter.get("${path}", ${handler});\nmodule.exports = router;`;
    expect(
      await routesIn({
        "/mounts/direct.js": router("/one"),
        "/mounts/named.js": router("/two"),
        "/mounts/app.js": `
          const express = require("express");
          const named = require("./named");
          const app = express();
          app.use("/direct", require("./direct"));
          app.use("/named", named);
        `,
      }),
    ).toEqual(["GET /direct/one", "GET /named/two"]);
  });

  it.each([
    `exports.list = ${handler};\nrouter.get("/a", exports.list);`,
    `exports["list"] = ${handler};\nrouter.get("/a", exports["list"]);`,
    `module.exports.list = ${handler};\nrouter.get("/a", module.exports.list);`,
    `module.exports.list = ${handler};\nrouter.get("/a", exports.list);`,
    `module.exports = { list: ${handler} };\nrouter.get("/a", module.exports.list);`,
    `const list = exports.list = ${handler};\nrouter.get("/a", list);`,
    `exports.list = ${handler};\nrouter.get("/a", exports.list);\nmodule.exports = router;`,
  ])(
    "reads a handler the file takes back off its exports: %s",
    async (code) => {
      const router = `const router = require("express").Router();\n${code}`;

      expect(await routesIn({ "/own/list.js": router })).toEqual(["GET /a"]);
    },
  );

  it("reads no route from a handler that left the exports before the call", async () => {
    expect(
      await routesIn({
        "/own/gone.js": `const router = require("express").Router();\nexports.list = ${handler};\nmodule.exports = { router };\nrouter.get("/a", module.exports.list);`,
      }),
    ).toEqual([]);
  });

  it.each([
    [
      "a project file called express",
      {
        "/own/express.js": "module.exports = () => ({ get() {} });",
        "/own/app.js": `const express = require("./express");\nconst app = express();\napp.get("/a", ${handler});`,
      },
    ],
    [
      "a project function called require",
      {
        "/fn/app.js": `function require(name) { return () => ({ get() {} }); }\nconst express = require("express");\nconst app = express();\napp.get("/a", ${handler});`,
      },
    ],
  ])("reads no route from %s", async (_name, files) => {
    expect(await routesIn(files as Record<string, string>)).toEqual([]);
  });
});

describe("expressFramework: the less common verbs", () => {
  it("reads a route registered with search, head or options", async () => {
    // A batch-read API registers `router.search('/', ...)` beside its
    // GET, and a project that skipped those lost one route per
    // collection.
    const project = createTestProject();
    project.createSourceFile(
      "app.ts",
      `
      import express from "express";
      const app = express();
      app.search("/items", (req: any, res: any) => { res.status(200).json([]); });
      app.head("/items", (req: any, res: any) => { res.status(200).end(); });
      app.options("/items", (req: any, res: any) => { res.status(204).end(); });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressFramework()],
    });
    const summaries = await adapter.extractAll();
    const methods = summaries
      .map((one) => {
        const semantics = one.identity.boundaryBinding?.semantics;
        return semantics?.name === "rest" ? semantics.method : null;
      })
      .sort();
    expect(methods).toEqual(["HEAD", "OPTIONS", "SEARCH"]);
  });
});

describe("expressFramework: response chains", () => {
  const extract = async (source: string): Promise<BehavioralSummary[]> => {
    const project = createTestProject();
    project.createSourceFile("app.ts", source);
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressFramework()],
    });
    return await adapter.extractAll();
  };

  const statusesOf = (summary: BehavioralSummary | undefined): unknown[] =>
    (summary?.transitions ?? []).map((t) =>
      t.output.type === "response" ? t.output.statusCode : t.output.type,
    );

  it("reads res.end() with and without a status", async () => {
    const summaries = await extract(`
      import express from "express";
      const app = express();
      app.delete("/items/:id", (req: any, res: any) => {
        if (!req.params.id) {
          res.status(400).end();
          return;
        }
        res.end();
      });
    `);
    expect(statusesOf(summaries[0])).toEqual([
      { type: "literal", value: 400 },
      { type: "literal", value: 200 },
    ]);
  });

  it("reads a status and body through a header set inside the chain", async () => {
    const summaries = await extract(`
      import express from "express";
      const app = express();
      app.post("/items", (req: any, res: any) => {
        if (req.body.dryRun) {
          res.set("Cache-Control", "no-store").status(202).json({ queued: true });
          return;
        }
        if (req.body.legacy) {
          res.type("json").send({ id: 1 });
          return;
        }
        res.status(201).location("/items/1").json({ id: 1 });
      });
    `);
    expect(statusesOf(summaries[0])).toEqual([
      { type: "literal", value: 202 },
      { type: "literal", value: 200 },
      { type: "literal", value: 201 },
    ]);
  });

  it("reads the response a helper writes to the res it was handed", async () => {
    const summaries = await extract(`
      import express from "express";
      const app = express();
      function sendError(res: any, status: number, message: string) {
        return res.status(status).json({ error: message });
      }
      app.get("/items/:id", (req: any, res: any) => {
        if (!req.params.id) {
          return sendError(res, 404, "No such item.");
        }
        res.json({ id: req.params.id });
      });
    `);
    const route = summaries.find((s) => s.kind === "handler");
    expect(statusesOf(route)).toEqual([
      { type: "literal", value: 404 },
      { type: "literal", value: 200 },
    ]);
  });
});

describe("expressFramework: registration options", () => {
  it("asks for the project's own route helpers to be read", () => {
    expect(expressFramework().projectHelpers?.find).toEqual({ by: "subject" });
  });

  it("takes no option from a config file", () => {
    expect(expressFramework().discovery).toEqual(
      expressFramework({}).discovery,
    );
  });

  it("guards the loop pattern with its own routable", () => {
    // Without the receiver, any loop over objects spelled
    // method/path/handler in a file importing express would read as
    // routes, and every finding on them would be wrong.
    const loop = expressFramework().discovery.find(
      (d) => d.match.type === "registrationLoop",
    );
    expect(loop?.match).toMatchObject({
      receiver: {
        importModule: "express",
        importNames: ["Router", "default", "Express", "Application"],
      },
    });
  });
});

describe("expressFramework: integration", () => {
  // ts-morph project setup dominates: build the summaries once and reuse.
  let summaries: BehavioralSummary[];
  beforeAll(async () => {
    summaries = await runAdapter();
  }, 90_000);

  it("discovers every router.<method> handler in the fixture", () => {
    // Each handler is found through its registration call. The pack's
    // `bindingExtraction` lifts the method (registration verb) and path
    // (arg 0 literal) off the registration call, so each handler gets a
    // REST boundary binding rather than the function-call fallback.
    expect(summaries).toHaveLength(4);
    for (const s of summaries) {
      expect(s.kind).toBe("handler");
      expect(s.identity.boundaryBinding?.transport).toBe("http");
      expect(s.identity.boundaryBinding?.recognition).toBe("express");
      expect(s.identity.boundaryBinding?.semantics.name).toBe("rest");
    }
    const paths = summaries
      .map((s) => {
        const sem = s.identity.boundaryBinding?.semantics;
        return sem?.name === "rest" ? sem.path : null;
      })
      .filter((p): p is string => p !== null)
      .sort();
    expect(paths).toEqual([
      "/moved",
      "/old-profile",
      "/users/:id",
      "/webhooks/:source",
    ]);
  });

  it('records router.all as the "*" method', () => {
    const webhook = summaries.find((s) => {
      const sem = s.identity.boundaryBinding?.semantics;
      return sem?.name === "rest" && sem.path === "/webhooks/:source";
    });
    const sem = webhook?.identity.boundaryBinding?.semantics;
    expect(sem?.name === "rest" ? sem.method : null).toBe("*");
    expect(webhook?.identity.nameKind).toBe("label");
  });

  it("never links a Promise.all call to the .all route handler", () => {
    const webhook = summaries.find((s) => {
      const sem = s.identity.boundaryBinding?.semantics;
      return sem?.name === "rest" && sem.path === "/webhooks/:source";
    });
    const invocations = (webhook?.transitions ?? [])
      .flatMap((t) => t.effects)
      .filter((e) => e.type === "invocation" && e.callee === "Promise.all");
    expect(invocations.length).toBeGreaterThan(0);
    for (const effect of invocations) {
      expect(effect.type === "invocation" ? effect.summary : null).toBe(
        undefined,
      );
    }
  });

  it("maps positional params (req, res, next) to framework roles", () => {
    // The full guard-chain handler has 4 transitions; use that to pick it
    // unambiguously without depending on source order.
    const main = summaries.find((s) => s.transitions.length === 4);
    expect(main).toBeDefined();
    const roles = main?.inputs
      .filter((i) => i.type === "parameter")
      .map((i) => (i.type === "parameter" ? i.role : null));
    expect(roles).toEqual(["request", "response", "next"]);
  });

  it("assembles the /users/:id guard chain into four response transitions", () => {
    const main = summaries.find((s) => s.transitions.length === 4);
    expect(main).toBeDefined();

    // Branch order:
    //   1. !id                       → res.status(400).json(...)   → 400
    //   2. !user                     → res.status(404).json(...)   → 404
    //   3. user.role === "admin"     → res.json(...)               → 200 (default)
    //   4. default                   → res.json(user)              → 200 (default)
    const statusCodes = main?.transitions.map((t) =>
      t.output.type === "response" ? t.output.statusCode : "not-response",
    );
    expect(statusCodes).toEqual([
      { type: "literal", value: 400 },
      { type: "literal", value: 404 },
      { type: "literal", value: 200 },
      { type: "literal", value: 200 },
    ]);

    // Only the last transition is implicit default.
    expect(main?.transitions.map((t) => t.isDefault)).toEqual([
      false,
      false,
      false,
      true,
    ]);

    // All four outputs are responses (no throws, no render in this fixture).
    if (!main) {
      throw new Error("main summary missing");
    }
    for (const t of main.transitions) {
      expect(t.output.type).toBe("response");
    }
  });

  it("redirect(url) → 1-arg form falls back to default 302", () => {
    // The 1-arg redirect can't extract status from args (minArgs: 2 guard),
    // so it falls back to the pack's defaultStatusCode: 302.
    // Three single-transition handlers: the two redirects and the
    // webhook catch-all.
    const singleTxn = summaries.filter((s) => s.transitions.length === 1);
    expect(singleTxn).toHaveLength(3);

    const oneArg = singleTxn.find((s) => {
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
});

// ---------------------------------------------------------------------------
// Mount prefix composition, the aws-alb fixture's orders-app
// ---------------------------------------------------------------------------

describe("expressFramework, mount prefix composition (aws-alb fixture)", () => {
  it("gives a route declared on a mounted router its full path", async () => {
    const ordersAppDir = path.resolve(
      __dirname,
      "../../../../fixtures/aws-alb/src/orders-app",
    );
    const project = createFixtureProject(ordersAppDir, "**/*.ts");

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressFramework()],
    });
    const summaries = await adapter.extractAll();

    const paths = summaries
      .map((s) => s.identity.boundaryBinding?.semantics)
      .filter(
        (sem): sem is Extract<typeof sem, { name: "rest" }> =>
          sem?.name === "rest",
      )
      .map((sem) => `${sem.method} ${sem.path}`)
      .sort();

    // ordersRouter's own /_health gets the app.use("/api/orders", ...) prefix
    // it was mounted under. app.all keeps its own wildcard path, since nothing
    // mounts app itself.
    expect(paths).toEqual(["* /api/orders/*", "GET /api/orders/_health"]);
  });
});

// ---------------------------------------------------------------------------
// A router reached through the default import
// ---------------------------------------------------------------------------

describe("expressFramework: a router built through the default import", () => {
  const restPaths = (summaries: BehavioralSummary[]): string[] =>
    summaries
      .map((one) => one.identity.boundaryBinding?.semantics)
      .filter(
        (sem): sem is Extract<typeof sem, { name: "rest" }> =>
          sem?.name === "rest",
      )
      .map((sem) => `${sem.method} ${sem.path}`)
      .sort();

  const extract = async (source: string): Promise<BehavioralSummary[]> => {
    const project = createTestProject();
    project.createSourceFile("app.ts", source);
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressFramework()],
    });
    return await adapter.extractAll();
  };

  it("reads routes off `express.Router()`", async () => {
    const summaries = await extract(`
      import express from "express";
      const router = express.Router();
      router.get("/items", (req: any, res: any) => {
        res.status(200).json([]);
      });
      router.post("/items", (req: any, res: any) => {
        res.status(201).json({});
      });
    `);
    expect(restPaths(summaries)).toEqual(["GET /items", "POST /items"]);
  });

  it("reads routes off a namespace import's Router", async () => {
    const summaries = await extract(`
      import * as express from "express";
      const router = express.Router();
      router.get("/items", (req: any, res: any) => {
        res.status(200).json([]);
      });
    `);
    expect(restPaths(summaries)).toEqual(["GET /items"]);
  });

  it("composes the mount prefix of a router the default import built", async () => {
    const summaries = await extract(`
      import express from "express";
      const router = express.Router();
      router.get("/:id", (req: any, res: any) => {
        res.status(200).json({});
      });
      const app = express();
      app.use("/api/items", router);
    `);
    expect(restPaths(summaries)).toEqual(["GET /api/items/:id"]);
  });

  it("does not read a route off an unrelated member call", async () => {
    const summaries = await extract(`
      import express from "express";
      const other = express.static("public");
      other.get("/items", (req: any, res: any) => {
        res.status(200).json([]);
      });
    `);
    expect(restPaths(summaries)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// A router built by a project wrapper function
// ---------------------------------------------------------------------------

describe("expressFramework: a router a project wrapper builds", () => {
  const restPaths = (summaries: BehavioralSummary[]): string[] =>
    summaries
      .map((one) => one.identity.boundaryBinding?.semantics)
      .filter(
        (sem): sem is Extract<typeof sem, { name: "rest" }> =>
          sem?.name === "rest",
      )
      .map((sem) => `${sem.method} ${sem.path}`)
      .sort();

  it("discovers a route on a router a wrapper builds in another file, mounted under a prefix", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "routers.ts",
      `
      import { Router } from "express";
      export function buildItems() {
        return Router();
      }
    `,
    );
    project.createSourceFile(
      "items.ts",
      `
      import { buildItems } from "./routers";
      export const router = buildItems();
      router.get("/:id", (req: any, res: any) => {
        res.status(200).json({});
      });
    `,
    );
    project.createSourceFile(
      "app.ts",
      `
      import express from "express";
      import { router } from "./items";
      const app = express();
      app.use("/api/items", router);
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressFramework()],
    });
    const summaries = await adapter.extractAll();

    expect(restPaths(summaries)).toEqual(["GET /api/items/:id"]);
  });

  it("discovers a route on a router a wrapper builds in the same file, mounted under a prefix", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "app.ts",
      `
      import express, { Router } from "express";
      function buildItems() {
        return Router();
      }
      const router = buildItems();
      router.get("/:id", (req: any, res: any) => {
        res.status(200).json({});
      });
      const app = express();
      app.use("/api/items", router);
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressFramework()],
    });
    const summaries = await adapter.extractAll();

    expect(restPaths(summaries)).toEqual(["GET /api/items/:id"]);
  });

  it("keeps a wrapper-built router's own path when nothing mounts it", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "routers.ts",
      `
      import { Router } from "express";
      export function buildItems() {
        return Router();
      }
    `,
    );
    project.createSourceFile(
      "items.ts",
      `
      import { buildItems } from "./routers";
      export const router = buildItems();
      router.get("/:id", (req: any, res: any) => {
        res.status(200).json({});
      });
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressFramework()],
    });
    const summaries = await adapter.extractAll();

    expect(restPaths(summaries)).toEqual(["GET /:id"]);
  });

  it("drops a route registered through a wrapper whose branches build two different routers", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "routers.ts",
      `
      import { Router, default as express } from "express";
      export function buildItems(flag: boolean) {
        return flag ? Router() : express();
      }
    `,
    );
    project.createSourceFile(
      "items.ts",
      `
      import { buildItems } from "./routers";
      export const router = buildItems(true);
      router.get("/:id", (req: any, res: any) => {
        res.status(200).json({});
      });
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressFramework()],
    });
    const summaries = await adapter.extractAll();

    expect(restPaths(summaries)).toEqual([]);
  });
});

describe("expressFramework: a route with middleware listed before its handler", () => {
  function routeWithListedMiddleware() {
    const project = createTestProject();
    project.createSourceFile(
      "asyncHandler.ts",
      `
      import type { NextFunction, Request, RequestHandler, Response } from "express";
      export const asyncHandler = (fn: RequestHandler) => (req: Request, res: Response, next: NextFunction) =>
        Promise.resolve(fn(req, res, next)).catch(next);
    `,
    );
    project.createSourceFile(
      "respond.ts",
      `
      import type { Request, Response } from "express";
      export function respond(req: Request, res: Response) {
        res.status(200).json(res.locals["payload"]);
      }
    `,
    );
    project.createSourceFile(
      "login.ts",
      `
      import { Router } from "express";
      import { asyncHandler } from "./asyncHandler";
      import { respond } from "./respond";
      export const router = Router();
      router.post(
        "/login",
        asyncHandler(async (req, res, next) => {
          if (!req.body.password) {
            res.status(400).json({ error: "password is required" });
            return;
          }
          res.locals["payload"] = { data: { token: "t" } };
          return next();
        }),
        respond,
      );
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressFramework()],
    });
    return { project, adapter };
  }

  function statusesOf(summaries: BehavioralSummary[]) {
    const login = summaries.find(
      (one) => one.identity.boundaryBinding?.semantics?.name === "rest",
    );
    return login?.transitions.map((t) =>
      t.output.type === "response" && t.output.statusCode?.type === "literal"
        ? t.output.statusCode.value
        : null,
    );
  }

  it("reports what each listed function produces as part of the route", async () => {
    const { adapter } = routeWithListedMiddleware();
    const summaries = await adapter.extractAll();

    const login = summaries.find(
      (one) => one.identity.boundaryBinding?.semantics?.name === "rest",
    );
    expect(login?.location.file).toContain("respond.ts");
    expect(
      (login?.metadata?.wrappers as { applied: { name: string }[] })?.applied,
    ).toEqual([
      {
        file: expect.stringContaining("login.ts"),
        name: "asyncHandler@POST /login",
      },
    ]);
    expect(statusesOf(summaries)).toEqual([400, 200]);
  });

  it("composes the listed function in a run over named files too", async () => {
    const { project, adapter } = routeWithListedMiddleware();
    const summaries = await adapter.extractFromFiles(
      project.getSourceFiles().map((file) => file.getFilePath()),
    );

    expect(statusesOf(summaries)).toEqual([400, 200]);
  });
});

describe("expressFramework: two middleware written out at app.use", () => {
  it("composes each one, not the first one twice", async () => {
    // Both go by `use`, since neither has a name of its own. The
    // second used to be dropped for the first, so its 403 never
    // reached the route.
    const project = createTestProject();
    project.createSourceFile(
      "app.ts",
      `
      import express from "express";
      const app = express();
      app.use((req: any, res: any, next: any) => {
        if (!req.headers.authorization) { return res.status(401).json({ error: "no auth" }); }
        next();
      });
      app.use((req: any, res: any, next: any) => {
        if (req.query.banned) { return res.status(403).json({ error: "banned" }); }
        next();
      });
      app.get("/items", (req: any, res: any) => { res.status(200).json([]); });
    `,
    );
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressFramework()],
    });
    const summaries = await adapter.extractAll();
    const route = summaries.find(
      (one) => one.identity.boundaryBinding?.semantics?.name === "rest",
    );
    const statuses = route?.transitions.map((t) =>
      t.output.type === "response" && t.output.statusCode?.type === "literal"
        ? t.output.statusCode.value
        : null,
    );
    expect(statuses).toEqual([401, 403, 200]);
  });
});

describe("expressFramework: the status of a thrown error", () => {
  const ERRORS = `
    export class HttpError extends Error {
      constructor(public status: number, message?: string) { super(message); }
    }
    export class NotFound extends HttpError {
      constructor() { super(404, "not found"); }
    }
    export class Gone extends Error {
      status = 410;
    }
    export class Missing extends Error {}
  `;

  async function routeOf(app: string): Promise<BehavioralSummary | undefined> {
    const project = createTestProject();
    project.createSourceFile("errors.ts", ERRORS);
    project.createSourceFile("app.ts", app);
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressFramework()],
    });
    const summaries = await adapter.extractAll();
    return summaries.find(
      (one) => one.identity.boundaryBinding?.semantics?.name === "rest",
    );
  }

  /** Each response's status, with the confidence level where it is low. */
  const sent = (route: BehavioralSummary | undefined): unknown[] =>
    (route?.transitions ?? []).flatMap((t) =>
      t.output.type === "response" && t.output.statusCode?.type === "literal"
        ? [
            t.confidence?.level === "low"
              ? [t.output.statusCode.value, "low"]
              : t.output.statusCode.value,
          ]
        : [],
    );

  it("sends the status a thrown error sets where no error handler is registered", async () => {
    const route = await routeOf(`
      import express from "express";
      import { Gone, HttpError, NotFound } from "./errors";
      const app = express();
      app.get("/items/:id", (req: any, res: any) => {
        if (req.params.id === "a") { throw Object.assign(new Error("teapot"), { status: 418 }); }
        if (req.params.id === "b") { throw { status: 400, message: "bad" }; }
        if (req.params.id === "c") { throw new NotFound(); }
        if (req.params.id === "d") { throw new Gone(); }
        if (req.params.id === "e") { throw new HttpError(409); }
        res.json({ id: req.params.id });
      });
    `);
    expect(sent(route)).toEqual([418, 400, 404, 410, 409, 200]);
  });

  it("gives an error handler that sends err.status the status of each error, and its fallback where suss read none", async () => {
    const route = await routeOf(`
      import express from "express";
      import { Missing, NotFound } from "./errors";
      const app = express();
      function find(id: string) {
        if (id === "") { throw new NotFound(); }
        return id;
      }
      app.get("/items/:id", (req: any, res: any) => {
        if (req.params.id === "x") { throw new Missing(); }
        find(req.params.id);
        res.json({ id: req.params.id });
      });
      app.use((err: any, req: any, res: any, next: any) => {
        res.status(err.status || 500).json({ error: err.message });
      });
    `);
    expect([...sent(route)].sort()).toEqual([200, 404, [500, "low"]].sort());
  });

  it("gives a helper's error to the path of an error handler that tests for its class", async () => {
    const route = await routeOf(`
      import express from "express";
      import { Missing } from "./errors";
      const app = express();
      function find(id: string) {
        if (id === "") { throw new Missing(); }
        return id;
      }
      app.get("/items/:id", (req: any, res: any) => {
        find(req.params.id);
        res.json({ id: req.params.id });
      });
      app.use((err: any, req: any, res: any, next: any) => {
        if (err instanceof Missing) {
          return res.status(404).json({ error: "missing" });
        }
        res.status(500).json({ error: "internal" });
      });
    `);
    expect(sent(route)).toEqual([200, 404]);
  });

  it("reads a status the route writes on a local error before throwing it", async () => {
    const route = await routeOf(`
      import express from "express";
      const app = express();
      app.get("/gone/:id", (req, res) => {
        if (req.params.id === "old") {
          const e = new Error("gone");
          e.status = 410;
          throw e;
        }
        res.json({ id: req.params.id });
      });
      app.use((err: any, req: any, res: any, next: any) => {
        res.status(err.status || 500).json({ error: err.message });
      });
    `);
    expect(sent(route)).toEqual([200, 410]);
  });

  it("gives a helper's error to an error handler that lists and tests no class", async () => {
    const route = await routeOf(`
      import express from "express";
      class Missing extends Error {}
      function find(id: string) {
        if (id === "") throw new Missing();
        return id;
      }
      const app = express();
      app.get("/helper/:id", (req, res) => {
        res.json({ id: find(req.params.id) });
      });
      app.use((err: any, req: any, res: any, next: any) => {
        res.status(err.status || 500).json({ error: err.message });
      });
    `);
    expect(sent(route)).toEqual([200, [500, "low"]]);
  });

  it("gives what the call in a try raises to an error handler that lists and tests no class, where the catch throws it again", async () => {
    const route = await routeOf(`
      import express from "express";
      class Missing extends Error {}
      function lookup(id: string) {
        if (id === "") throw new Missing();
        return id;
      }
      const app = express();
      app.get("/rethrow/:id", (req, res) => {
        let id: string;
        try {
          id = lookup(req.params.id);
        } catch (error) {
          console.warn("lookup failed");
          throw error;
        }
        res.json({ id });
      });
      app.use((err: any, req: any, res: any, next: any) => {
        res.status(err.status || 500).json({ error: err.message });
      });
    `);
    expect(sent(route)).toEqual([200, [500, "low"]]);
  });

  it("gives a catch's throw to the error handler itself where the call in its try raises what the handler only may catch", async () => {
    const route = await routeOf(`
      import express from "express";
      import { Missing } from "./errors";
      const app = express();
      function lookup(id: string, failure: Error) {
        if (id === "") { throw failure; }
        return id;
      }
      app.get("/items/:id", (req: any, res: any) => {
        const failure = new Error("bad");
        try {
          lookup(req.params.id, failure);
        } catch (error) {
          throw error;
        }
        res.json({ id: req.params.id });
      });
      app.use((err: any, req: any, res: any, next: any) => {
        if (err instanceof Missing) {
          return res.status(404).json({ error: "missing" });
        }
        next(err);
      });
    `);
    // Express sends 500 for the error the handler passes on.
    expect(sent(route)).toEqual([200, 500, 404]);
  });

  it("gives a catch that throws the error again only what the calls in its try throw", async () => {
    const route = await routeOf(`
      import express from "express";
      import { Missing } from "./errors";
      const app = express();
      function find(id: string) {
        if (id === "") { throw new Missing(); }
        return id;
      }
      app.get("/items/:id", (req: any, res: any) => {
        try {
          find(req.params.id);
        } catch (error) {
          console.warn("lookup failed");
          throw error;
        }
        res.json({ id: req.params.id });
      });
      app.use((err: any, req: any, res: any, next: any) => {
        if (err instanceof Missing) {
          return res.status(404).json({ error: "missing" });
        }
        res.status(500).json({ error: "internal" });
      });
    `);
    expect(sent(route)).toEqual([200, 404]);
  });

  it("gives an error handler that sets the status on a line of its own the status of each error", async () => {
    const route = await routeOf(`
      import express from "express";
      import { Missing, NotFound } from "./errors";
      const app = express();
      function find(id: string) {
        if (id === "") { throw new NotFound(); }
        return id;
      }
      app.get("/items/:id", (req: any, res: any) => {
        if (req.params.id === "x") { throw new Missing(); }
        res.json({ id: find(req.params.id) });
      });
      app.use(function renderError(err: any, req: any, res: any, next: any) {
        const statusCode = err.status || 500;
        res.status(statusCode);
        res.type("text/plain");
        return res.send(err.message);
      });
    `);
    expect([...sent(route)].sort()).toEqual([200, 404, [500, "low"]].sort());
  });
});

/** The summaries of an app written in one file. */
async function summariesOfApp(app: string): Promise<BehavioralSummary[]> {
  const project = createTestProject();
  project.createSourceFile("app.ts", app);
  const adapter = createTypeScriptAdapter({
    project,
    frameworks: [expressFramework()],
  });
  return await adapter.extractAll();
}

/** What each transition sends: its status, or the text of a status suss couldn't settle. */
function statusesOf(summary: BehavioralSummary): unknown[] {
  return summary.transitions.flatMap((t) => {
    const status = t.output.type === "response" ? t.output.statusCode : null;
    if (status?.type === "literal") {
      return [status.value];
    }
    return status !== null && "sourceText" in status ? [status.sourceText] : [];
  });
}

/** Each route's statuses by path, with the text of a status suss couldn't settle. */
async function statusesByPath(app: string): Promise<Record<string, unknown[]>> {
  const summaries = await summariesOfApp(app);
  return Object.fromEntries(
    summaries.flatMap((one) => {
      const semantics = one.identity.boundaryBinding?.semantics;
      return semantics?.name === "rest"
        ? [[semantics.path, statusesOf(one)]]
        : [];
    }),
  );
}

describe("expressFramework: a status set before the response is sent", () => {
  it("sends the status written on a line before the response, in each arm that writes one", async () => {
    const statuses = await statusesByPath(`
      import express from "express";
      const app = express();
      app.get("/split/:id", (req, res) => {
        if (req.params.id === "x") {
          res.status(404);
          return res.send("missing");
        }
        res.send("ok");
      });
      app.get("/split-var/:id", (req, res) => {
        const code = req.params.id === "x" ? 404 : 200;
        res.status(code);
        res.send("ok");
      });
      app.get("/arm/:id", (req, res) => {
        if (req.params.id === "x") {
          res.status(410);
        }
        res.json({ ok: true });
      });
    `);
    expect(statuses).toEqual({
      "/split/:id": [404, 200],
      "/split-var/:id": [404, 200],
      "/arm/:id": [410, 200],
    });
  });

  it("reads res.statusCode and writeHead the same way as res.status", async () => {
    const statuses = await statusesByPath(`
      import express from "express";
      const app = express();
      app.get("/property", (req, res) => {
        res.statusCode = 404;
        res.json({ missing: true });
      });
      app.get("/write-head", (req, res) => {
        res.writeHead(404);
        res.end();
      });
    `);
    expect(statuses).toEqual({ "/property": [404], "/write-head": [404] });
  });

  it("leaves a status it can't settle unsettled, and lets a response with its own status keep it", async () => {
    const statuses = await statusesByPath(`
      import express from "express";
      declare function load(): number;
      const app = express();
      app.get("/unread", (req, res) => {
        res.status(load());
        res.json({ missing: true });
      });
      app.get("/chained", (req, res) => {
        res.status(404);
        res.status(201).json({ ok: true });
      });
      app.get("/redirect", (req, res) => {
        res.status(404);
        res.redirect("/elsewhere");
      });
      app.get("/send-status", (req, res) => {
        res.status(404);
        res.sendStatus(204);
      });
      app.get("/header-between", (req, res) => {
        res.status(409);
        res.set("x-reason", "taken");
        res.json({ conflict: true });
      });
    `);
    expect(statuses).toEqual({
      "/unread": ["load()"],
      "/chained": [201],
      "/redirect": [302],
      "/send-status": [204],
      "/header-between": [409],
    });
  });
});

describe("expressFramework: the error handlers and middleware a route reaches", () => {
  const GONE = "class Gone extends Error { status = 410; }";
  const HANDLER = `(err: any, req: any, res: any, next: any) => {
    res.status(err.status || 500).json({ error: err.message });
  }`;
  const THROWING_ROUTE = `(req: any, res: any) => {
    if (req.params.id === "old") { throw new Gone(); }
    res.json({ id: req.params.id });
  }`;
  const ASYNC_ROUTE = `async (req: any, res: any) => {
    if (req.params.id === "old") { throw new Gone(); }
    res.json({ id: req.params.id });
  }`;

  /** Extracts app.ts and any other `files`, with a package.json declaring `express` at `range` when one is given. */
  async function routesOf(
    app: string,
    range?: string,
    files: Record<string, string> = {},
  ): Promise<BehavioralSummary[]> {
    const project = createTestProject();
    if (range !== undefined) {
      project
        .getFileSystem()
        .writeFileSync(
          "/package.json",
          JSON.stringify({ dependencies: { express: range } }),
        );
    }
    project.createSourceFile("app.ts", app);
    for (const [name, text] of Object.entries(files)) {
      project.createSourceFile(name, text);
    }
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressFramework()],
    });
    const summaries = await adapter.extractAll();
    return summaries.filter(
      (one) => one.identity.boundaryBinding?.semantics?.name === "rest",
    );
  }

  const routeAt = (routes: BehavioralSummary[], path: string) =>
    routes.find(
      (one) =>
        (one.identity.boundaryBinding?.semantics as { path?: string })?.path ===
        path,
    );

  /** Each outcome but a throw a handler caught, as its type, its literal status and "low" where its confidence is low, sorted. */
  const outcomes = (route: BehavioralSummary | undefined): string[] =>
    (route?.transitions ?? [])
      .filter((t) => readWrapperMetadata(t)?.caught !== true)
      .map((t) =>
        [
          t.output.type,
          t.output.type === "response" &&
          t.output.statusCode?.type === "literal"
            ? ` ${t.output.statusCode.value}`
            : "",
          t.confidence?.level === "low" ? " low" : "",
        ].join(""),
      )
      .sort();

  const PLAIN_ROUTE = "(req: any, res: any) => { res.status(200).json({}); }";
  const NOT_FOLLOWED =
    /a mount suss couldn't follow, at app\.ts:\d+, may put a prefix in front/;

  it("keeps the path of a route on a router spread from a list built as the app starts", async () => {
    const routes = await routesOf(`
      import { readdirSync } from "node:fs";
      import express, { type Router } from "express";
      function createApi(version: string): Router {
        const api = express.Router();
        api.get(\`/api/\${version}/spec\`, ${PLAIN_ROUTE});
        return api;
      }
      const app = express();
      const routers = readdirSync(".").map((version) => createApi(version));
      app.use(...routers);
      app.listen(3000);
    `);
    expect(routeAt(routes, "/api/{version}/spec")?.confidence).toMatchObject({
      level: "low",
      reason: expect.stringMatching(NOT_FOLLOWED),
    });
  });

  it("keeps the path of a route when a loop mounts routers from a list it can't read", async () => {
    const routes = await routesOf(`
      import express, { type Router } from "express";
      declare const configs: { path: string; router: Router }[];
      const app = express();
      const other: Router = express.Router();
      for (const config of configs) { other.use(config.path, config.router); }
      export const plain = express.Router();
      plain.get("/plain", ${PLAIN_ROUTE});
      app.listen(3000);
    `);
    expect(routeAt(routes, "/plain")?.confidence).toMatchObject({
      level: "low",
      reason: expect.stringMatching(NOT_FOLLOWED),
    });
  });

  it("keeps a path with a value it can't read in it, and says which other paths the route may have", async () => {
    const routes = await routesOf(`
      import express, { type Router } from "express";
      import { settings } from "@shop/settings";
      const app = express();
      const admin = express.Router();
      function addPage(router: Router, name: string) {
        router.get(\`/pages\${name}\`, ${PLAIN_ROUTE});
      }
      addPage(app, "/help");
      addPage(app, "/terms");
      app.get(\`/v\${settings.version}/orders/:id\`, ${PLAIN_ROUTE});
      admin.get("/reports/" + process.env.REPORT, ${PLAIN_ROUTE});
      app.get(\`\${process.env.BASE}/orders\`, ${PLAIN_ROUTE});
      app.use("/admin", admin);
    `);

    expect(
      routes.map((one) => [
        (one.identity.boundaryBinding?.semantics as { path: string | null })
          .path,
        one.confidence.level,
        readHttpMetadata(one)?.unreadPath?.fits,
      ]),
    ).toEqual([
      ["/pages{name}", "high", ["/pages*"]],
      ["/v{version}/orders/:id", "high", ["/v*/orders/:id"]],
      ["/admin/reports/{REPORT}", "high", ["/admin/reports/{REPORT*}"]],
      ["{BASE}/orders", "high", undefined],
    ]);
  });

  it("drops a path of parameters alone when a mount may put a prefix in front of it", async () => {
    const routes = await routesOf(`
      import express, { type Router } from "express";
      declare const configs: { path: string; router: Router }[];
      const app = express();
      for (const config of configs) { app.use(config.path, config.router); }
      app.get("/:page", ${PLAIN_ROUTE});
      export const orders = express.Router();
      orders.get("/", ${PLAIN_ROUTE});
      orders.get("/:id", ${PLAIN_ROUTE});
      orders.get("/:id/lines", ${PLAIN_ROUTE});
    `);
    expect(
      routes.map((one) => [
        (one.identity.boundaryBinding?.semantics as { path: string | null })
          .path,
        one.confidence.level,
      ]),
    ).toEqual([
      ["/:page", "high"],
      [null, "high"],
      [null, "high"],
      ["/:id/lines", "low"],
    ]);
    expect(routes[2]?.gaps.map((gap) => gap.description)).toContainEqual(
      expect.stringMatching(
        /may put a prefix in front of this route's path\. The part suss read is `\/:id`/,
      ),
    );
  });

  it("keeps a path of parameters alone when it only guessed that a mount takes middleware", async () => {
    const [route] = await routesOf(`
      import cors from "cors";
      import express from "express";
      const app = express();
      const orders = express.Router();
      app.use(cors(), orders);
      orders.get("/:id", ${PLAIN_ROUTE});
    `);
    expect(route?.identity.boundaryBinding?.semantics).toMatchObject({
      path: "/:id",
    });
    expect(route?.confidence).toMatchObject({
      level: "low",
      reason: expect.stringContaining("suss took `cors()` to be middleware"),
    });
  });

  it("leaves a test app's middleware off a route production mounts elsewhere", async () => {
    const routes = await routesOf(
      `
      import express from "express";
      import { orders } from "./orders";
      const app = express();
      app.use("/v1", orders);
      app.listen(3000);
    `,
      undefined,
      {
        "orders.ts": `
          import express from "express";
          export const orders = express.Router();
          orders.get("/list", ${PLAIN_ROUTE});
        `,
        "orders.test.ts": `
          import express from "express";
          import { orders } from "./orders";
          const app = express();
          app.use((req: any, res: any, next: any) => {
            if (!req.query.user) { return res.status(401).end(); }
            next();
          });
          app.use("/test", orders);
        `,
      },
    );
    expect(routeAt(routes, "/test/list")).toBeUndefined();
    expect(outcomes(routeAt(routes, "/v1/list"))).toEqual(["response 200"]);
  });

  it("reaches an app's error handler from a route on a router mounted before it", async () => {
    const routes = await routesOf(`
      import express from "express";
      ${GONE}
      const router = express.Router();
      router.get("/items/:id", ${THROWING_ROUTE});
      const app = express();
      app.use("/api", router);
      app.use(${HANDLER});
    `);
    expect(outcomes(routeAt(routes, "/api/items/:id"))).toEqual([
      "response 200",
      "response 410",
    ]);
  });

  it("reaches an app's error handler from a router mounted with no path, and keeps the route's path", async () => {
    const routes = await routesOf(`
      import express from "express";
      ${GONE}
      const router = express.Router();
      router.get("/items/:id", ${THROWING_ROUTE});
      const app = express();
      app.use(router);
      app.use(${HANDLER});
    `);
    expect(outcomes(routeAt(routes, "/items/:id"))).toEqual([
      "response 200",
      "response 410",
    ]);
  });

  const ROUTE_CALL = `app.get("/items/:id", ${THROWING_ROUTE});`;

  it.each([
    ["before", `handleErrors();\n${ROUTE_CALL}`, "response 410"],
    ["after", `${ROUTE_CALL}\nhandleErrors();`, "response 418"],
  ])(
    "reads a handler a function called %s the route registers in that order",
    async (_when, calls, expected) => {
      const routes = await routesOf(`
      import express from "express";
      ${GONE}
      const app = express();
      function handleErrors() {
        app.use((err: any, req: any, res: any, next: any) => {
          res.status(418).json({ error: "teapot" });
        });
      }
      ${calls}
    `);
      expect(outcomes(routeAt(routes, "/items/:id"))).toEqual([
        "response 200",
        expected,
      ]);
    },
  );

  it("orders a route a helper registers by where the helper is called", async () => {
    const routes = await routesOf(
      `
      import express from "express";
      import { registerRoutes } from "./routes";
      const app = express();
      registerRoutes(app);
      app.use((err: any, req: any, res: any, next: any) => {
        res.status(418).json({ error: "teapot" });
      });
      app.use((req: any, res: any) => {
        res.status(404).send("index.html");
      });
    `,
      undefined,
      {
        "routes.ts": `
        import type { Application } from "express";
        ${GONE}
        export function registerRoutes(app: Application) {
          app.get("/items/:id", ${THROWING_ROUTE});
        }
      `,
      },
    );
    expect(outcomes(routeAt(routes, "/items/:id"))).toEqual([
      "response 200",
      "response 418",
    ]);
  });

  it("orders routes and middleware two methods register by where one method calls the other", async () => {
    const routes = await routesOf(`
      import express from "express";
      ${GONE}
      class Server {
        app = express();
        configure() {
          this.routes();
          this.app.use((req: any, res: any) => {
            res.status(404).send("index.html");
          });
        }
        routes() {
          this.app.get("/items/:id", ${THROWING_ROUTE});
        }
      }
    `);
    expect(outcomes(routeAt(routes, "/items/:id"))).toEqual([
      "response 200",
      "response 410",
    ]);
  });

  it("keeps a handler at low confidence where the order it and the route are registered in wasn't read", async () => {
    const routes = await routesOf(`
      import express from "express";
      ${GONE}
      const app = express();
      export function handleErrors() {
        app.use((err: any, req: any, res: any, next: any) => {
          res.status(418).json({ error: "teapot" });
        });
      }
      export function routes() {
        app.get("/items/:id", ${THROWING_ROUTE});
      }
    `);
    // Express's own handler sends 410 where the app's handler came first.
    const route = routeAt(routes, "/items/:id");
    expect(outcomes(route)).toEqual([
      "response 200",
      "response 410",
      "response 418 low",
      "throw",
    ]);
    expect(
      route?.transitions.find((t) => t.confidence?.level === "low")?.confidence
        ?.reason,
    ).toContain("wasn't read");
  });

  it("reaches a handler listed after the router in the same use call", async () => {
    const routes = await routesOf(`
      import express from "express";
      ${GONE}
      const router = express.Router();
      router.get("/items/:id", ${THROWING_ROUTE});
      const app = express();
      app.use("/api", router, ${HANDLER});
    `);
    expect(outcomes(routeAt(routes, "/api/items/:id"))).toEqual([
      "response 200",
      "response 410",
    ]);
  });

  it.each([
    ["express.Express", `import express from "express";`],
    ["Application", `import express, { type Application } from "express";`],
  ])(
    "reaches a handler a function typed %s registers on the app it is passed",
    async (type, imports) => {
      const routes = await routesOf(`
      ${imports}
      ${GONE}
      const router = express.Router();
      router.get("/items/:id", ${THROWING_ROUTE});
      function api(server: ${type}) {
        server.use("/api", router, ${HANDLER});
      }
      const app = express();
      api(app);
    `);
      expect(outcomes(routeAt(routes, "/api/items/:id"))).toEqual([
        "response 200",
        "response 410",
      ]);
    },
  );

  it("leaves out a handler registered before the route, so Express's own handler sends the status", async () => {
    const routes = await routesOf(`
      import express from "express";
      ${GONE}
      const app = express();
      app.use((err: any, req: any, res: any, next: any) => {
        res.status(418).json({ error: "teapot" });
      });
      app.get("/items/:id", ${THROWING_ROUTE});
    `);
    expect(outcomes(routeAt(routes, "/items/:id"))).toEqual([
      "response 200",
      "response 410",
    ]);
  });

  it("sends Express's 500 for a throw with no status where no handler is registered", async () => {
    const routes = await routesOf(`
      import express from "express";
      const app = express();
      app.get("/items/:id", (req: any, res: any) => {
        if (req.params.id === "old") { throw new Error("broken"); }
        res.json({ id: req.params.id });
      });
    `);
    expect(outcomes(routeAt(routes, "/items/:id"))).toEqual([
      "response 200",
      "response 500",
    ]);
  });

  it("runs an app's middleware for a router mounted after it, and not middleware registered after the route", async () => {
    const routes = await routesOf(`
      import express from "express";
      const router = express.Router();
      router.get("/items", (req: any, res: any) => { res.status(200).json([]); });
      const app = express();
      app.use((req: any, res: any, next: any) => {
        if (!req.headers.authorization) { return res.status(401).json({ error: "no auth" }); }
        next();
      });
      app.use("/api", router);
      app.use((req: any, res: any) => { res.status(404).json({ error: "no route" }); });
    `);
    expect(outcomes(routeAt(routes, "/api/items"))).toEqual([
      "response 200",
      "response 401",
    ]);
  });

  it.each([
    ["the default import", `import express from "express";`],
    ["a namespace import", `import * as express from "express";`],
  ])(
    "lists an error handler once on an app typed through %s",
    async (_, line) => {
      const routes = await routesOf(
        `${line}
      import routes from "./public";
      function handleError(err: any, _req: any, res: any, _next: any) {
        res.status(500).json({ error: err.message });
      }
      export default function api(server: express.Express) {
        server.use("/api/public", routes, handleError);
      }`,
        undefined,
        {
          "public.ts": `${line}
          const router = express.Router();
          router.get("/a", (_req: any, res: any) => { res.json({ ok: true }); });
          export default router;`,
        },
      );
      const wrappers = routes.flatMap(
        (one) =>
          (
            one.metadata?.wrappers as
              | { applied?: { name: string }[] }
              | undefined
          )?.applied ?? [],
      );
      expect(wrappers.map((one) => one.name)).toEqual(["handleError"]);
    },
  );

  it("runs an error handler only for the mounts of a router that come before it", async () => {
    const routes = await routesOf(`
      import express from "express";
      ${GONE}
      const router = express.Router();
      router.get("/items/:id", ${THROWING_ROUTE});
      const app = express();
      app.use("/v1", router);
      app.use(${HANDLER});
      app.use("/v2", router);
    `);
    const handlersAt = (path: string) => {
      const route = routeAt(routes, path);
      return route === undefined
        ? undefined
        : (readWrapperMetadata(route)?.applied?.length ?? 0);
    };

    expect(handlersAt("/v1/items/:id")).toBe(1);
    expect(handlersAt("/v2/items/:id")).toBe(0);
    for (const path of ["/v1/items/:id", "/v2/items/:id"]) {
      expect(outcomes(routeAt(routes, path))).toEqual([
        "response 200",
        "response 410",
      ]);
    }
  });

  describe("middleware passed in the call that mounts a router", () => {
    const SETUP = `
      import express from "express";
      function requireUser(req: any, res: any, next: any) {
        if (!req.headers.authorization) { return res.status(401).json({}); }
        next();
      }
      function requirePlan(req: any, res: any, next: any) {
        if (!req.plan) { return res.status(402).json({}); }
        next();
      }
      const app = express();
      const orders = express.Router();
      orders.get("/list", (req: any, res: any) => { res.json([]); });
    `;

    /** For each route's path, its outcomes and the middleware it lists, with the path one is limited to. */
    async function mounted(app: string) {
      const routes = await routesOf(`${SETUP}\n${app}`);
      return Object.fromEntries(
        routes.map((route) => [
          (route.identity.boundaryBinding?.semantics as { path: string }).path,
          {
            sends: outcomes(route).map((one) => one.replace("response ", "")),
            lists: (readWrapperMetadata(route)?.applied ?? []).map(
              ({ name, scope }) =>
                scope === undefined ? name : `${name} for ${scope}`,
            ),
          },
        ]),
      );
    }

    it.each([
      `app.use("/private", requireUser, orders); app.use("/public", orders);`,
      `app.use("/public", orders); app.use("/private", requireUser, orders);`,
    ])("runs only for the routes of that mount in %s", async (mounts) => {
      expect(await mounted(mounts)).toMatchObject({
        "/private/list": { sends: ["200", "401"], lists: ["requireUser"] },
        "/public/list": { sends: ["200"] },
      });
      expect((await mounted(mounts))["/public/list"]?.lists).not.toContain(
        "requireUser",
      );
    });

    it("runs for what is registered after it when the call has no path", async () => {
      expect(
        await mounted(`
          app.use("/early", orders);
          app.use(requireUser, orders);
          app.use("/public", orders);
        `),
      ).toEqual({
        "/early/list": { sends: ["200"], lists: [] },
        "/list": { sends: ["200", "401"], lists: ["requireUser"] },
        "/public/list": { sends: ["200", "401"], lists: ["requireUser"] },
      });
    });

    it.each([
      "requireUser, requirePlan",
      "[requireUser, requirePlan]",
      "guards",
    ])("reads several of them, written as %s", async (guards) => {
      expect(
        await mounted(`
          const guards = [requireUser, requirePlan];
          app.use("/public", orders);
          app.use("/private", ${guards}, orders);
        `),
      ).toEqual({
        "/public/list": { sends: ["200"], lists: [] },
        "/private/list": {
          sends: ["200", "401", "402"],
          lists: ["requireUser", "requirePlan"],
        },
      });
    });

    it.each([
      {
        list: "const guards = [requireUser, requirePlan];",
        change: "guards.pop();",
        sends: ["200", "401 low", "402 low"],
        lists: ["requireUser", "requirePlan"],
        place: /a list that may change at \S*app\.ts:\d+$/,
      },
      {
        list: "const guards = [requireUser];",
        change: "guards.push(requirePlan);",
        sends: ["200", "401 low"],
        lists: ["requireUser"],
        place: /a list that may change at \S*app\.ts:\d+$/,
      },
      {
        list: "export const guards = [requireUser];",
        change: "",
        sends: ["200", "401 low"],
        lists: ["requireUser"],
        place:
          /a list exported at \S*app\.ts:\d+, so another file may change it$/,
      },
    ])(
      "has low confidence in a list that may change: $list $change",
      async ({ list, change, sends, lists, place }) => {
        const code = `${list} ${change}
        app.use("/public", orders);
        app.use("/private", guards, orders);`;
        expect(await mounted(code)).toEqual({
          "/public/list": { sends: ["200"], lists: [] },
          "/private/list": { sends, lists },
        });
        const routes = await routesOf(`${SETUP}\n${code}`);
        const doubted = routeAt(routes, "/private/list")?.transitions.filter(
          ({ confidence }) => confidence?.level === "low",
        );
        expect(doubted).toHaveLength(lists.length);
        for (const { confidence } of doubted ?? []) {
          expect(confidence?.reason).toMatch(place);
        }
      },
    );

    it("follows the routers in between", async () => {
      expect(
        await mounted(`
          const account = express.Router();
          account.use("/orders", orders);
          app.use("/public", orders);
          app.use("/private", requireUser, account);
        `),
      ).toEqual({
        "/public/list": { sends: ["200"], lists: [] },
        "/private/orders/list": {
          sends: ["200", "401"],
          lists: ["requireUser"],
        },
      });
    });

    it("keeps two routers one function makes apart", async () => {
      const routes = await mounted(`
        const makeItems = () => {
          const items = express.Router();
          items.get("/all", (req: any, res: any) => { res.json([]); });
          return items;
        };
        const books = makeItems();
        books.get("/covers", (req: any, res: any) => { res.json([]); });
        const films = makeItems();
        films.get("/posters", (req: any, res: any) => { res.json([]); });
        app.use("/books", requireUser, books);
        app.use("/films", requirePlan, films);
      `);
      expect(
        Object.fromEntries(
          Object.entries(routes).map(([path, { sends }]) => [path, sends]),
        ),
      ).toEqual({
        "/list": ["200"],
        "/books/all": ["200", "401"],
        "/films/all": ["200", "402"],
        "/books/covers": ["200", "401"],
        "/films/posters": ["200", "402"],
      });
    });

    it("runs for every mount when the router registers it itself", async () => {
      expect(
        await mounted(`
          const items = express.Router();
          items.use(requireUser);
          items.get("/all", (req: any, res: any) => { res.json([]); });
          app.use("/a", items);
          app.use("/b", requirePlan, items);
        `),
      ).toMatchObject({
        "/a/all": { sends: ["200", "401"], lists: ["requireUser"] },
        "/b/all": {
          sends: ["200", "401", "402"],
          lists: ["requirePlan", "requireUser"],
        },
      });
    });

    it("has low confidence on that mount alone when the path doesn't read", async () => {
      expect(
        await mounted(`
          app.use("/public", orders);
          app.use(process.env.PRIVATE_PATH as string, requireUser, orders);
        `),
      ).toEqual({
        "/public/list": { sends: ["200"], lists: [] },
        "/list": { sends: ["200", "401 low"], lists: ["requireUser"] },
      });
    });
  });

  it("keeps an async route's throw from the handler on Express 4", async () => {
    const routes = await routesOf(
      `
      import express from "express";
      ${GONE}
      const app = express();
      app.get("/items/:id", ${ASYNC_ROUTE});
      app.use(${HANDLER});
    `,
      "^4.18.2",
    );
    const route = routeAt(routes, "/items/:id");
    expect(outcomes(route)).toEqual(["response 200", "throw low"]);
    expect(
      (route?.metadata?.wrappers as { rejections?: unknown })?.rejections,
    ).toEqual({ reachHandlers: "no", reason: expect.stringContaining("4") });
  });

  it("composes an async route's throw on Express 5", async () => {
    const routes = await routesOf(
      `
      import express from "express";
      ${GONE}
      const app = express();
      app.get("/items/:id", ${ASYNC_ROUTE});
      app.use(${HANDLER});
    `,
      "^5.1.0",
    );
    expect(outcomes(routeAt(routes, "/items/:id"))).toEqual([
      "response 200",
      "response 410",
    ]);
  });

  it("composes an async route's throw at low confidence when the Express version is unknown", async () => {
    const routes = await routesOf(`
      import express from "express";
      ${GONE}
      const app = express();
      app.get("/items/:id", ${ASYNC_ROUTE});
      app.use(${HANDLER});
    `);
    const route = routeAt(routes, "/items/:id");
    expect(outcomes(route)).toEqual(["response 200", "response 410 low"]);
    expect(
      (route?.metadata?.wrappers as { rejections?: unknown })?.rejections,
    ).toEqual({ reachHandlers: "maybe", reason: expect.any(String) });
  });

  it.each([
    ["imports", `import "express-async-errors";`],
    ["requires", `require("express-async-errors");`],
  ])(
    "composes an async route's throw on Express 4 where the app %s express-async-errors",
    async (_how, patch) => {
      const routes = await routesOf(
        `
      import express from "express";
      ${patch}
      ${GONE}
      const app = express();
      app.get("/items/:id", ${ASYNC_ROUTE});
      app.use(${HANDLER});
    `,
        "^4.18.2",
      );
      expect(outcomes(routeAt(routes, "/items/:id"))).toEqual([
        "response 200",
        "response 410",
      ]);
    },
  );

  it("composes an async route's throw on Express 4 inside express-async-handler", async () => {
    const routes = await routesOf(
      `
      import express from "express";
      import asyncHandler from "express-async-handler";
      ${GONE}
      const app = express();
      app.get("/items/:id", asyncHandler(${ASYNC_ROUTE}));
      app.use(${HANDLER});
    `,
      "^4.18.2",
    );
    expect(outcomes(routeAt(routes, "/items/:id"))).toEqual([
      "response 200",
      "response 410",
    ]);
  });

  it("composes an async route's throw on Express 4 inside a wrapper that passes the rejection to next", async () => {
    const routes = await routesOf(
      `
      import express from "express";
      ${GONE}
      const settle = (fn: any) => (req: any, res: any, next: any) =>
        fn(req, res, next).catch(next);
      const app = express();
      app.get("/items/:id", settle(${ASYNC_ROUTE}));
      app.use(${HANDLER});
    `,
      "^4.18.2",
    );
    expect(outcomes(routeAt(routes, "/items/:id"))).toEqual([
      "response 200",
      "response 410",
    ]);
  });

  it("composes an async route's throw at low confidence on Express 4 inside a wrapper not seen to pass the rejection on", async () => {
    const routes = await routesOf(
      `
      import express from "express";
      ${GONE}
      const timed = (fn: any) => (req: any, res: any, next: any) => {
        console.time("route");
        return fn(req, res, next);
      };
      const app = express();
      app.get("/items/:id", timed(${ASYNC_ROUTE}));
      app.use(${HANDLER});
    `,
      "^4.18.2",
    );
    expect(outcomes(routeAt(routes, "/items/:id"))).toEqual([
      "response 200",
      "response 410 low",
    ]);
  });

  it("sends Express's status at low confidence on Express 5 for an async route inside a wrapper that may catch its rejection", async () => {
    const routes = await routesOf(
      `
      import express from "express";
      ${GONE}
      const send = (fn: any) => async (req: any, res: any) => {
        try { await fn(req, res); } catch (e) { res.status(400).json({}); }
      };
      const app = express();
      app.get("/items/:id", send(${ASYNC_ROUTE}));
    `,
      "^5.1.0",
    );
    expect(outcomes(routeAt(routes, "/items/:id"))).toEqual([
      "response 200",
      "response 410 low",
    ]);
  });

  it("reads the wrapper around an async route a helper registers on the app it is passed", async () => {
    const routes = await routesOf(
      `
      import express from "express";
      ${GONE}
      const send = (fn: any) => async (req: any, res: any) => {
        try { await fn(req, res); } catch (e) { res.status(400).json({}); }
      };
      function routes(app: any) {
        app.get("/items/:id", send(${ASYNC_ROUTE}));
      }
      const app = express();
      routes(app);
    `,
      "^5.1.0",
    );
    expect(outcomes(routeAt(routes, "/items/:id"))).toEqual([
      "response 200",
      "response 410 low",
    ]);
  });

  it("reads a wrapper from another file around an async route a class method registers on the app it is passed", async () => {
    const routes = await routesOf(
      `
      import express, { type Application } from "express";
      import { send } from "./response";
      ${GONE}
      class Server {
        start() {
          const app = express();
          this.routes(app);
          app.listen(3000);
        }
        private routes(app: Application): void {
          app.get("/items/:id", send(${ASYNC_ROUTE}));
        }
      }
      new Server().start();
    `,
      "^5.1.0",
      {
        "response.ts": `
          import type { Request, Response } from "express";
          export function send<T>(fn: (req: Request, res: Response) => Promise<T>) {
            return async (req: Request, res: Response): Promise<void> => {
              try {
                res.json(await fn(req, res));
              } catch (e) {
                res.status(400).json({});
              }
            };
          }
        `,
      },
    );
    const route = routeAt(routes, "/items/:id");
    expect(outcomes(route)).toEqual(["response 200", "response 410 low"]);
    expect(readWrapperMetadata(route as BehavioralSummary)?.rejections).toEqual(
      {
        reachHandlers: "maybe",
        reason: expect.stringContaining("passed through send"),
      },
    );
  });

  it("composes an error an async route passes to next on Express 4", async () => {
    const routes = await routesOf(
      `
      import express from "express";
      ${GONE}
      function find(id: string) {
        if (id === "old") { throw new Gone(); }
        return id;
      }
      const app = express();
      app.get("/items/:id", async (req: any, res: any, next: any) => {
        try {
          res.json({ id: find(req.params.id) });
        } catch (err) {
          next(err);
        }
      });
      app.use(${HANDLER});
    `,
      "^4.18.2",
    );
    expect(outcomes(routeAt(routes, "/items/:id"))).toEqual([
      "response 200",
      "response 410",
    ]);
  });

  it("composes an error an async route throws inside a try whose catch passes it to next on Express 4", async () => {
    const routes = await routesOf(
      `
      import express from "express";
      ${GONE}
      const app = express();
      app.get("/items/:id", async (req: any, res: any, next: any) => {
        try {
          if (req.params.id === "old") { throw new Gone(); }
          if (req.params.id === "") { throw new Error("no id"); }
          res.json({ id: req.params.id });
        } catch (err) {
          next(err);
        }
      });
      app.use(${HANDLER});
    `,
      "^4.18.2",
    );
    // The 500 is low because suss keeps no class for a throw with no
    // status that a catch around it catches.
    expect(outcomes(routeAt(routes, "/items/:id"))).toEqual([
      "response 200",
      "response 410",
      "response 500 low",
    ]);
  });
});

describe("expressFramework: a project function the handler hands the response to", () => {
  const SEND_ERROR = `
    function sendError(res: any, status: number, message: string) {
      res.status(status).json({ error: message });
    }
  `;

  it("sends what the function sends, wherever the call is written", async () => {
    const statuses = await statusesByPath(`
      import express from "express";
      ${SEND_ERROR}
      const app = express();
      app.get("/statement", (req, res) => {
        if (!req.query.id) {
          sendError(res, 400, "id");
          return;
        }
        res.json({ ok: true });
      });
      app.get("/ends-on", (req, res) => {
        sendError(res, 404, "missing");
      });
      app.get("/returned", (req, res) => {
        if (!req.query.id) {
          return sendError(res, 404, "missing");
        }
        res.json({ ok: true });
      });
    `);
    expect(statuses).toEqual({
      "/statement": [400, 200],
      "/ends-on": [404],
      "/returned": [404, 200],
    });
  });

  it("ends the route where a guard that already responded returns false", async () => {
    const statuses = await statusesByPath(`
      import express from "express";
      function requireUser(req: any, res: any): boolean {
        if (!req.headers.authorization) {
          res.status(401).json({ error: "sign in" });
          return false;
        }
        return true;
      }
      const app = express();
      app.get("/account", (req, res) => {
        if (!requireUser(req, res)) {
          return;
        }
        res.json({ ok: true });
      });
    `);
    expect(statuses).toEqual({ "/account": [401, 200] });
  });

  it("reads the body the function sends with what the call passed it", async () => {
    const summaries = await summariesOfApp(`
      import express from "express";
      ${SEND_ERROR}
      const app = express();
      app.get("/missing", (req, res) => {
        sendError(res, 404, "missing");
      });
    `);
    const [sent] = summaries
      .filter((one) => one.kind === "handler")
      .flatMap((one) => one.transitions);
    expect(sent?.output.type === "response" && sent.output.body).toEqual({
      type: "record",
      properties: { error: { type: "literal", value: "missing" } },
    });
  });

  it("goes on past a function that sends on some paths, and past one that only sets a header", async () => {
    const statuses = await statusesByPath(`
      import express from "express";
      function guard(req: any, res: any): boolean {
        if (!req.user) {
          res.status(401).end();
          return false;
        }
        return true;
      }
      function noStore(res: any) {
        res.set("cache-control", "no-store");
      }
      const app = express();
      app.get("/guarded", (req, res) => {
        if (!guard(req, res)) {
          return;
        }
        res.json({ ok: true });
      });
      app.get("/header", (req, res) => {
        noStore(res);
        res.json({ ok: true });
      });
    `);
    expect(statuses).toEqual({ "/guarded": [401, 200], "/header": [200] });
  });

  it("reads a send under a test in its own statement in the function, and goes on past it otherwise", async () => {
    const summaries = await summariesOfApp(`
      import express from "express";
      function guard(res: any, user: unknown) {
        !user && res.status(401).json({});
      }
      const app = express();
      app.get("/guarded", (req: any, res) => {
        guard(res, req.user);
        res.json({ ok: true });
      });
    `);
    const [route] = summaries.filter((one) => one.kind === "handler");
    expect(route === undefined ? [] : statusesOf(route)).toEqual([401, 200]);
    const [refused, sent] = route?.transitions ?? [];
    expect(refused?.conditions).toMatchObject([
      { type: "truthinessCheck", negated: true },
    ]);
    expect(sent?.isDefault).toBe(true);
  });

  it("finds the response at whichever argument the function takes it", async () => {
    const statuses = await statusesByPath(`
      import express from "express";
      function notFound(message: string, response: any) {
        response.status(404).json({ message });
      }
      const app = express();
      app.get("/orders/:id", (req, res) => {
        notFound("no such order", res);
      });
    `);
    expect(statuses).toEqual({ "/orders/:id": [404] });
  });

  it("sends what a second function sends once, and goes on where neither sends", async () => {
    const statuses = await statusesByPath(`
      import express from "express";
      function sendMissing(out: any) {
        out.status(404).json({ error: "missing" });
      }
      function check(res: any, id: any) {
        if (!id) {
          sendMissing(res);
        }
      }
      const app = express();
      app.get("/orders", (req, res) => {
        check(res, req.query.id);
        res.json({ ok: true });
      });
    `);
    expect(statuses).toEqual({ "/orders": [404, 200] });
  });

  it("finds the response inside an object the call passes", async () => {
    const statuses = await statusesByPath(`
      import express from "express";
      function sendMissing({ res: out }: any) {
        out.status(404).json({ error: "missing" });
      }
      function sendRefused(options: any) {
        options.res.status(403).json({ error: options.reason });
      }
      const app = express();
      app.get("/orders", (req, res) => {
        if (!req.query.id) {
          sendMissing({ res });
          return;
        }
        res.json({ ok: true });
      });
      app.get("/admin", (req, res) => {
        sendRefused({ reason: "admins only", res: res });
      });
    `);
    expect(statuses).toEqual({ "/orders": [404, 200], "/admin": [403] });
  });
});

describe("expressFramework: a stream piped into the response", () => {
  it("sends the status written before the pipe, or 200, with a body suss didn't read", async () => {
    const summaries = await summariesOfApp(`
      import express from "express";
      import { createReadStream } from "node:fs";
      import stream from "stream";
      import { pipeline } from "stream/promises";
      import * as streams from "node:stream/promises";
      const app = express();
      app.get("/pipeline", async (req, res) => {
        await pipeline(createReadStream("a"), res);
      });
      app.get("/pipe", (req, res) => {
        res.status(206);
        createReadStream("a").pipe(res);
      });
      app.get("/namespace", (req, res) => {
        stream.pipeline(createReadStream("a"), res, () => {});
      });
      app.get("/node-promises", async (req, res) => {
        await streams.pipeline(createReadStream("a"), res);
      });
    `);
    expect(summaries.map(statusesOf)).toEqual([[200], [206], [200], [200]]);
    expect(
      summaries.flatMap((one) =>
        one.transitions.map(
          (t) => t.output.type === "response" && t.output.body,
        ),
      ),
    ).toEqual([
      { type: "unknown" },
      { type: "unknown" },
      { type: "unknown" },
      { type: "unknown" },
    ]);
  });

  it("reads a pipeline only from Node's stream module, and leaves the response of another package's unread", async () => {
    const statuses = await statusesByPath(`
      import express from "express";
      import { createReadStream } from "node:fs";
      import { pipeline } from "stream-json";
      const app = express();
      app.get("/parsed", (req, res) => {
        pipeline(createReadStream("a"), res);
      });
    `);
    expect(statuses).toEqual({
      "/parsed": ['pipeline(createReadStream("a"), res)'],
    });
  });

  it("leaves the response of a promisified pipeline unread, named after the call", async () => {
    const statuses = await statusesByPath(`
      import express from "express";
      import { createReadStream } from "node:fs";
      import { pipeline } from "node:stream";
      import { promisify } from "node:util";
      const pipe = promisify(pipeline);
      const app = express();
      app.get("/promisified", async (req, res) => {
        await pipe(createReadStream("a"), res);
      });
    `);
    expect(statuses).toEqual({
      "/promisified": ['pipe(createReadStream("a"), res)'],
    });
  });

  it("reads a project class's own pipe method as a function the handler hands the response to", async () => {
    const statuses = await statusesByPath(`
      import express from "express";
      class Report {
        pipe(res: any) {
          res.status(202).json({ queued: true });
        }
      }
      const app = express();
      app.get("/report", (req, res) => {
        new Report().pipe(res);
      });
    `);
    expect(statuses).toEqual({ "/report": [202] });
  });
});

describe("expressFramework: a response handed to code suss can't follow", () => {
  it("leaves an unread response named after the call on a path that sends nothing else", async () => {
    const summaries = await summariesOfApp(`
      import express from "express";
      import { render } from "some-renderer";
      const app = express();
      app.get("/page", (req, res) => {
        if (!req.query.id) {
          return res.status(400).json({ error: "id" });
        }
        render(String(req.query.id), res);
      });
    `);
    const [page] = summaries;
    expect(page && statusesOf(page)).toEqual([
      400,
      "render(String(req.query.id), res)",
    ]);
    expect(page?.confidence).toEqual({
      source: "inferred_static",
      level: "low",
      reason: "it sends its response through code suss didn't read",
    });
  });

  it("adds nothing to a path that sends after the call", async () => {
    const statuses = await statusesByPath(`
      import express from "express";
      const app = express();
      app.get("/logged", (req, res) => {
        console.log(res);
        res.json({ ok: true });
      });
    `);
    expect(statuses).toEqual({ "/logged": [200] });
  });

  it("names the unread response after a project function that hands the response on itself", async () => {
    const statuses = await statusesByPath(`
      import express from "express";
      import { render } from "some-renderer";
      function streamFile(res: any, path: string) {
        render(path, res);
      }
      const app = express();
      app.get("/file", (req, res) => {
        streamFile(res, "a");
      });
    `);
    expect(statuses).toEqual({ "/file": ['streamFile(res, "a")'] });
  });
});

describe("expressFramework: a path that hands on the continuation", () => {
  it("adds no unread response to a middleware that hands the continuation to a library", async () => {
    const summaries = await summariesOfApp(`
      import express from "express";
      import multer from "multer";
      const upload = multer();
      const app = express();
      app.use((req, res, next) => {
        upload.single("f")(req, res, next);
      });
    `);
    const middleware = summaries.filter((one) => one.kind === "middleware");
    expect(middleware.map((one) => one.transitions.length)).toEqual([0]);
  });

  it("reads the 400 a middleware sends in a library's callback, and not yet the next() it calls there", async () => {
    const summaries = await summariesOfApp(`
      import express from "express";
      import multer from "multer";
      const upload = multer();
      const app = express();
      app.use((req, res, next) => {
        upload.single("f")(req, res, (err: unknown) => {
          if (err) {
            return res.status(400).json({ error: "upload" });
          }
          next();
        });
      });
    `);
    const middleware = summaries.filter((one) => one.kind === "middleware");
    expect(middleware.map(statusesOf)).toEqual([[400]]);
  });

  it("reads only the sends of the callback a route hands to a library with the continuation", async () => {
    const statuses = await statusesByPath(`
      import express from "express";
      import passport from "passport";
      const app = express();
      app.post("/login", (req, res, next) => {
        passport.authenticate("local", (err: unknown, user: unknown) => {
          if (err) {
            return res.status(500).json({ error: "auth" });
          }
          res.json({ user });
        })(req, res, next);
      });
    `);
    expect(statuses).toEqual({ "/login": [500, 200] });
  });
});

describe("expressFramework: middleware on a path the route's own file doesn't have", () => {
  it("keeps the middleware the mounted path is under, and leaves out the rest", async () => {
    const project = createTestProject();
    const files = {
      "config.ts": `export const base = "/api/v1";`,
      "orders.ts": `
        import { Router } from "express";
        export const orders = Router();
        orders.get("/:id", (req: any, res: any) => {
          res.status(200).json({ id: req.params.id });
        });
      `,
      "app.ts": `
        import express from "express";
        import { base } from "./config";
        import { orders } from "./orders";
        function signedIn(req: any, res: any, next: any) {
          if (!req.user) { return res.status(401).json({}); }
          next();
        }
        function isAdmin(req: any, res: any, next: any) {
          if (!req.admin) { return res.status(403).json({}); }
          next();
        }
        const app = express();
        app.use("/api/v1/orders", signedIn);
        app.use("/orders", isAdmin);
        app.use(base + "/orders", orders);
      `,
    };
    for (const [name, text] of Object.entries(files)) {
      project.createSourceFile(name, text);
    }
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [expressFramework()],
    }).extractAll();
    const route = summaries.find((one) => one.kind === "handler");

    expect(route?.identity.boundaryBinding?.semantics).toMatchObject({
      path: "/api/v1/orders/:id",
    });
    expect(
      route === undefined
        ? undefined
        : readWrapperMetadata(route)?.applied?.map(({ name }) => name),
    ).toEqual(["signedIn"]);
    expect(route === undefined ? [] : statusesOf(route)).toEqual([401, 200]);
  });
});
