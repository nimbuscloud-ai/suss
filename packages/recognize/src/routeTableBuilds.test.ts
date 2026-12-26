import { beforeEach, describe, expect, it } from "vitest";

import { composeAppRoutes } from "./routeTable.js";

import type {
  BuildsRole,
  CallOps,
  Coverage,
  ModuleOps,
  RouteOutcome,
  RouterFlow,
  RouteSet,
  RouteTableDeclaration,
  ValueOps,
} from "@suss/extractor";

const MAIN = "/app/main.go";

const PART_OF_ROUTE: BuildsRole = {
  role: "builds",
  links: {
    NewRoute: {},
    HandleFunc: { path: { at: 0 }, handler: { at: 1 } },
    Handle: { path: { at: 0 }, handler: { at: 1 } },
    Path: { path: { at: 0 } },
    PathPrefix: { prefix: { at: 0 } },
    Methods: { methods: { from: 0 } },
    HandlerFunc: { handler: { at: 0 } },
    Handler: { handler: { at: 0 } },
    Subrouter: { scopes: true },
    Queries: { narrows: true },
    Host: { narrows: true },
    Schemes: { narrows: true },
    Headers: { narrows: true },
    Name: {},
    BuildOnly: { serves: false },
  },
  unstatedMethods: ["*"],
};

const MUX_TABLE: RouteTableDeclaration = {
  roots: {
    kinds: { NewRouter: 0 },
    children: { in: "receiver" },
    in: "file",
  },
  from: ["github.com/gorilla/mux"],
  joins: "merged",
  loops: ["for"],
  roles: {
    Use: { role: "wraps", wrappers: { from: 0 } },
    NewRoute: PART_OF_ROUTE,
    HandleFunc: PART_OF_ROUTE,
    Handle: PART_OF_ROUTE,
    Path: PART_OF_ROUTE,
    PathPrefix: PART_OF_ROUTE,
    Methods: PART_OF_ROUTE,
    Queries: PART_OF_ROUTE,
    Host: PART_OF_ROUTE,
    Schemes: PART_OF_ROUTE,
    Headers: PART_OF_ROUTE,
    Name: PART_OF_ROUTE,
  },
};

let written = 0;
const writtenIn = new Map<string, CallOps[]>();
const chainedOnto = new Map<CallOps, CallOps>();
const conditionalSites = new Set<string>();

beforeEach(() => {
  written = 0;
  writtenIn.clear();
  chainedOnto.clear();
  conditionalSites.clear();
});

function str(word: string): ValueOps {
  return {
    source: () => JSON.stringify(word),
    form: () => "other",
    evaluatedWith: () => word,
    literal: () => word,
    nothing: () => false,
    items: () => [],
    shape: () => null,
  } as unknown as ValueOps;
}

function ident(
  source: string,
  settled?: string,
  built?: CallOps,
  parameterOf?: { readonly fn: ValueOps; readonly at: number },
): ValueOps {
  return {
    source: () => source,
    form: () => "name",
    evaluatedWith: () => settled ?? null,
    literal: () => settled ?? null,
    nothing: () => false,
    asCall: () => built ?? null,
    asCalls: () => [],
    parameterAt: (fn: ValueOps) =>
      parameterOf !== undefined && fn === parameterOf.fn
        ? parameterOf.at
        : null,
    items: () => [],
    shape: () => null,
  } as unknown as ValueOps;
}

function fnValue(key: string): ValueOps {
  return {
    site: () => key,
    source: () => key,
    form: () => "function",
    enclosingBody: () => null,
    returns: () => [],
  } as unknown as ValueOps;
}

interface CallSpec {
  readonly name: string;
  readonly on?: CallOps;
  /** The calls its receiver may be, for a name that two of them were put in. */
  readonly onEither?: readonly CallOps[];
  readonly onValue?: ValueOps;
  readonly chained?: boolean;
  readonly args?: readonly ValueOps[];
  readonly spreadFrom?: number;
  readonly in?: ValueOps;
  readonly callee?: ValueOps;
  readonly inCallee?: readonly CallOps[];
  readonly conditional?: boolean;
}

function call(spec: CallSpec): CallOps {
  written += 10;
  const key = `${MAIN}:${written}-${written + 5}`;
  const args = spec.args ?? [];
  const bare =
    spec.on === undefined &&
    spec.onValue === undefined &&
    spec.onEither === undefined;
  const made = {
    method: () => (bare ? null : spec.name),
    calleeText: () => (bare ? spec.name : `r.${spec.name}`),
    receiver: () => spec.on ?? null,
    receiverCalls: () => spec.onEither ?? [],
    receiverValue: () => spec.onValue ?? null,
    chainedOn: () => chainedOnto.get(made) ?? null,
    site: () => key,
    file: () => MAIN,
    argumentCount: () => args.length,
    valueAt: (at: number) => args[at] ?? null,
    keywordAt: () => null,
    splats: () => ({
      positionalFrom: spec.spreadFrom ?? null,
      keywords: false,
    }),
    enclosingBody: () => spec.in ?? null,
    functionCalled: () => spec.callee ?? null,
    callsInCallee: () => spec.inCallee ?? [],
    isFrom: () => false,
    receiverIsFrom: () => false,
  } as unknown as CallOps;
  if (spec.on !== undefined && spec.chained === true) {
    chainedOnto.set(spec.on, made);
  }
  if (spec.conditional === true) {
    conditionalSites.add(key);
  }
  writtenIn.set(MAIN, [...(writtenIn.get(MAIN) ?? []), made]);
  return made;
}

function link(
  on: CallOps,
  name: string,
  args: readonly ValueOps[] = [],
  spreadFrom?: number,
): CallOps {
  return call({
    name,
    on,
    chained: true,
    args,
    ...(spreadFrom === undefined ? {} : { spreadFrom }),
  });
}

function muxModule(): { module: ModuleOps; displayPath: string } {
  return {
    module: {
      path: () => MAIN,
      calls: () => writtenIn.get(MAIN) ?? [],
      decorated: () => [],
      mentions: () => true,
      importedNames: () => new Map([["mux.NewRouter", "NewRouter"]]),
      importedWhole: () => new Set(["mux"]),
    } as unknown as ModuleOps,
    displayPath: MAIN,
  };
}

function flow(): RouterFlow {
  const cover = (a: string, b: string): Coverage =>
    conditionalSites.has(a) && a !== b ? "sometimes" : "always";
  return {
    isOnRouter: () => true,
    mayBeSame: () => false,
    mayMount: () => false,
    mayRunUnseen: () => false,
    isFromOutside: () => false,
    readsParameters: () => false,
    isDeferred: () => false,
    loopAround: () => null,
    covers: cover,
    runsByReturn: (s) => (conditionalSites.has(s) ? "sometimes" : "always"),
    namesAt: () => [],
    pathAt: () => null,
  };
}

function compose(
  table: RouteTableDeclaration = MUX_TABLE,
  hooks: { readonly routerFlow?: RouterFlow } = { routerFlow: flow() },
): RouteSet {
  return composeAppRoutes(table, [muxModule()], hooks);
}

/** Each outcome with its method and path, for a route suss couldn't read in full. */
function unreadParts(set: RouteSet): object[] {
  return set.outcomes.map((one) => {
    const { method, path, noPath, untraced } = one as {
      method?: string;
      path?: string | null;
      noPath?: string;
      untraced?: { below: string | null };
    };
    const reason = "reason" in one ? one.reason : one.kind;
    return { reason, method, path, noPath, below: untraced?.below };
  });
}

function summarize(set: RouteSet): string[] {
  return set.outcomes.map((o: RouteOutcome) => {
    if (o.kind === "route") {
      const wraps = (o.wrappers ?? []).map((w) => w.source?.()).join(",");
      const narrows =
        o.narrowedBy === undefined ? "" : ` narrowed=${o.narrowedBy.join(",")}`;
      const around = wraps === "" ? "" : ` [${wraps}]`;
      return `${o.method} ${o.path} -> ${o.handler.source?.()}${around}${narrows}`;
    }
    if ("link" in o) {
      return `unread:${o.reason}:${o.link.method()}`;
    }
    if ("handler" in o) {
      const extra = o.unreadLink === undefined ? "" : `(${o.unreadLink})`;
      return `unread:${o.reason}${extra} -> ${o.handler.source?.()}`;
    }
    return `unread:${o.reason}`;
  });
}

describe("BuildsRole (role: 'builds')", () => {
  it("reads chained Methods, unstated wildcard methods, Subrouter prefixes, PathPrefix subtree handlers, Name, and narrows", () => {
    const r = call({ name: "mux.NewRouter" });
    const getOrder = link(
      call({
        name: "HandleFunc",
        on: r,
        args: [str("/orders/{id:[0-9]+}"), ident("getOrder")],
      }),
      "Methods",
      [str("GET"), str("HEAD")],
    );
    link(getOrder, "Name", [str("order")]);

    call({
      name: "HandleFunc",
      on: r,
      args: [str("/ping"), ident("ping")],
    });

    const api = link(
      call({ name: "PathPrefix", on: r, args: [str("/api")] }),
      "Subrouter",
    );
    call({ name: "Use", on: api, args: [ident("auth")] });
    const items = link(
      call({
        name: "Handle",
        on: api,
        args: [str("/items"), ident("list")],
      }),
      "Methods",
      [ident("http.MethodGet", "GET")],
    );
    link(items, "Queries", [str("page"), str("{page}")]);

    link(
      call({ name: "PathPrefix", on: r, args: [str("/static/")] }),
      "Handler",
      [ident("staticServer")],
    );

    expect(summarize(compose())).toEqual([
      "GET /orders/{id:[0-9]+} -> getOrder",
      "HEAD /orders/{id:[0-9]+} -> getOrder",
      "* /ping -> ping",
      "GET /api/items -> list [auth] narrowed=Queries",
      "* /static/* -> staticServer",
    ]);
  });

  it("reads a route kept in a variable across unconditional statements, and marks it unread when a link is inside an if", () => {
    const mainFn = fnValue(`${MAIN}:1-900`);
    const r = call({ name: "mux.NewRouter", in: mainFn });

    const okRoute = call({
      name: "Path",
      on: r,
      args: [str("/orders")],
      in: mainFn,
    });
    call({ name: "Methods", on: okRoute, args: [str("GET")], in: mainFn });
    call({
      name: "HandlerFunc",
      on: okRoute,
      args: [ident("listOrders")],
      in: mainFn,
    });

    const branched = call({
      name: "Path",
      on: r,
      args: [str("/conditional")],
      in: mainFn,
    });
    call({
      name: "Methods",
      on: branched,
      args: [str("GET")],
      in: mainFn,
      conditional: true,
    });
    call({
      name: "HandlerFunc",
      on: branched,
      args: [ident("maybeGet")],
      in: mainFn,
    });

    expect(summarize(compose())).toEqual([
      "GET /orders -> listOrders",
      "unread:conditionalRoute -> maybeGet",
    ]);
  });

  it("follows a router from Subrouter() handed to a project function", () => {
    const helperFn = fnValue(`${MAIN}:500-700`);
    const paramR = ident("sub", undefined, undefined, { fn: helperFn, at: 0 });
    const innerUse = call({
      name: "Use",
      onValue: paramR,
      args: [ident("audit")],
      in: helperFn,
    });
    const innerHandle = call({
      name: "HandleFunc",
      onValue: paramR,
      args: [str("/users"), ident("listUsers")],
      in: helperFn,
    });
    const innerMethods = link(innerHandle, "Methods", [str("POST")]);

    const r = call({ name: "mux.NewRouter" });
    const sub = link(
      call({ name: "Host", on: r, args: [str("admin.example.com")] }),
      "PathPrefix",
      [str("/admin")],
    );
    const subRouter = link(sub, "Subrouter");
    call({
      name: "registerAdmin",
      args: [ident("subRouter", undefined, subRouter)],
      callee: helperFn,
      inCallee: [innerUse, innerHandle, innerMethods],
    });

    expect(summarize(compose())).toEqual([
      "POST /admin/users -> listUsers [audit] narrowed=Host",
    ]);
  });

  it("handles Methods with settled variables, unsettled variables, and spread lists", () => {
    const r = call({ name: "mux.NewRouter" });

    link(
      call({ name: "HandleFunc", on: r, args: [str("/a"), ident("hA")] }),
      "Methods",
      [ident("verb", "PUT")],
    );
    link(
      call({ name: "HandleFunc", on: r, args: [str("/b"), ident("hB")] }),
      "Methods",
      [ident("dynamicVerb")],
    );
    link(
      call({ name: "HandleFunc", on: r, args: [str("/c"), ident("hC")] }),
      "Methods",
      [ident("verbs")],
      0,
    );

    expect(summarize(compose())).toEqual([
      "PUT /a -> hA",
      "unread:methodUnread -> hB",
      "unread:methodUnread -> hC",
    ]);
  });

  it("emits no route and no gap for a chain with neither a handler nor Subrouter, or BuildOnly, and marks an unknown link unread", () => {
    const r = call({ name: "mux.NewRouter" });

    link(call({ name: "Path", on: r, args: [str("/named-only")] }), "Name", [
      str("named"),
    ]);
    link(
      call({
        name: "HandleFunc",
        on: r,
        args: [str("/url-only"), ident("unused")],
      }),
      "BuildOnly",
    );
    link(
      call({
        name: "HandleFunc",
        on: r,
        args: [str("/mystery"), ident("mysteryHandler")],
      }),
      "CustomMatcher",
    );

    const set = compose();
    expect(summarize(set)).toEqual([
      "unread:routeLinkUnread(CustomMatcher) -> mysteryHandler",
    ]);
    expect(set.gaps).toEqual([]);
  });

  it("concatenates chained PathPrefix and Path links, intersects multiple Methods calls, and serves an empty subrouter path at the prefix", () => {
    const r = call({ name: "mux.NewRouter" });

    // Path after PathPrefix produces an exact path; two Methods calls intersect.
    const exactOrders = link(
      call({ name: "PathPrefix", on: r, args: [str("/api")] }),
      "Path",
      [str("/orders")],
    );
    const ordersHandler = link(exactOrders, "HandlerFunc", [
      ident("createOrder"),
    ]);
    const ordersGetPost = link(ordersHandler, "Methods", [
      str("GET"),
      str("POST"),
    ]);
    link(ordersGetPost, "Methods", [str("POST")]);

    // PathPrefix after PathPrefix stays a prefix subtree.
    const nestedPrefix = link(
      call({ name: "PathPrefix", on: r, args: [str("/api")] }),
      "PathPrefix",
      [str("/files")],
    );
    link(nestedPrefix, "Handler", [ident("filesHandler")]);

    // Two disjoint Methods calls leave an empty intersection and serve nothing.
    const disjoint = link(
      call({
        name: "HandleFunc",
        on: r,
        args: [str("/dead"), ident("neverRuns")],
      }),
      "Methods",
      [str("GET")],
    );
    link(disjoint, "Methods", [str("POST")]);

    // An exact Path followed by another non-empty Path in one chain can never match both matchers.
    const conflictingExact = link(
      call({ name: "Path", on: r, args: [str("/a")] }),
      "Path",
      [str("/b")],
    );
    link(conflictingExact, "HandlerFunc", [ident("neverMatches")]);

    // PathPrefix + PathPrefix + Subrouter, with HandleFunc("", list) serving the subrouter prefix itself.
    const subPrefix = link(
      call({ name: "PathPrefix", on: r, args: [str("/api")] }),
      "PathPrefix",
      [str("/v1")],
    );
    const apiV1 = link(subPrefix, "Subrouter");
    link(
      call({
        name: "HandleFunc",
        on: apiV1,
        args: [str(""), ident("listRoot")],
      }),
      "Methods",
      [str("GET")],
    );

    expect(summarize(compose())).toEqual([
      "POST /api/orders -> createOrder",
      "* /api/files/* -> filesHandler",
      "GET /api/v1 -> listRoot",
    ]);
  });
});

/** A value that reads as nothing but `{BASE}/v1`, as `os.Getenv("BASE") + "/v1"` does. */
function underBase(template: string): ValueOps {
  return {
    ...ident("base + rest"),
    url: () => ({ path: template }),
  } as unknown as ValueOps;
}

describe("a route built link by link, where a link doesn't read", () => {
  it("keeps the method and path of a route whose handler is in a list spread into the call", () => {
    const r = call({ name: "mux.NewRouter" });
    link(
      link(
        call({ name: "Path", on: r, args: [str("/a")] }),
        "HandlerFunc",
        [ident("hs")],
        0,
      ),
      "Methods",
      [str("GET")],
    );
    link(
      link(
        call({ name: "Path", on: r, args: [str("/b")] }),
        "HandlerFunc",
        [ident("hs")],
        0,
      ),
      "Methods",
      [ident("verb")],
    );
    link(
      call({ name: "Path", on: r, args: [ident("where")] }),
      "HandlerFunc",
      [ident("hs")],
      0,
    );
    const kept = call({ name: "Path", on: r, args: [str("/c")] });
    call({ name: "Name", on: kept, args: [str("c")], conditional: true });
    call({
      name: "HandlerFunc",
      on: kept,
      args: [ident("hs")],
      spreadFrom: 0,
    });
    link(
      call({ name: "Path", on: r, args: [str("")] }),
      "HandlerFunc",
      [ident("hs")],
      0,
    );

    expect(unreadParts(compose())).toMatchObject([
      { reason: "handlerSpread", method: "GET", path: "/a" },
      { method: "*", path: null, noPath: "methodUnread" },
      { method: "*", path: null, noPath: "pathUnread" },
      { method: "*", path: null, noPath: "conditionalRoute" },
    ]);
  });

  it("serves the methods every link allows, and none for a link that says none", () => {
    const fixed: RouteTableDeclaration = {
      ...MUX_TABLE,
      roles: {
        ...MUX_TABLE.roles,
        Path: {
          ...PART_OF_ROUTE,
          links: {
            ...PART_OF_ROUTE.links,
            Reads: { methods: ["get", "head"] },
          },
        },
      },
    };
    const r = call({ name: "mux.NewRouter" });
    const on = (path: string) =>
      link(call({ name: "Path", on: r, args: [str(path)] }), "HandlerFunc", [
        ident("h"),
      ]);
    link(link(on("/unread"), "Methods", [ident("verb")]), "Methods", [
      str("GET"),
    ]);
    link(
      link(link(on("/none"), "Methods", [str("GET")]), "Methods", [
        str("POST"),
      ]),
      "Methods",
      [str("GET")],
    );
    link(on("/empty"), "Methods");
    link(link(on("/fixed"), "Reads"), "Methods", [str("HEAD")]);

    expect(summarize(compose(fixed))).toEqual([
      "unread:methodUnread -> h",
      "HEAD /fixed -> h",
    ]);
  });

  it("reads a path from every link that states one, and serves everything when none does", () => {
    const r = call({ name: "mux.NewRouter" });
    const handled = (on: CallOps, name: string) =>
      link(on, "HandlerFunc", [ident(name)]);
    handled(
      link(
        call({ name: "PathPrefix", on: r, args: [str("/b/")] }),
        "PathPrefix",
        [str("")],
      ),
      "keeps",
    );
    handled(
      link(call({ name: "PathPrefix", on: r, args: [str("/c")] }), "Path", [
        str("d"),
      ]),
      "joins",
    );
    handled(call({ name: "NewRoute", on: r }), "everything");
    handled(call({ name: "Path", on: r }), "nowhere");
    handled(
      link(call({ name: "PathPrefix", on: r, args: [str("/e")] }), "Path", [
        ident("where"),
      ]),
      "halfRead",
    );
    call({ name: "HandleFunc", on: r, args: [str(""), ident("noPath")] });

    expect(summarize(compose())).toEqual([
      "* /b/* -> keeps",
      "* /c/d -> joins",
      "* /* -> everything",
      "unread:pathUnread -> nowhere",
      "unread:pathUnread -> halfRead",
    ]);
  });

  it("lists the routes of a child router whose path or links don't read", () => {
    const r = call({ name: "mux.NewRouter" });
    const under = (first: CallOps, path: string) =>
      call({
        name: "HandleFunc",
        on: link(first, "Subrouter"),
        args: [str(path), ident(path.slice(1))],
      });
    under(
      call({ name: "PathPrefix", on: r, args: [ident("where")] }),
      "/unread",
    );
    under(
      link(
        call({ name: "PathPrefix", on: r, args: [str("/x")] }),
        "CustomMatcher",
      ),
      "/custom",
    );
    under(call({ name: "Host", on: r, args: [str("a.example")] }), "/hosted");
    under(
      link(call({ name: "Path", on: r, args: [str("/a")] }), "Path", [
        str("/b"),
      ]),
      "/never",
    );
    const kept = call({ name: "PathPrefix", on: r, args: [str("/k")] });
    call({ name: "Host", on: kept, args: [str("b")], conditional: true });
    call({
      name: "HandleFunc",
      on: call({ name: "Subrouter", on: kept }),
      args: [str("/maybe"), ident("maybe")],
    });

    expect(summarize(compose())).toEqual([
      "unread:prefixUnread -> unread",
      "unread:routeLinkUnread(CustomMatcher) -> custom",
      "* /hosted -> hosted narrowed=Host",
      "unread:conditionalRoute -> maybe",
    ]);
  });

  it("puts a base from the environment in front of what a child router serves", () => {
    const r = call({ name: "mux.NewRouter" });
    const api = link(
      call({ name: "PathPrefix", on: r, args: [underBase("{BASE}/v1")] }),
      "Subrouter",
    );
    call({ name: "HandleFunc", on: api, args: [str("/items"), ident("list")] });
    call({
      name: "HandleFunc",
      on: r,
      args: [underBase("{BASE}/health"), ident("health")],
    });

    expect(summarize(compose({ ...MUX_TABLE, deploymentBase: true }))).toEqual([
      "* {BASE}/v1/items -> list",
      "* {BASE}/health -> health",
    ]);
  });

  it("lists a link it doesn't know as a gap when the chain has no handler", () => {
    const r = call({ name: "mux.NewRouter" });
    link(call({ name: "Path", on: r, args: [str("/a")] }), "CustomMatcher");

    const set = compose();
    expect(summarize(set)).toEqual(["unread:chainLinkUnread:CustomMatcher"]);
    expect(set.gaps).toMatchObject([{ kind: "unread", name: "CustomMatcher" }]);
  });

  it("doubts a route that another function goes on with", () => {
    const r = call({ name: "mux.NewRouter" });
    const kept = call({ name: "Path", on: r, args: [str("/a")] });
    call({ name: "HandlerFunc", on: kept, args: [ident("a")] });
    call({
      name: "Methods",
      on: kept,
      args: [str("GET")],
      in: fnValue(`${MAIN}:900-990`),
    });

    expect(summarize(compose())).toEqual(["unread:conditionalRoute -> a"]);
  });

  it("claims no path for a route built on what a project function returns", () => {
    call({ name: "mux.NewRouter" });
    const own = call({
      name: "newRoute",
      callee: fnValue(`${MAIN}:900-990`),
    });
    link(link(own, "Path", [str("/a")]), "HandlerFunc", [ident("a")]);

    expect(summarize(compose())).toEqual(["unread:unreached -> a"]);
  });

  it("reads each link once when a name was put in it by two calls of one chain", () => {
    const r = call({ name: "mux.NewRouter" });
    const route = call({ name: "Path", on: r, args: [str("/a")] });
    const named = call({ name: "Name", on: route, args: [str("a")] });
    call({
      name: "HandlerFunc",
      onEither: [route, named],
      args: [ident("a")],
    });

    expect(summarize(compose())).toEqual(["unread:conditionalRoute -> a"]);
  });

  it("serves a route on each child router that the name it's made on may be", () => {
    const r = call({ name: "mux.NewRouter" });
    const [one, two] = ["/one", "/two"].map((prefix) =>
      link(
        call({ name: "PathPrefix", on: r, args: [str(prefix)] }),
        "Subrouter",
      ),
    ) as [CallOps, CallOps];
    call({
      name: "HandleFunc",
      onEither: [one, two],
      args: [str("/x"), ident("x")],
    });

    expect(summarize(compose())).toEqual(["* /one/x -> x", "* /two/x -> x"]);
  });

  it("takes no link from a file that doesn't import the library", () => {
    const r = call({ name: "mux.NewRouter" });
    const kept = call({
      name: "HandleFunc",
      on: r,
      args: [str("/kept"), ident("kept")],
    });
    const here = muxModule();
    const calls = [...(writtenIn.get(MAIN) ?? [])];
    const elsewhere = {
      ...here.module,
      path: () => "/app/other.go",
      calls: () => [call({ name: "Methods", on: kept, args: [str("DELETE")] })],
      importedNames: () => new Map(),
      importedWhole: () => new Set(),
    } as unknown as ModuleOps;
    const files = [
      { ...here, module: { ...here.module, calls: () => calls } },
      { module: elsewhere, displayPath: "/app/other.go" },
    ];

    expect(
      summarize(composeAppRoutes(MUX_TABLE, files, { routerFlow: flow() })),
    ).toEqual(["* /kept -> kept"]);
  });

  it("doubts a route kept in a name that two calls were put in, and takes every link without a router flow", () => {
    const r = call({ name: "mux.NewRouter" });
    const one = call({ name: "Path", on: r, args: [str("/one")] });
    const other = call({ name: "Path", on: r, args: [str("/other")] });
    call({
      name: "HandlerFunc",
      onEither: [one, other],
      args: [ident("either")],
    });
    const sure = call({ name: "Path", on: r, args: [str("/sure")] });
    link(sure, "Methods", [str("GET")]);
    call({ name: "HandlerFunc", on: sure, args: [ident("sure")] });

    expect(summarize(compose())).toEqual([
      "unread:conditionalRoute -> either",
      "unread:conditionalRoute -> either",
      "GET /sure -> sure",
    ]);
    expect(summarize(compose(MUX_TABLE, {}))).toEqual([
      "unread:conditionalRoute -> either",
      "unread:conditionalRoute -> either",
      "GET /sure -> sure",
    ]);
  });
});
