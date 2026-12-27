/**
 * A call on an app that may register a route and gives none, over whole
 * projects. Each project has a route suss reads, since the entries are
 * written on the routes. A run from source declines to cache, so
 * `./version.js` is mocked for the tests that run twice.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { readServedBesideMetadata } from "@suss/behavioral-ir";

import { routerPack } from "./__fixtures__/routerPack.js";

vi.mock("./version.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./version.js")>()),
  declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
}));

import type { BehavioralSummary, ServedBesideEntry } from "@suss/behavioral-ir";
import type { CacheDiagnostic } from "@suss/extractor";
import type { createTypeScriptAdapter as createAdapter } from "./adapter.js";

const SERVER = `
  import express from "express";
  import { setup } from "./setup";

  const app = express();
  app.get("/orders", (req, res) => res.status(200).json([]));
  setup(app);
`;

/** A helper in a file of its own, with the code each test is about as its body. */
const setupThat = (body: string, before = ""): string => `
  import { Router } from "express";
  import { makeHandler } from "not-listed";

  const options = { method: process.env.METHOD, inner: null };
  const handler = (req, res) => res.status(200).json({});
  ${before}
  export function setup(app) {
    ${body}
  }
`;

let dir: string;
let seen: CacheDiagnostic[] = [];
let createTypeScriptAdapter: typeof createAdapter;

function write(name: string, text: string): void {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

async function run(cached = false): Promise<BehavioralSummary[]> {
  const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    return await createTypeScriptAdapter({
      tsConfigFilePath: path.join(dir, "tsconfig.json"),
      projectRoot: dir,
      frameworks: [routerPack],
      cacheDir: cached ? path.join(dir, ".suss", "cache") : null,
      onCacheDiagnostic: (diagnostic) => seen.push(diagnostic),
    }).extractAll();
  } finally {
    noise.mockRestore();
  }
}

/** What is written on the first route, since every route gets the same entries. */
function besideRoutes(
  summaries: readonly BehavioralSummary[],
): readonly ServedBesideEntry[] {
  const [first] = summaries.flatMap(
    (summary) => readServedBesideMetadata(summary) ?? [],
  );
  return first?.entries ?? [];
}

/** Each entry as its kind, its methods and its path, with `*` for any. */
function entriesOf(summaries: readonly BehavioralSummary[]): string[] {
  return besideRoutes(summaries).map(
    ({ by, methods, path: at }) =>
      `${by} ${methods?.join(",") ?? "*"} ${at ?? "*"}`,
  );
}

function routesOf(summaries: readonly BehavioralSummary[]): string[] {
  return summaries.flatMap(({ identity }) => {
    const semantics = identity.boundaryBinding?.semantics;
    return semantics?.name === "rest"
      ? [`${semantics.method} ${semantics.path}`]
      : [];
  });
}

async function entriesFor(files: Record<string, string>): Promise<string[]> {
  for (const [name, text] of Object.entries(files)) {
    write(name, text);
  }
  return entriesOf(await run());
}

beforeAll(async () => {
  ({ createTypeScriptAdapter } = await import("./adapter.js"));
});

beforeEach(() => {
  seen = [];
  dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-unread-registrations-")),
  );
  write("tsconfig.json", JSON.stringify({ include: ["src/**/*.ts"] }));
  write("src/server.ts", SERVER);
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("a call on an app that gives no route", () => {
  it.each([
    [
      "with a method the code picks as it runs, at the path and below it",
      `const method = options.method; app[method]("/notes", handler);`,
      ["unread * /notes/{path*}"],
    ],
    [
      "with each method of a list a loop goes over",
      `["get", "post"].forEach((m) => app[m]("/notes", handler));`,
      ["unread GET /notes", "unread POST /notes"],
    ],
    [
      "with a method written in brackets",
      `app["get"]("/notes", handler);`,
      ["unread GET /notes"],
    ],
    [
      "on a value that may be the app",
      `const target = options.inner ? options.inner : app; target.get("/notes", handler);`,
      ["unread GET /notes"],
    ],
    [
      "with a handler that a package makes",
      `app.get("/notes", makeHandler());`,
      ["unread GET /notes"],
    ],
    [
      "with a handler for every method",
      `app.all("/notes", makeHandler());`,
      ["unread * /notes"],
    ],
    [
      "at each path of a list",
      `app.get(["/notes", "/n"], makeHandler());`,
      ["unread GET /notes", "unread GET /n"],
    ],
    [
      "at a path that didn't read",
      "app.post(options.path, makeHandler());",
      ["unread POST *"],
    ],
    [
      "at a path with a part that didn't read",
      'app.get("/" + process.env.SHOP + "/notes", makeHandler());',
      ["unread GET /{SHOP+}/notes"],
    ],
    [
      "with arguments suss couldn't list",
      "app.get(...options.route);",
      ["unread GET *"],
    ],
    [
      "on a router, under the prefix it is mounted at",
      `const notes = Router(); notes.get("/today", makeHandler()); app.use("/notes", notes);`,
      ["unread GET /notes/today"],
    ],
    [
      "for each entry of a route table, besides the ones that read",
      `for (const r of [
        { method: "get", path: "/read", handler },
        { method: "post", path: "/notes", handler: makeHandler() },
      ]) {
        app[r.method](r.path, r.handler);
      }`,
      ["unread POST /notes"],
    ],
    [
      "for an entry of a route table that suss can't read",
      `for (const r of [{ method: "get", path: "/read", handler }, options.extra]) {
        app[r.method](r.path, r.handler);
      }`,
      ["unread * *"],
    ],
    [
      "for whatever else goes into a route table",
      `const routes = [{ method: "get", path: "/read", handler }];
      routes.push(options.extra);
      for (const r of routes) {
        app[r.method](r.path, r.handler);
      }`,
      ["unread * *"],
    ],
    [
      "when the method it takes from a list is a mount, or one suss doesn't know",
      `const notes = Router(); notes.get("/today", handler);
      const target = options.inner ? options.inner : app;
      ["use", "frontend"].forEach((m) => target[m]("/notes", notes));`,
      // One is for the method, and one for the router that goes into the call.
      ["unread * *", "unread * *", "mount * /notes/{path*}"],
    ],
  ])("covers it %s", async (_name, body, expected) => {
    expect(await entriesFor({ "src/setup.ts": setupThat(body) })).toEqual(
      expected,
    );
  });

  it("gives the call's file, line and text", async () => {
    write("src/setup.ts", setupThat(`app["get"]("/notes", handler);`));

    expect(besideRoutes(await run())).toEqual([
      {
        by: "unread",
        path: "/notes",
        methods: ["GET"],
        file: path.join(dir, "src/setup.ts"),
        line: 9,
        written: `app["get"]("/notes", handler)`,
      },
    ]);
  });

  it.each([
    ["a route suss read", `app.get("/notes", handler);`],
    ["a setting", `if (app.get("env") === "x") { app.set("a", 1); }`],
    ["a listed method, picked by a key", `app["listen"](3000);`],
    ["a package that adds no route", "app.use(helmet());"],
    ["middleware that hands requests on", "app.use((q, r, next) => next());"],
    [
      "middleware that refuses what is left",
      "app.use((q, r) => r.status(404).json({}));",
    ],
    ["an error handler", "app.use((e, q, r, next) => r.status(200).json({}));"],
    [
      "an app its function drops",
      `const scratch = Router(); scratch["get"]("/notes", handler); scratch.get("/n", makeHandler());`,
    ],
    [
      "a method picked by a key and called with nothing",
      "app[options.done]();",
    ],
    [
      "a list of routers that a loop mounts",
      `const notes = Router(); notes.get("/today", handler);
      const routers = [{ path: "/notes", router: notes }];
      for (const one of routers) { app.use(one.path, one.router); }`,
    ],
  ])("says nothing about %s", async (_name, body) => {
    const files = {
      "src/setup.ts": setupThat(body, `import helmet from "helmet";`),
    };

    expect(await entriesFor(files)).toEqual([]);
  });

  it("says nothing about a test's calls", async () => {
    write("src/setup.ts", setupThat(""));
    write(
      "src/app.test.ts",
      `import express from "express";
       const app = express();
       app["get"]("/notes", () => {});
       app[process.env.METHOD]("/n", () => {});`,
    );

    expect(entriesOf(await run())).toEqual([]);
  });
});

describe("an app the function gets, and calls by something else than its parameter", () => {
  const READ = { routes: ["GET /notes", "GET /orders"], entries: [] };
  const COVERED = { routes: ["GET /orders"], entries: ["unread GET /notes"] };

  it.each([
    ["the entry of `arguments` at its position", "arguments[0]", READ],
    ["`arguments`, in an arrow function", "(() => arguments[0])()", READ],
    ["itself, or what it is without a caller", "app || options.app", READ],
    [
      "itself or another app of the project",
      "options.inner ? other : app",
      COVERED,
    ],
  ])("is %s", async (_name, target, expected) => {
    write(
      "src/setup.ts",
      setupThat(
        `const target = ${target}; target.get("/notes", handler);`,
        "const other = Router();",
      ),
    );
    const summaries = await run();

    expect(routesOf(summaries).sort()).toEqual(expected.routes);
    expect(entriesOf(summaries)).toEqual(expected.entries);
  });
});

describe("a call of a helper whose routes are listed where it's called", () => {
  const HELPERS = `
    export function add(app, name, handler) {
      app.get(\`/\${name}\`, handler);
      app.post("/health", (req, res) => res.status(200).json({}));
    }
  `;

  it("covers a route whose handler suss couldn't follow", async () => {
    write("src/helpers.ts", HELPERS);
    write("src/setup.ts", setupThat(""));
    write(
      "src/server.ts",
      `import { add } from "./helpers";
       import { makeHandler } from "not-listed";
       ${SERVER}
       add(app, "read", (req, res) => res.status(200).json({}));
       add(app, "notes", makeHandler());`,
    );
    const summaries = await run();

    expect(entriesOf(summaries)).toEqual(["unread GET /notes"]);
    expect(routesOf(summaries).sort()).toEqual([
      "GET /orders",
      "GET /read",
      "POST /health",
    ]);
  });

  it("covers the routes of a call that goes by another name", async () => {
    const entries = await entriesFor({
      "src/helpers.ts": HELPERS,
      "src/server.ts": `
        import express from "express";
        import { add } from "./helpers";
        import { setup } from "./setup";

        const app = express();
        app.get("/orders", (req, res) => res.status(200).json([]));
        add(app, "read", (req, res) => res.status(200).json({}));
        setup(app);
      `,
      "src/setup.ts": setupThat(
        `addRoute(app, "notes", handler);`,
        `import { add as addRoute } from "./helpers";`,
      ),
    });

    expect(entries).toEqual(["unread GET /notes"]);
  });
});

describe("a mount or middleware on an app suss didn't settle", () => {
  it.each([
    [
      "a router, whose routes don't have its prefix",
      `const notes = Router(); notes.get("/today", handler); target.use("/notes", notes);`,
      ["mount * /notes/{path*}"],
    ],
    [
      "a router with no prefix, which changes no path",
      "const notes = Router(); notes.get('/today', handler); target.use(notes);",
      [],
    ],
    [
      "a package that suss doesn't know",
      "target.use(makeHandler());",
      ["package * /{path*}"],
    ],
    ["a package that adds no route", "target.use(helmet());", []],
    ["middleware", "target.use((q, r, next) => next());", []],
  ])("says what it may serve, for %s", async (_name, body, expected) => {
    const files = {
      "src/setup.ts": setupThat(
        `const target = options.inner ? options.inner : app; ${body}`,
        `import helmet from "helmet";`,
      ),
    };

    expect(await entriesFor(files)).toEqual(expected);
  });

  it("covers a router two apps mount", async () => {
    const entries = await entriesFor({
      "src/server.ts": `${SERVER}
        const second = express();
        setup(second);
      `,
      "src/setup.ts": setupThat(
        `const notes = Router(); notes.get("/today", handler); app.use("/notes", notes);`,
      ),
    });

    expect(entries).toEqual(["mount * /notes/{path*}"]);
  });
});

describe("the project's own function that serves requests in front of the routes", () => {
  it("covers every path below the one it's registered with", async () => {
    const entries = await entriesFor({
      "src/setup.ts": setupThat(`app.use("/status", handler);`),
    });

    expect(entries).toEqual(["middleware * /status/{path*}"]);
  });

  it("covers them under each prefix its router is mounted at", async () => {
    const entries = await entriesFor({
      "src/setup.ts": setupThat(
        `const v1 = Router(); v1.use("/status", handler); app.use("/v1", v1);`,
      ),
    });

    expect(entries).toEqual(["middleware * /v1/status/{path*}"]);
  });
});

describe("the same over the extraction cache", () => {
  /** What a run that uses the cache says, checked against one that doesn't. */
  async function bothRuns(): Promise<string[]> {
    const cached = await run(true);
    expect(cached).toEqual(await run());
    return entriesOf(cached);
  }

  it("is what a run without the cache says, after an edit of either file", async () => {
    const keyed = setupThat(`app[options.method]("/notes", handler);`);
    write("src/setup.ts", keyed);
    expect(await bothRuns()).toEqual(["unread * /notes/{path*}"]);
    await run(true);
    expect(seen.at(-1)?.kind).toBe("hit");

    write("src/server.ts", `${SERVER}\n  app.get("/more", makeMore());\n`);
    expect(await bothRuns()).toEqual([
      "unread GET /more",
      "unread * /notes/{path*}",
    ]);

    write("src/setup.ts", setupThat(`app.get("/notes", handler);`));
    expect(await bothRuns()).toEqual(["unread GET /more"]);

    write("src/server.ts", SERVER);
    expect(await bothRuns()).toEqual([]);
    write("src/setup.ts", keyed);
    expect(await bothRuns()).toEqual(["unread * /notes/{path*}"]);
  });

  it("keeps which routes of a table and of a helper's call were left out, when another file changes", async () => {
    const helperThat = (method: string): string =>
      `export function add(app, name, handler) { app.${method}(\`/\${name}\`, handler); }\n`;
    write("src/helpers.ts", helperThat("get"));
    write(
      "src/setup.ts",
      setupThat(
        `for (const r of [
          { method: "get", path: "/read", handler },
          { method: "post", path: "/table", handler: makeHandler() },
        ]) {
          app[r.method](r.path, r.handler);
        }`,
      ),
    );
    write(
      "src/server.ts",
      `import { add } from "./helpers";
       import { makeHandler } from "not-listed";
       ${SERVER}
       add(app, "notes", makeHandler());`,
    );
    const expected = ["unread POST /table", "unread GET /notes"];
    expect(await bothRuns()).toEqual(expected);

    write("src/other.ts", "export const other = 1;\n");
    expect(await bothRuns()).toEqual(expected);
    write("src/helpers.ts", helperThat("post"));
    expect(await bothRuns()).toEqual([
      "unread POST /table",
      "unread POST /notes",
    ]);
  });
});
