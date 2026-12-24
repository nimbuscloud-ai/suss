// listChanges.test.ts: routers mounted in a loop over a list, by what else
// the program does with the list. `users` is always in it at "/u", and
// `orders` is what a change adds.

import { Project } from "ts-morph";
import { describe, expect, it } from "vitest";

import { testCompilerOptions } from "@suss/test-project";

import { createTypeScriptAdapter } from "../adapter.js";

import type { DiscoveryPattern, PatternPack } from "@suss/extractor";

const routable = (
  importName: string,
  servesOnlyMounted?: string[],
): DiscoveryPattern => ({
  kind: "handler",
  match: {
    type: "registrationCall",
    importModule: "express",
    importName,
    registrationChain: [".get"],
  },
  bindingExtraction: {
    method: { type: "fromRegistration", position: "methodName" },
    path: { type: "fromArgument", position: 0 },
  },
  mount: {
    method: "use",
    prefixPosition: 0,
    targetPosition: 1,
    ...(servesOnlyMounted === undefined ? {} : { servesOnlyMounted }),
  },
  requiresImport: ["express"],
});

const pack: PatternPack = {
  name: "express",
  protocol: "http",
  languages: ["typescript"],
  servedBeside: { servingCalls: [] },
  discovery: [routable("Router", ["Router"]), routable("express")],
  terminals: [],
  inputMapping: {
    type: "positionalParams",
    params: [
      { position: 0, role: "request" },
      { position: 1, role: "response" },
    ],
  },
};

const ROUTERS = `
  import { Router } from "express";
  export const users = Router();
  users.get("/me", (req, res) => { res.json({}); });
  export const orders = Router();
  orders.get("/list", (req, res) => { res.json({}); });
`;

const LIST = `const routes: any[] = [{ path: "/u", route: users }];`;
const LOOP = "for (const r of routes) { app.use(r.path, r.route); }";
const ENTRY = `{ path: "/o", route: orders }`;
const MAP = `const routes: any = { "/u": users };`;
const MAP_LOOP =
  "for (const [path, route] of Object.entries(routes)) { app.use(path, route); }";

/** Another file, which can import both routers and the list's own file. */
type Files = Record<string, string>;

const EXPORTED = `import { users } from "./routers"; export ${LIST}`;
const ADD = `import { orders } from "./routers";`;

/** Each route's path, and where the reason it is uncertain says the list may change or is exported. */
async function routesOf(
  body: string,
  others: Files = {},
): Promise<Record<string, string | null>> {
  // The shared test project keeps what each path imported in an earlier test.
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: testCompilerOptions,
  });
  const files: Files = {
    "/routers.ts": ROUTERS,
    ...others,
    "/app.ts": `import express from "express";
import { orders, users } from "./routers";
const app = express();
${body}
app.listen(3000);`,
  };
  for (const [name, text] of Object.entries(files)) {
    project.createSourceFile(name, text);
  }
  project.saveSync();
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [pack],
    cacheDir: null,
  }).extractAll();
  return Object.fromEntries(
    summaries.flatMap((one) => {
      const binding = one.identity.boundaryBinding?.semantics;
      const changedAt = one.confidence.reason?.match(
        /(?:may change|exported) at ([^\s,]+:\d+)/,
      );
      return binding?.name === "rest"
        ? [[binding.path ?? "(none)", changedAt?.[1] ?? null]]
        : [];
    }),
  );
}

describe("a list of routers that something may change before the loop", () => {
  const changed: [string, string, string, Files?][] = [
    ["its method", `${LIST}\nroutes.push(${ENTRY});\n${LOOP}`, "app.ts:5"],
    [
      "a push whose result is kept, in a class's method",
      `${LIST}\nclass Setup { add() { const n = routes.push(${ENTRY}); return n; } }\nnew Setup().add();\n${LOOP}`,
      "app.ts:5",
    ],
    [
      "a method called by its name in brackets",
      `${LIST}\nroutes["push"](${ENTRY});\n${LOOP}`,
      "app.ts:5",
    ],
    [
      "a method borrowed from Array.prototype",
      `${LIST}\nArray.prototype.push.apply(routes, [${ENTRY}]);\n${LOOP}`,
      "app.ts:5",
    ],
    ["an index", `${LIST}\nroutes[1] = ${ENTRY};\n${LOOP}`, "app.ts:5"],
    ["its length", `${LIST}\nroutes.length = 0;\n${LOOP}`, "app.ts:5"],
    ["an entry", `${LIST}\nroutes[0].path = "/x";\n${LOOP}`, "app.ts:5"],
    [
      "an entry in a callback",
      `${LIST}\nroutes.forEach((r) => { r.path = "/x"; });\n${LOOP}`,
      "app.ts:5",
    ],
    [
      "an entry in the loop",
      `${LIST}\nfor (const r of routes) { r.path = "/x"; app.use(r.path, r.route); }`,
      "app.ts:5",
    ],
    [
      "a second name",
      `${LIST}\nconst all = routes;\nall.push(${ENTRY});\n${LOOP}`,
      "app.ts:5",
    ],
    [
      "a list inside an entry",
      `${LIST}\nroutes[0].names.push("/x");\n${LOOP}`,
      "app.ts:5",
    ],
    [
      "an entry a method finds",
      `${LIST}\nroutes.find((r) => r.path === "/u").path = "/x";\n${LOOP}`,
      "app.ts:5",
    ],
    [
      "an entry in a named callback",
      `${LIST}\nfunction move(r: any) { r.path = "/x"; }\nroutes.forEach(move);\n${LOOP}`,
      "app.ts:6",
    ],
    [
      "a push after the loop",
      `${LIST}\n${LOOP}\nroutes.push(${ENTRY});`,
      "app.ts:6",
    ],
    [
      "a call that logs it",
      `${LIST}\nconsole.log(routes);\n${LOOP}`,
      "app.ts:5",
    ],
    [
      "a function that returns it",
      `${LIST}\nfunction all() { return routes; }\nall().push(${ENTRY});\n${LOOP}`,
      "app.ts:5",
    ],
    [
      "a function it is passed to",
      `${LIST}\nfunction add(list: any[]) { list.push(${ENTRY}); }\nadd(routes);\n${LOOP}`,
      "app.ts:6",
    ],
    [
      "a value suss can't follow",
      `declare const setup: { add(list: any[]): void };\n${LIST}\nsetup.add(routes);\n${LOOP}`,
      "app.ts:6",
    ],
    [
      "a function that runs whenever it is called",
      `${LIST}\nmount();\nfunction mount() { ${LOOP} }\nroutes.push(${ENTRY});`,
      "app.ts:7",
    ],
    [
      "an object it is written in",
      `const config: any = { routes: [{ path: "/u", route: users }] };\nconfig.routes.push(${ENTRY});\nfor (const r of config.routes) { app.use(r.path, r.route); }`,
      "app.ts:4",
    ],
    [
      "a key added to an object of routers",
      `${MAP}\nroutes["/o"] = orders;\n${MAP_LOOP}`,
      "app.ts:5",
    ],
    [
      "Object.assign",
      `${MAP}\nObject.assign(routes, { "/o": orders });\n${MAP_LOOP}`,
      "app.ts:5",
    ],
    [
      "an export another file adds to",
      `import { routes } from "./routes";\nimport "./add";\n${LOOP}`,
      "routes.ts:1",
      {
        "/routes.ts": EXPORTED,
        "/add.ts": `${ADD} import * as all from "./routes";\nall.routes.push(${ENTRY});`,
      },
    ],
    [
      "an export nothing else uses",
      `import { routes } from "./routes";\n${LOOP}`,
      "routes.ts:1",
      { "/routes.ts": EXPORTED },
    ],
    [
      "a default export",
      `import routes from "./routes";\n${LOOP}`,
      "routes.ts:2",
      {
        "/routes.ts": `import { users } from "./routers"; ${LIST}\nexport default routes;`,
      },
    ],
    [
      "a list written in a default export",
      `import routes from "./routes";\n${LOOP}`,
      "routes.ts:2",
      {
        "/routes.ts": `import { users } from "./routers";\nexport default [{ path: "/u", route: users }];`,
      },
    ],
    ...["module.exports.all", "h.all"].map(
      (exported): [string, string, string, Files] => [
        `a list written to ${exported}`,
        `const { all } = require("./routes");\nfor (const r of all) { app.use(r.path, r.route); }`,
        "routes.ts:3",
        {
          "/routes.ts": `import { users } from "./routers"; ${LIST}\nconst h = module.exports;\n${exported} = routes;`,
        },
      ],
    ),
    [
      "an export list",
      `import { all } from "./routes";\nfor (const r of all) { app.use(r.path, r.route); }`,
      "routes.ts:2",
      {
        "/routes.ts": `import { users } from "./routers"; ${LIST}\nexport { routes as all };`,
      },
    ],
  ];
  it.each(changed)("is in doubt because of %s", async (_, body, at, files) => {
    expect(await routesOf(body, files)).toEqual({ "/u/me": at, "/list": at });
  });

  it("is in doubt when its routers are spread into the mount", async () => {
    expect(
      await routesOf(
        "const all: any[] = [users];\nall.push(orders);\napp.use(...all);",
      ),
    ).toEqual({ "/me": "app.ts:5", "/list": "app.ts:5" });
  });

  it("keeps the paths of a list given to the mount itself", async () => {
    expect(
      await routesOf(
        `import { paths } from "./paths";\napp.use(paths, users);`,
        { "/paths.ts": `export const paths = ["/v1", "/v2"];` },
      ),
    ).toEqual({
      "/v1/me": "paths.ts:1",
      "/v2/me": "paths.ts:1",
      "/list": null,
    });
  });

  it("doesn't doubt a mount for its list of middleware", async () => {
    expect(
      await routesOf(
        `import { checks } from "./checks";\napp.use(...checks, users);\napp.use("/o", ...checks, orders);`,
        {
          "/checks.ts":
            "export const checks = [(req: any, res: any, next: any) => next()];",
        },
      ),
    ).toEqual({ "/me": null, "/o/list": null });
  });

  it("gives the routers of each value a name is set to", async () => {
    const at = "app.ts:5";
    expect(
      await routesOf(
        `let routes: any[] = [{ path: "/u", route: users }];\nroutes = [...routes, ${ENTRY}];\n${LOOP}`,
      ),
    ).toEqual({ "/u/me": at, "/o/list": at });
  });

  it("gives a doubt only about the mount when the list is of its paths", async () => {
    expect(
      await routesOf(
        `const paths = ["/u"];\npaths.push("/v");\nfor (const p of paths) { app.use(p, users); }`,
      ),
    ).toEqual({ "/u/me": "app.ts:5", "/list": null });
  });
});

describe("a list of routers that its file only reads", () => {
  const unchanged: [string, string][] = [
    ["it is only looped over", `${LIST}\n${LOOP}`],
    [
      "the loop is a callback",
      `${LIST}\nroutes.forEach((r) => app.use(r.path, r.route));`,
    ],
    [
      "the loop is written over it",
      `for (const r of [{ path: "/u", route: users }]) { app.use(r.path, r.route); }`,
    ],
    ["it is an object's entries", `${MAP}\n${MAP_LOOP}`],
    [
      "its length, its entries and its methods are read",
      `${LIST}\nif (routes.length === 0) { throw new Error(routes[0].path); }\nconst paths = routes.filter((r) => r.path).map((r) => r.path);\n${LOOP}`,
    ],
    ["it is spread", `${LIST}\nconst more = [...routes];\n${LOOP}`],
    [
      "it is sorted",
      `${LIST}\nroutes.sort((a, b) => a.path - b.path);\n${LOOP}`,
    ],
    [
      "the name is set once, after its declaration",
      `let routes: any[];\nroutes = [{ path: "/u", route: users }];\n${LOOP}`,
    ],
  ];
  it.each(unchanged)("is complete when %s", async (_, body) => {
    expect(await routesOf(body)).toEqual({
      "/u/me": null,
      "/list": null,
    });
  });
});
