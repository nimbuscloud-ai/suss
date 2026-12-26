/**
 * Routes whose handler and hooks are in an object of options, for
 * `app.route()` and for the options `app.get()` takes.
 */

import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { readHttpMetadata } from "@suss/behavioral-ir";
import {
  callsThatMayReturnAnother,
  callsThatReturnIt,
  createTestProject,
} from "@suss/test-project";

import { fastifyFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const HANDLERS = `
  import Fastify from "fastify";
  const app = Fastify();
  async function list(request: any, reply: any) { return reply.code(200).send({ ok: true }); }
  async function check(request: any, reply: any) {
    if (!request.query.k) { return reply.code(400).send({}); }
  }
  async function auth(request: any, reply: any) {
    if (!request.headers.authorization) { return reply.code(401).send({}); }
  }
`;

async function summariesOf(
  app: string,
  others: Record<string, string> = {},
): Promise<BehavioralSummary[]> {
  const project = createTestProject();
  for (const [file, text] of Object.entries(others)) {
    project.createSourceFile(file, text);
  }
  project.createSourceFile("app.ts", `${HANDLERS}\n${app}`);
  return createTypeScriptAdapter({
    project,
    frameworks: [fastifyFramework()],
  }).extractAll();
}

/** Each route as `GET /path 200,400`, with `?` for a method or path suss didn't read. */
async function routesIn(
  app: string,
  others?: Record<string, string>,
): Promise<string[]> {
  const summaries = await summariesOf(app, others);
  return summaries.filter(isRoute).map(routeLine).sort();
}

function isRoute(summary: BehavioralSummary): boolean {
  return summary.identity.boundaryBinding?.semantics.name === "rest";
}

function routeLine(summary: BehavioralSummary): string {
  const semantics = summary.identity.boundaryBinding?.semantics;
  const { method, path } = semantics as {
    method: string | null;
    path: string | null;
  };
  const statuses = summary.transitions.flatMap(({ output }) =>
    output.type === "response" && output.statusCode?.type === "literal"
      ? [output.statusCode.value]
      : [],
  );
  return `${method || "?"} ${path || "?"} ${statuses.sort().join(",")}`.trim();
}

/** What a run says it didn't read about its routes. */
async function gapsIn(app: string): Promise<string[]> {
  const summaries = await summariesOf(app);
  return summaries
    .filter((one) => one.kind === "handler")
    .flatMap((one) => one.gaps.map((gap) => gap.description));
}

describe("app.route()", () => {
  it.each([
    ["a name", `app.route({ method: "GET", url: "/items", handler: list });`],
    [
      "a method written in the object",
      `app.route({ method: "GET", url: "/items", async handler(request, reply) { return reply.code(200).send({}); } });`,
    ],
    [
      "an arrow function",
      `app.route({ method: "GET", url: "/items", handler: async (request, reply) => reply.code(200).send({}) });`,
    ],
    [
      "options in a variable",
      `const options = { method: "GET", url: "/items", handler: list }; app.route(options);`,
    ],
    [
      "a url set after a spread",
      `const base = { method: "GET", url: "/other", handler: list }; app.route({ ...base, url: "/items" });`,
    ],
    [
      "path in place of url",
      `app.route({ method: "GET", path: "/items", handler: list });`,
    ],
    [
      "a method in lower case",
      `app.route({ method: "get", url: "/items", handler: list });`,
    ],
  ])("reads %s", async (_spelling, app) => {
    expect(await routesIn(app)).toEqual(["GET /items 200"]);
  });

  it("keeps a url with a value it can't read in it, for each method", async () => {
    const summaries = await summariesOf(
      `declare const config: any; app.route({ method: ["GET", "POST"], url: \`/items/\${config.area}\`, handler: list });`,
    );
    expect(
      summaries
        .filter(isRoute)
        .map((one) => [
          routeLine(one),
          readHttpMetadata(one)?.unreadPath?.fits,
        ]),
    ).toEqual([
      ["GET /items/{area} 200", ["/items/{area*}"]],
      ["POST /items/{area} 200", ["/items/{area*}"]],
    ]);
  });

  it("gives a route for each method in a list", async () => {
    expect(
      await routesIn(
        `app.route({ method: ["GET", "POST"], url: "/items", handler: list });`,
      ),
    ).toEqual(["GET /items 200", "POST /items 200"]);
  });

  it("reads options imported from another file", async () => {
    expect(
      await routesIn(`import { create } from "./create"; app.route(create);`, {
        "create.ts": `
            export const create = {
              method: "POST",
              url: "/items",
              handler: async (request: any, reply: any) => reply.code(202).send({}),
            };`,
      }),
    ).toEqual(["POST /items 202"]);
  });

  const returned = (functions: string, call: string): string => `
    function make() { return { method: "GET", url: "/items", handler: list }; }
    ${functions}
    app.route(${call});`;

  it.each(callsThatReturnIt)(
    "reads options that come through $name",
    async ({ functions, call }) => {
      expect(await routesIn(returned(functions, call))).toEqual([
        "GET /items 200",
      ]);
    },
  );

  it.each(callsThatMayReturnAnother)(
    "reads none of the options through $name",
    async ({ functions, call }) => {
      expect(await routesIn(returned(functions, call))).toEqual(["? ?"]);
    },
  );

  it("doesn't read options that a library's function makes in the end", async () => {
    expect(
      await routesIn(`
        import { defineRoute } from "route-kit";
        const first = () => defineRoute({ method: "GET", url: "/items", handler: list });
        const made = () => first();
        app.route(made());`),
    ).toEqual(["? ?"]);
  });

  it("lists the route when its handler is a parameter", async () => {
    expect(
      await routesIn(
        `export function add(handler: any) { app.route({ method: "GET", url: "/items", handler }); }`,
      ),
    ).toEqual(["GET /items"]);
  });

  it("lists what it could read, and says which part it couldn't", async () => {
    const app = `
      declare const config: any;
      app.route({ method: config.method, url: "/method", handler: list });
      app.route({ method: "GET", url: config.url, handler: list });
      app.route(config.route);
      app.route({ method: "GET", url: "/spread", handler: list, ...config.more });
    `;
    expect(await routesIn(app)).toEqual([
      "? /method 200",
      "? ?",
      "GET /spread 200",
      "GET ? 200",
    ]);
    const gaps = await gapsIn(app);
    expect(gaps).toEqual(
      expect.arrayContaining([
        expect.stringContaining("couldn't read the method"),
        expect.stringContaining("couldn't read the path"),
        expect.stringContaining("its method, path, handler and hooks"),
        expect.stringContaining("options spread something"),
      ]),
    );
  });

  it("lists app.get() without a path when it can't read the path, with options and without", async () => {
    const app = `
      declare const config: any;
      app.get(config.films, list);
      app.post(config.shows, { schema: {} }, list);
      app.register(async (v1) => { v1.put(config.tides, list); }, { prefix: "/v1" });
    `;
    expect(await routesIn(app)).toEqual([
      "GET ? 200",
      "POST ? 200",
      "PUT ? 200",
    ]);
    expect(await gapsIn(app)).toEqual(
      Array(3).fill(expect.stringContaining("couldn't read the path")),
    );
  });

  it("leaves another object's route() alone", async () => {
    expect(
      await routesIn(
        `const planner = { route(options: any) { return options; } }; planner.route({ method: "GET", url: "/items", handler: list });`,
      ),
    ).toEqual([]);
  });
});

describe("hooks in a route's options", () => {
  it.each(["onRequest", "preParsing", "preValidation", "preHandler"])(
    "adds what %s replies with",
    async (hook) => {
      expect(
        await routesIn(
          `app.route({ method: "GET", url: "/items", ${hook}: check, handler: list });`,
        ),
      ).toEqual(["GET /items 200,400"]);
    },
  );

  it.each([
    ["a list", "{ onRequest: auth, preHandler: [check] }"],
    ["a list in a variable", "{ preHandler: checks }"],
    ["spread options", "{ ...shared }"],
    [
      "a function written in place",
      "{ preHandler: [auth, async (request, reply) => { if (!request.query.k) { return reply.code(400).send({}); } }] }",
    ],
  ])("reads %s in app.route() and in app.get()", async (_spelling, options) => {
    const app = `
      const checks = [auth, check];
      const shared = { preHandler: checks };
      const options = ${options};
      app.route({ method: "GET", url: "/route", ...options, handler: list });
      app.get("/get", options, list);
      app.get("/inside", { ...options, handler: list });
    `;
    expect(await routesIn(app)).toEqual([
      "GET /get 200,400,401",
      "GET /inside 200,400,401",
      "GET /route 200,400,401",
    ]);
  });

  it("reads a hook that calls done", async () => {
    expect(
      await routesIn(`
        function callback(request: any, reply: any, done: any) {
          if (!request.query.k) { reply.code(400).send({}); return; }
          done();
        }
        app.get("/items", { preHandler: callback }, list);
      `),
    ).toEqual(["GET /items 200,400"]);
  });

  it("reads a status the hook sets on a line of its own", async () => {
    expect(
      await routesIn(`
        async function guard(request: any, reply: any) {
          if (!request.headers.authorization) {
            reply.code(401);
            return reply.send({});
          }
        }
        app.get("/items", { preHandler: guard }, list);
      `),
    ).toEqual(["GET /items 200,401"]);
  });

  it("gives a response it can't see low confidence when a hook returns the reply", async () => {
    const app = `
      declare const queue: any;
      function later(request: any, reply: any) {
        if (!request.query.k) { queue.answer(reply); return reply; }
      }
      app.get("/items", { preHandler: later }, list);
    `;
    const hook = (await summariesOf(app)).find(
      (one) => one.identity.name === "later",
    );
    expect(hook?.confidence.level).toBe("low");
    expect(hook?.transitions[0]?.output).toMatchObject({
      type: "response",
      statusCode: { type: "unresolved", sourceText: "queue.answer(reply)" },
    });
  });

  it("does not take what a hook returns for a response", async () => {
    expect(
      await routesIn(
        `app.get("/items", { preHandler: async () => { return { user: 1 }; } }, list);`,
      ),
    ).toEqual(["GET /items 200"]);
  });

  it("adds nothing to the route for a hook that runs after the reply", async () => {
    const app = `
      async function log(request: any, reply: any) { if (!reply.ok) { throw new Error("no"); } }
      app.get("/items", { onResponse: log }, list);
    `;
    const [route] = (await summariesOf(app)).filter(isRoute);
    expect(route?.transitions.map((one) => one.output.type)).toEqual([
      "response",
    ]);
  });

  it("reads schema-only options as no hooks at all", async () => {
    expect(
      await routesIn(`app.get("/items", { schema: { body: {} } }, list);`),
    ).toEqual(["GET /items 200"]);
    expect(
      await gapsIn(`app.get("/items", { schema: { body: {} } }, list);`),
    ).toEqual([]);
  });

  it("says when the options in app.get() can't be read", async () => {
    const app = `declare const config: any; app.get("/items", config.options, list);`;
    expect(await routesIn(app)).toEqual(["GET /items 200"]);
    expect(await gapsIn(app)).toEqual([
      expect.stringContaining("any hooks they set aren't known"),
    ]);
  });

  it("says which hook it can't follow to a function", async () => {
    const app = `
      import { verify } from "some-auth-package";
      declare const config: any;
      app.get("/items", { preHandler: [verify, config.check] }, list);
    `;
    expect(await routesIn(app)).toEqual(["GET /items 200"]);
    expect(await gapsIn(app)).toEqual([
      expect.stringContaining("verify"),
      expect.stringContaining("config.check"),
    ]);
    expect(
      await gapsIn(
        `declare const config: any; app.get("/items", { onResponse: config.log }, list);`,
      ),
    ).toEqual([]);
  });

  it("lists app.get() when its handler after the options is a parameter", async () => {
    expect(
      await routesIn(
        `export function add(handler: any) { app.get("/items", { preHandler: check }, handler); }`,
      ),
    ).toEqual(["GET /items 400"]);
  });
});
