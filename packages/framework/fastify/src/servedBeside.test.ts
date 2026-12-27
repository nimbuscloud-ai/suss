/**
 * What an app serves besides the routes suss reads: plugins of other
 * packages, and plugins of the project that suss couldn't follow. Which
 * paths each package adds is from its own source.
 */

import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { readServedBesideMetadata } from "@suss/behavioral-ir";
import { createTestProject } from "@suss/test-project";

import { fastifyFramework } from "./index.js";

const PACKAGES = [
  "@fastify/autoload",
  "@fastify/cors",
  "@fastify/helmet",
  "@fastify/http-proxy",
  "@fastify/oauth2",
  "@fastify/static",
  "@fastify/swagger-ui",
  "@fastify/under-pressure",
  "fastify",
  "fastify-plugin",
  "shop-telemetry",
];

/** Each entry as `by methods path`, with `*` for any path or method and `?` for one that may not serve anything. */
async function servedBeside(
  code: string,
  others: Record<string, string> = {},
): Promise<string[]> {
  const project = createTestProject();
  project.getFileSystem().writeFileSync(
    "/app/package.json",
    JSON.stringify({
      name: "shop",
      dependencies: Object.fromEntries(PACKAGES.map((name) => [name, "1.0.0"])),
    }),
  );
  for (const [file, text] of Object.entries(others)) {
    project.createSourceFile(`/app/src/${file}`, text);
  }
  project.createSourceFile(
    "/app/src/app.ts",
    `import Fastify from "fastify";
     import fp from "fastify-plugin";
     const app = Fastify();
     app.get("/health", async () => ({ ok: true }));
     ${code}`,
  );
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [fastifyFramework()],
    projectRoot: "/app",
  }).extractAll();
  const [stated] = summaries.flatMap(
    (one) => readServedBesideMetadata(one) ?? [],
  );
  return (stated?.entries ?? []).map(
    ({ by, methods, path, mayNotServe }) =>
      `${by} ${methods?.join("|") ?? "*"} ${path ?? "*"}${mayNotServe === undefined ? "" : " ?"}`,
  );
}

describe("what a plugin of another package serves", () => {
  it.each([
    [
      "a folder of plugins",
      `import autoload from "@fastify/autoload";
       app.register(autoload, { dir: "routes" });`,
      ["package * /{path*}"],
    ],
    [
      "files",
      `import files from "@fastify/static";
       app.register(files, { root: "public", prefix: "/assets/" });`,
      ["static GET|HEAD /assets/{path*}"],
    ],
    [
      "a proxy",
      `import proxy from "@fastify/http-proxy";
       app.register(proxy, { upstream: "http://billing", prefix: "/billing" });`,
      ["proxy * /billing/{path*}"],
    ],
    [
      "a documentation page",
      `import page from "@fastify/swagger-ui"; app.register(page);`,
      ["package * /documentation/{path*}"],
    ],
    [
      "a documentation page at a path of its own",
      `import page from "@fastify/swagger-ui";
       app.register(page, { routePrefix: "/docs" });`,
      ["package * /docs/{path*}"],
    ],
    [
      "a documentation page whose options suss can't read",
      `import page from "@fastify/swagger-ui";
       import { options } from "./not-here.js";
       app.register(page, options);`,
      ["package * * ?"],
    ],
    [
      "a response to every OPTIONS request",
      `import cors from "@fastify/cors"; app.register(cors);`,
      ["middleware OPTIONS /{path*}"],
    ],
    [
      "nothing",
      `import helmet from "@fastify/helmet"; app.register(helmet);`,
      [],
    ],
    [
      "nothing without its option",
      `import login from "@fastify/oauth2"; app.register(login, { name: "github" });`,
      [],
    ],
    [
      "a path with its option",
      `import login from "@fastify/oauth2";
       app.register(login, { name: "github", startRedirectPath: "/login" });`,
      ["package * /login/{path*}"],
    ],
    [
      "a path somewhere with its option",
      `import load from "@fastify/under-pressure";
       app.register(load, { exposeStatusRoute: true });`,
      ["package * /{path*} ?"],
    ],
    [
      "something suss doesn't know about",
      `import telemetry from "shop-telemetry"; app.register(telemetry);`,
      ["package * /{path*} ?"],
    ],
  ])("is %s", async (_title, code, expected) => {
    expect(await servedBeside(code)).toEqual(expected);
  });

  it.each([
    ["an import()", `app.register(import("@fastify/helmet"));`],
    ["a require", `app.register(require("@fastify/helmet"));`],
    [
      "the default of a require",
      `app.register(require("@fastify/helmet").default);`,
    ],
    [
      "fastify-plugin",
      `import helmet from "@fastify/helmet"; app.register(fp(helmet));`,
    ],
  ])("is found through %s", async (_title, code) => {
    expect(await servedBeside(code)).toEqual([]);
  });

  it("is under the prefix of the plugin that registers it, in each place that is registered", async () => {
    const entries = await servedBeside(`
      import files from "@fastify/static";
      async function shop(one) { one.register(files, { prefix: "/images" }); }
      app.register(shop, { prefix: "/v1" });
      app.register(shop, { prefix: "/v2" });
    `);
    expect([...entries].sort()).toEqual([
      "static GET|HEAD /v1/images/{path*}",
      "static GET|HEAD /v2/images/{path*}",
    ]);
  });
});

describe("what a plugin of the project may serve", () => {
  it("is nothing when suss follows it, or when it doesn't take the app", async () => {
    const entries = await servedBeside(
      `import { orders } from "./orders.js";
       app.register(orders, { prefix: "/orders" });
       app.register(async () => { console.log("ready"); });`,
      {
        "orders.ts": `export async function orders(one) { one.get("/", async () => []); }`,
      },
    );
    expect(entries).toEqual([]);
  });

  it.each([
    [
      "with a prefix",
      `app.register(plugins[name], { prefix: "/v1" });`,
      ["mount * /v1/{path*}"],
    ],
    ["without one", "app.register(plugins[name]);", ["mount * /{path*}"]],
    [
      "with one suss can't read",
      "app.register(plugins[name], { prefix: process.env.BASE });",
      ["mount * *"],
    ],
    [
      "through fastify-plugin, which ignores the prefix",
      `app.register(fp(plugins[name]), { prefix: "/v1" });`,
      ["mount * /{path*}"],
    ],
  ])("is any path under its prefix, %s", async (_title, call, expected) => {
    const entries = await servedBeside(
      `import { plugins } from "./not-here.js";
       export function add(name: string) { ${call} }`,
    );
    expect(entries).toEqual(expected);
  });
});

describe("what the plugins of a list in a loop serve", () => {
  const LIST = `
    import helmet from "@fastify/helmet";
    import telemetry from "shop-telemetry";
    import { orders } from "./orders.js";
  `;
  const ORDERS = {
    "orders.ts": `export async function orders(one) { one.get("/", async () => []); }`,
  };

  it.each([
    [
      "nothing when suss knows every one",
      `const list = [{ plugin: orders, prefix: "/orders" }, { plugin: helmet, prefix: "/v1" }];
       for (const one of list) { app.register(one.plugin, { prefix: one.prefix }); }`,
      [],
    ],
    [
      "any path under its own prefix for one suss doesn't know",
      `const list = [{ plugin: orders, prefix: "/orders" }, { plugin: telemetry, prefix: "/v1" }];
       for (const one of list) { app.register(one.plugin, { prefix: one.prefix }); }`,
      ["package * /v1/{path*} ?"],
    ],
    [
      "any path when something may add one to the list",
      `import { extra } from "./not-here.js";
       const list = [{ plugin: orders, prefix: "/orders" }];
       list.push(extra);
       for (const one of list) { app.register(one.plugin, { prefix: one.prefix }); }`,
      ["mount * *"],
    ],
  ])("is %s", async (_title, code, expected) => {
    expect(await servedBeside(`${LIST}\n${code}`, ORDERS)).toEqual(expected);
  });
});

describe("what a call that gives no route may serve", () => {
  const HANDLERS = `
    import { makeHandler } from "shop-handlers";
    const send = async () => ({});
  `;

  it.each([
    [
      "its path and below, with a method the code picks as it runs",
      `app[process.env.METHOD](
         "/notes", send);`,
      ["unread * /notes/{path*}"],
    ],
    [
      "its path for each method a loop goes over",
      `["get", "post"].forEach((m) => app[m]("/notes", send));`,
      ["unread GET|HEAD /notes", "unread POST /notes"],
    ],
    [
      "its own route, with a handler from a package",
      `app.get("/notes", makeHandler());`,
      ["unread GET|HEAD /notes"],
    ],
    [
      "its route under the prefix of the plugin it's in",
      `app.register(async (one) => { one.get("/notes", makeHandler()); }, { prefix: "/v1" });`,
      ["unread GET|HEAD /v1/notes"],
    ],
    [
      "nothing when suss reads the route",
      `app.get("/notes", send); app.route({ method: "GET", url: "/n", handler: send });`,
      [],
    ],
  ])("is %s", async (_title, code, expected) => {
    expect(await servedBeside(`${HANDLERS}\n${code}`)).toEqual(expected);
  });
});
