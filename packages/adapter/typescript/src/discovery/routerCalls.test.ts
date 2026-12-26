// routerCalls.test.ts: routers a project function makes. `/list` is on
// one of them and `/me` on another, so a path under the wrong prefix shows
// which router suss took it for.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Project } from "ts-morph";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { type BehavioralSummary, readHttpMetadata } from "@suss/behavioral-ir";
import { testCompilerOptions } from "@suss/test-project";

import { createTypeScriptAdapter } from "../adapter.js";

import type { DiscoveryPattern, PatternPack } from "@suss/extractor";

// A run from source declines to cache, and the cache test here needs it to.
vi.mock("../version.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../version.js")>()),
  declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
}));

const routable = (
  importModule: string,
  importName: string,
  mount: NonNullable<DiscoveryPattern["mount"]>,
): DiscoveryPattern => ({
  kind: "handler",
  match: {
    type: "registrationCall",
    importModule,
    importName,
    registrationChain: [".get"],
  },
  bindingExtraction: {
    method: { type: "fromRegistration", position: "methodName" },
    path: { type: "fromArgument", position: 0 },
  },
  mount,
  requiresImport: [importModule],
});

const packOf = (name: string, discovery: DiscoveryPattern[]): PatternPack => ({
  name,
  protocol: "http",
  languages: ["typescript"],
  servedBeside: { servingCalls: [] },
  discovery,
  terminals: [],
  inputMapping: {
    type: "positionalParams",
    params: [{ position: 0, role: "request" }],
  },
});

const use = { method: "use", prefixPosition: 0, targetPosition: 1 };
const express = packOf("express", [
  routable("express", "Router", { ...use, servesOnlyMounted: ["Router"] }),
  routable("express", "express", use),
]);
const hono = packOf("hono", [
  routable("hono", "Hono", { ...use, method: "route" }),
]);

type Files = Record<string, string>;

/** Each route's path, and the reason it is uncertain or null. */
async function routesOf(
  files: Files,
  pack = express,
): Promise<Record<string, string | null>> {
  // The shared test project keeps what each path imported in an earlier test.
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: testCompilerOptions,
  });
  for (const [name, text] of Object.entries(files)) {
    project.createSourceFile(name, text);
  }
  project.saveSync();
  return pathsIn(
    await createTypeScriptAdapter({
      project,
      frameworks: [pack],
      cacheDir: null,
    }).extractAll(),
  );
}

function pathsIn(
  summaries: readonly BehavioralSummary[],
): Record<string, string | null> {
  return Object.fromEntries(
    summaries
      .flatMap((one): [string, string | null][] => {
        const binding = one.identity.boundaryBinding?.semantics;
        const doubted = readHttpMetadata(one)?.pathUncertain === true;
        return binding?.name === "rest"
          ? [
              [
                binding.path ?? "(none)",
                doubted ? (one.confidence.reason ?? "") : null,
              ],
            ]
          : [];
      })
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

const ROUTER = "Router()";
const APP = "express()";
const make = (made: string): string => `
  import express, { Router } from "express";
  export function make(name: string) {
    const one = ${made};
    one.use((req: any, res: any, next: any) => { next(); });
    return one;
  }`;
const route = (on: string, path: string): string =>
  `${on}.get("${path}", (req: any, res: any) => { res.json({}); });`;
const MAKE = `import { make } from "./make";`;
const file = (name: string, path: string, by = `make("${name}")`): string =>
  `import { make } from "./make"; const ${name} = ${by}; ${route(name, path)} export default ${name};`;
const app = (body: string): string => `
  import express from "express";
  import { make } from "./make";
  const app = express();
  ${body}
  app.listen(3000);`;

const APART = { "/users/me": null, "/orders/list": null };
const anotherIsMounted = (at: string): string =>
  `suss didn't find where this route's router is mounted, only another router the same function makes, at ${at}, so a prefix may be missing from its path`;

describe.each([
  ["a router", ROUTER],
  ["an app", APP],
])("%s that a project function makes", (_, made) => {
  const shared = { "/make.ts": make(made) };

  it("has its own mount when one file calls the function twice", async () => {
    expect(
      await routesOf({
        ...shared,
        "/app.ts": app(`
          const users = make("users"); ${route("users", "/me")}
          const orders = make("orders"); ${route("orders", "/list")}
          app.use("/users", users); app.use("/orders", orders);`),
      }),
    ).toEqual(APART);
  });

  it("has its own mount when two files call the function", async () => {
    expect(
      await routesOf({
        ...shared,
        "/users.ts": file("users", "/me"),
        "/orders.ts": file("orders", "/list"),
        "/app.ts": `import users from "./users"; import orders from "./orders";
          ${app(`app.use("/users", users); app.use("/orders", orders);`)}`,
      }),
    ).toEqual(APART);
  });

  it.each([
    {
      by: "module.exports",
      exported: "module.exports = make;",
      users: `const make = require("./make"); const users = make("users");`,
      orders: `const make = require("./make"); const orders = make("orders");`,
      usersExport: "module.exports = users;",
      mounted: `const users = require("./users"); app.use("/users", users);`,
    },
    {
      by: "named exports",
      exported: "exports.make = make;",
      users: `const { make } = require("./make"); const users = make("users");`,
      orders: `const lib = require("./make"); const orders = lib.make("orders");`,
      usersExport: "module.exports = { users };",
      mounted: `const { users } = require("./users"); app.use("/users", users);`,
    },
    {
      by: "a require at the mount",
      exported: "module.exports = { make };",
      users: `const { make } = require("./make"); const users = make("users");`,
      orders: `const { make } = require("./make"); const orders = make("orders");`,
      usersExport: "module.exports = users;",
      mounted: `app.use("/users", require("./users"));`,
    },
  ])(
    "has its own mount when files are loaded with require, by $by",
    async (one) => {
      const handler = "(req, res) => { res.json({}); }";
      expect(
        await routesOf({
          "/make.js": `const express = require("express"); const { Router } = require("express");
          function make(name) { const one = ${made}; return one; }
          ${one.exported}`,
          "/users.js": `${one.users} users.get("/me", ${handler}); ${one.usersExport}`,
          "/orders.js": `${one.orders} orders.get("/list", ${handler}); exports.orders = orders;`,
          "/app.js": `const express = require("express"); const app = express();
          ${one.mounted} app.use("/orders", require("./orders").orders);
          app.listen(3000);`,
        }),
      ).toEqual(APART);
    },
  );

  it("doesn't get another router's prefix through a second function", async () => {
    const second = `import { make } from "./make"; export function second(name: string) { const inner = make(name); return inner; }`;
    const from = (name: string, path: string) =>
      file(name, path, `second("${name}")`).replace(
        MAKE,
        `import { second } from "./second";`,
      );
    // The routes themselves are lost, as they are for any router two calls away.
    const routes = await routesOf({
      ...shared,
      "/second.ts": second,
      "/users.ts": from("users", "/me"),
      "/orders.ts": from("orders", "/list"),
      "/app.ts": `import users from "./users"; import orders from "./orders";
          ${app(`app.use("/users", users); app.use("/orders", orders);`)}`,
    });
    expect(routes).not.toHaveProperty(["/orders/me"]);
    expect(routes).not.toHaveProperty(["/users/list"]);
  });

  it.each([
    [
      "the routes are on what a method returns",
      `export class Made { router = ${made}; own() { return this.router; } }`,
      `const a = new Made(); const b = new Made();
       const users = a.own(); ${route("users", "/me")}
       const orders = b.own(); ${route("orders", "/list")}
       app.use("/users", users); app.use("/orders", orders);`,
    ],
    [
      "the routes are on the object's field, mounted through a method",
      `export class Made { router = ${made}; own() { return this.router; } }`,
      `const a = new Made(); ${route("a.router", "/me")}
       const b = new Made(); ${route("b.router", "/list")}
       app.use("/users", a.own()); app.use("/orders", b.own());`,
    ],
    [
      "a function returns a closure over it",
      `export function Made() { const one = ${made}; return { own: () => one }; }`,
      `const a = Made(); const b = Made();
       const users = a.own(); ${route("users", "/me")}
       const orders = b.own(); ${route("orders", "/list")}
       app.use("/users", users); app.use("/orders", orders);`,
    ],
  ])("has its own mount when %s", async (_spelling, code, body) => {
    expect(
      await routesOf({
        "/made.ts": `import express, { Router } from "express"; ${code}`,
        "/app.ts": `import express from "express"; import { Made } from "./made";
          const app = express(); ${body} app.listen(3000);`,
      }),
    ).toEqual(APART);
  });

  describe("with a route the object adds to its own router", () => {
    const users = expect.stringContaining("may be of another router");
    const either = { "/users/me": users, "/orders/me": users };
    const both = { "/users/me": null, "/orders/me": null };
    const kept = (members: string) =>
      `export class Made { router = ${made}; ${members} }`;
    const adds = (name: string) =>
      `${name}() { ${route("this.router", "/me")} }`;
    const two = `const a = new Made(); const b = new Made(); a.add?.();
      app.use("/users", a.router); app.use("/orders", b.router);`;

    it.each([
      ["a method that isn't always called", kept(adds("add")), two, either],
      [
        "a closure the function returns",
        `export function Made() { const router = ${made};
          return { router, add() { ${route("router", "/me")} } }; }`,
        two.replaceAll("new ", ""),
        either,
      ],
      ["a getter", kept(adds("get add")), two, either],
      [
        "the constructor",
        kept(`constructor() { ${route("this.router", "/me")} }`),
        two,
        both,
      ],
      [
        "a method the constructor calls",
        kept(`constructor() { this.init(); } ${adds("init")}`),
        two,
        both,
      ],
      [
        "a method the constructor calls through another",
        kept(
          `constructor() { this.start(); } start() { this.init(); } ${adds("init")}`,
        ),
        two,
        both,
      ],
      [
        "an arrow function the constructor calls",
        kept(
          `constructor() { this.init(); } init = () => { ${route("this.router", "/me")} };`,
        ),
        two,
        both,
      ],
      [
        "a function that the maker calls",
        `export function Made() { const router = ${made};
          function add(at: string) { ${route("router", "/me")} }
          ["x"].forEach(add); return { router }; }`,
        two.replaceAll("new ", ""),
        both,
      ],
      [
        "a method, when one object is mounted twice",
        kept(adds("add")),
        `const a = new Made(); a.add();
         app.use("/users", a.router); app.use("/orders", a.router);`,
        both,
      ],
    ])("reads %s", async (_spelling, code, body, expected) => {
      expect(
        await routesOf({
          "/made.ts": `import express, { Router } from "express"; ${code}`,
          "/app.ts": `import express from "express"; import { Made } from "./made";
            const app = express(); ${body} app.listen(3000);`,
        }),
      ).toEqual(expected);
    });
  });

  it.each([
    ["a call", "return router;", "Made()"],
    ["a field of what a call returns", "return { router };", "Made().router"],
  ])(
    "has its own mount when one variable is set to %s twice",
    async (_, returned, value) => {
      expect(
        await routesOf({
          "/made.ts": `import express, { Router } from "express";
            export function Made() { const router = ${made}; ${returned} }`,
          "/app.ts": `import express from "express"; import { Made } from "./made";
            const app = express();
            let one = ${value}; ${route("one", "/me")} app.use("/users", one);
            one = ${value}; ${route("one", "/list")} app.use("/orders", one);
            app.listen(3000);`,
        }),
      ).toEqual(APART);
    },
  );

  it("keeps the prefix when the function is called once", async () => {
    expect(
      await routesOf({
        ...shared,
        "/users.ts": file("users", "/me"),
        "/app.ts": `import users from "./users"; ${app(`app.use("/users", users);`)}`,
      }),
    ).toEqual({ "/users/me": null });
  });

  it("keeps the path as written when only the other router is mounted", async () => {
    expect(
      await routesOf({
        ...shared,
        "/users.ts": file("users", "/me"),
        "/orders.ts": file("orders", "/list"),
        "/app.ts": `import users from "./users"; import "./orders";
          ${app(`app.use("/users", users);`)}`,
      }),
    ).toEqual({
      "/users/me": null,
      "/list": anotherIsMounted("app.ts:6"),
    });
  });

  it("puts a router mounted on it under its prefix and not the other's", async () => {
    expect(
      await routesOf({
        ...shared,
        "/app.ts": app(`
          const users = make("users"); const orders = make("orders");
          const inner = express.Router(); ${route("inner", "/me")}
          users.use("/inner", inner);
          app.use("/users", users); app.use("/orders", orders);`),
      }),
    ).toEqual({ "/users/inner/me": null });
  });

  it("serves the routes the function writes under every mount", async () => {
    const build = make(made).replace(
      "return one;",
      `${route("one", "/me")} return one;`,
    );
    expect(
      await routesOf({
        "/make.ts": build,
        "/app.ts": app(`app.use("/v1", make("a")); app.use("/v2", make("b"));`),
      }),
    ).toEqual({ "/v1/me": null, "/v2/me": null });
  });

  it("serves a route written in a loop under the mount in the loop", async () => {
    expect(
      await routesOf({
        ...shared,
        "/app.ts": app(`
          for (const at of ["/a", "/b"]) {
            const one = make(at); ${route("one", "/me")}
            app.use(at, one);
          }`),
      }),
    ).toEqual({ "/a/me": null, "/b/me": null });
  });

  it.each([
    [
      "made in a map over names",
      `const [users, orders] = ["users", "orders"].map((name) => make(name));
      ${route("users", "/me")} ${route("orders", "/list")}`,
    ],
    [
      "picked at run time",
      `const users = make("users"); const orders = make("orders");
      const picked = process.env.WHICH ? users : orders;
      ${route("picked", "/me")}`,
    ],
  ])("lists no path for a route on a router %s", async (_, body) => {
    expect(
      await routesOf({
        ...shared,
        "/app.ts": app(
          `${body} app.use("/users", users); app.use("/orders", orders);`,
        ),
      }),
    ).toEqual({});
  });

  it.each([
    [
      "read off the object",
      `const users = make("users"); const orders = make("orders");
      ${route("users.router", "/me")} ${route("orders.router", "/list")}
      app.use("/users", users.router); app.use("/orders", orders.router);`,
    ],
    [
      "taken out by name",
      `const { router: users } = make("users"); const { router: orders } = make("orders");
      ${route("users", "/me")} ${route("orders", "/list")}
      app.use("/users", users); app.use("/orders", orders);`,
    ],
  ])("has its own mount when returned in an object and %s", async (_, body) => {
    expect(
      await routesOf({
        "/make.ts": make(made).replace(
          "return one;",
          "return { name, router: one };",
        ),
        "/app.ts": app(body),
      }),
    ).toEqual(APART);
  });

  it("isn't sure of a path when it can't tell which object the router is in", async () => {
    const maybe = (at: string) =>
      expect.stringContaining(
        `the mount at app.ts:${at} may be of another router`,
      );
    expect(
      await routesOf({
        "/make.ts": `${make(made)}
          export function both() { return { users: { router: make("a") }, orders: { router: make("b") } }; }`.replace(
          /make\("[ab]"\)/g,
          made,
        ),
        "/app.ts": `import { both } from "./make"; import express from "express";
          const { users: { router: users }, orders } = both();
          const app = express(); const again = both();
          ${route("users", "/me")}
          app.use("/users", again.users.router);
          app.use("/users2", again.users.router);
          app.listen(3000);`,
      }),
    ).toEqual({ "/users/me": maybe("5"), "/users2/me": maybe("6") });
  });

  it("has its own mount when the constructor of a class makes it", async () => {
    expect(
      await routesOf({
        "/make.ts": `import express, { Router } from "express";
          export class Kept { router: any; constructor(name: string) { this.router = ${made}; } }`,
        "/app.ts": `import { Kept } from "./make"; import express from "express";
          const app = express();
          const users = new Kept("users"); const orders = new Kept("orders");
          ${route("users.router", "/me")} ${route("orders.router", "/list")}
          app.use("/users", users.router); app.use("/orders", orders.router);
          app.listen(3000);`,
      }),
    ).toEqual(APART);
  });

  it("keeps the prefix of a router a getter returns", async () => {
    expect(
      await routesOf({
        "/make.ts": `import express, { Router } from "express";
          const one = ${made}; export function getOne() { return one; }`,
        "/app.ts": `import express from "express"; import { getOne } from "./make";
          const app = express(); const same = getOne(); ${route("same", "/me")}
          app.use("/users", getOne()); app.listen(3000);`,
      }),
    ).toEqual({ "/users/me": null });
  });

  it("keeps the prefix of a router its function makes only the first time", async () => {
    expect(
      await routesOf({
        "/make.ts": `import express, { Router } from "express";
          let one: any; export function getOne() { one ??= ${made}; return one; }`,
        "/app.ts": `import express from "express"; import { getOne } from "./make";
          const app = express(); const same = getOne(); ${route("same", "/me")}
          app.use("/users", getOne()); app.listen(3000);`,
      }),
    ).toEqual({ "/users/me": null });
  });

  it("keeps production's mount when a test makes and mounts one too", async () => {
    expect(
      await routesOf({
        ...shared,
        "/users.ts": file("users", "/me"),
        "/app.ts": `import users from "./users"; ${app(`app.use("/users", users);`)}`,
        "/app.test.ts": app(`app.use("/test", make("test"));`),
      }),
    ).toEqual({ "/users/me": null });
  });

  it("keeps production's mount when a test calls the function around it all", async () => {
    const create = `import express from "express"; import { make } from "./make";
      export function createApp() {
        const app = express();
        const users = make("users"); ${route("users", "/me")}
        app.use("/users", users);
        return app;
      }`;
    expect(
      await routesOf({
        ...shared,
        "/create.ts": create,
        "/server.ts": `import { createApp } from "./create"; createApp().listen(3000);`,
        "/create.test.ts": `import { createApp } from "./create"; const app = createApp(); app.listen(0);`,
      }),
    ).toEqual({ "/users/me": null });
  });
});

describe("a router that a class is given", () => {
  it("keeps the prefix the class mounts it at", async () => {
    expect(
      await routesOf({
        "/make.ts": make(ROUTER),
        "/app.ts": `import { make } from "./make"; import express from "express";
          class Given { constructor(readonly router: any) {} }
          const app = express();
          const users = make("users"); ${route("users", "/me")}
          app.use("/users", new Given(users).router);
          app.listen(3000);`,
      }),
    ).toEqual({ "/users/me": null });
  });
});

describe("a cached run after the mount moves to the other router", () => {
  it("reads both routers' files again", async () => {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "suss-router-calls-")),
    );
    onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
    const write = (files: Files) => {
      for (const [name, text] of Object.entries(files)) {
        fs.writeFileSync(path.join(root, name), text);
      }
    };
    const run = async () => {
      vi.resetModules();
      const module = await import("../adapter.js");
      const adapter = module.createTypeScriptAdapter({
        tsConfigFilePath: path.join(root, "tsconfig.json"),
        projectRoot: root,
        frameworks: [express],
        cacheDir: path.join(root, ".suss", "cache"),
      });
      return pathsIn(await adapter.extractAll());
    };
    const mounting = (name: string) =>
      `import users from "./users"; import orders from "./orders";
       ${app(`app.use("/api", ${name});`)}`;
    const other = anotherIsMounted("app.ts:6");

    write({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true, noLib: true },
        include: ["*.ts"],
      }),
      "make.ts": make(ROUTER),
      "users.ts": file("users", "/me"),
      "orders.ts": file("orders", "/list"),
      "app.ts": mounting("users"),
    });
    expect(await run()).toEqual({ "/api/me": null, "/list": other });
    write({ "app.ts": mounting("orders") });
    expect(await run()).toEqual({ "/api/list": null, "/me": other });
  });
});

describe("a Hono app that a project function makes", () => {
  const shared = {
    "/make.ts": `import { Hono } from "hono"; export function make(name: string) { const one = new Hono(); return one; }`,
  };
  const honoApp = (body: string): string =>
    `import { Hono } from "hono"; import { make } from "./make"; const app = new Hono(); ${body} export default app;`;

  it("has its own mount when the function is called twice", async () => {
    expect(
      await routesOf(
        {
          ...shared,
          "/users.ts": file("users", "/me"),
          "/orders.ts": file("orders", "/list"),
          "/app.ts": `import users from "./users"; import orders from "./orders";
            ${honoApp(`app.route("/users", users); app.route("/orders", orders);`)}`,
        },
        hono,
      ),
    ).toEqual(APART);
  });

  it("serves the routes the function writes under every mount", async () => {
    const build = shared["/make.ts"].replace(
      "return one;",
      `${route("one", "/me")} return one;`,
    );
    expect(
      await routesOf(
        {
          "/make.ts": build,
          "/app.ts": honoApp(
            `app.route("/v1", make("a")); app.route("/v2", make("b"));`,
          ),
        },
        hono,
      ),
    ).toEqual({ "/v1/me": null, "/v2/me": null });
  });
});
