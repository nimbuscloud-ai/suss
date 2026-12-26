// mountPrefix.test.ts, end to end through createTypeScriptAdapter: a
// route declared on a mounted router summarizes with the mount's
// prefix composed into its path, whether the mount is in the same
// file, across an import, or chained through more than one router.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Project } from "ts-morph";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readHttpMetadata } from "@suss/behavioral-ir";
import { createTestProject, testCompilerOptions } from "@suss/test-project";

// A run from source declines to cache, and the cache tests here need it to.
vi.mock("../version.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../version.js")>()),
  declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
}));

import { createTypeScriptAdapter } from "../adapter.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { PatternPack } from "@suss/extractor";

// Same shape @suss/framework-express ships, minus the terminals this
// test doesn't need.
const expressLikePack: PatternPack = {
  name: "express",
  protocol: "http",
  languages: ["typescript"],
  servedBeside: { servingCalls: [] },
  discovery: [
    {
      kind: "handler",
      match: {
        type: "registrationCall",
        importModule: "express",
        importName: "Router",
        registrationChain: [".get", ".post", ".all"],
      },
      bindingExtraction: {
        method: {
          type: "fromRegistration",
          position: "methodName",
          nameMap: { all: "*" },
        },
        path: { type: "fromArgument", position: 0 },
      },
      mount: {
        method: "use",
        prefixPosition: 0,
        targetPosition: 1,
        servesOnlyMounted: ["Router"],
      },
      requiresImport: ["express"],
    },
    {
      kind: "handler",
      match: {
        type: "registrationCall",
        importModule: "express",
        importName: "express",
        registrationChain: [".get", ".post", ".all"],
      },
      bindingExtraction: {
        method: {
          type: "fromRegistration",
          position: "methodName",
          nameMap: { all: "*" },
        },
        path: { type: "fromArgument", position: 0 },
      },
      mount: { method: "use", prefixPosition: 0, targetPosition: 1 },
      requiresImport: ["express"],
    },
    {
      kind: "middleware",
      match: {
        type: "registrationCall",
        importModule: "express",
        importName: "express",
        registrationChain: [".use"],
      },
      wraps: {
        method: "use",
        targetPosition: 0,
        continuationParam: 2,
        runs: "whereverWritten",
      },
      requiresImport: ["express"],
    },
  ],
  terminals: [],
  inputMapping: {
    type: "positionalParams",
    params: [
      { position: 0, role: "request" },
      { position: 1, role: "response" },
    ],
  },
};

// Same shape @suss/framework-hono ships, minus the terminals this test
// doesn't need. A different pack, whose registration subjects (`new
// Hono()`) are never something Express's own `.use` mounts.
const honoLikePack: PatternPack = {
  name: "hono",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    {
      kind: "handler",
      match: {
        type: "registrationCall",
        importModule: "hono",
        importName: "Hono",
        registrationChain: [".get", ".post"],
      },
      bindingExtraction: {
        method: { type: "fromRegistration", position: "methodName" },
        path: { type: "fromArgument", position: 0 },
      },
      mount: { method: "route", prefixPosition: 0, targetPosition: 1 },
      requiresImport: ["hono"],
    },
  ],
  terminals: [],
  inputMapping: {
    type: "positionalParams",
    params: [{ position: 0, role: "context" }],
  },
};

function pathsOf(summaries: BehavioralSummary[]): string[] {
  return summaries
    .map((s) => {
      const sem = s.identity.boundaryBinding?.semantics;
      return sem?.name === "rest" ? sem.path : null;
    })
    .filter((p): p is string => p !== null)
    .sort();
}

/**
 * Every route with a path, with the reason its path is in doubt or null.
 * This pack doesn't read bodies, which is the reason of every other route.
 */
function doubtsOf(summaries: BehavioralSummary[]): Record<string, unknown> {
  return Object.fromEntries(
    summaries.flatMap((one) => {
      const rest = one.identity.boundaryBinding?.semantics;
      const doubted = readHttpMetadata(one)?.pathUncertain === true;
      return rest?.name === "rest" && rest.path !== null
        ? [[rest.path, doubted ? one.confidence.reason : null]]
        : [];
    }),
  );
}

/** The reason a route has when a mount in `/app.ts` that wasn't followed may be its router's. */
const MAY_BE_MOUNTED = expect.stringMatching(
  /suss couldn't follow.* at app\.ts:\d+, may put a prefix in front of this route's path$/,
);

const PREFIX_UNREAD = expect.stringMatching(
  /^the mount at app\.ts:\d+ has a prefix suss couldn't read/,
);

function gapsOf(summaries: BehavioralSummary[]): string[] {
  return summaries
    .flatMap((s) => s.gaps.map((gap) => gap.description))
    .filter((description) => description.includes("this route has no path"));
}

/** The summaries of an app written across these files, under the Express pack. */
async function extracted(
  files: Record<string, string>,
): Promise<BehavioralSummary[]> {
  const project = createTestProject();
  for (const [name, text] of Object.entries(files)) {
    if (name.endsWith(".json")) {
      project.getFileSystem().writeFileSync(name, text);
      continue;
    }

    project.createSourceFile(name, text);
  }
  return createTypeScriptAdapter({
    project,
    frameworks: [expressLikePack],
    cacheDir: null,
  }).extractAll();
}

/** The same, written to disk, since a workspace's own packages are read from there. */
async function extractedOnDisk(
  files: Record<string, string>,
): Promise<BehavioralSummary[]> {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-mount-prefix-")),
  );
  try {
    const project = new Project({ compilerOptions: testCompilerOptions });
    for (const [name, text] of Object.entries(files)) {
      const filePath = path.join(root, name);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, text);
      if (name.endsWith(".ts")) {
        project.addSourceFileAtPath(filePath);
      }
    }
    return await createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    }).extractAll();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** An app beside a folder with `users.ts` and `orders.ts`, which each have a router and the path it's for. */
function appBesideRoutes(
  loads: string,
  others: Record<string, string> = {},
): Promise<BehavioralSummary[]> {
  const routes = (at: string, base: string): string => `
    import { Router } from "express";
    export const base = "${base}";
    export const router = Router();
    router.get("${at}", (req, res) => { res.json({}); });
    export default router;
  `;
  return extractedOnDisk({
    "package.json": manifestListing("express"),
    "routes/users.ts": routes("/me", "/u"),
    "routes/orders.ts": routes("/list", "/o"),
    "app.ts": `
      import fs from "node:fs";
      import path from "node:path";
      import express from "express";
      const app = express();
      const dir = path.join(import.meta.dirname, "routes");
      ${loads}
      app.listen(3000);
    `,
    ...others,
  });
}

/** A package.json that depends on these packages. */
function manifestListing(...names: string[]): string {
  return JSON.stringify({
    dependencies: Object.fromEntries(names.map((name) => [name, "^1.0.0"])),
  });
}

/** Two routers with a route each, `/me` on `users` and `/list` on `orders`. */
const ROUTERS = `
  import { Router } from "express";
  export const users = Router();
  users.get("/me", (req, res) => { res.json({}); });
  export const orders = Router();
  orders.get("/list", (req, res) => { res.json({}); });
`;

function appWith(mounts: string): Promise<BehavioralSummary[]> {
  return extracted({
    "/routers.ts": ROUTERS,
    "/app.ts": `
      import express from "express";
      import { orders, users } from "./routers";
      const app = express();
      ${mounts}
      app.listen(3000);
    `,
  });
}

describe("routers mounted in a loop over the files of a folder", () => {
  const EACH = "for (const file of fs.readdirSync(dir))";

  it.each([
    [
      "a prefix from the file's name",
      `${EACH} {
         const loaded = await import(path.join(dir, file));
         app.use(\`/\${path.parse(file).name}\`, loaded.default);
       }`,
      ["/orders/list", "/users/me"],
    ],
    [
      "the router taken out by name",
      `${EACH} {
         const { default: router } = await import(path.join(dir, file));
         app.use("/api/" + file.replace(".ts", ""), router);
       }`,
      ["/api/orders/list", "/api/users/me"],
    ],
    [
      "one of two exports",
      `${EACH} {
         const loaded = await import(path.join(dir, file));
         app.use("/api", loaded.missing ?? loaded.router);
       }`,
      ["/api/list", "/api/me"],
    ],
    [
      "a prefix each file exports",
      `${EACH} {
         const { base, router } = await import(path.join(dir, file));
         app.use(base, router);
       }`,
      ["/o/list", "/u/me"],
    ],
    [
      "a list of the files, with a prefix of its own for each",
      `const files = fs.readdirSync(dir).map((file) => ({ at: path.join(dir, file), name: path.basename(file, ".ts") }));
       for (const { at, name } of files) { app.use("/" + name, (await import(at)).router); }`,
      ["/orders/list", "/users/me"],
    ],
    [
      "import.meta.glob",
      `for (const [key, load] of Object.entries(import.meta.glob("./routes/*.ts"))) {
         const { router } = await load();
         app.use(key.replace("./routes", "").replace(".ts", ""), router);
       }`,
      ["/orders/list", "/users/me"],
    ],
    [
      "only some of the files",
      `${EACH} {
         if (file.startsWith("users")) continue;
         app.use((await import(path.join(dir, file))).router);
       }`,
      ["/list", "/me"],
    ],
  ])("follows %s", async (_form, loads, paths) => {
    expect(pathsOf(await appBesideRoutes(loads))).toEqual(paths);
  });

  const FOLDER = `const dir = path.join(import.meta.dirname, "routes");`;
  const PATH_OF =
    "function pathOf(file: string) { return path.join(dir, file); }";
  const LOOP = `${EACH} { app.use("/api", (await import(pathOf(file))).router); }`;
  const LISTEN = "app.listen(3000);";
  const started = (...parts: string[]): string =>
    `async function start() { const app = express(); ${parts.join("\n")} }
     await start();`;

  it.each([
    ["beside the loop in a function", started(PATH_OF, LOOP, LISTEN)],
    [
      "that reads a name of the function around it",
      started(FOLDER, PATH_OF, LOOP, LISTEN),
    ],
    [
      "with the loop as the last statement",
      `async function start() { ${PATH_OF} ${LOOP} }
       await start();`,
    ],
    [
      "written as an arrow function",
      started(
        "const pathOf = (file: string) => path.join(dir, file);",
        LOOP,
        LISTEN,
      ),
    ],
    [
      "written as a function expression",
      started(
        "const pathOf = function (file: string) { return path.join(dir, file); };",
        LOOP,
        LISTEN,
      ),
    ],
    ["at the top of the file", `${PATH_OF} ${LOOP}`],
    [
      "that reads two names",
      started(
        FOLDER,
        `const ending = "";`,
        "function pathOf(file: string) { return path.join(dir, file + ending); }",
        LOOP,
        LISTEN,
      ),
    ],
    [
      "that calls a second one",
      started(
        FOLDER,
        "function nameOf(file: string) { return file; }",
        "function pathOf(file: string) { return path.join(dir, nameOf(file)); }",
        LOOP,
        LISTEN,
      ),
    ],
    [
      "that reads many names",
      started(
        FOLDER,
        `const a = "", b = "", c = "", d = "", e = "", g = "";`,
        "function pathOf(file: string) { return path.join(dir, a + b + c + d + e + g + file); }",
        LOOP,
        LISTEN,
      ),
    ],
  ])("mounts what a loop loads through a function %s", async (_form, loads) => {
    expect(pathsOf(await appBesideRoutes(loads))).toEqual([
      "/api/list",
      "/api/me",
    ]);
  });

  it("reads the folder as it is in the loop when the file sets it again below", async () => {
    const summaries = await appBesideRoutes(
      `let from = dir;
       function pathOf(file: string) { return path.join(from, file); }
       ${EACH} { app.use("/api", (await import(pathOf(file))).router); }
       from = path.join(import.meta.dirname, "plugins");`,
      {
        "plugins/users.ts": "export const router = null;",
        "plugins/orders.ts": "export const router = null;",
      },
    );
    expect(pathsOf(summaries)).toEqual(["/api/list", "/api/me"]);
  });

  it("never takes a name of the app's file for one of the file the function is in", async () => {
    const summaries = await appBesideRoutes(
      `import { pathOf } from "./paths";
       ${LOOP}`,
      {
        "paths.ts": `
          import path from "node:path";
          const dir = path.join(import.meta.dirname, "plugins");
          export function pathOf(file: string) { return path.join(dir, file); }
        `,
        "plugins/users.ts": "export const router = null;",
        "plugins/orders.ts": "export const router = null;",
      },
    );
    expect(pathsOf(summaries)).not.toContain("/api/me");
    expect(pathsOf(summaries)).not.toContain("/api/list");
  });

  it("puts what a folder below adds in front", async () => {
    const summaries = await appBesideRoutes(
      `async function load(from: string, prefix: string) {
         for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
           const at = path.join(from, entry.name);
           if (entry.isDirectory()) { await load(at, \`\${prefix}/\${entry.name}\`); continue; }
           app.use(prefix, (await import(at)).default);
         }
       }
       await load(dir, "/v1");`,
      {
        "routes/admin/audit.ts": `
          import { Router } from "express";
          const router = Router();
          router.get("/log", (req, res) => { res.json({}); });
          export default router;
        `,
      },
    );
    expect(pathsOf(summaries)).toEqual(["/v1/admin/log", "/v1/list", "/v1/me"]);
  });

  it("keeps the prefix and the file of one folder together", async () => {
    const router = (route: string): string => `
      import { Router } from "express";
      const router = Router();
      router.get("${route}", (req, res) => { res.json({}); });
      export default router;
    `;
    const summaries = await appBesideRoutes(
      `for (const version of ["v1", "v2"]) {
         const from = path.join(import.meta.dirname, version);
         const add = async (prefix: string, file: string) => {
           app.use(prefix, (await import(path.join(from, file))).default);
         };
         for (const file of fs.readdirSync(from)) { await add("/" + version, file); }
       }`,
      { "v1/items.ts": router("/old"), "v2/items.ts": router("/new") },
    );
    expect(pathsOf(summaries)).toEqual(
      expect.arrayContaining(["/v1/old", "/v2/new"]),
    );
    expect(pathsOf(summaries)).not.toContain("/v1/new");
    expect(pathsOf(summaries)).not.toContain("/v2/old");
  });

  it("mounts a router whose name is set from itself", async () => {
    const summaries = await appBesideRoutes(
      `${EACH} {
         const loaded = await import(path.join(dir, file));
         var router = loaded.router ?? router;
         app.use("/api", router);
       }`,
    );
    expect(pathsOf(summaries)).toEqual(["/api/list", "/api/me"]);
  });

  it("doubts each path when the prefix gets longer every time", async () => {
    const summaries = await appBesideRoutes(
      `async function mount(prefix: string) {
         ${EACH} { app.use(prefix, (await import(path.join(dir, file))).default); }
         if (process.env.AGAIN) { await mount(prefix + "/again"); }
       }
       await mount("/api");`,
    );
    expect(doubtsOf(summaries)).toEqual({
      "/list": PREFIX_UNREAD,
      "/me": PREFIX_UNREAD,
    });
  });

  it.each([
    [
      "at once",
      `(await import("./handlers/" + file)).default(app);`,
      ["/sales", "/stock"],
    ],
    [
      "through a name for the module",
      `const loaded = await import("./handlers/" + file);
       loaded.default(app);`,
      ["/sales", "/stock"],
    ],
    [
      "through a name for the function",
      `const { default: add } = await import("./handlers/" + file);
       add(app);`,
      ["/sales", "/stock"],
    ],
    [
      "once the module is there",
      `import("./handlers/" + file).then((loaded) => loaded.default(app));`,
      ["/sales", "/stock"],
    ],
    [
      "by one of its exports",
      `import("./handlers/" + file).then(({ register }) => register(app));`,
      ["/admin/sales", "/admin/stock"],
    ],
  ])(
    "finds the routes of a file that gets the app %s",
    async (_form, body, served) => {
      const summaries = await appBesideRoutes(
        `for (const file of fs.readdirSync(path.join(import.meta.dirname, "handlers"))) { ${body} }`,
        {
          "handlers/stock.ts": `
          export default (app) => { app.get("/stock", (req, res) => { res.json({}); }); };
          export const register = (app) => { app.get("/admin/stock", (req, res) => { res.json({}); }); };
        `,
          "handlers/sales.ts": `
          export default function sales(app) { app.get("/sales", (req, res) => { res.json({}); }); }
          export function register(app) { app.get("/admin/sales", (req, res) => { res.json({}); }); }
        `,
        },
      );
      expect(pathsOf(summaries)).toEqual(expect.arrayContaining(served));
    },
  );

  it("doubts each path when the prefix comes from outside the file", async () => {
    const summaries = await appBesideRoutes(
      `${EACH} { app.use(process.env.BASE, (await import(path.join(dir, file))).default); }`,
    );
    expect(doubtsOf(summaries)).toEqual({
      "/list": PREFIX_UNREAD,
      "/me": PREFIX_UNREAD,
    });
  });
});

describe("routers mounted in a loop over a list", () => {
  const loops: Record<string, string> = {
    forEach: `
      const routes = [{ path: "/u", route: users }, { path: "/o", route: orders }];
      routes.forEach((r) => { app.use(r.path, r.route); });
    `,
    "forEach taking each entry apart": `
      const routes = [{ path: "/u", route: users }, { path: "/o", route: orders }];
      routes.forEach(({ path, route }) => app.use(path, route));
    `,
    "for...of": `
      const routes = [{ path: "/u", route: users }, { path: "/o", route: orders }];
      for (const r of routes) { app.use(r.path, r.route); }
    `,
    "for...of over pairs": `
      const routes = [["/u", users], ["/o", orders]] as const;
      for (const [path, route] of routes) { app.use(path, route); }
    `,
    map: `
      const routes = [{ path: "/u", route: users }, { path: "/o", route: orders }];
      routes.map((r) => app.use(r.path, r.route));
    `,
    "Object.entries": `
      const routes = { "/u": users, "/o": orders };
      Object.entries(routes).forEach(([path, route]) => { app.use(path, route); });
    `,
    "a prefix the entry fills part of": `
      const routes = [{ name: "u", route: users }, { name: "o", route: orders }];
      for (const r of routes) { app.use(\`/\${r.name}\`, r.route); }
    `,
    "a list spread into another": `
      const first = [{ path: "/u", route: users }];
      const routes = [...first, { path: "/o", route: orders }];
      for (const r of routes) { app.use(r.path, r.route); }
    `,
  };
  for (const [name, mounts] of Object.entries(loops)) {
    it(`gives each router its own entry's prefix, with ${name}`, async () => {
      expect(pathsOf(await appWith(mounts))).toEqual(["/o/list", "/u/me"]);
    });
  }

  it("doubts only the entry whose prefix doesn't read", async () => {
    const summaries = await appWith(`
      declare function readPrefix(): string;
      const routes = [{ path: "/u", route: users }, { path: readPrefix(), route: orders }];
      for (const r of routes) { app.use(r.path, r.route); }
    `);
    expect(doubtsOf(summaries)).toEqual({
      "/u/me": null,
      "/list": PREFIX_UNREAD,
    });
    expect(gapsOf(summaries)).toEqual([]);
  });

  it("gives the written path beside the one a mount suss read gives", async () => {
    const summaries = await appWith(`
      declare const config: { basePath: string };
      const api = express.Router();
      app.use("/api", api);
      api.use("/u", users);
      api.use(config.basePath, users);
      app.use("/o", orders);
    `);
    expect(doubtsOf(summaries)).toEqual({
      "/api/u/me": null,
      "/me":
        "the mount at app.ts:10 has a prefix suss couldn't read, so that prefix is missing from this route's path",
      "/o/list": null,
    });
  });

  it("doubts a route under a router whose own prefix doesn't read", async () => {
    const summaries = await appWith(`
      declare const config: { basePath: string };
      const api = express.Router();
      app.use(config.basePath, api);
      api.use("/u", users);
      app.use("/o", orders);
    `);
    expect(doubtsOf(summaries)).toEqual({
      "/u/me": PREFIX_UNREAD,
      "/o/list": null,
    });
  });

  const unread: Record<string, string> = {
    "a list another function returns": `
      declare function loadRoutes(): { path: string; route: any }[];
      for (const r of loadRoutes()) { app.use(r.path, r.route); }
    `,
    "a list that starts out empty": `
      const routes: any[] = [];
      routes.push({ path: "/o", route: orders });
      for (const r of routes) { app.use(r.path, r.route); }
    `,
  };
  for (const [name, mounts] of Object.entries(unread)) {
    it(`doubts the path each route is written with, with ${name}`, async () => {
      expect(doubtsOf(await appWith(mounts))).toEqual({
        "/list": MAY_BE_MOUNTED,
        "/me": MAY_BE_MOUNTED,
      });
    });
  }
});

describe("a mount whose router can't be followed", () => {
  it("doubts a route whose router is mounted on the one it may mount, and says where the mount is", async () => {
    const summaries = await appWith(`
      declare function pickRouter(): unknown;
      const api = express.Router();
      api.use("/u", users);
      app.use("/o", orders);
      app.use("/api", pickRouter());
    `);
    expect(doubtsOf(summaries)).toEqual({
      "/u/me":
        "a mount suss couldn't follow, at app.ts:10, may put a prefix in front of this route's path",
      "/o/list": null,
    });
    expect(gapsOf(summaries)).toEqual([]);
  });

  it("counts the mounts and gives the first when there are several", async () => {
    const summaries = await appWith(`
      declare const extra: { path: string; router: any }[];
      declare function pickRouter(): unknown;
      app.use("/o", orders);
      for (const one of extra) { app.use(one.path, one.router); }
      app.use("/api", pickRouter());
    `);
    expect(doubtsOf(summaries)).toEqual({
      "/me":
        "one of 2 mounts suss couldn't follow, the first at app.ts:9, may put a prefix in front of this route's path",
      "/o/list": null,
    });
  });

  const MOUNTABLE =
    "interface Mountable { (req: any, res: any): void; use(...args: any[]): this; }";

  it.each([
    ["routers, which goes at the root", "Mountable[]", null],
    ["paths and routers", "(string | Mountable)[]", MAY_BE_MOUNTED],
    ["anything", "any[]", MAY_BE_MOUNTED],
  ])(
    "goes by the type of a list spread into app.use, with a list of %s",
    async (_, type, expected) => {
      const summaries = await appWith(`
        ${MOUNTABLE}
        declare const listed: ${type};
        app.use("/o", orders);
        app.use(...listed);
      `);
      expect(doubtsOf(summaries)).toEqual({ "/me": expected, "/o/list": null });
    },
  );

  it("keeps the path when what the mount takes is typed as a plain function", async () => {
    const summaries = await appWith(`
      declare function docs(version: string): (req: any, res: any) => void;
      app.use("/docs", docs("v1"));
      app.use(users);
    `);
    expect(pathsOf(summaries)).toEqual(["/list", "/me"]);
  });

  it("doubts the path when what the mount takes is typed as a router", async () => {
    const summaries = await appWith(`
      ${MOUNTABLE}
      declare function pickRouter(): Mountable;
      app.use("/o", orders);
      app.use("/api", pickRouter());
    `);
    expect(doubtsOf(summaries)).toEqual({
      "/me": MAY_BE_MOUNTED,
      "/o/list": null,
    });
  });

  it("doesn't take the path a test mounts the router at instead", async () => {
    const summaries = await extracted({
      "/routers.ts": ROUTERS,
      "/app.ts": `
        import express from "express";
        import { orders } from "./routers";
        declare function pickRouter(): unknown;
        const app = express();
        app.use("/o", orders);
        app.use("/api", pickRouter());
        app.listen(3000);
      `,
      "/users.test.ts": `
        import express from "express";
        import { users } from "./routers";
        const app = express();
        app.use("/only-in-tests", users);
        app.listen(0);
      `,
    });
    expect(doubtsOf(summaries)).toEqual({
      "/me": MAY_BE_MOUNTED,
      "/o/list": null,
    });
  });
});

describe("mounts that write their path another way", () => {
  it("gives a route per path when the mount lists several", async () => {
    const summaries = await appWith(`app.use(["/v1", "/v2"], users);`);
    expect(pathsOf(summaries)).toEqual(["/list", "/v1/me", "/v2/me"]);
  });

  it("puts a router mounted with no path under its parent's prefix", async () => {
    const summaries = await appWith(`
      const api = express.Router();
      api.use(users);
      api.use((req, res, next) => next(), orders);
      app.use("/api", api);
    `);
    expect(pathsOf(summaries)).toEqual(["/api/list", "/api/me"]);
  });

  it("mounts two routers passed with no path, and still reads an unmounted one's route", async () => {
    const summaries = await appWith(`
      const api = express.Router();
      api.get("/status", (req, res) => { res.json({}); });
      app.use(users, orders);
    `);
    expect(pathsOf(summaries)).toEqual(["/list", "/me", "/status"]);
  });

  it("leaves out a test's own mount of a router production mounts", async () => {
    const summaries = await extracted({
      "/routers.ts": ROUTERS,
      "/app.ts": `
        import express from "express";
        import { users } from "./routers";
        const app = express();
        app.use("/api", users);
        app.listen(3000);
      `,
      "/users.test.ts": `
        import express from "express";
        import { users } from "./routers";
        const app = express();
        app.use("/only-in-tests", users);
        app.listen(0);
      `,
    });
    expect(pathsOf(summaries)).toEqual(["/api/me", "/list"]);
  });

  const TEST_APP = `
    import express from "express";
    import { orders } from "./routers";
    const app = express();
    app.use("/api", orders);
    const fake = express.Router();
    fake.get("/ping", (req, res) => { res.json({}); });
    app.use("/fake", fake);
    app.listen(0);
  `;

  it("keeps a route at the root when a test mounts its router under a path", async () => {
    const summaries = await extracted({
      "/routers.ts": ROUTERS,
      "/app.ts": `
        import express from "express";
        import { orders, users } from "./routers";
        const app = express();
        app.use(orders);
        app.use("/u", users);
        app.listen(3000);
      `,
      "/orders.test.ts": TEST_APP,
    });
    expect(doubtsOf(summaries)).toEqual({
      "/list": null,
      "/u/me": null,
      "/fake/ping": null,
    });
  });

  it("doubts the written path of a route only a test mounts, and reads a test's own router", async () => {
    const summaries = await extracted({
      "/routers.ts": ROUTERS,
      "/orders.test.ts": TEST_APP,
    });
    expect(doubtsOf(summaries)).toEqual({
      "/list":
        "suss found only a test mounting this route's router, at orders.test.ts:5, so a prefix may be missing from its path",
      "/me": null,
      "/fake/ping": null,
    });
  });

  it("keeps a test's own mount when production has one suss can't follow", async () => {
    const summaries = await extracted({
      "/routers.ts": ROUTERS,
      "/app.ts": `
        import express from "express";
        declare function pickRouter(): unknown;
        const app = express();
        app.use("/v1", pickRouter());
        app.listen(3000);
      `,
      "/orders.test.ts": TEST_APP,
    });
    expect(doubtsOf(summaries)).toEqual({
      "/list": MAY_BE_MOUNTED,
      "/me": MAY_BE_MOUNTED,
      "/fake/ping": null,
    });
  });
});

describe("what is known of a route whose path suss couldn't read in full", () => {
  /** For each route of the app that wasn't read in full, the paths it may be served at. */
  async function fitsFrom(routes: string): Promise<(string[] | null)[]> {
    const summaries = await extracted({
      "/app.ts": `
        import express from "express";
        declare const settings: { base: string; reports: string };
        const app = express();
        ${routes}
        app.listen(3000);
      `,
    });
    return summaries.flatMap((one) => {
      const unread = readHttpMetadata(one)?.unreadPath;
      return unread === undefined ? [] : [unread.fits ?? null];
    });
  }

  it.each([
    ["its router's prefix", `app.use("/admin", users);`, ["/admin/{path*}"]],
    [
      "each prefix of a router mounted twice",
      `app.use("/v1", users); app.use("/v2", users);`,
      ["/v1/{path*}", "/v2/{path*}"],
    ],
    [
      "nothing when one of its router's prefixes is unread too",
      `app.use("/admin", users); app.use(settings.base, users);`,
      null,
    ],
  ])("says %s for a path that wasn't read", async (_what, mounts, fits) => {
    expect(
      await fitsFrom(`
        const users = express.Router();
        users.get(settings.reports, (req, res) => { res.json({}); });
        ${mounts}
      `),
    ).toEqual([fits]);
  });

  it("says how the path ends when a mount's prefix wasn't read", async () => {
    expect(
      await fitsFrom(`
        const users = express.Router();
        users.get("/all", (req, res) => { res.json({}); });
        users.get("/:id", (req, res) => { res.json({}); });
        app.use(settings.base, users);
      `),
    ).toEqual([["/{path*}/all"], ["/{path*}/:id"]]);
  });

  it("says how the path ends for a router mounted under itself", async () => {
    expect(
      await fitsFrom(`
        const users = express.Router();
        users.get("/all", (req, res) => { res.json({}); });
        users.use("/more", users);
        app.use("/u", users);
      `),
    ).toContainEqual(["/{path*}/all"]);
  });

  it("says nothing of a route whose path was read", async () => {
    expect(
      await fitsFrom(`
        const users = express.Router();
        users.get("/all", (req, res) => { res.json({}); });
        app.use("/u", users);
      `),
    ).toEqual([]);
  });
});

describe("a mount that starts with a package's middleware", () => {
  /** What each package exports, which a project that installed them can see. */
  const TYPES = `
    type Handler = (req: any, res: any, next: () => void) => void;
    declare module "cors" { export default function cors(): Handler; }
    declare module "guard" {
      export const authenticate: Handler;
      export const guard: { check(kind: string): Handler };
      export function upload(options?: object): { none(): Handler };
      export class Limiter { middleware(): Handler }
    }
    declare module "config" {
      const config: { get(key: string): string };
      export default config;
    }
  `;
  const IMPORTS = `
    import express from "express";
    import cors from "cors";
    import config from "config";
    import { authenticate, guard, Limiter, upload } from "guard";
    import { orders, users } from "./routers";
    import { shared } from "./shared";
    const app = express();
  `;
  const app = (mounts: string, installed: boolean) =>
    extracted({
      "/routers.ts": ROUTERS,
      "/shared.ts": `export { authenticate as shared } from "guard";`,
      "/app.ts": `${IMPORTS}\n${mounts}\napp.listen(3000);`,
      "/package.json": manifestListing("cors", "guard", "config", "helmet"),
      ...(installed ? { "/types.d.ts": TYPES } : {}),
    });

  const middleware: Record<string, string> = {
    "a call": "cors()",
    "a name": "authenticate",
    "a member": "guard.check",
    "a call on a member": `guard.check("jwt")`,
    "a call on what a call gives": "upload({}).none()",
    "a call on something constructed": "new Limiter().middleware()",
    "a name another file exports again": "shared",
    "a variable set to a call": "limiter",
    "a method of a variable": "files.none()",
    "a list": "[cors(), (req: any, res: any, next: any) => next()]",
  };
  for (const [name, written] of Object.entries(middleware)) {
    const mounts = `
      const limiter = cors();
      const files = upload();
      app.use(${written}, users);
      app.use("/o", orders);
    `;

    it(`gives the bare path at low confidence with no package installed, for ${name}`, async () => {
      const doubts = doubtsOf(await app(mounts, false));
      expect(Object.keys(doubts).sort()).toEqual(["/me", "/o/list"]);
      expect(doubts["/me"]).toContain(`suss took \`${written}\``);
      expect(doubts["/o/list"]).toBeNull();
    });

    it(`gives the bare path for sure once the package is installed, for ${name}`, async () => {
      expect(doubtsOf(await app(mounts, true))).toEqual({
        "/me": null,
        "/o/list": null,
      });
    });
  }

  it("follows a package loaded with require, and not a project file loaded that way", async () => {
    const mounts = `
      declare const require: any;
      const helmet = require("helmet");
      app.use(helmet(), users);
      app.use(require("./settings").base, orders);
    `;
    const doubts = doubtsOf(await app(mounts, false));
    expect(doubts).toEqual({
      "/me": expect.stringContaining("the package helmet"),
      "/list": PREFIX_UNREAD,
    });
  });

  it("is sure of the path after the framework's own middleware", async () => {
    const mounts = "app.use(express.json(), users);";
    expect(doubtsOf(await app(mounts, false))["/me"]).toBeNull();
  });

  it("takes it for a prefix when the package's types say the value is a string", async () => {
    const mounts = `app.use(config.get("base"), users);`;
    expect(doubtsOf(await app(mounts, true))["/me"]).toEqual(PREFIX_UNREAD);
  });

  it("takes it for a prefix when a project's own value has no type", async () => {
    const mounts = `
      declare const settings: any;
      app.use(settings.base, users);
    `;
    expect(doubtsOf(await app(mounts, false))["/me"]).toEqual(PREFIX_UNREAD);
  });

  it("takes it for a prefix when the framework's mount takes only a path there", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import { Hono } from "hono";
        import config from "config";
        const users = new Hono();
        users.get("/me", (c) => c.json({}));
        const app = new Hono();
        app.route(config.get("base"), users);
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [honoLikePack],
      cacheDir: null,
    }).extractAll();
    expect(doubtsOf(summaries)).toEqual({ "/me": PREFIX_UNREAD });
  });

  it("is sure of a path another mount gives without a guess", async () => {
    const mounts = "app.use(cors(), users); app.use(users);";
    expect(doubtsOf(await app(mounts, false))["/me"]).toBeNull();
  });

  for (const installed of [false, true]) {
    const packages = installed ? "installed" : "missing";

    it(`keeps the path of a router nothing mounts beside a package's value passed by name, with the package ${packages}`, async () => {
      const mounts = `
        app.use("/docs", guard.check, guard.check("jwt"));
        app.use(authenticate, guard.check);
        app.use(users);
      `;
      expect(doubtsOf(await app(mounts, installed))).toEqual({
        "/me": null,
        "/list": null,
      });
    });
  }

  const spreads: Record<string, string> = {
    "spread into the call": `
      const common = [cors(), authenticate];
      app.use(...common, users);
    `,
    "spread into a list": `
      const common = [cors(), authenticate];
      app.use([...common], users);
    `,
    "spread through another list": `
      const first = [cors()];
      const common = [...first, authenticate];
      app.use([...common, guard.check], users);
    `,
    "spread with the router in it": `
      const common = [cors(), users];
      app.use(...common);
    `,
  };
  for (const [name, mounts] of Object.entries(spreads)) {
    it(`follows middleware ${name}, and is sure of the path once the packages are installed`, async () => {
      const missing = doubtsOf(await app(mounts, false));
      expect(Object.keys(missing).sort()).toEqual(["/list", "/me"]);
      expect(missing["/me"]).toContain("the package cors");
      expect(missing["/list"]).toBeNull();
      expect(doubtsOf(await app(mounts, true))).toEqual({
        "/me": null,
        "/list": null,
      });
    });
  }

  it("is sure of the path after a spread list of the project's own functions", async () => {
    const mounts = `
      function audit(req: any, res: any, next: any) { next(); }
      const common = [audit, (req: any, res: any, next: any) => next()];
      app.use(...common, users);
      app.use([...common], orders);
    `;
    expect(doubtsOf(await app(mounts, false))).toEqual({
      "/me": null,
      "/list": null,
    });
  });

  it("mounts a spread router at the path before it, and reads a path that is spread", async () => {
    const mounts = `
      const guarded = [authenticate, users];
      const placed = ["/o", orders] as const;
      app.use("/u", ...guarded);
      app.use(...placed);
    `;
    expect(pathsOf(await app(mounts, false))).toEqual(["/o/list", "/u/me"]);
  });

  const unfollowed: Record<string, string> = {
    "something pushes to": `
      const common: any[] = [cors()];
      common.push(config.get("base"));
    `,
    "another function returns": `
      declare function loadCommon(): any[];
      const common = loadCommon();
    `,
  };
  for (const [name, list] of Object.entries(unfollowed)) {
    it(`doubts the path after a spread list that ${name}`, async () => {
      const spread = `${list}\napp.use(...common, users);`;
      expect(doubtsOf(await app(spread, false))["/me"]).toEqual(PREFIX_UNREAD);
      const listed = `${list}\napp.use([...common], users);`;
      expect(doubtsOf(await app(listed, false))["/me"]).toEqual(PREFIX_UNREAD);
    });
  }

  it("doubts the path of routers that may be in a spread list it can't follow", async () => {
    const mounts = `
      declare function loadRouters(): any[];
      app.use(...loadRouters());
    `;
    expect(doubtsOf(await app(mounts, false))).toEqual({
      "/list": MAY_BE_MOUNTED,
      "/me": MAY_BE_MOUNTED,
    });
  });
});

describe("a mounted import that doesn't resolve", () => {
  /** The app and its two routers, with `from` imported and used in `mounts`. */
  const files = (from: string, mounts: string) => ({
    "routers.ts": ROUTERS,
    "app.ts": `
      import express from "express";
      import users, { makeRouter } from "${from}";
      import { orders } from "./routers";
      const app = express();
      app.use("/o", orders);
      ${mounts}
      app.listen(3000);
    `,
  });
  const LAST: Record<string, string> = {
    "a name": `app.use("/api", users);`,
    "a call": `app.use("/api", makeRouter());`,
  };
  const FIRST: Record<string, string> = {
    "a name": "app.use(users, orders);",
    "a call": "app.use(makeRouter(), orders);",
  };
  const memory = (from: string, mounts: string, manifest?: string) =>
    extracted({
      ...Object.fromEntries(
        Object.entries(files(from, mounts)).map(([name, text]) => [
          `/${name}`,
          text,
        ]),
      ),
      ...(manifest === undefined ? {} : { "/package.json": manifest }),
    });

  it("keeps each route's own path after a package no package.json lists, and says so", async () => {
    const found = await extracted({
      "/package.json": manifestListing("express"),
      "/app.ts": `
        import express, { Router } from "express";
        import cors from "cors";
        import { authenticate } from "some-auth-lib";
        import config from "config";
        const app = express();
        const a = Router();
        const b = Router();
        const c = Router();
        const d = Router();
        a.get("/a", (req, res) => { res.json({}); });
        b.get("/b", (req, res) => { res.json({}); });
        c.get("/c", (req, res) => { res.json({}); });
        d.get("/d", (req, res) => { res.json({}); });
        app.use(cors(), a);
        app.use(express.json(), b);
        app.use(authenticate, c);
        app.use(config.get("base"), d);
      `,
    });
    const doubts = doubtsOf(found);
    expect(Object.keys(doubts).sort()).toEqual(["/a", "/b", "/c", "/d"]);
    expect(doubts["/b"]).toBeNull();
    for (const [route, name] of [
      ["/a", "cors"],
      ["/c", "some-auth-lib"],
      ["/d", "config"],
    ] as const) {
      expect(doubts[route]).toContain(
        `the package ${name}, which isn't installed or in a package.json`,
      );
    }
  });

  it("takes a value of Node's own for a prefix, and one from a file or alias the tsconfig maps", async () => {
    const joined = { "/api/v1/list": null, "/me": null };
    const unread = { "/list": PREFIX_UNREAD, "/me": null };
    for (const [from, options, expected] of [
      ["path", {}, joined],
      ["node:path", {}, joined],
      ["settings/base", { baseUrl: "/" }, unread],
      ["shop/base", { baseUrl: "/", paths: { "shop/*": ["lib/*"] } }, unread],
    ] as const) {
      const project = createTestProject();
      project.compilerOptions.set(options as object);
      project.getFileSystem().writeFileSync("/package.json", "{}");
      project.createSourceFile("/routers.ts", ROUTERS);
      project.createSourceFile(
        "/settings/base.ts",
        "declare const read: any; export default read;",
      );
      project.createSourceFile(
        "/app.ts",
        `
          import express from "express";
          import base from "${from}";
          import { orders } from "./routers";
          const app = express();
          app.use(base.join("/api", "v1"), orders);
        `,
      );
      const found = await createTypeScriptAdapter({
        project,
        frameworks: [expressLikePack],
        cacheDir: null,
      }).extractAll();
      expect(doubtsOf(found), from).toEqual(expected);
    }
  });

  it("keeps the path after an unlisted package when the tsconfig has a baseUrl and a catch-all path", async () => {
    const project = createTestProject();
    project.compilerOptions.set({ baseUrl: "/", paths: { "*": ["types/*"] } });
    project.createSourceFile("/routers.ts", ROUTERS);
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        import cors from "cors";
        import { orders } from "./routers";
        const app = express();
        app.use(cors(), orders);
      `,
    );
    const found = await createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    }).extractAll();
    expect(doubtsOf(found)["/list"]).toContain("the package cors");
  });

  it("may be a router as the last argument, from a package nothing lists", async () => {
    for (const mounts of Object.values(LAST)) {
      const found = await memory(
        "shop-routes",
        mounts,
        manifestListing("cors"),
      );
      expect(doubtsOf(found)).toEqual({
        "/me": MAY_BE_MOUNTED,
        "/o/list": null,
      });
    }
  });

  const ownCode: Record<string, string> = {
    "an alias under @/": "@/routes/users",
    "an alias under ~/": "~/routes/users",
    "an alias under #lib/": "#lib/users",
  };
  for (const [name, from] of Object.entries(ownCode)) {
    for (const [written, mounts] of Object.entries(LAST)) {
      it(`may be a router as the last argument, for ${written} from ${name}`, async () => {
        const found = await memory(from, mounts, manifestListing("cors"));
        expect(doubtsOf(found)).toEqual({
          "/me": MAY_BE_MOUNTED,
          "/o/list": null,
        });
      });
    }

    for (const [written, mounts] of Object.entries(FIRST)) {
      it(`isn't taken for middleware as the first argument, for ${written} from ${name}`, async () => {
        const found = await memory(from, mounts, manifestListing("cors"));
        expect(doubtsOf(found)["/list"]).toEqual(PREFIX_UNREAD);
      });
    }
  }

  it("is a package's value when a package.json lists it", async () => {
    for (const mounts of Object.values(LAST)) {
      const found = await memory(
        "@shop/docs/ui",
        mounts,
        manifestListing("@shop/docs"),
      );
      expect(doubtsOf(found)).toEqual({ "/o/list": null, "/me": null });
    }
    for (const mounts of Object.values(FIRST)) {
      const found = await memory(
        "@shop/docs/ui",
        mounts,
        manifestListing("@shop/docs"),
      );
      expect(doubtsOf(found)["/list"]).toContain("the package @shop/docs");
    }
  });

  const workspaces: Record<string, Record<string, string>> = {
    "a workspace: version": {
      "package.json": JSON.stringify({
        dependencies: { "@shop/users": "workspace:*" },
      }),
    },
    "a workspace package under its version": {
      "package.json": JSON.stringify({
        workspaces: ["packages/*"],
        dependencies: { "@shop/users": "^1.0.0" },
      }),
      "packages/users/package.json": JSON.stringify({ name: "@shop/users" }),
    },
    "nothing, for a workspace package": {
      "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
      "packages/users/package.json": JSON.stringify({ name: "@shop/users" }),
    },
  };
  for (const [name, manifests] of Object.entries(workspaces)) {
    it(`may be a router when the package.json lists ${name} that isn't linked`, async () => {
      for (const mounts of Object.values(LAST)) {
        const found = await extractedOnDisk({
          ...manifests,
          ...files("@shop/users", mounts),
        });
        expect(doubtsOf(found)).toEqual({
          "/me": MAY_BE_MOUNTED,
          "/o/list": null,
        });
      }
      for (const mounts of Object.values(FIRST)) {
        const found = await extractedOnDisk({
          ...manifests,
          ...files("@shop/users", mounts),
        });
        expect(doubtsOf(found)["/list"]).toEqual(PREFIX_UNREAD);
      }
    });
  }
});

describe("a cached run after an edit to package.json", () => {
  const MANIFEST = { name: "shop", dependencies: { cors: "^2.0.0" } };
  let root: string;

  beforeEach(() => {
    root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "suss-mount-cache-")),
    );
    const files: Record<string, string> = {
      "tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true, noLib: true },
        include: ["**/*.ts"],
      }),
      "package.json": JSON.stringify(MANIFEST),
      "routers.ts": ROUTERS,
      "app.ts": `
        import cors from "cors";
        import express from "express";
        import { orders, users } from "./routers";
        const app = express();
        app.use(cors(), users);
        app.use("/o", orders);
        app.listen(3000);
      `,
    };
    for (const [name, text] of Object.entries(files)) {
      fs.writeFileSync(path.join(root, name), text);
    }
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** The paths a run over the cache gives, how the cache served it, and how many files it read again. */
  async function cachedRun(manifest: object) {
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify(manifest));
    vi.resetModules();
    const module = await import("../adapter.js");
    const served: (string | undefined)[] = [];
    const readAgain: (number | undefined)[] = [];
    const summaries = await module
      .createTypeScriptAdapter({
        tsConfigFilePath: path.join(root, "tsconfig.json"),
        projectRoot: root,
        frameworks: [expressLikePack],
        cacheDir: path.join(root, ".suss", "cache"),
        onCacheDiagnostic: (diagnostic) => {
          served.push(diagnostic.kind);
          readAgain.push(diagnostic.partial?.rootsReextracted);
        },
      })
      .extractAll();
    return {
      paths: pathsOf(summaries),
      doubts: doubtsOf(summaries),
      served: served.at(-1),
      readAgain: readAgain.at(-1),
    };
  }

  it("reads only the file with the mounts again when no answer changes", async () => {
    await cachedRun(MANIFEST);
    expect(await cachedRun(MANIFEST)).toMatchObject({ served: "hit" });
    const edited = { ...MANIFEST, scripts: { build: "tsc" } };
    expect(await cachedRun(edited)).toMatchObject({
      paths: ["/me", "/o/list"],
      served: "partial",
      readAgain: 1,
    });
  });

  it("reads a router's file again when its mount's package is no longer listed", async () => {
    await cachedRun(MANIFEST);
    expect(await cachedRun({ name: "shop" })).toMatchObject({
      paths: ["/me", "/o/list"],
      served: "partial",
      readAgain: 2,
    });
  });

  it("keeps two helpers' routers apart when one is renamed to the other's name and back", async () => {
    const helpersWith = (router: string) =>
      fs.writeFileSync(
        path.join(root, "helpers.ts"),
        `
          import express, { Router } from "express";
          export function one(app: express.Express) {
            const r = Router();
            r.get("/a", (req, res) => { res.json({}); });
            app.use("/one", r);
          }
          export function two(app: express.Express) {
            const ${router} = Router();
            ${router}.get("/b", (req, res) => { res.json({}); });
            app.use("/two", ${router});
          }
        `,
      );
    fs.writeFileSync(
      path.join(root, "app.ts"),
      `
        import express from "express";
        import { one, two } from "./helpers";
        const app = express();
        one(app);
        two(app);
        app.listen(3000);
      `,
    );
    const mounted = expect.arrayContaining(["/one/a", "/two/b"]);

    helpersWith("users");
    expect((await cachedRun(MANIFEST)).paths).toEqual(mounted);
    helpersWith("r");
    expect(await cachedRun(MANIFEST)).toMatchObject({
      paths: mounted,
      served: "partial",
    });
    helpersWith("users");
    expect(await cachedRun(MANIFEST)).toMatchObject({
      paths: mounted,
      served: "partial",
    });
  });

  it("counts the mount in a test folder's helper only while production code imports it", async () => {
    const write = (name: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      fs.writeFileSync(path.join(root, name), text);
    };
    const appWithSetup = (setup: string) =>
      write(
        "app.ts",
        `
          import express from "express";
          ${setup}
          const app = express();
          app.listen(3000);
        `,
      );
    write(
      "test/support/mountAll.ts",
      `
        import express from "express";
        import { orders } from "../../routers";
        export function mountAll(app: express.Express) {
          app.use("/api", orders);
        }
      `,
    );
    write("test/support/index.ts", `export * from "./mountAll";`);
    write(
      "test/orders.ts",
      `
        import express from "express";
        import { mountAll } from "./support";
        mountAll(express());
      `,
    );
    const onlyTests = {
      "/list":
        "suss found only a test mounting this route's router, at test/support/mountAll.ts:5, so a prefix may be missing from its path",
      "/me": null,
    };
    const imported = { "/api/list": null, "/me": null };
    const importing = `
      import { mountAll } from "./test/support";
      export const setUp = mountAll;
    `;

    appWithSetup("");
    expect((await cachedRun(MANIFEST)).doubts).toEqual(onlyTests);
    appWithSetup(importing);
    expect((await cachedRun(MANIFEST)).doubts).toEqual(imported);
    appWithSetup("");
    expect((await cachedRun(MANIFEST)).doubts).toEqual(onlyTests);
  });
});

describe("a router whose variable has the same name as another in its file", () => {
  /** A function that mounts its own router, with one route on it. */
  const helper = (name: string, prefix: string, path: string, router = "r") => `
    export function ${name}(app: express.Express) {
      const ${router} = Router();
      ${router}.get("${path}", (req, res) => { res.json({}); });
      app.use("${prefix}", ${router});
    }
  `;
  const IMPORTS = `import express, { Router } from "express";`;
  const ONE = helper("one", "/one", "/a");
  const TWO = helper("two", "/two", "/b");
  const START =
    "const app = express();\none(app);\ntwo(app);\napp.listen(3000);";

  it.each<[string, Record<string, string>, string[]]>([
    [
      "in two helpers beside the app",
      { "/app.ts": `${IMPORTS}${ONE}${TWO}${START}` },
      ["/one/a", "/two/b"],
    ],
    [
      "in two helpers of one other file",
      {
        "/helpers.ts": `${IMPORTS}${ONE}${TWO}`,
        "/app.ts": `import express from "express";\nimport { one, two } from "./helpers";\n${START}`,
      },
      ["/one/a", "/two/b"],
    ],
    [
      "in two helpers taken out of a CommonJS module",
      {
        "/helpers.js": `
          const { Router } = require("express");
          const one = (app) => {
            const r = Router();
            r.get("/a", (req, res) => { res.json({}); });
            app.use("/one", r);
          };
          const two = (app) => {
            const r = Router();
            r.get("/b", (req, res) => { res.json({}); });
            app.use("/two", r);
            app.get("/c", (req, res) => { res.json({}); });
          };
          module.exports = { one, two };
        `,
        "/app.js": `const express = require("express");\nconst { one, two } = require("./helpers");\n${START}`,
      },
      ["/c", "/one/a", "/two/b"],
    ],
    [
      "in two helpers with a file each",
      {
        "/one.ts": `${IMPORTS}${ONE}`,
        "/two.ts": `${IMPORTS}${TWO}`,
        "/app.ts": `import express from "express";\nimport { one } from "./one";\nimport { two } from "./two";\n${START}`,
      },
      ["/one/a", "/two/b"],
    ],
    [
      "in a function nested in the other's",
      {
        "/app.ts": `
          ${IMPORTS}
          function outer(app: express.Express) {
            const r = Router();
            function inner(parent: Router) {
              const r = Router();
              r.get("/b", (req, res) => { res.json({}); });
              parent.use("/inner", r);
            }
            inner(r);
            r.get("/a", (req, res) => { res.json({}); });
            app.use("/outer", r);
          }
          const app = express();
          outer(app);
          app.listen(3000);
        `,
      },
      ["/outer/a", "/outer/inner/b"],
    ],
    [
      "in a function, over one the module declares",
      {
        "/app.ts": `
          ${IMPORTS}
          const app = express();
          const r = Router();
          r.get("/a", (req, res) => { res.json({}); });
          app.use("/module", r);
          function own() {
            const r = Router();
            r.get("/b", (req, res) => { res.json({}); });
            app.use("/own", r);
          }
          own();
          app.listen(3000);
        `,
      },
      ["/module/a", "/own/b"],
    ],
    [
      "in a block, over one outside it",
      {
        "/app.ts": `
          ${IMPORTS}
          const app = express();
          const r = Router();
          {
            const r = Router();
            r.get("/b", (req, res) => { res.json({}); });
            app.use("/block", r);
          }
          r.get("/a", (req, res) => { res.json({}); });
          app.use("/outside", r);
          app.listen(3000);
        `,
      },
      ["/block/b", "/outside/a"],
    ],
    [
      "as the parameter of two functions given different routers",
      {
        "/app.ts": `
          ${IMPORTS}
          const app = express();
          const first = Router();
          const second = Router();
          function listOrders(r: Router) {
            r.get("/a", (req, res) => { res.json({}); });
          }
          function listUsers(r: Router) {
            r.get("/b", (req, res) => { res.json({}); });
          }
          listOrders(first);
          listUsers(second);
          app.use("/first", first);
          app.use("/second", second);
          app.listen(3000);
        `,
      },
      ["/first/a", "/second/b"],
    ],
  ])("%s", async (_where, files, paths) => {
    expect(pathsOf(await extracted(files))).toEqual(paths);
  });

  it.each<[string, string, string[]]>([
    [
      "mounted once each, before and after the write",
      `
        r.get("/a", (req, res) => { res.json({}); });
        app.use("/first", r);
        r = Router();
        r.get("/b", (req, res) => { res.json({}); });
        app.use("/second", r);
      `,
      ["/first/a", "/second/b"],
    ],
    [
      "mounted only after a write in a branch",
      `
        r.get("/a", (req, res) => { res.json({}); });
        if (process.env.PLAIN === "1") {
          r = Router();
        }
        r.get("/b", (req, res) => { res.json({}); });
        app.use("/either", r);
      `,
      ["/either/a", "/either/b"],
    ],
    [
      "passed through a function suss can't read",
      `
        r.get("/a", (req, res) => { res.json({}); });
        r = traced(r);
        r.get("/b", (req, res) => { res.json({}); });
      `,
      ["/a", "/b"],
    ],
  ])("written again, %s", async (_where, body, paths) => {
    const summaries = await extracted({
      "/app.ts": `${IMPORTS}
        import { traced } from "tracing";
        const app = express();
        let r = Router();
        ${body}
        app.listen(3000);
      `,
    });

    expect(pathsOf(summaries)).toEqual(paths);
  });

  it("reads no route from a parameter that isn't the app", async () => {
    const summaries = await extracted({
      "/app.ts": `
        import express from "express";
        interface Cache { get(key: string, fill: () => string): string }
        const app = express();
        app.get("/a", (req, res) => { res.json({}); });
        export function warm(app: Cache) {
          app.get("/not-a-route", () => "x");
        }
        app.listen(3000);
      `,
    });

    expect(pathsOf(summaries)).toEqual(["/a"]);
  });

  // The store has no facts for such a file, so nothing follows its mounts.
  it("still lists the routes of a JavaScript file the tsconfig leaves out", async () => {
    const project = new Project({
      useInMemoryFileSystem: true,
      compilerOptions: { ...testCompilerOptions, allowJs: false },
    });
    project.createSourceFile(
      "/app.js",
      `
        import express, { Router } from "express";
        const app = express();
        function one() {
          const r = Router();
          r.get("/a", (req, res) => { res.json({}); });
          app.use("/one", r);
        }
        function two() {
          const r = Router();
          r.get("/b", (req, res) => { res.json({}); });
          app.use("/two", r);
        }
        one();
        two();
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    }).extractAll();

    expect(pathsOf(summaries)).toEqual(["/a", "/b"]);
  });
});

describe("mount prefix composition, end to end", () => {
  it("composes a mount that crosses a file boundary", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/routes/ordersRouter.ts",
      `
        import { Router } from "express";
        export const ordersRouter = Router();
        ordersRouter.get("/_health", (req, res) => { res.json({ ok: true }); });
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        import { ordersRouter } from "./routes/ordersRouter";
        const app = express();
        app.use("/api/orders", ordersRouter);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(pathsOf(summaries)).toEqual(["/api/orders/_health"]);
  });

  it("composes a mount declared in the same file", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express, { Router } from "express";
        const app = express();
        const ordersRouter = Router();
        ordersRouter.get("/_health", (req, res) => { res.json({ ok: true }); });
        app.use("/api/orders", ordersRouter);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(pathsOf(summaries)).toEqual(["/api/orders/_health"]);
  });

  it("doubts the written path when the mount's prefix doesn't read", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express, { Router } from "express";
        declare function readPrefix(): string;
        const app = express();
        const ordersRouter = Router();
        ordersRouter.get("/_health", (req, res) => { res.json({ ok: true }); });
        app.use(readPrefix(), ordersRouter);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(doubtsOf(summaries)).toEqual({ "/_health": PREFIX_UNREAD });
    expect(gapsOf(summaries)).toEqual([]);
  });

  it("composes the default a mount's prefix takes over a value that does not read", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express, { Router } from "express";
        const app = express();
        const ordersRouter = Router();
        ordersRouter.get("/_health", (req, res) => { res.json({ ok: true }); });
        app.use(process.env.SHOP_BASE ?? "/shop", ordersRouter);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(pathsOf(summaries)).toEqual(["/shop/_health"]);
  });

  it("doubts an unmounted router's path when some mounted router can't be resolved", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express, { Router } from "express";
        declare function pickRouter(): unknown;
        const app = express();
        const ordersRouter = Router();
        ordersRouter.get("/_health", (req, res) => { res.json({ ok: true }); });
        app.use("/api/orders", pickRouter());
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(doubtsOf(summaries)).toEqual({ "/_health": MAY_BE_MOUNTED });
  });

  it("composes a mount chained through more than one router", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/detailRouter.ts",
      `
        import { Router } from "express";
        export const detailRouter = Router();
        detailRouter.get("/:id", (req, res) => { res.json({}); });
      `,
    );
    project.createSourceFile(
      "/ordersRouter.ts",
      `
        import { Router } from "express";
        import { detailRouter } from "./detailRouter";
        export const ordersRouter = Router();
        ordersRouter.use("/orders", detailRouter);
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        import { ordersRouter } from "./ordersRouter";
        const app = express();
        app.use("/api", ordersRouter);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(pathsOf(summaries)).toEqual(["/api/orders/:id"]);
  });

  it("gives a router mounted at two prefixes a route at each", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/sharedRouter.ts",
      `
        import { Router } from "express";
        export const sharedRouter = Router();
        sharedRouter.get("/ping", (req, res) => { res.json({}); });
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        import { sharedRouter } from "./sharedRouter";
        const app = express();
        app.use("/api", sharedRouter);
        app.use("/internal", sharedRouter);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(pathsOf(summaries)).toEqual(["/api/ping", "/internal/ping"]);
  });

  it("gives one route for a router mounted twice at the identical prefix", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/sharedRouter.ts",
      `
        import { Router } from "express";
        export const sharedRouter = Router();
        sharedRouter.get("/ping", (req, res) => { res.json({}); });
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        import { sharedRouter } from "./sharedRouter";
        const app = express();
        app.use("/api", sharedRouter);
        app.use("/api", sharedRouter);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(pathsOf(summaries)).toEqual(["/api/ping"]);
  });

  it("strips a trailing slash off the mount's own prefix before joining", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express, { Router } from "express";
        const app = express();
        const ordersRouter = Router();
        ordersRouter.get("/_health", (req, res) => { res.json({ ok: true }); });
        app.use("/api/orders/", ordersRouter);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    // Bare concatenation would double the slash at the seam
    // ("/api/orders//_health"), which the pairing engine's path
    // normalizer does not collapse, so it would never pair against
    // the single-slash path an ALB rule or another reader states.
    expect(pathsOf(summaries)).toEqual(["/api/orders/_health"]);
  });

  it("composes a root mount to the route's own path unchanged", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express, { Router } from "express";
        const app = express();
        const ordersRouter = Router();
        ordersRouter.get("/health", (req, res) => { res.json({ ok: true }); });
        app.use("/", ordersRouter);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    // Bare concatenation would produce "//health", which the pairing
    // engine's path normalizer does not collapse either.
    expect(pathsOf(summaries)).toEqual(["/health"]);
  });

  it("composes a mounted router's own root route to a path that pairs with the mount alone", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express, { Router } from "express";
        const app = express();
        const ordersRouter = Router();
        ordersRouter.get("/", (req, res) => { res.json([]); });
        app.use("/api/orders", ordersRouter);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    // "/api/orders" + "/" composes to "/api/orders/". The pairing
    // engine's path normalizer strips a trailing slash before two
    // paths are compared, the same treatment a route written as
    // "/api/orders" (no mount) gets, so a listener rule or another
    // reader stating "GET /api/orders" still pairs with this route.
    expect(pathsOf(summaries)).toEqual(["/api/orders/"]);
  });

  it("composes a mount past middleware interposed between the prefix and the router", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/adminRouter.ts",
      `
        import { Router } from "express";
        export const adminRouter = Router();
        adminRouter.get("/settings", (req, res) => { res.json({}); });
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        import { adminRouter } from "./adminRouter";
        declare function requireAuth(req: any, res: any, next: any): void;
        const app = express();
        app.use("/admin", requireAuth, adminRouter);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(pathsOf(summaries)).toEqual(["/admin/settings"]);
  });

  it("composes a wildcard route on a mounted router, prefix and method together", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/routes/ordersRouter.ts",
      `
        import { Router } from "express";
        export const ordersRouter = Router();
        ordersRouter.all("/*", (req, res) => { res.json({}); });
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        import { ordersRouter } from "./routes/ordersRouter";
        const app = express();
        app.use("/api/orders", ordersRouter);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    const wildcard = summaries.find((s) => {
      const sem = s.identity.boundaryBinding?.semantics;
      return sem?.name === "rest" && sem.path === "/api/orders/*";
    });
    expect(wildcard).toBeDefined();
    const semantics = wildcard?.identity.boundaryBinding?.semantics;
    expect(semantics?.name === "rest" ? semantics.method : null).toBe("*");
  });

  it("mounts every argument that resolves to a router, not only one", async () => {
    // Express applies each handler argument at the same prefix, so
    // app.use("/a", r1, r2) mounts both r1 and r2 under /a, rather
    // than only whichever one a walk stops on first.
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express, { Router } from "express";
        const app = express();
        const r1 = Router();
        const r2 = Router();
        r1.get("/one", (req, res) => { res.json({}); });
        r2.get("/two", (req, res) => { res.json({}); });
        app.use("/a", r1, r2);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(pathsOf(summaries)).toEqual(["/a/one", "/a/two"]);
  });

  it("composes nothing across packs: an Express mount can't target a Hono app", async () => {
    // Both ordersRouter and honoApp resolve to something, and both
    // are at the same argument position, but only ordersRouter is
    // one of Express's own registration subjects. honoApp belongs to
    // the Hono pack's own registry, which an Express .use never
    // checks, so it is not a mount target here whatever it resolves
    // to; Express never runs a Hono instance as a sub-router.
    const project = createTestProject();
    project.createSourceFile(
      "/app.ts",
      `
        import express, { Router } from "express";
        import { Hono } from "hono";
        const app = express();
        const ordersRouter = Router();
        const honoApp = new Hono();
        ordersRouter.get("/_health", (req, res) => { res.json({ ok: true }); });
        honoApp.get("/status", (c) => c.json({ ok: true }));
        app.use("/api/orders", ordersRouter, honoApp);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack, honoLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    // The Express router composes; the Hono instance, mounted through
    // the same call, does not.
    expect(pathsOf(summaries)).toEqual(["/api/orders/_health", "/status"]);
  });

  it("gives a route at each full path when two mounts with the same prefix are on apps mounted differently", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/sharedRouter.ts",
      `
        import { Router } from "express";
        export const sharedRouter = Router();
        sharedRouter.get("/ping", (req, res) => { res.json({}); });
      `,
    );
    project.createSourceFile(
      "/app.ts",
      `
        import express from "express";
        import { sharedRouter } from "./sharedRouter";
        const rootApp = express();
        const app1 = express();
        const app2 = express();
        rootApp.use("/v1", app1);
        app1.use("/api", sharedRouter);
        app2.use("/api", sharedRouter);
      `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [expressLikePack],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();

    expect(pathsOf(summaries)).toEqual(["/api/ping", "/v1/api/ping"]);
  });
});
