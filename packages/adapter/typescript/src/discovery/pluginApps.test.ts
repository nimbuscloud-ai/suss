/**
 * Plugins and hooks, for a framework that registers both on an app:
 *
 *     app.register(orders, { prefix: "/v1" });
 *     app.addHook("before", requireUser);
 *
 * `parlor` is made up. What a published framework does with each form is
 * tested in its own pack.
 */

import { describe, expect, it } from "vitest";

import { httpRouteDiscovery, wrapperDiscovery } from "@suss/extractor";
import { createTestProject } from "@suss/test-project";

import { createTypeScriptAdapter } from "../adapter.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { PatternPack, RouteHook, TerminalPattern } from "@suss/extractor";

const SENDS: TerminalPattern = {
  kind: "response",
  match: {
    type: "parameterMethodCall",
    parameterPosition: 1,
    methodChain: ["send"],
  },
  extraction: { statusCode: { from: "argument", position: 0 } },
};

const GOES_ON: TerminalPattern = {
  kind: "delegate",
  match: { type: "functionFallthrough" },
  extraction: {},
};

const VALUES = [
  { parameter: 0, methods: ["param"] },
  { parameter: 1, methods: ["send"] },
];

const HOOKS: readonly RouteHook[] = [
  {
    option: "before",
    continuationParam: 2,
    terminals: [SENDS, GOES_ON],
    values: VALUES,
  },
  {
    option: "between",
    continuationParam: 2,
    terminals: [SENDS, GOES_ON],
    values: VALUES,
  },
  {
    option: "after",
    continuationParam: 2,
    terminals: [GOES_ON],
    values: VALUES,
  },
];

const APP = { importModule: "parlor", importNames: ["default"] };

const PARLOR: PatternPack = {
  name: "parlor",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    ...httpRouteDiscovery({
      ...APP,
      methods: [".get", ".post"],
      routeOptions: { position: 1, handler: ["handler"], hooks: HOOKS },
    }),
    ...wrapperDiscovery({
      ...APP,
      wraps: [
        {
          method: "addHook",
          targetPosition: 1,
          runs: "whereverWritten",
          events: { eventPosition: 0, hooks: HOOKS },
        },
      ],
    }),
  ],
  registersUnread: ["register"],
  plugins: {
    method: "register",
    targetPosition: 0,
    appParameter: 0,
    optionsPosition: 1,
    prefix: "prefix",
    sharedBy: "parlor-shared",
    encapsulate: "encapsulate",
  },
  words: { returnsReceiver: ["typed"] },
  terminals: [SENDS],
  inputMapping: { type: "positionalParams", params: [] },
};

const START = `
  import parlor from "parlor";
  import shared from "parlor-shared";
  import { check, track } from "some-package";
  const app = parlor();
  const list = (request: any, reply: any) => { reply.send(200); };
  const requireUser = (request: any, reply: any) => {
    if (!request.user) { reply.send(401); }
  };
  const requireAdmin = (request: any, reply: any) => {
    if (!request.admin) { reply.send(403); }
  };
  function orders(one: any) { one.get("/orders", list); }
`;

interface Extracted {
  routes: BehavioralSummary[];
  /** The calls listed as not read, without the first part of a chain. */
  unread: string[];
}

async function extract(
  app: string,
  others: Record<string, string> = {},
): Promise<Extracted> {
  const project = createTestProject();
  for (const [file, text] of Object.entries(others)) {
    project.createSourceFile(file, text);
  }
  project.createSourceFile("app.ts", `${START}\n${app}`);
  const unread: string[] = [];
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [PARLOR],
    cacheDir: null,
    onRunUnread: (run) => {
      unread.push(...run.registrationsUnread.map((one) => one.written));
    },
  }).extractAll();
  return {
    routes: summaries.filter(
      (one) => one.identity.boundaryBinding?.semantics.name === "rest",
    ),
    unread,
  };
}

function pathOf(route: BehavioralSummary): string {
  const semantics = route.identity.boundaryBinding?.semantics;
  return semantics?.name === "rest"
    ? `${semantics.method} ${semantics.path || "?"}`
    : "";
}

/** Each route with the statuses it sends, `GET /orders 200,401`. */
function statusesOf({ routes }: Extracted): string[] {
  return routes
    .map((route) => {
      const statuses = route.transitions.flatMap(({ output }) =>
        output.type === "response" && output.statusCode?.type === "literal"
          ? [output.statusCode.value]
          : [],
      );
      return `${pathOf(route)} ${[...new Set(statuses)].sort().join(",")}`;
    })
    .sort();
}

function calleesOf(route: BehavioralSummary | undefined): string[] {
  return (route?.gaps ?? []).map((gap) => gap.callee ?? gap.type);
}

describe("the path of a route in a plugin", () => {
  it.each([
    ["with no options", "app.register(orders);", ["GET /orders"]],
    [
      "with a prefix",
      `app.register(orders, { prefix: "/v1" });`,
      ["GET /v1/orders"],
    ],
    [
      "with a prefix that has no slash",
      `app.register(orders, { prefix: "v1" });`,
      ["GET /v1/orders"],
    ],
    [
      "with other options",
      `app.register(orders, { ...{ logLevel: "warn" } });`,
      ["GET /orders"],
    ],
    [
      "registered twice",
      `app.register(orders, { prefix: "/v1" }); app.register(orders, { prefix: "/v2" });`,
      ["GET /v1/orders", "GET /v2/orders"],
    ],
    [
      "in another plugin",
      `app.register((outer: any) => { outer.register(orders, { prefix: "/in" }); }, { prefix: "/v1" });`,
      ["GET /v1/in/orders"],
    ],
    [
      "that shares the outer app",
      `app.register(shared(orders), { prefix: "/v1" });`,
      ["GET /orders"],
    ],
    [
      "that is wrapped and still has an app of its own",
      `app.register(shared(orders, { encapsulate: true }), { prefix: "/v1" });`,
      ["GET /v1/orders"],
    ],
    [
      "that is wrapped by a function of the project",
      `const own = (plugin: any) => plugin; app.register(own(orders), { prefix: "/v1" });`,
      ["GET /v1/orders"],
    ],
    [
      "on the app a method returns",
      `app.register((one: any) => { one.typed().get("/typed", list); }, { prefix: "/v1" });`,
      ["GET /v1/typed"],
    ],
    [
      "in a helper the plugin calls",
      `function add(to: any) { to.post("/orders", list); }
       app.register((one: any) => { add(one); }, { prefix: "/v1" });`,
      ["POST /v1/orders"],
    ],
  ])("%s", async (_case, app, expected) => {
    const { routes, unread } = await extract(app);
    expect(routes.map(pathOf).sort()).toEqual(expected);
    expect(unread).toEqual([]);
  });

  it.each([
    [
      "imported by name",
      `import { items } from "./items"; app.register(items, { prefix: "/v1" });`,
      `export function items(one: any) { one.get("/items", (request: any, reply: any) => { reply.send(200); }); }`,
    ],
    [
      "loaded with import()",
      `app.register(import("./items"), { prefix: "/v1" });`,
      `export default function (one: any) { one.get("/items", (request: any, reply: any) => { reply.send(200); }); }`,
    ],
  ])("in a file that is %s", async (_case, app, items) => {
    const { routes } = await extract(app, { "items.ts": items });
    expect(routes.map(pathOf)).toEqual(["GET /v1/items"]);
  });

  it.each([
    ["prefix", "{ prefix: config.prefix }"],
    ["options", "config"],
    ["spread", "{ ...config }"],
  ])("is low confidence when the %s can't be read", async (_part, options) => {
    const { routes } = await extract(
      `declare const config: any; app.register(orders, ${options});`,
    );
    expect(routes.map((one) => [pathOf(one), one.confidence.level])).toEqual([
      ["GET /orders", "low"],
    ]);
  });

  it.each([
    ["comes from a package", "app.register(check);"],
    ["is nothing", "app.register();"],
    ["is a package's module", `app.register(import("some-package"));`],
    ["takes its app apart", "app.register(({ get }: any) => { get('/a'); });"],
  ])("isn't read when the plugin %s, and says so", async (_case, app) => {
    const { routes, unread } = await extract(app);
    expect(routes).toEqual([]);
    expect(unread).toEqual(["app.register"]);
  });
});

describe("a hook on an app", () => {
  it.each([
    [
      "covers a route written before it",
      `app.get("/a", list); app.addHook("before", requireUser);`,
      ["GET /a 200,401"],
    ],
    [
      "covers the plugins below",
      `app.register(orders, { prefix: "/v1" }); app.addHook("before", requireUser);`,
      ["GET /v1/orders 200,401"],
    ],
    [
      "stays in its own plugin",
      `app.register((one: any) => { one.addHook("before", requireUser); one.get("/a", list); });
       app.get("/b", list);`,
      ["GET /a 200,401", "GET /b 200"],
    ],
    [
      "covers the outer app from a plugin that shares it",
      `app.register(shared((one: any) => { one.addHook("before", requireUser); })); app.get("/a", list);`,
      ["GET /a 200,401"],
    ],
    [
      "adds up with the ones above",
      `app.addHook("before", requireUser);
       app.register((one: any) => { one.addHook("between", requireAdmin); one.register(orders); });`,
      ["GET /orders 200,401,403"],
    ],
    [
      "adds nothing for an event that comes too late, or one the pack doesn't list",
      `app.addHook("after", requireUser); app.addHook("ready", requireUser); app.addHook("before");
       app.get("/a", list);`,
      ["GET /a 200"],
    ],
  ])("%s", async (_case, app, expected) => {
    const extracted = await extract(app);
    expect(statusesOf(extracted)).toEqual(expected);
    expect(extracted.unread).toEqual([]);
  });

  it("runs event by event among the route's own", async () => {
    const { routes } = await extract(`
      function appBetween() {} function appBefore() {} function own() {}
      app.addHook("between", appBetween);
      app.addHook("before", appBefore);
      app.get("/a", { before: own }, list);
    `);
    const { applied } = routes[0]?.metadata?.wrappers as {
      applied: { name: string }[];
    };
    expect(applied.map((one) => one.name)).toEqual([
      "appBefore",
      "own",
      "appBetween",
    ]);
  });

  it.each([
    ["function", `app.addHook("before", app.guard);`, `app.addHook("before")`],
    ["event", "app.addHook(app.event, requireUser);", "app.addHook(app.event)"],
  ])(
    "leaves a gap on the routes below when its %s can't be read",
    async (_part, hook, written) => {
      const { routes, unread } = await extract(
        `${hook} app.register(orders); app.get("/a", list);`,
      );
      expect(routes.map(calleesOf)).toEqual([[written], [written]]);
      expect(unread).toEqual([written]);
    },
  );
});

describe("a call in a hook that suss can't follow", () => {
  it.each([
    [
      "a method somebody else put on the request",
      "(request: any) => { request.verify(); }",
      ["request.verify"],
    ],
    [
      "the same in a helper",
      "(request: any) => { inHelper(request); }",
      ["req.verify"],
    ],
    [
      "the same in a helper from another file",
      "(request: any) => { elsewhere(request); }",
      ["asked.verify"],
    ],
    [
      "a package's function that gets the request",
      "(request: any, reply: any) => { check(request, reply); }",
      ["check"],
    ],
    [
      "a package's class that gets the request",
      "(request: any) => { new Checker(request); }",
      ["Checker"],
    ],
    [
      "the first of several",
      "(request: any) => { elsewhere(request); request.verify(); }",
      ["request.verify"],
    ],
    [
      "the framework's own method, and a call without the request",
      `(request: any) => { request.param("id"); track("seen"); }`,
      [],
    ],
    ["a hook without parameters", "() => { check(); }", []],
  ])("%s", async (_case, hook, expected) => {
    const { routes } = await extract(
      `import { Checker } from "some-package";
       import { elsewhere } from "./verify";
       function inHelper(req: any) { req.verify(); }
       app.addHook("before", ${hook});
       app.get("/a", list);
       app.get("/b", list);`,
      {
        "verify.ts":
          "export function elsewhere(asked: any) { asked.verify(); }",
      },
    );
    expect(routes.map(calleesOf)).toEqual([expected, expected]);
  });

  it("is also said of a hook in the route's options", async () => {
    const { routes } = await extract(
      `app.get("/a", { before: (request: any) => { request.verify(); } }, list);`,
    );
    expect(calleesOf(routes[0])).toEqual(["request.verify"]);
  });
});

describe("a route's own options", () => {
  it.each([
    [
      "a hook from somewhere suss can't read",
      `app.get("/a", { before: app.guard }, list);`,
      ["app.guard"],
    ],
    [
      "one of several hooks from there",
      `app.get("/a", { before: [requireUser, app.guard] }, list);`,
      ["app.guard"],
    ],
    [
      "a hook that runs too late to respond",
      `app.get("/a", { after: app.guard }, list);`,
      [],
    ],
    [
      "options suss can't read",
      `declare const config: any; app.get("/a", config.options, list);`,
      ["unreadOutcome"],
    ],
    [
      "a spread suss can't read",
      `declare const config: any; app.get("/a", { ...config }, list);`,
      ["unreadOutcome"],
    ],
  ])("leave the right gap for %s", async (_case, app, expected) => {
    const { routes } = await extract(app);
    expect(routes.map(pathOf)).toEqual(["GET /a"]);
    expect(calleesOf(routes[0])).toEqual(expected);
  });
});
