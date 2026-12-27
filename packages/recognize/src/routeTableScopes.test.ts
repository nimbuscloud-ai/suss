/**
 * The route table composer over routers whose scopes are calls made on
 * them, as gin and chi write them, and over Go's ServeMux, whose routes
 * write their method in front of the path, with the declarations their
 * packs will state, by hand. The shapes are the ones four public gin and
 * chi apps write.
 */

import { beforeEach, describe, expect, it } from "vitest";

import { composeAppRoutes, joinedTablePath } from "./routeTable.js";
import { readRouteTable } from "./routeTableDiscovery.js";

import type {
  CallOps,
  ModuleOps,
  RouteOutcome,
  RouterFlow,
  RouteSet,
  RouteTableDeclaration,
  ServesRole,
  ValueOps,
} from "@suss/extractor";

let written = 0;

/** Every call each file writes, in the order the test writes them, as `calls("file")` lists them. */
const writtenIn = new Map<string, CallOps[]>();

/** The calls written in each function, nested functions included, as `callsInCallee` lists them. */
const writtenInFunction = new Map<ValueOps, CallOps[]>();

beforeEach(() => {
  writtenIn.clear();
  writtenInFunction.clear();
});

const MAIN = "/app/router.go";

interface FnSpec {
  readonly name: string;
  /** The function this one is written in. */
  readonly in?: ValueOps;
  /** Set for a function written in place as an argument, as a callback is. */
  readonly passed?: true;
  readonly file?: string;
}

/** A function, with the value each of its parameters is. */
function fn(
  spec: FnSpec,
  ...params: readonly string[]
): { fn: ValueOps; params: ValueOps[] } {
  written += 10;
  const site = `${spec.file ?? MAIN}:${written}-${written + 9}`;
  const made = {
    source: () => spec.name,
    site: () => site,
    form: () => "function",
    function: () => made,
    enclosingBody: () => spec.in ?? null,
    passedTo: () =>
      spec.passed === true ? { call: {} as CallOps, at: 0 } : null,
    bodyCalls: () => [],
    callers: () =>
      [...writtenIn.values()]
        .flat()
        .filter((one) => one.functionCalled?.() === made),
    parameterAt: () => null,
  } as unknown as ValueOps;
  writtenInFunction.set(made, []);
  const values = params.map((source, position) =>
    value({ source, parameterOf: { fn: made, position } }),
  );
  return { fn: made, params: values };
}

interface ValueSpec {
  readonly source: string;
  readonly word?: string;
  /** The call a value is written as, through names, fields and the functions that return it. */
  readonly built?: CallOps;
  readonly parameterOf?: { readonly fn: ValueOps; readonly position: number };
  readonly items?: readonly ValueOps[];
  /** The list a loop's variable is an element of. */
  readonly elementOf?: ValueOps;
  readonly site?: string;
  /** The object the value is a field of. */
  readonly fieldOf?: ValueOps;
  /** The method the value is the receiver of. */
  readonly receiverOf?: ValueOps;
}

function value(spec: ValueSpec): ValueOps {
  return {
    source: () => spec.source,
    ...(spec.site === undefined ? {} : { site: () => spec.site }),
    form: () => (spec.parameterOf === undefined ? "other" : "name"),
    evaluatedWith: () => spec.word ?? null,
    literal: () => spec.word ?? null,
    nothing: () => false,
    asCall: (how?: { follow: string }) =>
      how === undefined ? null : (spec.built ?? null),
    asCalls: () => [],
    read: () => (spec.fieldOf === undefined ? null : { object: spec.fieldOf }),
    isReceiverOf: (of: ValueOps) => spec.receiverOf === of,
    element: () => spec.elementOf ?? null,
    elementPart: () => null,
    items: () => spec.items ?? [],
    shape: () => (spec.items === undefined ? null : { type: "array" }),
    parameterAt: (of: ValueOps) =>
      spec.parameterOf?.fn === of ? spec.parameterOf.position : null,
  } as unknown as ValueOps;
}

const path = (word: string) => value({ source: JSON.stringify(word), word });
const name = (source: string) => value({ source });
const built = (call: CallOps, source = "r") => value({ source, built: call });
const list = (...words: string[]) =>
  value({ source: `[${words.join(",")}]`, items: words.map(path) });

interface CallSpec {
  readonly name: string;
  /** The call the receiver comes to. Unset writes the call bare, or on `onValue`. */
  readonly on?: CallOps;
  /** The receiver as written, when it comes to no one call, such as a parameter. */
  readonly onValue?: ValueOps;
  /** Each call the receiver may be, for a name that two branches set. */
  readonly onEither?: readonly CallOps[];
  readonly args?: readonly ValueOps[];
  /** The function the call is written in. */
  readonly in?: ValueOps;
  /** The project function the call reaches. */
  readonly callee?: ValueOps;
  /** The position a spread list starts at, after `args`, as `Use(logged, mws...)` writes one. */
  readonly spreadFrom?: number;
}

function call(spec: CallSpec): CallOps {
  written += 10;
  const key = `${MAIN}:${written}-${written + 5}`;
  const args = spec.args ?? [];
  const onSomething = spec.on !== undefined || spec.onValue !== undefined;
  const made = {
    method: () => (onSomething ? spec.name : null),
    calleeText: () => (onSomething ? `r.${spec.name}` : spec.name),
    receiver: () => spec.on ?? null,
    receiverCalls: () => spec.onEither ?? [],
    receiverValue: () => spec.onValue ?? null,
    enclosingBody: () => spec.in ?? null,
    callsInCallee: () =>
      spec.callee === undefined
        ? []
        : (writtenInFunction.get(spec.callee) ?? []),
    functionCalled: () => spec.callee ?? null,
    chainedOn: () => null,
    site: () => key,
    file: () => MAIN,
    argumentCount: () => args.length,
    valueAt: (at: number) => args[at] ?? null,
    keywordAt: () => null,
    splats: () => ({
      positionalFrom: spec.spreadFrom ?? null,
      keywords: false,
    }),
    isFrom: () => false,
    receiverIsFrom: () => false,
  } as unknown as CallOps;
  writtenIn.set(MAIN, [...(writtenIn.get(MAIN) ?? []), made]);
  for (
    let around: ValueOps | null = spec.in ?? null;
    around !== null;
    around = around.enclosingBody?.() ?? null
  ) {
    writtenInFunction.get(around)?.push(made);
  }
  return made;
}

function module(imports: Readonly<Record<string, string>>): {
  module: ModuleOps;
  displayPath: string;
} {
  return {
    module: {
      path: () => MAIN,
      calls: () => writtenIn.get(MAIN) ?? [],
      decorated: () => [],
      mentions: () => true,
      importedNames: () => new Map(Object.entries(imports)),
      importedWhole: () => new Set(),
    } as unknown as ModuleOps,
    displayPath: MAIN,
  };
}

function said(set: RouteSet): string[] {
  return set.outcomes.map((outcome: RouteOutcome) => {
    if (outcome.kind === "route") {
      const wrappers = (outcome.wrappers ?? []).map((one) => one.source?.());
      const around = wrappers.length === 0 ? "" : ` [${wrappers.join(" ")}]`;
      return `${outcome.method} ${outcome.path} ${outcome.handler.source?.()}${around}`;
    }
    return "handler" in outcome
      ? `${outcome.reason} ${outcome.handler.source?.()}`
      : outcome.reason;
  });
}

const lastHandler = (methods: readonly string[]): ServesRole => ({
  role: "serves",
  methods,
  path: [{ at: 0 }],
  handler: { value: [{ last: true }] },
});

/** The gin route table: an engine's groups and routes are calls made on it, and a route's handler comes after its middleware. */
const GIN_ROUTES: RouteTableDeclaration = {
  roots: {
    kinds: { New: 0, Default: 0 },
    children: { in: "receiver" },
    in: "file",
  },
  from: ["github.com/gin-gonic/gin"],
  loops: ["for"],
  roles: {
    Group: {
      role: "scopes",
      path: [{ at: 0 }],
      noValue: "unreadable",
      wrappers: { from: 1 },
      children: { in: "receiver" },
    },
    Use: {
      role: "wraps",
      wrappers: { from: 0 },
      children: { in: "receiver" },
    },
    GET: lastHandler(["GET"]),
    POST: lastHandler(["POST"]),
    OPTIONS: lastHandler(["OPTIONS"]),
    Any: lastHandler(["*"]),
    Handle: {
      role: "serves",
      methods: { pick: { at: 0 } },
      path: [{ at: 1 }],
      handler: { value: [{ last: true }] },
    },
    Match: {
      role: "serves",
      methods: { pick: { at: 0 } },
      path: [{ at: 1 }],
      handler: { value: [{ last: true }] },
    },
  },
};

function gin(): RouteSet {
  return composeAppRoutes(GIN_ROUTES, [
    module({ "gin.New": "New", "gin.Default": "Default" }),
  ]);
}

/** The gin routes, and how many calls the table said it would ask about, each time it said so. */
function callsTold(): { told: number[]; routes: string[] } {
  const told: number[] = [];
  const set = composeAppRoutes(
    GIN_ROUTES,
    [module({ "gin.New": "New", "gin.Default": "Default" })],
    {
      readingCallees: (calls) => {
        told.push(calls.length);
      },
    },
  );
  return { told, routes: said(set) };
}

/** A call to `gin.New()`, the engine. */
function engine(): CallOps {
  return call({ name: "gin.New" });
}

describe("a gin engine whose groups and routes are calls made on it", () => {
  it("serves a route under each group it is made on, with a group's middleware and the route's own before its handler as its wrappers", () => {
    const e = engine();
    const api = call({
      name: "Group",
      on: e,
      args: [path("/api"), name("session.SetUser()")],
    });
    const orgs = call({ name: "Group", on: api, args: [path("/orgs")] });
    call({
      name: "GET",
      on: orgs,
      args: [path(""), name("session.MustAdmin()"), name("api.GetOrgs")],
    });
    const used = call({ name: "Use", on: orgs, args: [name("cors")] });
    call({
      name: "POST",
      on: used,
      args: [path("/:org"), name("api.PostOrg")],
    });
    call({
      name: "Handle",
      on: api,
      args: [path("PROPFIND"), path("/*path"), name("webdav")],
    });
    call({
      name: "Match",
      on: e,
      args: [list("GET", "HEAD"), path("/health"), name("health")],
    });

    expect(said(gin())).toEqual([
      "GET /api/orgs api.GetOrgs [session.SetUser() session.MustAdmin()]",
      "POST /api/orgs/:org api.PostOrg [session.SetUser() cors]",
      "PROPFIND /api/*path webdav [session.SetUser()]",
      "GET /health health",
      "HEAD /health health",
    ]);
  });

  it("serves nothing for a route written with no handler, makes no route of the middleware the engine runs, and runs it around the routes made after it", () => {
    const e = engine();
    const g = call({ name: "Use", on: e, args: [name("cors")] });
    call({ name: "OPTIONS", on: g, args: [path("/*any")] });
    call({ name: "GET", on: e, args: [path("/x"), name("x")] });

    expect(said(gin())).toEqual(["GET /x x [cors]"]);
  });

  it("keeps a list spread into Use as middleware it could not read, on each route made after it", () => {
    const e = engine();
    call({ name: "Use", on: e, args: [name("logged")], spreadFrom: 1 });
    call({ name: "GET", on: e, args: [path("/x"), name("x")] });

    const [route] = gin().outcomes;
    expect(said(gin())).toEqual(["GET /x x [logged]"]);
    expect(
      route?.kind === "route"
        ? route.wrappersUnread?.map((one) => [one.call.method(), one.reason])
        : null,
    ).toEqual([["Use", "spread"]]);
  });

  it("serves a route that spreads its handlers at its path with no handler, and one that spreads its path too at no path", () => {
    const e = engine();
    call({
      name: "GET",
      on: e,
      args: [path("/x"), name("auth")],
      spreadFrom: 2,
    });
    call({ name: "GET", on: e, args: [], spreadFrom: 0 });

    const outcomes = gin().outcomes.map((outcome) =>
      outcome.kind === "unread" && outcome.reason === "handlerSpread"
        ? {
            method: outcome.method,
            path: outcome.path,
            noPath: outcome.noPath,
            wrappers: outcome.wrappers?.map((one) => one.source?.()),
            unread: outcome.wrappersUnread?.length,
          }
        : outcome.kind,
    );
    expect(outcomes).toEqual([
      {
        method: "GET",
        path: "/x",
        noPath: undefined,
        wrappers: ["auth"],
        unread: 1,
      },
      {
        method: "GET",
        path: null,
        noPath: "pathUnread",
        wrappers: undefined,
        unread: 1,
      },
    ]);

    const units = readRouteTable(
      {
        type: "routeTable",
        table: GIN_ROUTES,
        unread: {
          pathUnread: "path",
          prefixUnread: "prefix",
          spread: "spread",
          notAnEntry: "entry",
          rootListUnread: "root list",
          listUnread: "list",
        },
      },
      "handler",
      module(GIN_NAMES).module,
    );
    expect(units).toMatchObject([
      { name: "/x", func: null, routeInfo: { method: "GET", path: "/x" } },
      { name: "declaration", func: null },
    ]);
  });

  it("runs a function's entries where it is called, and covers the caller's routes after the call with what it registers", () => {
    const secured = fn({ name: "secured" });
    const open = fn({ name: "open" });
    const main = fn({ name: "main" });
    const e = call({ name: "gin.New", in: main.fn });
    call({ name: "Use", on: e, args: [name("auth")], in: secured.fn });
    call({
      name: "GET",
      on: e,
      args: [path("/me"), name("me")],
      in: secured.fn,
    });
    call({
      name: "GET",
      on: e,
      args: [path("/login"), name("login")],
      in: open.fn,
    });
    call({ name: "open", callee: open.fn, in: main.fn });
    call({ name: "secured", callee: secured.fn, in: main.fn });
    call({ name: "GET", on: e, args: [path("/a"), name("a")], in: main.fn });

    expect(said(gin())).toEqual([
      "GET /login login",
      "GET /me me [auth]",
      "GET /a a [auth]",
    ]);
  });

  it("runs a function that calls itself, and one it calls back into, once", () => {
    const main = fn({ name: "main" });
    const one = fn({ name: "one" });
    const two = fn({ name: "two" });
    const e = call({ name: "gin.New", in: main.fn });
    call({ name: "GET", on: e, args: [path("/one"), name("one")], in: one.fn });
    call({ name: "one", callee: one.fn, in: one.fn });
    call({ name: "two", callee: two.fn, in: one.fn });
    call({ name: "Use", on: e, args: [name("auth")], in: two.fn });
    call({ name: "one", callee: one.fn, in: two.fn });
    call({ name: "one", callee: one.fn, in: main.fn });
    call({ name: "GET", on: e, args: [path("/a"), name("a")], in: main.fn });

    expect(said(gin())).toEqual(["GET /one one", "GET /a a [auth]"]);
  });

  it("gives each program that builds a router through one function its own, with what the function registers", () => {
    const build = fn({ name: "build" });
    const server = fn({ name: "main" });
    const test = fn({ name: "TestApp" });
    const e = call({ name: "gin.New", in: build.fn });
    call({ name: "Use", on: e, args: [name("logged")], in: build.fn });
    call({ name: "GET", on: e, args: [path("/up"), name("up")], in: build.fn });
    call({ name: "build", callee: build.fn, in: server.fn });
    call({ name: "Use", on: e, args: [name("auth")], in: server.fn });
    call({ name: "GET", on: e, args: [path("/a"), name("a")], in: server.fn });
    call({ name: "GET", on: e, args: [path("/b"), name("b")], in: server.fn });
    call({ name: "build", callee: build.fn, in: test.fn });
    call({ name: "GET", on: e, args: [path("/t"), name("t")], in: test.fn });

    expect(said(gin())).toEqual([
      "GET /up up [logged]",
      "GET /a a [logged auth]",
      "GET /b b [logged auth]",
      "GET /t t [logged]",
    ]);
  });

  it("runs what the language runs first, then the program, then functions nothing calls, and keeps a test's registrations to the test", () => {
    const faked = fn({ name: "TestApp", file: "/app/router_test.go" });
    const admin = fn({ name: "Admin" });
    const main = fn({ name: "main" });
    const other = fn({ name: "main" });
    const init = fn({ name: "init" });
    const e = engine();
    const get = (at: string, inside: ValueOps) =>
      call({ name: "GET", on: e, args: [path(at), name("h")], in: inside });
    const use = (what: string, inside: ValueOps) =>
      call({ name: "Use", on: e, args: [name(what)], in: inside });
    use("faked", faked.fn);
    get("/t", faked.fn);
    use("admins", admin.fn);
    get("/x", admin.fn);
    get("/y", admin.fn);
    get("/a", main.fn);
    use("late", main.fn);
    get("/b", other.fn);
    use("logged", init.fn);
    const starts = new Map([
      [main.fn.site?.(), "program" as const],
      [other.fn.site?.(), "program" as const],
      [init.fn.site?.(), "setup" as const],
    ]);

    expect(
      said(
        composeAppRoutes(GIN_ROUTES, [module({ "gin.New": "New" })], {
          programStarts: {
            startOf: (site) => starts.get(site) ?? null,
            isTest: (file) => file.endsWith("_test.go"),
          },
        }),
      ),
    ).toEqual([
      "GET /a h [logged]",
      "GET /x h [logged late admins]",
      "GET /y h [logged late admins]",
      "GET /b h [logged]",
      "GET /t h [logged faked]",
    ]);
  });

  it("keeps a test's registrations off a production function that calls itself and that only the test calls", () => {
    const test = fn({ name: "TestWalk", file: "/app/router_test.go" });
    const walk = fn({ name: "walk" });
    const e = engine();
    call({ name: "Use", on: e, args: [name("faked")], in: test.fn });
    call({ name: "walk", callee: walk.fn, in: test.fn });
    call({ name: "GET", on: e, args: [path("/w"), name("w")], in: walk.fn });
    call({ name: "walk", callee: walk.fn, in: walk.fn });

    const set = composeAppRoutes(GIN_ROUTES, [module({ "gin.New": "New" })], {
      programStarts: {
        startOf: () => null,
        isTest: (file) => file.endsWith("_test.go"),
      },
    });

    expect(said(set)).toEqual(["GET /w w"]);
  });

  it("runs the closure a function returns where the closure is called, not where the function is", () => {
    const main = fn({ name: "main" });
    const setup = fn({ name: "setup" });
    const closure = fn({ name: "closure", in: setup.fn });
    const e = call({ name: "gin.New", in: main.fn });
    call({ name: "Use", on: e, args: [name("auth")], in: closure.fn });
    call({ name: "setup", callee: setup.fn, in: main.fn });
    call({ name: "GET", on: e, args: [path("/a"), name("a")], in: main.fn });
    call({ name: "apply", callee: closure.fn, in: main.fn });
    call({ name: "GET", on: e, args: [path("/b"), name("b")], in: main.fn });

    expect(said(gin())).toEqual(["GET /a a", "GET /b b [auth]"]);
  });

  it("reads what a loop over a written list registers on each router in the list", () => {
    const protect = fn({ name: "protect" }, "g");
    const [g] = protect.params as [ValueOps];
    call({ name: "Use", onValue: g, args: [name("auth")], in: protect.fn });
    const e = engine();
    const [one, two] = [path("/one"), path("/two")].map((prefix) =>
      call({ name: "Group", on: e, args: [prefix] }),
    ) as [CallOps, CallOps];
    const both = value({ source: "[]", items: [built(one), built(two)] });
    const each = value({ source: "each", elementOf: both });
    call({ name: "protect", callee: protect.fn, args: [each] });
    call({ name: "Use", onValue: each, args: [name("audit")] });
    call({ name: "GET", on: one, args: [path("/a"), name("a")] });
    call({ name: "GET", on: two, args: [path("/b"), name("b")] });

    expect(said(gin())).toEqual([
      "GET /one/a a [auth audit]",
      "GET /two/b b [auth audit]",
    ]);
  });

  it("finishes when two registrations are each made on what the other returns", () => {
    const e = engine();
    call({ name: "GET", on: e, args: [path("/a"), name("a")] });
    const first = call({ name: "Use", on: e, args: [name("auth")] });
    const second = call({ name: "Use", on: first, args: [name("audit")] });
    Object.assign(first, { receiver: () => second });
    call({ name: "GET", on: second, args: [path("/b"), name("b")] });

    expect(said(gin())).toEqual(["GET /a a"]);
  });

  it("reads a registration made on what another returns as made on the same router, a function's parameter included", () => {
    const setup = fn({ name: "setup" }, "r");
    const [r] = setup.params;
    const first = call({
      name: "Use",
      onValue: r as ValueOps,
      args: [name("logged")],
      in: setup.fn,
    });
    call({ name: "Use", on: first, args: [name("auth")], in: setup.fn });
    const e = engine();
    const used = call({ name: "Use", on: e, args: [name("cors")] });
    call({ name: "setup", callee: setup.fn, args: [built(used)] });
    call({ name: "GET", on: e, args: [path("/a"), name("a")] });

    expect(said(gin())).toEqual(["GET /a a [cors logged auth]"]);
  });

  it("leaves the routes under a group whose prefix is read from configuration with no path", () => {
    const e = engine();
    const g = call({ name: "Group", on: e, args: [name("conf.URL.Path")] });
    call({ name: "GET", on: g, args: [path("/ping"), name("ping")] });

    expect(said(gin())).toEqual(["prefixUnread ping"]);
  });

  it("reads what a project function registers on the group it is handed, at each call, with its other parameters as the call's arguments", () => {
    const taskRoute = fn({ name: "taskRoute" }, "g", "handler");
    const [g, handler] = taskRoute.params as [ValueOps, ValueOps];
    call({
      name: "GET",
      onValue: g,
      in: taskRoute.fn,
      args: [path("/undone"), handler],
    });
    call({
      name: "POST",
      onValue: g,
      in: taskRoute.fn,
      args: [path("/info"), name("info")],
    });
    const e = engine();
    const task = call({ name: "Group", on: e, args: [path("/task")] });
    const upload = call({ name: "Group", on: task, args: [path("/upload")] });
    const copy = call({ name: "Group", on: task, args: [path("/copy")] });
    call({
      name: "taskRoute",
      callee: taskRoute.fn,
      args: [built(upload), name("uploads")],
    });
    call({
      name: "taskRoute",
      callee: taskRoute.fn,
      args: [built(copy), name("copies")],
    });

    expect(said(gin())).toEqual([
      "GET /task/upload/undone uploads",
      "POST /task/upload/info info",
      "GET /task/copy/undone copies",
      "POST /task/copy/info info",
    ]);
  });

  it("hands over a file's calls before it asks about their callees, when a project function registers on a parameter", () => {
    const addRoutes = fn({ name: "addRoutes" }, "g");
    const [g] = addRoutes.params as [ValueOps];
    call({
      name: "GET",
      onValue: g,
      in: addRoutes.fn,
      args: [path("/a"), name("a")],
    });
    const e = engine();
    call({ name: "addRoutes", callee: addRoutes.fn, args: [built(e)] });
    call({ name: "GET", on: e, args: [path("/b"), name("b")] });

    expect(callsTold()).toEqual({
      told: [1],
      routes: ["GET /a a", "GET /b b"],
    });
  });

  it("doesn't say it will ask about the callees when no project function registers on a parameter", () => {
    const e = engine();
    call({ name: "GET", on: e, args: [path("/b"), name("b")] });

    expect(callsTold()).toEqual({ told: [], routes: ["GET /b b"] });
  });

  it("reads a function handed a router by another that was handed it, with each path filled in on the way down", () => {
    const addHandler = fn({ name: "addHandler" }, "r", "path", "handle");
    const [ar, apath, ahandle] = addHandler.params as [
      ValueOps,
      ValueOps,
      ValueOps,
    ];
    call({
      name: "Any",
      onValue: ar,
      in: addHandler.fn,
      args: [apath, ahandle],
    });
    const h = fn({ name: "h" }, "r", "path", "f");
    const [hr, hpath, hf] = h.params as [ValueOps, ValueOps, ValueOps];
    call({
      name: "addHandler",
      in: h.fn,
      callee: addHandler.fn,
      args: [hr, hpath, hf],
    });
    const e = engine();
    const rest = call({ name: "Group", on: e, args: [path("/rest")] });
    for (const [word, handlerName] of [
      ["/ping", "api.Ping"],
      ["/getAlbum", "api.GetAlbum"],
    ] as const) {
      call({
        name: "h",
        callee: h.fn,
        args: [built(rest), path(word), name(handlerName)],
      });
    }

    expect(said(gin())).toEqual([
      "* /rest/ping api.Ping",
      "* /rest/getAlbum api.GetAlbum",
    ]);
  });

  it("states the calls each route came through, root first, and what a parameter inside its handler is at the innermost", () => {
    const add = fn({ name: "add" }, "g", "h");
    const [g, h] = add.params as [ValueOps, ValueOps];
    call({
      name: "GET",
      onValue: g,
      in: add.fn,
      args: [path("/x"), name("logged(h)")],
    });
    const addBoth = fn({ name: "addBoth" }, "r", "one");
    const [r, one] = addBoth.params as [ValueOps, ValueOps];
    call({ name: "add", in: addBoth.fn, callee: add.fn, args: [r, one] });
    const e = engine();
    const [v1, v2] = [path("/v1"), path("/v2")].map((prefix) =>
      call({ name: "Group", on: e, args: [prefix] }),
    ) as [CallOps, CallOps];
    call({ name: "add", callee: add.fn, args: [built(v1), name("a")] });
    call({ name: "addBoth", callee: addBoth.fn, args: [built(v2), name("b")] });
    call({ name: "GET", on: e, args: [path("/own"), name("own")] });

    const came = gin().outcomes.map((outcome) => {
      const around = outcome.kind === "route" ? outcome : null;
      return {
        path: around?.path,
        through: around?.through?.map((one) => one.calleeText()),
        h: around?.handedAt?.(h).source?.(),
      };
    });

    expect(came).toEqual([
      { path: "/v1/x", through: ["gin.New", "add"], h: "a" },
      { path: "/v2/x", through: ["gin.New", "addBoth", "add"], h: "b" },
      { path: "/own", through: ["gin.New"], h: undefined },
    ]);
  });

  it("claims no path for a route on a function's parameter at a call that hands a prefix that does not read", () => {
    const routes = fn({ name: "routes" }, "r", "base");
    const [r, base] = routes.params as [ValueOps, ValueOps];
    const g = call({ name: "Group", onValue: r, in: routes.fn, args: [base] });
    call({ name: "GET", on: g, in: routes.fn, args: [path("/v"), name("v")] });
    const e = engine();
    call({
      name: "routes",
      callee: routes.fn,
      args: [built(e), name("server.Config.Server.RootPath")],
    });
    call({ name: "routes", callee: routes.fn, args: [built(e), path("/two")] });

    expect(said(gin())).toEqual(["prefixUnread v", "GET /two/v v"]);
  });

  it("reads a function written inside the one a call reaches where the outer one calls it, and passes over a call into a function that registers nothing", () => {
    const register = fn({ name: "register" }, "r");
    const [r] = register.params as [ValueOps];
    const inner = fn({ name: "inner", in: register.fn }, "s");
    const [s] = inner.params as [ValueOps];
    call({
      name: "GET",
      onValue: s,
      in: inner.fn,
      args: [path("/inner"), name("deep")],
    });
    call({ name: "inner", in: register.fn, callee: inner.fn, args: [r] });
    call({
      name: "GET",
      onValue: r,
      in: register.fn,
      args: [path("/outer"), name("top")],
    });
    const audit = fn({ name: "audit" }, "message");
    call({ name: "log.Println", in: audit.fn, args: audit.params });
    call({ name: "audit", callee: audit.fn, args: [path("start")] });
    const e = engine();
    call({ name: "register", callee: register.fn, args: [built(e)] });

    expect(said(gin())).toEqual(["GET /inner deep", "GET /outer top"]);
  });

  it("serves nothing for a function that registers on its parameter when nothing hands it a router the table reads", () => {
    const routes = fn({ name: "routes" }, "r");
    const [r] = routes.params as [ValueOps];
    call({
      name: "GET",
      onValue: r,
      in: routes.fn,
      args: [path("/v"), name("v")],
    });
    call({ name: "routes", callee: routes.fn, args: [name("s.router")] });
    engine();

    expect(said(gin())).toEqual([]);
  });
});

/** The chi route table: `Route` and `Group` hand a callback the router, and `With` adds middleware. */
const CHI_ROUTES: RouteTableDeclaration = {
  roots: {
    kinds: { NewRouter: 0 },
    children: { in: "receiver" },
    in: "file",
  },
  from: ["github.com/go-chi/chi/v5"],
  joins: "asWritten",
  loops: [],
  roles: {
    Route: {
      role: "scopes",
      path: [{ at: 0 }],
      noValue: "unreadable",
      children: { in: "callback", at: 1 },
    },
    Group: { role: "scopes", children: { in: "callback", at: 0 } },
    With: {
      role: "scopes",
      wrappers: { from: 0 },
      children: { in: "receiver" },
    },
    Get: {
      role: "serves",
      methods: ["GET"],
      path: [{ at: 0 }],
      handler: { value: [{ at: 1 }] },
    },
    Post: {
      role: "serves",
      methods: ["POST"],
      path: [{ at: 0 }],
      handler: { value: [{ at: 1 }] },
    },
  },
};

/** The same with `Mount`, which puts another router under a path. */
const CHI_MOUNTS: RouteTableDeclaration = {
  ...CHI_ROUTES,
  roles: {
    ...CHI_ROUTES.roles,
    Mount: {
      role: "mount",
      table: [{ at: 1 }],
      at: [{ at: 0 }],
      prefix: "inFront",
    },
  },
};

function chi(): RouteSet {
  return composeAppRoutes(CHI_ROUTES, [
    module({ "chi.NewRouter": "NewRouter" }),
  ]);
}

/** A callback written in place, `func(r chi.Router) {..}`, with the value its parameter is. */
function callback(
  label: string,
  around?: ValueOps,
): { fn: ValueOps; r: ValueOps } {
  const made = fn(
    {
      name: label,
      passed: true,
      ...(around === undefined ? {} : { in: around }),
    },
    "r",
  );
  return { fn: made.fn, r: made.params[0] as ValueOps };
}

describe("a chi router whose routes are calls made on a callback's parameter", () => {
  it("serves each call made on a callback's parameter under the scope it is handed by, nested scopes and middleware included", () => {
    const songs = callback("songs");
    call({
      name: "Get",
      onValue: songs.r,
      in: songs.fn,
      args: [path("/"), name("list")],
    });
    const one = callback("one", songs.fn);
    call({
      name: "Get",
      onValue: one.r,
      in: one.fn,
      args: [path("/"), name("show")],
    });
    call({
      name: "Route",
      onValue: songs.r,
      in: songs.fn,
      args: [path("/{id}"), one.fn],
    });
    const authed = callback("authed");
    const withAuth = call({
      name: "With",
      onValue: authed.r,
      in: authed.fn,
      args: [name("auth")],
    });
    call({
      name: "Post",
      on: withAuth,
      in: authed.fn,
      args: [path("/me"), name("me")],
    });
    const r = call({ name: "chi.NewRouter" });
    call({ name: "Route", on: r, args: [path("/song"), songs.fn] });
    call({ name: "Group", on: r, args: [authed.fn] });

    expect(said(chi())).toEqual([
      "GET /song/ list",
      "GET /song/{id}/ show",
      "POST /me me [auth]",
    ]);
  });

  it("reads a project function handed the callback's parameter, with its path filled in", () => {
    const rx = fn({ name: "rx" }, "r", "path");
    const [rr, rpath] = rx.params as [ValueOps, ValueOps];
    call({ name: "Get", onValue: rr, in: rx.fn, args: [rpath, name("index")] });
    const api = callback("api");
    for (const word of ["/song", "/album"]) {
      call({
        name: "rx",
        in: api.fn,
        callee: rx.fn,
        args: [api.r, path(word)],
      });
    }
    const r = call({ name: "chi.NewRouter" });
    call({ name: "Route", on: r, args: [path("/api"), api.fn] });

    expect(said(chi())).toEqual([
      "GET /api/song index",
      "GET /api/album index",
    ]);
  });
});

/** Go's ServeMux, whose routes write their method in front of the path. */
const SERVE_MUX: RouteTableDeclaration = {
  roots: {
    kinds: { NewServeMux: 0 },
    children: { in: "receiver" },
    in: "file",
  },
  from: ["net/http"],
  joins: "asWritten",
  loops: [],
  roles: {
    HandleFunc: {
      role: "serves",
      methods: { inPath: { unstated: ["*"] } },
      path: [{ at: 0 }],
      handler: { value: [{ at: 1 }] },
    },
  },
};

/** An adapter that says where routers go: nothing is lost, and every call runs, but for what a test changes. */
function flowing(over: Partial<RouterFlow> = {}): RouterFlow {
  return {
    isOnRouter: () => true,
    mayBeSame: () => false,
    mayMount: () => false,
    mayRunUnseen: () => false,
    isFromOutside: () => false,
    readsParameters: () => false,
    isDeferred: () => false,
    loopAround: () => null,
    covers: () => "always",
    runsByReturn: () => "always",
    namesAt: () => [],
    pathAt: () => null,
    ...over,
  };
}

/** Each outcome, with the path of one on a router that isn't traced, why each registration around it is in doubt, and what that one would register. */
function saidInDoubt(set: RouteSet): string[] {
  const lines = said(set);
  return set.outcomes.map((outcome, at) => {
    const below =
      "untraced" in outcome && outcome.untraced !== undefined
        ? ` below ${outcome.untraced.below}`
        : "";
    const unread = ("handler" in outcome && outcome.wrappersUnread) || [];
    const doubts = unread
      .map(({ reason, wrappers = [] }) =>
        [` ?${reason}`, ...wrappers.map((one) => one.source?.())].join(" "),
      )
      .join("");
    return `${lines[at]}${below}${doubts}`;
  });
}

const GIN_NAMES = { "gin.New": "New", "gin.Default": "Default" };

function ginWith(
  over: Partial<RouterFlow> = {},
  table: RouteTableDeclaration = GIN_ROUTES,
): string[] {
  return saidInDoubt(
    composeAppRoutes(table, [module(GIN_NAMES)], {
      routerFlow: flowing(over),
    }),
  );
}

/** A field of a struct, which comes to no one call. */
const field = (source: string) => value({ source });

describe("a table whose adapter says where routers go", () => {
  it("lists an entry on a router it can't trace with its own path, and what may be on the same router around it", () => {
    const router = field("s.router");
    const use = call({ name: "Use", onValue: router, args: [name("auth")] });
    call({ name: "GET", onValue: router, args: [path("/a"), name("a")] });
    const e = engine();
    call({ name: "GET", on: e, args: [path("/b"), name("b")] });
    const group = call({ name: "Group", on: e, args: [path("/in")] });
    call({ name: "GET", on: group, args: [path("/c"), name("c")] });

    expect(gin().outcomes).toHaveLength(2);
    expect(ginWith()).toEqual([
      "GET /b b",
      "GET /in/c c",
      "unreached a below /a",
    ]);
    expect(ginWith({ mayBeSame: () => true })).toEqual([
      "GET /b b ?untraced",
      "GET /in/c c ?untraced",
      "unreached a below /a ?untraced",
    ]);
    const isOnUse: RouterFlow["isOnRouter"] = (one) =>
      "on" in one && one.on === use;
    expect(ginWith({ isOnRouter: isOnUse })).toEqual([
      "GET /b b",
      "GET /in/c c",
    ]);
  });

  it("gives an entry on a router it can't trace the router's own path when it adds none, and no path when its own didn't read", () => {
    const router = field("s.router");
    engine();
    call({ name: "GET", onValue: router, args: [path(""), name("a")] });
    call({ name: "GET", onValue: router, args: [name("p"), name("b")] });

    expect(ginWith()).toEqual([
      "unreached a below /",
      "unreached b below null",
    ]);
  });

  it("claims no path for a route on a group that a function makes for each caller, whatever a helper registers around it", () => {
    const e = engine();
    const build = fn({ name: "build" });
    const main = fn({ name: "main" });
    const group = call({
      name: "Group",
      on: e,
      args: [path("/in")],
      in: build.fn,
    });
    call({ name: "build", callee: build.fn, in: main.fn });
    call({ name: "build", callee: build.fn, in: main.fn });
    const secure = fn({ name: "secure" }, "r");
    const deeper = fn({ name: "deeper" }, "s");
    call({
      name: "deeper",
      args: [secure.params[0] as ValueOps],
      callee: deeper.fn,
      in: secure.fn,
    });
    call({
      name: "Use",
      onValue: deeper.params[0] as ValueOps,
      args: [name("auth")],
      in: deeper.fn,
    });
    call({
      name: "secure",
      args: [built(group)],
      callee: secure.fn,
      in: main.fn,
    });
    call({
      name: "GET",
      on: group,
      args: [path("/a"), name("a")],
      in: main.fn,
    });

    expect(ginWith()).toEqual(["unreached a below /a"]);
  });

  it("leaves a wrapper out of what an arm it isn't in registers, and in doubt after the branch", () => {
    const e = engine();
    const use = call({ name: "Use", on: e, args: [name("auth")] });
    call({ name: "GET", on: e, args: [path("/same"), name("a")] });
    const other = call({
      name: "GET",
      on: e,
      args: [path("/else"), name("b")],
    });
    const after = call({
      name: "GET",
      on: e,
      args: [path("/after"), name("c")],
    });
    const coverage = new Map([
      [other.site?.(), "never" as const],
      [after.site?.(), "sometimes" as const],
    ]);

    expect(
      ginWith({
        covers: (before, to) =>
          before === use.site?.() ? (coverage.get(to) ?? "always") : "always",
      }),
    ).toEqual([
      "GET /same a [auth]",
      "GET /else b",
      "GET /after c ?conditional auth",
    ]);
  });

  it("says how many wrappers are outside one in doubt, also when a helper registers it", () => {
    const secure = fn({ name: "secure" }, "r");
    const [r] = secure.params as [ValueOps];
    const inside = (handler: string) =>
      call({ name: "Use", onValue: r, args: [name(handler)], in: secure.fn });
    inside("logged");
    const some = inside("auth");
    const main = fn({ name: "main" });
    const e = call({ name: "gin.New", in: main.fn });
    const outside = (handler: string) =>
      call({ name: "Use", on: e, args: [name(handler)], in: main.fn });
    outside("cors");
    call({
      name: "secure",
      args: [built(e)],
      callee: secure.fn,
      in: main.fn,
    });
    outside("limited");
    call({ name: "GET", on: e, args: [path("/a"), name("a")], in: main.fn });

    const routerFlow = flowing({
      runsByReturn: (site) => (site === some.site?.() ? "sometimes" : "always"),
    });
    const routes = composeAppRoutes(GIN_ROUTES, [module(GIN_NAMES)], {
      routerFlow,
    });
    expect(said(routes)).toEqual(["GET /a a [cors logged limited]"]);
    expect(
      routes.outcomes.map((one) =>
        "handler" in one ? one.wrappersUnread?.map(({ after }) => after) : null,
      ),
    ).toEqual([[2]]);
  });

  it("says what a helper that may not be called registers, and keeps the doubt inside it", () => {
    const secure = fn({ name: "secure" }, "r");
    const [r] = secure.params as [ValueOps];
    call({ name: "Use", onValue: r, args: [name("auth")], in: secure.fn });
    const some = call({
      name: "Use",
      onValue: r,
      args: [name("logged")],
      in: secure.fn,
    });
    const main = fn({ name: "main" });
    const e = call({ name: "gin.New", in: main.fn });
    const secured = call({
      name: "secure",
      args: [built(e)],
      callee: secure.fn,
      in: main.fn,
    });
    call({ name: "GET", on: e, args: [path("/a"), name("a")], in: main.fn });

    expect(
      ginWith({
        covers: (before) =>
          before === secured.site?.() ? "sometimes" : "always",
        runsByReturn: (site) =>
          site === some.site?.() ? "sometimes" : "always",
      }),
    ).toEqual(["GET /a a ?conditional auth ?conditional logged"]);
  });

  it("puts in doubt what a helper registers on only some of its ways out", () => {
    const secure = fn({ name: "secure" }, "r");
    const use = call({
      name: "Use",
      onValue: secure.params[0] as ValueOps,
      args: [name("auth")],
      in: secure.fn,
    });
    const main = fn({ name: "main" });
    const e = call({ name: "gin.New", in: main.fn });
    call({
      name: "secure",
      args: [built(e)],
      callee: secure.fn,
      in: main.fn,
    });
    call({ name: "GET", on: e, args: [path("/a"), name("a")], in: main.fn });
    const sometimes = (site: string) =>
      site === use.site?.() ? "sometimes" : "always";

    expect(ginWith()).toEqual(["GET /a a [auth]"]);
    expect(ginWith({ runsByReturn: sometimes })).toEqual([
      "GET /a a ?conditional auth",
    ]);
    expect(
      ginWith({
        runsByReturn: (site) => (site === use.site?.() ? "never" : "always"),
      }),
    ).toEqual(["GET /a a"]);
  });

  it("lists what a function registers when something it can't see may call it, and doubts the wrappers of one", () => {
    const users = fn({ name: "users" }, "r");
    const r = users.params[0] as ValueOps;
    call({
      name: "GET",
      onValue: r,
      args: [path("/users"), name("a")],
      in: users.fn,
    });
    const e = engine();
    const secure = fn({ name: "secure" });
    call({ name: "Use", on: e, args: [name("auth")], in: secure.fn });
    call({ name: "GET", on: e, args: [path("/b"), name("b")] });

    expect(ginWith({ mayRunUnseen: () => true })).toEqual([
      "GET /b b ?conditional",
      "unreached a below /users",
    ]);
  });

  /** An engine `build` makes with one route on it, and a group and a route on what `main` gets from calling it. */
  function builtByFunction(calls: number): { engine: CallOps; main: ValueOps } {
    const build = fn({ name: "build" });
    const main = fn({ name: "main" });
    const e = call({ name: "gin.New", in: build.fn });
    const into = { on: e, in: build.fn };
    call({ name: "GET", ...into, args: [path("/a"), name("a")] });
    for (let at = 0; at < calls; at += 1) {
      call({ name: "build", callee: build.fn, in: main.fn });
    }
    call({
      name: "GET",
      on: e,
      args: [path("/b"), name("b")],
      in: main.fn,
    });
    return { engine: e, main: main.fn };
  }

  it("keeps the path of a route made outside the function that builds its router when that function is called once", () => {
    builtByFunction(1);

    expect(ginWith()).toEqual(["GET /a a", "GET /b b"]);
  });

  it("claims no path for a route made outside the function that builds its router when that function is called twice", () => {
    const { engine: e, main } = builtByFunction(2);
    call({ name: "Use", on: e, args: [name("auth")], in: main });

    expect(ginWith()).toEqual(["GET /a a", "unreached b below /b"]);
    expect(ginWith({ mayBeSame: () => true })).toEqual([
      "GET /a a ?untraced",
      "unreached b below /b ?untraced",
    ]);
  });

  it("leaves out of its wrappers what a helper registers on another router the same function built", () => {
    const { engine: e, main } = builtByFunction(2);
    const secure = fn({ name: "secure" }, "r");
    call({
      name: "Use",
      onValue: secure.params[0] as ValueOps,
      args: [name("auth")],
      in: secure.fn,
    });
    call({ name: "secure", args: [built(e)], callee: secure.fn, in: main });

    expect(ginWith({ mayBeSame: () => true })).toEqual([
      "GET /a a ?untraced",
      "unreached b below /b ?untraced",
    ]);
  });

  it("reads the routes in a callback, and nothing from a file that doesn't import the library", () => {
    const r = call({ name: "chi.NewRouter" });
    const under = callback("func(r chi.Router) {..}");
    call({
      name: "Get",
      onValue: under.r,
      args: [path("/x"), name("x")],
      in: under.fn,
    });
    call({ name: "Route", on: r, args: [path("/v1"), under.fn] });
    const composed = (imports: Readonly<Record<string, string>>) =>
      saidInDoubt(
        composeAppRoutes(CHI_ROUTES, [module(imports)], {
          routerFlow: flowing(),
        }),
      );

    expect(composed({ "chi.NewRouter": "NewRouter" })).toEqual(["GET /v1/x x"]);
    expect(composed({})).toEqual([]);
  });

  it("claims no path for a route written after the loop that builds its router, and keeps one written inside it", () => {
    const main = fn({ name: "main" });
    const e = call({ name: "gin.New", in: main.fn });
    const inside = call({
      name: "GET",
      on: e,
      args: [path("/a"), name("a")],
      in: main.fn,
    });
    call({ name: "GET", on: e, args: [path("/b"), name("b")], in: main.fn });
    const [file, span = ""] = (e.site?.() ?? "").split(":");
    const [start] = span.split("-");
    const [, end] = (inside.site?.() ?? "").split("-");
    const loop = `${file}:${start}-${end}`;

    expect(
      ginWith({ loopAround: (site) => (site === e.site?.() ? loop : null) }),
    ).toEqual(["GET /a a", "unreached b below /b"]);
  });

  it("keeps the routes of a group a function makes twice on one router, and not what one of the calls adds around them", () => {
    const main = fn({ name: "main" });
    const v1 = fn({ name: "v1" });
    const e = call({ name: "gin.New", in: main.fn });
    const group = call({
      name: "Group",
      on: e,
      onValue: built(e),
      args: [path("/v1")],
      in: v1.fn,
    });
    call({ name: "v1", callee: v1.fn, in: main.fn });
    call({ name: "v1", callee: v1.fn, in: main.fn });
    const into = { on: group, in: main.fn };
    call({ name: "Use", ...into, args: [name("auth")] });
    call({ name: "GET", ...into, args: [path("/a"), name("a")] });

    expect(ginWith()).toEqual(["GET /v1/a a"]);
  });

  it("claims no path for a route on a group made from a parameter that each call gives another router, when the parameter reads as one of them", () => {
    const main = fn({ name: "main" });
    const build = fn({ name: "build" });
    const e = call({ name: "gin.New", in: main.fn });
    const g = call({
      name: "Group",
      on: e,
      args: [path("/g")],
      in: main.fn,
    });
    const x = call({
      name: "Group",
      on: e,
      onValue: value({
        source: "r",
        built: e,
        parameterOf: { fn: build.fn, position: 0 },
      }),
      args: [path("/x")],
      in: build.fn,
    });
    for (const router of [e, g]) {
      call({
        name: "build",
        callee: build.fn,
        args: [built(router)],
        in: main.fn,
      });
    }
    call({ name: "GET", on: x, args: [path("/a"), name("a")], in: main.fn });

    expect(ginWith()).toEqual(["unreached a below /a"]);
  });

  it("lists a route without a path when a call hands its function what another function got from a third", () => {
    const main = fn({ name: "main" });
    const build = fn({ name: "build" });
    const routes = fn({ name: "routes" }, "r");
    const got = call({ name: "build", callee: build.fn, in: main.fn });
    call({
      name: "GET",
      onValue: routes.params[0],
      args: [path("/a"), name("a")],
      in: routes.fn,
    });
    call({
      name: "routes",
      callee: routes.fn,
      args: [built(got)],
      in: main.fn,
    });

    expect(ginWith()).toEqual(["unreached a below /a"]);
  });

  it("runs a deferred call after the rest of its function", () => {
    const main = fn({ name: "main" });
    const e = call({ name: "gin.New", in: main.fn });
    const use = call({
      name: "Use",
      on: e,
      args: [name("auth")],
      in: main.fn,
    });
    const second = call({
      name: "Use",
      on: e,
      args: [name("logged")],
      in: main.fn,
    });
    call({ name: "GET", on: e, args: [path("/a"), name("a")], in: main.fn });
    const waiting = new Set([use.site?.(), second.site?.()]);

    expect(ginWith({ isDeferred: (site) => waiting.has(site) })).toEqual([
      "GET /a a",
    ]);
  });

  it("hands over a mount whose router it can't read, and walks a router that one may mount on its own as well", () => {
    const r = call({ name: "chi.NewRouter" });
    const sub = call({ name: "chi.NewRouter" });
    call({ name: "Get", on: sub, args: [path("/a"), name("a")] });
    call({ name: "Mount", on: r, args: [path("/one"), built(sub)] });
    const wrapped = call({
      name: "Mount",
      on: r,
      args: [path("/two"), name("auth(sub)")],
    });
    const compose = (over: Partial<RouterFlow>) =>
      composeAppRoutes(CHI_MOUNTS, [module({ "chi.NewRouter": "NewRouter" })], {
        routerFlow: flowing(over),
      });

    const read = compose({});
    expect(said(read)).toEqual(["GET /one/a a"]);
    expect(read.gaps).toMatchObject([
      { kind: "unread", at: "/two", mount: { call: wrapped, at: 1 } },
    ]);
    expect(said(compose({ mayMount: () => true }))).toEqual([
      "GET /one/a a",
      "GET /a a",
    ]);
  });

  it("reads an entry once for each value of a name in its path, and at no path when the values don't all read", () => {
    const main = fn({ name: "main" });
    const v = name("v");
    const versioned = value({ source: '"/" + v', site: "versioned" });
    const group = call({
      name: "Group",
      on: engine(),
      args: [versioned],
      in: main.fn,
    });
    call({ name: "GET", on: group, args: [path("/a"), name("a")] });
    const pathAt: RouterFlow["pathAt"] = (_call, _at, bindings) =>
      bindings.has("v") ? { text: `/${bindings.get("v")?.text}` } : null;
    const over = (each: readonly ValueOps[] | null) =>
      ginWith({ namesAt: () => [{ declared: "v", value: v, each }], pathAt });

    expect(over([path("v1"), path("v2")])).toEqual([
      "GET /v1/a a",
      "GET /v2/a a",
    ]);
    expect(over([path("v1"), name("other")])).toEqual(["prefixUnread a"]);
    expect(over(null)).toEqual(["prefixUnread a"]);
    expect(over(Array.from({ length: 65 }, (_, at) => path(`v${at}`)))).toEqual(
      ["prefixUnread a"],
    );
    expect(
      ginWith({
        namesAt: () => [
          { declared: "v", value: v, each: [path("a"), path("b")] },
        ],
      }),
    ).toEqual(["prefixUnread a", "prefixUnread a"]);
  });

  it("reads a helper's paths as each call hands them, when every call hands the same router", () => {
    const e = engine();
    const version = fn({ name: "version" }, "r", "v");
    const [, v] = version.params as [ValueOps, ValueOps];
    call({
      name: "GET",
      on: e,
      onValue: version.params[0] as ValueOps,
      args: [value({ source: '"/" + v', site: "versioned" }), name("a")],
      in: version.fn,
    });
    for (const word of ["v1", "v2"]) {
      call({
        name: "version",
        args: [built(e), path(word)],
        callee: version.fn,
      });
    }

    expect(
      ginWith({
        namesAt: () => [{ declared: "v", value: v, each: null }],
        pathAt: (_call, _at, bindings) => ({
          text: `/${bindings.get("v")?.text}`,
        }),
      }),
    ).toEqual(["GET /v1 a", "GET /v2 a"]);
  });

  /** An adapter that reads `"/" + v`, for a function whose parameter `v` goes into what `passesOn` registers. */
  const readingV = (v: ValueOps, passesOn: CallOps): Partial<RouterFlow> => ({
    namesAt: () => [{ declared: "v", value: v, each: null }],
    pathAt: (_call, _at, bindings) =>
      bindings.has("v") ? { text: `/${bindings.get("v")?.text}` } : null,
    isFromOutside: () => true,
    readsParameters: (router) => "on" in router && router.on === passesOn,
  });

  it("reads a function once for each call to it, when it registers what the call passes on a router the call doesn't hand it", () => {
    const e = engine();
    const add = fn({ name: "add" }, "v");
    const [v] = add.params as [ValueOps];
    const get = call({
      name: "GET",
      on: e,
      args: [value({ source: '"/" + v', site: "versioned" }), name("a")],
      in: add.fn,
    });
    for (const word of ["v1", "v2"]) {
      call({ name: "add", args: [path(word)], callee: add.fn });
    }

    expect(ginWith(readingV(v, get))).toEqual(["GET /v1 a", "GET /v2 a"]);
    expect(
      ginWith({ ...readingV(v, get), isFromOutside: () => false }),
    ).toHaveLength(1);
  });

  it("reads a function once for each call to the function that calls it, when that one passes its own argument on", () => {
    const e = engine();
    const versioned = (v: ValueOps, inside: ValueOps, handler: string) =>
      call({
        name: "GET",
        on: e,
        args: [
          value({ source: `"/" + ${v.source?.()}`, site: handler }),
          name(handler),
        ],
        in: inside,
      });
    const add = fn({ name: "add" }, "v");
    const both = fn({ name: "both" }, "w");
    const [[v], [w]] = [add.params, both.params] as [[ValueOps], [ValueOps]];
    const inner = versioned(v, add.fn, "a");
    const passesOn = call({
      name: "add",
      args: [w],
      callee: add.fn,
      in: both.fn,
    });
    const outer = versioned(w, both.fn, "b");
    for (const word of ["v1", "v2"]) {
      call({ name: "both", args: [path(word)], callee: both.fn });
    }
    const onParameter = new Set([inner, passesOn, outer]);

    expect(
      ginWith({
        namesAt: (one) =>
          one === inner
            ? [{ declared: "v", value: v, each: null }]
            : [{ declared: "w", value: w, each: null }],
        pathAt: (_call, _at, bindings) => {
          const [bound] = [...bindings.values()];
          return bound === undefined ? null : { text: `/${bound.text}` };
        },
        isFromOutside: () => true,
        readsParameters: (router) =>
          "on" in router && onParameter.has(router.on),
      }),
    ).toEqual(["GET /v1 a", "GET /v1 b", "GET /v2 a", "GET /v2 b"]);
  });

  it("claims no path for a route on a group when it can't tell that every call of its function has one router for it", () => {
    const routesOn = (
      group: (build: ValueOps, r: ValueOps, e: CallOps) => CallOps,
    ) => {
      writtenIn.clear();
      const main = fn({ name: "main" });
      const build = fn({ name: "build" }, "r");
      const [r] = build.params as [ValueOps];
      const e = call({ name: "gin.New", in: main.fn });
      const made = group(build.fn, r, e);
      for (const _time of [1, 2]) {
        call({
          name: "build",
          callee: build.fn,
          args: [built(e)],
          in: main.fn,
        });
      }
      call({
        name: "GET",
        on: made,
        args: [path("/a"), name("a")],
        in: main.fn,
      });
      return [...new Set(ginWith())];
    };
    const groupOn = (on: CallOps, inside: ValueOps, onValue?: ValueOps) =>
      call({
        name: "Group",
        on,
        ...(onValue === undefined ? {} : { onValue }),
        args: [path("/x")],
        in: inside,
      });

    // Every call passes the one engine.
    expect(routesOn((build, r, e) => groupOn(e, build, r))).toEqual([
      "GET /x/a a",
    ]);
    // The function passes its own parameter to itself.
    expect(
      routesOn((build, r, e) => {
        call({ name: "build", callee: build, args: [r], in: build });
        return groupOn(e, build, r);
      }),
    ).toEqual(["unreached a below /a"]);
    // The source doesn't say what the group is made on.
    expect(routesOn((build, _r, e) => groupOn(e, build))).toEqual([
      "unreached a below /a",
    ]);
  });

  it("gives no path to a route on a group a function returns, when its callers pass different paths", () => {
    const e = engine();
    const under = fn({ name: "under" }, "v");
    const [v] = under.params as [ValueOps];
    const group = call({
      name: "Group",
      on: e,
      onValue: built(e),
      args: [value({ source: '"/" + v', site: "versioned" })],
      in: under.fn,
    });
    for (const word of ["v1", "v2"]) {
      call({ name: "under", args: [path(word)], callee: under.fn });
    }
    call({ name: "GET", on: group, args: [path("/a"), name("a")] });

    expect(ginWith(readingV(v, group))).toEqual(["unreached a below /a"]);
  });

  it("puts a helper's paths under the base the adapter reads for each call, and at no path when callers may pass several", () => {
    const e = engine();
    const add = fn({ name: "add" }, "r", "v");
    const [, v] = add.params as [ValueOps, ValueOps];
    const get = call({
      name: "GET",
      on: e,
      onValue: add.params[0] as ValueOps,
      args: [value({ source: "base + v", site: "based" }), name("a")],
      in: add.fn,
    });
    for (const word of ["/song", "/album"]) {
      call({ name: "add", args: [built(e), path(word)], callee: add.fn });
    }
    const over = (pathAt: RouterFlow["pathAt"]) =>
      ginWith(
        { namesAt: () => [{ declared: "v", value: v, each: null }], pathAt },
        { ...GIN_ROUTES, deploymentBase: true },
      );

    expect(
      over((_call, _at, bindings) => ({
        text: bindings.get("v")?.text ?? "",
        base: "{BASE}",
      })),
    ).toEqual(["GET {BASE}/song a", "GET {BASE}/album a"]);
    expect(over(() => "several")).toEqual(["pathUnread a", "pathUnread a"]);

    const based = Object.assign(name("conf.Base"), {
      url: () => ({ path: "{BASE}/v1" }),
    });
    call({ name: "add", args: [built(e), based], callee: add.fn });
    call({ name: "add", args: [built(e), name("conf.At")], callee: add.fn });
    expect(
      ginWith(
        {
          namesAt: (one) =>
            one === get ? [{ declared: "v", value: v, each: null }] : [],
          pathAt: (_call, _at, bindings) => bindings.get("v") ?? null,
        },
        { ...GIN_ROUTES, deploymentBase: true },
      ),
    ).toEqual([
      "GET /song a",
      "GET /album a",
      "GET {BASE}/v1 a",
      "pathUnread a",
    ]);
  });

  it("covers a caller's routes with what a helper registers on the router itself, beside what it registers on its parameter", () => {
    const main = fn({ name: "main" });
    const e = call({ name: "gin.New", in: main.fn });
    const secure = fn({ name: "secure" }, "r");
    const [r] = secure.params as [ValueOps];
    call({ name: "Use", on: e, args: [name("auth")], in: secure.fn });
    call({
      name: "GET",
      onValue: r,
      args: [path("/me"), name("me")],
      in: secure.fn,
    });
    call({
      name: "secure",
      args: [built(e)],
      callee: secure.fn,
      in: main.fn,
    });
    call({ name: "GET", on: e, args: [path("/a"), name("a")], in: main.fn });

    expect(ginWith()).toEqual(["GET /me me ?conditional", "GET /a a [auth]"]);
  });

  it("reads the routes of a closure a function returns on the router the closure uses", () => {
    const main = fn({ name: "main" });
    const setup = fn({ name: "setup" }, "r");
    const closure = fn({ name: "closure", in: setup.fn });
    Object.assign(setup.fn, { returns: () => [closure.fn] });
    const e = call({ name: "gin.New", in: main.fn });
    call({
      name: "GET",
      on: e,
      onValue: setup.params[0] as ValueOps,
      args: [path("/a"), name("a")],
      in: closure.fn,
    });
    call({ name: "setup", callee: setup.fn, args: [built(e)], in: main.fn });

    expect(ginWith()).toEqual(["GET /a a"]);
  });

  it("wraps the routes a callback makes in what is registered beside it, and no route after it", () => {
    const table: RouteTableDeclaration = {
      ...CHI_ROUTES,
      roles: {
        ...CHI_ROUTES.roles,
        Wrapped: {
          role: "wraps",
          wrappers: { from: 1 },
          children: { in: "callback", at: 0 },
        },
      },
    };
    const inside = callback("func(r chi.Router) {..}");
    call({
      name: "Get",
      onValue: inside.r,
      args: [path("/in"), name("in")],
      in: inside.fn,
    });
    const r = call({ name: "chi.NewRouter" });
    call({ name: "Wrapped", on: r, args: [inside.fn, name("auth")] });

    expect(
      said(composeAppRoutes(table, [module({ "chi.NewRouter": "NewRouter" })])),
    ).toEqual(["GET /in in [auth]"]);
  });

  it("reads what a loop registers on each router of a list whose entries the adapter lists", () => {
    const e = engine();
    const [one, two] = ["/one", "/two"].map((word) =>
      call({ name: "Group", on: e, args: [path(word)] }),
    ) as [CallOps, CallOps];
    const entries = [one, two].map((group) => ({
      form: "value",
      value: built(group),
    }));
    const over = Object.assign(name("groups"), {
      listed: () => ({ entries: [...entries, { form: "spread" }] }),
    });
    const each = value({ source: "each", elementOf: over });
    call({ name: "Use", onValue: each, args: [name("auth")] });
    call({ name: "GET", on: one, args: [path("/a"), name("a")] });
    call({ name: "GET", on: two, args: [path("/b"), name("b")] });

    expect(said(gin())).toEqual(["GET /one/a a [auth]", "GET /two/b b [auth]"]);
  });

  it("joins a path the way gin does when the table says `cleaned`", () => {
    const joined = (prefix: string, segment: string) =>
      joinedTablePath({ ...GIN_ROUTES, joins: "cleaned" }, prefix, segment);

    expect(joined("", "users")).toBe("/users");
    expect(joined("/v1", "users/")).toBe("/v1/users/");
    expect(joined("/v1/", "//users")).toBe("/v1/users");
    expect(joined("/v1/a", "../b/./c")).toBe("/v1/b/c");
    expect(joined("/v1", "")).toBe("/v1");
    expect(joined("", "")).toBe("/");
    expect(joined("", "/")).toBe("/");
  });

  it("reads each route of a chain when a route gives its router back", () => {
    const table: RouteTableDeclaration = {
      ...GIN_ROUTES,
      roles: {
        ...GIN_ROUTES.roles,
        GET: { ...lastHandler(["GET"]), returnsRouter: true },
      },
    };
    const first = call({
      name: "GET",
      on: engine(),
      args: [path("/a"), name("a")],
    });
    call({ name: "POST", on: first, args: [path("/b"), name("b")] });

    expect(said(composeAppRoutes(table, [module(GIN_NAMES)]))).toEqual([
      "GET /a a",
      "POST /b b",
    ]);
    // Without it the second is on a value the table has no router for.
    expect(ginWith()).toEqual(["GET /a a", "unreached b below /b"]);
  });

  it("says where an entry that serves its router's own path is under a router it can't trace", () => {
    const table: RouteTableDeclaration = {
      ...GIN_ROUTES,
      roles: {
        ...GIN_ROUTES.roles,
        Index: { ...lastHandler(["GET"]), path: { fixed: "scope" } },
      },
    };
    engine();
    call({ name: "Index", onValue: field("s.g"), args: [name("home")] });

    expect(ginWith({}, table)).toEqual(["unreached home below /"]);
  });

  it("serves a route on each router its receiver may be, when it knows all of them", () => {
    const main = fn({ name: "main" });
    const e = call({ name: "gin.New", in: main.fn });
    const under = (word: string) =>
      call({ name: "Group", on: e, args: [path(word)], in: main.fn });
    call({
      name: "GET",
      onValue: name("g"),
      onEither: [under("/a"), under("/b")],
      args: [path("/x"), name("x")],
      in: main.fn,
    });

    expect(ginWith()).toEqual(["GET /a/x x", "GET /b/x x"]);
  });

  it("gives each program its own router, and covers its routes with what the shared function registers", () => {
    const build = fn({ name: "build" });
    const mains = ["web", "admin"].map((label) => fn({ name: label }).fn);
    const e = call({ name: "gin.New", in: build.fn });
    call({ name: "Use", on: e, args: [name("logged")], in: build.fn });
    call({ name: "GET", on: e, args: [path("/up"), name("up")], in: build.fn });
    for (const main of mains) {
      const label = main.source?.() ?? "";
      call({ name: "build", callee: build.fn, in: main });
      call({ name: "Use", on: e, args: [name(`${label}Auth`)], in: main });
      call({
        name: "GET",
        on: e,
        args: [path(`/${label}`), name(label)],
        in: main,
      });
    }
    const programs = new Set(mains.map((main) => main.site?.()));

    const set = composeAppRoutes(GIN_ROUTES, [module(GIN_NAMES)], {
      routerFlow: flowing(),
      programStarts: {
        startOf: (site) => (programs.has(site) ? "program" : null),
        isTest: () => false,
      },
    });
    expect(saidInDoubt(set)).toEqual([
      "GET /up up [logged]",
      "GET /web web [logged webAuth]",
      "GET /admin admin [logged adminAuth]",
    ]);
  });
});

describe("a router that one piece of code builds for each of several objects", () => {
  /** `func New() *Server { return &Server{router: chi.NewRouter()} }`, and an object for each path in `main`, mounted there. */
  function servers(...paths: readonly string[]) {
    const main = fn({ name: "main" });
    const root = call({ name: "chi.NewRouter", in: main.fn });
    const create = fn({ name: "New" });
    const router = call({ name: "chi.NewRouter", in: create.fn });
    const literal = call({ name: "Server", in: create.fn });
    Object.assign(create.fn, { returns: () => [built(literal)] });
    const objects = paths.map(() =>
      built(call({ name: "New", callee: create.fn, in: main.fn }), "server"),
    );
    const routerOf = (object: ValueOps) =>
      value({ source: "s.router", built: router, fieldOf: object });
    const mountAll = () => {
      for (const [at, object] of objects.entries()) {
        mount(paths[at] ?? "", routerOf(object));
      }
    };
    const mount = (prefix: string, mounted: ValueOps) =>
      call({
        name: "Mount",
        on: root,
        args: [path(prefix), mounted],
        in: main.fn,
      });
    return {
      main: main.fn,
      create: create.fn,
      router,
      objects,
      routerOf,
      mount,
      mountAll,
    };
  }

  function apart(
    flow?: RouterFlow,
    table: RouteTableDeclaration = CHI_MOUNTS,
  ): string[] {
    const files = [module({ "chi.NewRouter": "NewRouter" })];
    const constructions = { loopAround: () => null };
    return saidInDoubt(
      composeAppRoutes(table, files, {
        constructions,
        ...(flow === undefined ? {} : { routerFlow: flow }),
      }),
    );
  }

  it("serves what each object registers under its own path, and at both without the switch", () => {
    const { main, router, objects, routerOf, mountAll } = servers("/a", "/b");
    for (const [at, object] of objects.entries()) {
      call({
        name: "Get",
        on: router,
        onValue: routerOf(object),
        args: [path(`/${at}`), name(`show${at}`)],
        in: main,
      });
    }
    mountAll();
    const each = ["GET /a/0 show0", "GET /b/1 show1"];

    expect(apart()).toEqual(each);
    expect(apart(flowing())).toEqual(each);
    expect(
      said(
        composeAppRoutes(CHI_MOUNTS, [
          module({ "chi.NewRouter": "NewRouter" }),
        ]),
      ),
    ).toHaveLength(4);
  });

  it("reads a function that is handed each object's router once for each, with the groups it makes", () => {
    const { main, objects, routerOf, mountAll } = servers("/a", "/b");
    const routes = fn({ name: "routes" }, "r");
    const group = call({
      name: "With",
      onValue: routes.params[0] as ValueOps,
      args: [name("auth")],
      in: routes.fn,
    });
    call({
      name: "Get",
      on: group,
      args: [path("/x"), name("x")],
      in: routes.fn,
    });
    for (const object of objects) {
      call({
        name: "routes",
        callee: routes.fn,
        args: [routerOf(object)],
        in: main,
      });
    }
    mountAll();
    const each = ["GET /a/x x [auth]", "GET /b/x x [auth]"];

    expect(apart()).toEqual(each);
    expect(apart(flowing())).toEqual(each);
  });

  it("puts what a method registers from its own argument on the object it is called on", () => {
    const { main, router, objects, routerOf, mountAll } = servers("/a", "/b");
    const add = fn({ name: "Add" }, "v");
    const [v] = add.params as [ValueOps];
    const self = value({ source: "s", receiverOf: add.fn });
    const get = call({
      name: "Get",
      on: router,
      onValue: routerOf(self),
      args: [value({ source: '"/" + v', site: "versioned" }), name("x")],
      in: add.fn,
    });
    for (const [at, object] of objects.entries()) {
      call({
        name: "Add",
        onValue: object,
        callee: add.fn,
        args: [path(`v${at}`)],
        in: main,
      });
    }
    mountAll();

    expect(
      apart(
        flowing({
          namesAt: () => [{ declared: "v", value: v, each: null }],
          pathAt: (_call, _at, bindings) =>
            bindings.has("v") ? { text: `/${bindings.get("v")?.text}` } : null,
          isFromOutside: () => true,
          readsParameters: (one) => "on" in one && one.on === get,
        }),
      ),
    ).toEqual(["GET /a/v0 x", "GET /b/v1 x"]);
  });

  it("puts what a method registers on each object it is called on, unless something it can't see may call the method", () => {
    const { main, router, objects, routerOf, mountAll } = servers("/a", "/b");
    const routes = fn({ name: "routes" });
    const self = value({ source: "s", receiverOf: routes.fn });
    call({
      name: "Get",
      on: router,
      onValue: routerOf(self),
      args: [path("/x"), name("x")],
      in: routes.fn,
    });
    for (const object of objects) {
      call({ name: "routes", onValue: object, callee: routes.fn, in: main });
    }
    mountAll();

    expect(apart()).toEqual(["GET /a/x x", "GET /b/x x"]);
    expect(apart(flowing({ mayRunUnseen: () => true }))).toEqual([
      "unreached x below /x",
    ]);
  });

  it("claims no path for a route when it can't tell which object a mount mounts", () => {
    const { main, router, objects, routerOf, mount } = servers("/a", "/b");
    const [first] = objects as [ValueOps];
    call({
      name: "Get",
      on: router,
      onValue: routerOf(first),
      args: [path("/x"), name("x")],
      in: main,
    });
    mount("/a", routerOf(routerOf(first)));

    expect(apart(flowing())).toEqual(["unreached x below /x"]);
    expect(apart()).toEqual(["GET /a/x x"]);
  });

  it("mounts the second router of each object under that object's first, and leaves out what another program puts on its own", () => {
    const { main, create, router, objects, routerOf, mountAll } = servers(
      "/a",
      "/b",
    );
    const inner = call({ name: "chi.NewRouter", in: create });
    const innerOf = (object: ValueOps) =>
      value({ source: "s.inner", built: inner, fieldOf: object });
    const setup = fn({ name: "setup" });
    const self = value({ source: "s", receiverOf: setup.fn });
    call({
      name: "Mount",
      on: router,
      onValue: routerOf(self),
      args: [path("/in"), innerOf(self)],
      in: setup.fn,
    });
    for (const [at, object] of objects.entries()) {
      call({
        name: "Get",
        on: inner,
        onValue: innerOf(object),
        args: [path(`/${at}`), name(`show${at}`)],
        in: main,
      });
      call({ name: "setup", onValue: object, callee: setup.fn, in: main });
    }
    mountAll();
    const other = fn({ name: "other" });
    const elsewhere = built(
      call({ name: "New", callee: create, in: other.fn }),
      "server",
    );
    call({
      name: "Get",
      on: router,
      onValue: routerOf(elsewhere),
      args: [path("/other"), name("other")],
      in: other.fn,
    });
    const table: RouteTableDeclaration = {
      ...CHI_MOUNTS,
      roles: {
        ...CHI_MOUNTS.roles,
        Use: { role: "wraps", wrappers: { from: 0 } },
      },
    };
    const each = ["GET /a/in/0 show0", "GET /b/in/1 show1"];

    expect(apart()).toEqual(each);
    expect(apart(undefined, table)).toEqual(each);
  });
});

describe("a ServeMux whose routes write their method in front of the path", () => {
  it("serves the method a path writes, and every method for a path written without one", () => {
    const mux = call({ name: "http.NewServeMux" });
    for (const [word, handlerName] of [
      ["GET /items/{id}", "show"],
      ["POST\t/items", "create"],
      ["/static/", "files"],
      ["/a b", "spaced"],
    ] as const) {
      call({
        name: "HandleFunc",
        on: mux,
        args: [path(word), name(handlerName)],
      });
    }
    call({
      name: "HandleFunc",
      on: mux,
      args: [name("pattern"), name("unread")],
    });

    expect(
      said(
        composeAppRoutes(SERVE_MUX, [
          module({ "http.NewServeMux": "NewServeMux" }),
        ]),
      ),
    ).toEqual([
      "GET /items/{id} show",
      "POST /items create",
      "* /static/ files",
      "* /a b spaced",
      "pathUnread unread",
    ]);
  });
});
