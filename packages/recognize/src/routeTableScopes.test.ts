/**
 * The route table composer over routers whose scopes are calls made on
 * them, as gin and chi write them, and over Go's ServeMux, whose routes
 * write their method in front of the path, with the declarations their
 * packs will state, by hand. The shapes are the ones four public gin and
 * chi apps write.
 */

import { beforeEach, describe, expect, it } from "vitest";

import { composeAppRoutes } from "./routeTable.js";

import type {
  CallOps,
  ModuleOps,
  RouteOutcome,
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
}

/** A function, with the value each of its parameters is. */
function fn(
  spec: FnSpec,
  ...params: readonly string[]
): { fn: ValueOps; params: ValueOps[] } {
  written += 10;
  const site = `${MAIN}:${written}-${written + 9}`;
  const made = {
    source: () => spec.name,
    site: () => site,
    form: () => "function",
    function: () => made,
    enclosingBody: () => spec.in ?? null,
    passedTo: () =>
      spec.passed === true ? { call: {} as CallOps, at: 0 } : null,
    bodyCalls: () => [],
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
}

function value(spec: ValueSpec): ValueOps {
  return {
    source: () => spec.source,
    form: () => (spec.parameterOf === undefined ? "other" : "name"),
    evaluatedWith: () => spec.word ?? null,
    literal: () => spec.word ?? null,
    nothing: () => false,
    asCall: (how?: { follow: string }) =>
      how === undefined ? null : (spec.built ?? null),
    asCalls: () => [],
    element: () => null,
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
  readonly args?: readonly ValueOps[];
  /** The function the call is written in. */
  readonly in?: ValueOps;
  /** The project function the call reaches. */
  readonly callee?: ValueOps;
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
    receiverCalls: () => [],
    receiverValue: () => spec.onValue ?? null,
    enclosingBody: () => spec.in ?? null,
    callsInCallee: () =>
      spec.callee === undefined
        ? []
        : (writtenInFunction.get(spec.callee) ?? []),
    chainedOn: () => null,
    site: () => key,
    file: () => MAIN,
    argumentCount: () => args.length,
    valueAt: (at: number) => args[at] ?? null,
    keywordAt: () => null,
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
      role: "scopes",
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

  it("serves nothing for a route written with no handler, and makes no route of the middleware a group runs", () => {
    const e = engine();
    const g = call({ name: "Use", on: e, args: [name("cors")] });
    call({ name: "OPTIONS", on: g, args: [path("/*any")] });
    call({ name: "GET", on: e, args: [path("/x"), name("x")] });

    expect(said(gin())).toEqual(["GET /x x"]);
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
