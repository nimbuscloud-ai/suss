// The route table composer over a router built as a chain of calls, as
// axum writes one, and over routers mounted onto one another, as chi
// writes them, with the declarations their packs will state, by hand.

import { beforeEach, describe, expect, it } from "vitest";

import { fn } from "./__fixtures__/writtenCalls.js";
import { imported } from "./ops.js";
import { composeAppRoutes } from "./routeTable.js";
import { readRouteTable } from "./routeTableDiscovery.js";

import type {
  CallOps,
  ModuleOps,
  ReceiverOrigin,
  RouteOutcome,
  RouteSet,
  RouteTableDeclaration,
  ServesRole,
  ValueOps,
  WrapsRole,
} from "@suss/extractor";

let written = 0;

interface ValueSpec {
  readonly source: string;
  readonly word?: string;
  /** The call a value is written as, through names, fields and the functions that return it. */
  readonly built?: CallOps;
  /** The calls a name written as more than one value is written as. */
  readonly writtenAs?: readonly CallOps[];
}

function value(spec: ValueSpec): ValueOps {
  return {
    source: () => spec.source,
    form: () => "other",
    evaluatedWith: () => spec.word ?? null,
    literal: () => spec.word ?? null,
    nothing: () => false,
    asCall: (how?: { follow: string }) =>
      how === undefined ? null : (spec.built ?? null),
    asCalls: () => spec.writtenAs ?? [],
    element: () => null,
    elementPart: () => null,
    items: () => [],
    shape: () => null,
  } as unknown as ValueOps;
}

const path = (word: string) => value({ source: JSON.stringify(word), word });
const name = (source: string) => value({ source });
const built = (call: CallOps, source = "router") =>
  value({ source, built: call });

interface CallSpec {
  readonly name: string;
  /** The call the receiver comes to. Unset writes the call bare. */
  readonly on?: CallOps;
  /** For a call chained on another in place, rather than made on a name it is kept in. */
  readonly chained?: boolean;
  /** The calls a receiver written as two values comes to, where it comes to no one. */
  readonly shared?: readonly CallOps[];
  /** The receiver, for one that comes to no call, such as a parameter. */
  readonly receiver?: ValueOps;
  readonly args?: readonly ValueOps[];
  readonly file?: string;
  /** The calls the function returns, where its branches return more than one. */
  readonly returned?: readonly CallOps[];
  /** The project function the call runs. */
  readonly runs?: ValueOps;
  /** The function the call is written in. */
  readonly in?: ValueOps;
  /** The module and the name the call's own function is imported from, for `isFrom`. */
  readonly from?: { readonly module: string; readonly name: string };
  /** For ops that cannot say where the call is. */
  readonly siteless?: true;
}

const chainedOnto = new Map<CallOps, CallOps>();

/** Every call each file writes, in the order the test writes them, as `calls("file")` lists them. */
const writtenIn = new Map<string, CallOps[]>();

/** The names each file imports for the calls that say where they come from. */
const importedIn = new Map<string, Map<string, string>>();

beforeEach(() => {
  writtenIn.clear();
  importedIn.clear();
});

function call(spec: CallSpec): CallOps {
  written += 10;
  const file = spec.file ?? MAIN;
  const key = `${file}:${written}-${written + 5}`;
  const args = spec.args ?? [];
  const bare = [spec.on, spec.shared, spec.receiver].every(
    (written) => written === undefined,
  );
  const made = {
    method: () => (bare ? null : spec.name),
    calleeText: () => (bare ? spec.name : `value.${spec.name}`),
    receiver: () => spec.on ?? null,
    receiverCalls: () => spec.shared ?? [],
    returnedCalls: () => spec.returned ?? [],
    calleeImportedFrom: () => spec.from?.module ?? null,
    ...(bare
      ? {}
      : {
          receiverValue: () =>
            spec.receiver ??
            value({
              source: "router",
              writtenAs: spec.shared ?? [],
              ...(spec.on === undefined ? {} : { built: spec.on }),
            }),
        }),
    functionCalled: () => spec.runs ?? null,
    enclosingBody: () => spec.in ?? null,
    chainedOn: () => chainedOnto.get(made) ?? null,
    ...(spec.siteless === true ? {} : { site: () => key }),
    file: () => file,
    argumentCount: () => args.length,
    valueAt: (at: number) => args[at] ?? null,
    keywordAt: () => null,
    isFrom: (origin: ReceiverOrigin) =>
      spec.from !== undefined &&
      origin.origin === "imported" &&
      origin.importedFrom.includes(spec.from.module) &&
      (origin.named ?? [spec.from.name]).includes(spec.from.name),
    receiverIsFrom: () => false,
    ast: () => `${spec.name}@${key}`,
  } as unknown as CallOps;
  if (spec.on !== undefined && spec.chained === true) {
    chainedOnto.set(spec.on, made);
  }
  writtenIn.set(file, [...(writtenIn.get(file) ?? []), made]);
  if (spec.from !== undefined) {
    const names = importedIn.get(file) ?? new Map<string, string>();
    importedIn.set(file, names.set(spec.name, spec.from.name));
  }
  return made;
}

/** A call chained in place on what another returns. */
function link(
  on: CallOps,
  method: string,
  args: readonly ValueOps[] = [],
  file?: string,
): CallOps {
  return call({
    name: method,
    on,
    chained: true,
    args,
    ...(file === undefined ? {} : { file }),
  });
}

/** A chain written in an argument, such as `get(list).post(create)`, as a value that comes to its last call. */
function methods(
  file: string,
  first: readonly [string, string],
  ...rest: readonly (readonly [string, string])[]
): ValueOps {
  const start = call({ name: first[0], args: [name(first[1])], file });
  const last = rest.reduce<CallOps>(
    (on, [method, handler]) => link(on, method, [name(handler)], file),
    start,
  );
  return built(last, "methods");
}

function module(
  file: string,
  imports: Readonly<Record<string, string>>,
  mentions: (word: string) => boolean = () => true,
): { module: ModuleOps; displayPath: string } {
  return {
    module: {
      path: () => file,
      calls: () => writtenIn.get(file) ?? [],
      decorated: () => [],
      mentions,
      importedNames: () =>
        new Map([
          ...Object.entries(imports),
          ...(importedIn.get(file) ?? new Map<string, string>()),
        ]),
      importedWhole: () => new Set(),
    } as unknown as ModuleOps,
    displayPath: file,
  };
}

function said(set: RouteSet): string[] {
  return set.outcomes.map((outcome: RouteOutcome) => {
    if (outcome.kind === "route") {
      return `${outcome.method} ${outcome.path} ${outcome.handler.source?.()}`;
    }
    if ("link" in outcome) {
      return `${outcome.reason} ${outcome.link.method()}`;
    }
    if ("handler" in outcome) {
      return `${outcome.reason} ${outcome.handler.source?.()}`;
    }
    return "value" in outcome
      ? `${outcome.reason} ${outcome.value.source?.()}`
      : outcome.reason;
  });
}

const scoped = (method: string): ServesRole => ({
  role: "serves",
  methods: [method],
  path: { fixed: "scope" },
  handler: { value: [{ at: 0 }] },
});

const ROUTER_PASSES = ["layer", "route_layer", "with_state"];
const METHOD_ROUTER_PASSES = ["layer", "route_layer"];

/** The axum route table as the Rust design states it, with the calls that serve a router. */
const AXUM_ROUTES: RouteTableDeclaration = {
  roots: {
    kinds: { Router: 0 },
    children: { in: "chain", passes: ROUTER_PASSES },
    in: "file",
    servedBy: {
      methods: ["into_make_service"],
      handedTo: [
        { call: imported({ from: ["axum"], named: ["serve"] }), at: 1 },
      ],
    },
  },
  from: ["axum", "axum::routing"],
  joins: "asWritten",
  loops: ["for"],
  roles: {
    route: {
      role: "scopes",
      path: [{ at: 0 }],
      noValue: "unreadable",
      children: { in: "chain", at: 1, passes: METHOD_ROUTER_PASSES },
    },
    get: scoped("GET"),
    post: scoped("POST"),
    nest: {
      role: "mount",
      table: [{ at: 1 }],
      at: [{ at: 0 }],
      prefix: "inFront",
    },
    merge: { role: "mount", table: [{ at: 0 }], at: [], prefix: "inFront" },
  },
};

const AXUM_NAMES = { Router: "Router", get: "get", post: "post" };

const MAIN = "/app/main.rs";
const USERS = "/app/users.rs";

function axum(): RouteSet {
  return composeAppRoutes(
    AXUM_ROUTES,
    [MAIN, USERS].map((file) => module(file, AXUM_NAMES)),
  );
}

describe("an axum router written as a chain of calls", () => {
  it("serves each route's methods under its path, a nested router only under its mount, and says a link no role reads is unread", () => {
    const usersRoot = call({ name: "Router", file: USERS });
    const usersList = link(
      usersRoot,
      "route",
      [
        path("/users"),
        methods(USERS, ["get", "list"], ["post", "create"], ["layer", "cors"]),
      ],
      USERS,
    );
    const usersEnd = link(
      usersList,
      "route",
      [path("/users/{id}"), methods(USERS, ["get", "show"])],
      USERS,
    );
    const root = call({ name: "Router" });
    const health = link(root, "route", [
      path("/health"),
      methods(MAIN, ["get", "health"]),
    ]);
    const nested = link(health, "nest", [
      path("/api"),
      built(usersEnd, "users::router()"),
    ]);
    const fallback = link(nested, "fallback", [name("missing")]);
    link(fallback, "with_state", [name("state")]);

    const set = axum();
    expect(said(set)).toEqual([
      "GET /health health",
      "GET /api/users list",
      "POST /api/users create",
      "GET /api/users/{id} show",
      "chainLinkUnread fallback",
    ]);
    expect(set.gaps).toEqual([
      {
        kind: "unread",
        file: MAIN,
        name: "fallback",
        at: "",
        through: [root],
      },
    ]);
  });

  it("puts a wrapper that covers the links before it around those alone, a later one outside", () => {
    const users = link(
      link(call({ name: "Router", file: USERS }), "route", [
        path("/users"),
        methods(USERS, ["get", "list"]),
      ]),
      "layer",
      [name("signedIn")],
      USERS,
    );
    const early = link(call({ name: "Router" }), "route", [
      path("/early"),
      methods(MAIN, ["get", "early"], ["layer", "cached"], ["post", "add"]),
    ]);
    const nested = link(early, "nest", [path("/api"), built(users)]);
    const logged = link(nested, "layer", [name("logged")]);
    const traced = link(logged, "layer", [name("traced")]);
    link(traced, "route", [path("/late"), methods(MAIN, ["get", "late"])]);

    const layer = { role: "wraps", wrappers: { from: 0 }, covers: "earlier" };
    const { outcomes } = composeAppRoutes(
      {
        ...AXUM_ROUTES,
        roles: { ...AXUM_ROUTES.roles, layer: layer as WrapsRole },
      },
      [MAIN, USERS].map((file) => module(file, AXUM_NAMES)),
    );

    const around = outcomes.flatMap((one) =>
      one.kind === "route"
        ? [
            `${one.method} ${one.path}: ${(one.wrappers ?? []).map((value) => value.source?.()).join(" ")}`,
          ]
        : [],
    );
    expect(around.sort()).toEqual([
      "GET /api/users: traced logged signedIn",
      "GET /early: traced logged cached",
      "GET /late: ",
      "POST /early: traced logged",
    ]);
  });

  it("reads a router rebuilt in a name as one value, and serves a merged router with no prefix of its own", () => {
    const otherRoot = call({ name: "Router", file: USERS });
    const otherEnd = link(
      otherRoot,
      "route",
      [path("/b"), methods(USERS, ["get", "b"])],
      USERS,
    );
    const root = call({ name: "Router" });
    const first = call({
      name: "route",
      on: root,
      args: [path("/a"), methods(MAIN, ["get", "a"])],
    });
    const merged = call({
      name: "merge",
      on: first,
      args: [built(otherEnd, "other()")],
    });
    call({
      name: "serve",
      args: [name("listener"), built(merged, "app")],
      from: { module: "axum", name: "serve" },
    });

    expect(said(axum())).toEqual(["GET /a a", "GET /b b"]);
  });

  it("serves the routes a branch adds to a router kept in a name, and the routes before it as well", () => {
    const bRoot = call({ name: "Router", file: USERS });
    const bEnd = link(
      bRoot,
      "route",
      [path("/x"), methods(USERS, ["get", "x"])],
      USERS,
    );
    const apiRoot = call({ name: "Router" });
    const apiFirst = link(apiRoot, "route", [
      path("/a"),
      methods(MAIN, ["get", "a"]),
    ]);
    const shared: CallOps[] = [apiFirst];
    const branch = call({
      name: "nest",
      shared,
      args: [path("/b"), built(bEnd, "b_router()")],
    });
    shared.push(branch);
    const app = call({ name: "Router" });
    link(app, "nest", [
      path("/v1"),
      value({ source: "api", writtenAs: [apiFirst, branch] }),
    ]);

    expect(said(axum())).toEqual(["GET /v1/a a", "GET /v1/b/x x"]);
  });

  it("serves the path / of a nested router at the prefix, and writes one slash after a prefix that ends in one", () => {
    const servedUnder = (prefix: string, ...paths: string[]): string[] => {
      writtenIn.clear();
      const inner = paths.reduce<CallOps>(
        (on, each) =>
          link(on, "route", [path(each), methods(USERS, ["get", "h"])], USERS),
        call({ name: "Router", file: USERS }),
      );
      link(call({ name: "Router" }), "nest", [
        path(prefix),
        built(inner, "inner()"),
      ]);
      return said(
        composeAppRoutes(
          { ...AXUM_ROUTES, joins: "nested" },
          [MAIN, USERS].map((file) => module(file, AXUM_NAMES)),
        ),
      );
    };

    expect(servedUnder("/orders", "/", "/open", "/open/")).toEqual([
      "GET /orders h",
      "GET /orders/open h",
      "GET /orders/open/ h",
    ]);
    expect(servedUnder("/orders/", "/", "/open")).toEqual([
      "GET /orders/ h",
      "GET /orders/open h",
    ]);
  });

  it("walks a nested router at the top level as well when the program serves it", () => {
    const adminRoot = call({ name: "Router", file: USERS });
    const adminEnd = link(
      adminRoot,
      "route",
      [path("/stats"), methods(USERS, ["get", "stats"])],
      USERS,
    );
    call({ name: "into_make_service", on: adminEnd, file: USERS });
    const root = call({ name: "Router" });
    link(root, "nest", [path("/admin"), built(adminEnd, "admin")]);

    expect(said(axum())).toEqual([
      "GET /admin/stats stats",
      "GET /stats stats",
    ]);
  });

  it("reads a nested router as if a test that nests or serves it weren't there", () => {
    const TESTS = "/tests/admin.rs";
    const admin = call({ name: "Router", file: USERS });
    const adminEnd = link(
      admin,
      "route",
      [path("/stats"), methods(USERS, ["get", "stats"])],
      USERS,
    );
    const root = call({ name: "Router" });
    link(root, "nest", [path("/admin"), built(adminEnd, "admin")]);
    call({ name: "into_make_service", on: adminEnd, file: TESTS });
    const testRoot = call({ name: "Router", file: TESTS });
    link(testRoot, "nest", [path("/test"), built(adminEnd, "admin")], TESTS);

    expect(
      said(
        composeAppRoutes(
          AXUM_ROUTES,
          [MAIN, USERS, TESTS].map((file) => module(file, AXUM_NAMES)),
          { inTestCode: (one) => one.file?.() === TESTS },
        ),
      ),
    ).toEqual(["GET /admin/stats stats"]);
  });

  it("claims no path for a route whose own path does not read, or for routers that only mount each other", () => {
    const root = call({ name: "Router" });
    link(root, "route", [name("PATH"), methods(MAIN, ["get", "dynamic"])]);
    const left = call({ name: "Router", file: USERS });
    const leftEnd = link(
      left,
      "route",
      [path("/l"), methods(USERS, ["get", "l"])],
      USERS,
    );
    const right = call({ name: "Router", file: USERS });
    const rightEnd = link(
      right,
      "route",
      [path("/r"), methods(USERS, ["get", "r"])],
      USERS,
    );
    link(leftEnd, "nest", [path("/right"), built(rightEnd)], USERS);
    link(rightEnd, "nest", [path("/left"), built(leftEnd)], USERS);

    expect(said(axum())).toEqual([
      "prefixUnread dynamic",
      "unreached l",
      "unreached r",
    ]);
  });

  it("reads each link of a router reassigned in one name several times once, in source order", () => {
    const root = call({ name: "Router" });
    const first = link(root, "route", [
      path("/a"),
      methods(MAIN, ["get", "a"]),
    ]);
    const shared: CallOps[] = [first];
    const second = call({
      name: "route",
      shared,
      args: [path("/b"), methods(MAIN, ["get", "b"])],
    });
    const third = call({
      name: "route",
      shared,
      args: [path("/c"), methods(MAIN, ["get", "c"])],
    });
    shared.push(second, third);

    expect(said(axum())).toEqual(["GET /a a", "GET /b b", "GET /c c"]);
  });

  describe("that a branch chooses", () => {
    /** A router with one route, `GET <at>`, in the file of the users. */
    const one = (at: string, handler: string): CallOps =>
      link(
        call({ name: "Router", file: USERS }),
        "route",
        [path(at), methods(USERS, ["get", handler])],
        USERS,
      );
    const nestedAt = (prefix: string, value: ValueOps): CallOps =>
      link(call({ name: "Router" }), "nest", [path(prefix), value]);

    it("serves the routes of each one under the path both are nested at", () => {
      const either = [one("/a", "a"), one("/b", "b")];
      nestedAt("/api", value({ source: "either", writtenAs: either }));

      expect(said(axum())).toEqual(["GET /api/a a", "GET /api/b b"]);
    });

    it("serves a route written after the call that gives either one once", () => {
      const returned = [one("/a", "a"), one("/b", "b")];
      const either = call({ name: "either", returned });
      const after = link(either, "route", [
        path("/c"),
        methods(MAIN, ["get", "c"]),
      ]);
      nestedAt("/api", built(after, "either().route(..)"));

      expect(said(axum())).toEqual([
        "GET /api/a a",
        "GET /api/c c",
        "GET /api/b b",
      ]);
    });

    it("serves a link on a name that a branch nests in another router at the outer one alone", () => {
      const inner = one("/a", "a");
      const outer = nestedAt("/in", built(inner, "app"));
      const merged = call({
        name: "merge",
        shared: [inner, outer],
        args: [built(one("/b", "b"), "other()")],
      });
      call({
        name: "serve",
        args: [name("listener"), built(merged, "app")],
        from: { module: "axum", name: "serve" },
      });

      expect(said(axum()).sort()).toEqual([
        "GET /a a",
        "GET /b b",
        "GET /in/a a",
      ]);
    });

    it("keeps to the outer router in a mount of a name that is either one", () => {
      const inner = one("/a", "a");
      const written: CallOps[] = [inner];
      const app = value({ source: "app", writtenAs: written });
      written.push(nestedAt("/in", app));
      call({
        name: "serve",
        args: [name("listener"), app],
        from: { module: "axum", name: "serve" },
      });

      expect(said(axum())).toEqual(["GET /in/a a", "GET /a a"]);
    });
  });

  it("says a router that nothing mounts may be missing a prefix, when a mount in the program is of one suss can't follow", () => {
    const doubted = (mounted: ValueOps): string[] => {
      writtenIn.clear();
      link(call({ name: "Router", file: USERS }), "route", [
        path("/beside"),
        methods(USERS, ["get", "beside"]),
      ]);
      const app = link(
        link(call({ name: "Router" }), "route", [
          path("/"),
          methods(MAIN, ["get", "home"]),
        ]),
        "nest",
        [path("/api"), mounted],
      );
      call({
        name: "serve",
        args: [name("listener"), built(app, "app")],
        from: { module: "axum", name: "serve" },
      });
      return axum().outcomes.flatMap((outcome) =>
        outcome.kind === "route" && outcome.doubt !== undefined
          ? [`${outcome.path} ${outcome.doubt.reason}`]
          : [],
      );
    };
    const from = { module: "tower_http", name: "docs" };

    expect(doubted(name("plugin"))).toEqual(["/beside unreached"]);
    expect(doubted(built(call({ name: "plugin" })))).toEqual([
      "/beside unreached",
    ]);
    expect(doubted(built(call({ name: "Router" })))).toEqual([]);
    expect(doubted(built(call({ name: "docs", from })))).toEqual([]);
  });

  it("says a route whose argument comes to no call is unread", () => {
    const root = call({ name: "Router" });
    link(root, "route", [path("/svc"), name("service")]);

    expect(said(axum())).toEqual(["chainLinkUnread route"]);
  });

  it("gives each router a function builds the links on its own way, and serves only the ones on the way to the app", () => {
    const start = call({ name: "Router" });
    const health = link(start, "route", [
      path("/health"),
      methods(MAIN, ["get", "health"]),
    ]);
    const base = fn("base", built(health));
    const add = (on: CallOps, at: string, handler: string) =>
      link(on, "route", [path(at), methods(MAIN, ["get", handler])]);
    const orders = add(call({ name: "base", runs: base }), "/orders", "orders");
    const users = add(call({ name: "base", runs: base }), "/users", "users");
    const root = call({ name: "base", runs: base });
    const nested = [orders, users].reduce(
      (on, end, position) =>
        link(on, "nest", [path(`/v${position + 1}`), built(end)]),
      root,
    );
    call({
      name: "serve",
      args: [name("listener"), built(nested, "app")],
      from: { module: "axum", name: "serve" },
    });

    expect(said(axum())).toEqual([
      "GET /health health",
      "GET /v1/health health",
      "GET /v1/orders orders",
      "GET /v2/health health",
      "GET /v2/users users",
    ]);
  });

  it("claims no path for a route on a router that comes to no call, or for a method written outside a route", () => {
    call({ name: "Router" });
    call({
      name: "route",
      shared: [],
      args: [path("/a"), methods(MAIN, ["get", "a"], ["post", "b"])],
    });
    methods(MAIN, ["get", "c"]);
    call({ name: "get", shared: [], args: [path("key")] });
    call({
      name: "route",
      on: call({ name: "library_router" }),
      args: [path("/d"), methods(MAIN, ["get", "d"])],
    });

    expect(said(axum())).toEqual([
      "unreached a",
      "unreached b",
      "unreached d",
      "unreached c",
    ]);
  });

  it("serves a route on a router passed to a function under every mount of what the function returns, when the app is passed to the one that serves it", () => {
    const parameterOf = (of: ValueOps): ValueOps =>
      Object.assign(name("router"), {
        parameterAt: (one: ValueOps) => (one === of ? 0 : null),
      });
    const add = fn("add");
    const added = call({
      name: "route",
      receiver: parameterOf(add),
      in: add,
      args: [path("/health"), methods(MAIN, ["get", "health"])],
    });
    Object.assign(add, { returns: () => [built(added)] });
    const app = [USERS, MAIN].reduce(
      (on, file, position) => {
        const start = call({ name: "Router", file });
        const args = [built(start)];
        const end = call({ name: "add", args, runs: add, file });
        return link(on, "nest", [path(`/v${position}`), built(end)]);
      },
      call({ name: "Router" }),
    );
    const run = fn("run");
    const running = call({ name: "run", args: [built(app)], runs: run });
    Object.assign(run, { callers: () => [running] });
    call({
      name: "serve",
      args: [name("listener"), parameterOf(run)],
      in: run,
      from: { module: "axum", name: "serve" },
    });

    expect(said(axum())).toEqual([
      "GET /v0/health health",
      "GET /v1/health health",
    ]);
  });

  it("serves an app that one function passes on to the one that serves it, and leaves out a router only a test passes there", () => {
    const parameterOf = (of: ValueOps): ValueOps =>
      Object.assign(name("router"), {
        parameterAt: (one: ValueOps) => (one === of ? 0 : null),
      });
    const inner = call({ name: "Router", file: USERS });
    const users = link(
      inner,
      "route",
      [path("/users"), methods(USERS, ["get", "list"])],
      USERS,
    );
    const app = link(call({ name: "Router" }), "nest", [
      path("/api"),
      built(users),
    ]);
    const start = fn("start");
    const serve = fn("serve");
    const starting = call({ name: "start", args: [built(app)], runs: start });
    const tested = call({ name: "start", args: [built(users)], runs: start });
    Object.assign(start, { callers: () => [tested, starting] });
    const serving = call({
      name: "serve_app",
      args: [parameterOf(start)],
      in: start,
      runs: serve,
    });
    Object.assign(serve, { callers: () => [serving] });
    call({
      name: "serve",
      args: [name("listener"), parameterOf(serve)],
      in: serve,
      from: { module: "axum", name: "serve" },
    });
    const files = [MAIN, USERS].map((file) => module(file, AXUM_NAMES));
    const serves = (inTestCode: (one: CallOps) => boolean) =>
      said(composeAppRoutes(AXUM_ROUTES, files, { inTestCode }));

    expect(serves((one) => one === tested)).toEqual(["GET /api/users list"]);
    expect(serves(() => false)).toEqual([
      "GET /api/users list",
      "GET /users list",
    ]);
  });

  it("serves a nested router at the top level as well when a method serves it from a value suss can't follow", () => {
    const inner = call({ name: "Router", file: USERS });
    const users = link(
      inner,
      "route",
      [path("/users"), methods(USERS, ["get", "list"])],
      USERS,
    );
    link(call({ name: "Router" }), "nest", [path("/api"), built(users)]);
    expect(said(axum())).toEqual(["GET /api/users list"]);

    call({
      name: "into_make_service",
      on: users,
      receiver: name("state.router"),
      file: USERS,
    });
    expect(said(axum())).toEqual(["GET /api/users list", "GET /users list"]);
  });

  it("reads the methods of a route from what the argument is written as when the way there doesn't read", () => {
    const get = call({ name: "get", args: [name("list")] });
    const post = link(get, "post", [name("create")]);
    const kept = Object.assign(name("self.methods"), {
      asCall: (how?: { follow: string }) =>
        how?.follow === "writtenAs" ? post : null,
    });
    link(call({ name: "Router" }), "route", [path("/orders"), kept]);

    expect(said(axum())).toEqual(["GET /orders list", "POST /orders create"]);
  });

  it("says a mount without a router is unread, and leaves out a file that imports nothing from the framework", () => {
    const root = call({ name: "Router" });
    link(root, "nest", [path("/api")]);
    const other = "/app/cli.rs";
    call({ name: "route", args: [path("/a"), name("a")], file: other });
    const files = [module(MAIN, AXUM_NAMES), module(other, {}, () => false)];

    const set = composeAppRoutes(AXUM_ROUTES, files);
    expect(set.outcomes).toEqual([]);
    expect(set.gaps).toEqual([
      { kind: "unread", file: MAIN, name: "nest", through: [root] },
    ]);
  });

  it("puts the path a mounted root states after the mount's, and claims none when it does not read", () => {
    const table: RouteTableDeclaration = {
      ...AXUM_ROUTES,
      roots: { ...AXUM_ROUTES.roots, path: [{ at: 0 }] },
    };
    const stated = call({ name: "Router", args: [path("/v2")], file: USERS });
    const statedEnd = link(
      stated,
      "route",
      [path("/x"), methods(USERS, ["get", "x"])],
      USERS,
    );
    const unread = call({ name: "Router", args: [name("BASE")], file: USERS });
    const unreadEnd = link(
      unread,
      "route",
      [path("/y"), methods(USERS, ["get", "y"])],
      USERS,
    );
    const root = call({ name: "Router" });
    const first = link(root, "nest", [path("/api"), built(statedEnd)]);
    link(first, "nest", [path("/other"), built(unreadEnd)]);

    expect(
      said(
        composeAppRoutes(
          table,
          [MAIN, USERS].map((file) => module(file, AXUM_NAMES)),
        ),
      ),
    ).toEqual(["GET /api/v2/x x", "rootPrefixUnread y"]);
  });

  it("gives the declared discovery a unit for a link no role reads, labelled by its method", () => {
    const root = call({ name: "Router" });
    link(root, "fallback", [name("missing")]);
    const units = readRouteTable(
      { type: "routeTable", table: AXUM_ROUTES, unread: WORDS },
      "handler",
      module(MAIN, AXUM_NAMES).module,
    );

    expect(units).toEqual([
      {
        func: null,
        announcedAt: expect.stringMatching(/^fallback@/),
        kind: "handler",
        name: "fallback",
        nameKind: "label",
        foundAt: null,
      },
    ]);
  });
});

const WORDS = {
  pathUnread: "path",
  prefixUnread: "prefix",
  spread: "spread",
  notAnEntry: "entry",
  rootListUnread: "root list",
  listUnread: "list",
};

/** The chi route table: routes are calls made on a router, and `Mount` mounts one router onto another. */
const CHI_ROUTES: RouteTableDeclaration = {
  roots: {
    kinds: { NewRouter: 0 },
    children: { in: "receiver" },
    in: "file",
    servedBy: {
      handedTo: [
        {
          call: imported({ from: ["net/http"], named: ["ListenAndServe"] }),
          at: 1,
        },
      ],
    },
  },
  from: ["github.com/go-chi/chi/v5"],
  joins: "asWritten",
  loops: [],
  roles: {
    Get: {
      role: "serves",
      methods: ["GET"],
      path: [{ at: 0 }],
      handler: { value: [{ at: 1 }] },
    },
    Mount: {
      role: "mount",
      table: [{ at: 1 }],
      at: [{ at: 0 }],
      prefix: "inFront",
    },
  },
};

const MAIN_GO = "/app/main.go";
const API_GO = "/app/api/router.go";

const TEST_GO = "/app/api/router_test.go";

function chi(): RouteSet {
  return composeAppRoutes(
    CHI_ROUTES,
    [MAIN_GO, API_GO, TEST_GO].map((file) =>
      module(file, { NewRouter: "NewRouter" }),
    ),
    { inTestCode: (one) => one.file?.() === TEST_GO },
  );
}

/** The axum table with a link that takes a list of handlers, whose methods and paths are in a decorator on each. */
const DOCUMENTED_ROUTES: RouteTableDeclaration = {
  ...AXUM_ROUTES,
  joins: "nested",
  roles: {
    ...AXUM_ROUTES.roles,
    routes: {
      role: "handlers",
      list: { at: 0, madeBy: imported({ from: ["docs"], named: ["list"] }) },
      decorator: imported({ from: ["docs"], named: ["path"] }),
      methods: { get: "GET", head: "HEAD", post: "POST" },
      several: "method",
      path: [{ keyword: "path" }],
      prefix: { keyword: "context_path" },
    },
  },
};

describe("a link that takes a list of handlers, each with its methods and path in a decorator", () => {
  type Keywords = Readonly<Record<string, ValueOps>>;

  function decorated(
    handler: string,
    args: readonly ValueOps[],
    keywords: Keywords,
  ): ValueOps {
    const from = { module: "docs", name: "path" };
    const decorator = {
      ...call({ name: "path", args, from }),
      keywordAt: (word: string) => keywords[word] ?? null,
    } as CallOps;
    const decorators = () => [
      { form: "value", value: name("traced") },
      { form: "call", call: decorator },
    ];
    return { ...name(handler), decorators } as unknown as ValueOps;
  }

  /** Two methods written as one argument, `method(get, head)`. */
  const both = (...words: string[]): ValueOps => {
    const several = call({ name: "method", args: words.map(name) });
    return { ...name("method(..)"), asCall: () => several } as ValueOps;
  };

  const listed = (...handlers: ValueOps[]): CallOps =>
    call({
      name: "list",
      args: handlers,
      from: { module: "docs", name: "list" },
    });

  /** The routes of a router nested at `/orders`, with one link that takes the value. */
  function servedFrom(given: ValueOps): string[] {
    const inner = call({ name: "Router", file: USERS });
    const end = link(inner, "routes", [given], USERS);
    link(call({ name: "Router" }), "nest", [
      path("/orders"),
      built(end, "orders()"),
    ]);
    const files = [MAIN, USERS].map((file) => module(file, AXUM_NAMES));
    return said(composeAppRoutes(DOCUMENTED_ROUTES, files));
  }

  it("serves each handler at its path, with a prefix of its own, an empty path and several methods", () => {
    const handlers = listed(
      decorated("list", [name("get")], { path: path("") }),
      decorated("create", [name("post")], { path: path("") }),
    );
    expect(servedFrom(built(handlers))).toEqual([
      "GET /orders list",
      "POST /orders create",
    ]);

    writtenIn.clear();
    const shown = decorated("show", [both("get", "head")], {
      path: path("/{id}"),
      context_path: path("/old"),
    });
    // The list may have links of its own.
    const layered = link(listed(shown), "layer", [name("cors")]);
    expect(servedFrom(built(layered))).toEqual([
      "GET /orders/old/{id} show",
      "HEAD /orders/old/{id} show",
    ]);
  });

  it("serves every handler at each path when the handlers of one list state two", () => {
    const handlers = listed(
      decorated("list", [name("get")], { path: path("/a") }),
      decorated("create", [name("post")], { path: path("/b") }),
    );

    expect(servedFrom(built(handlers))).toEqual([
      "GET /orders/a list",
      "GET /orders/b list",
      "POST /orders/a create",
      "POST /orders/b create",
    ]);
  });

  it.each([
    ["no decorator", name("list")],
    ["a decorator without a method", decorated("list", [], { path: path("") })],
    ["a word that is no method", decorated("list", [name("toString")], {})],
    ["no path", decorated("list", [name("get")], {})],
    [
      "a path that doesn't read",
      decorated("list", [name("get")], { path: name("PATH") }),
    ],
    [
      "a prefix that doesn't read",
      decorated("list", [name("get")], {
        path: path("/a"),
        context_path: name("PREFIX"),
      }),
    ],
  ])("claims no path for a handler with %s", (_what, handler) => {
    expect(servedFrom(built(listed(handler)))).toEqual(["pathUnread list"]);
  });

  it.each([
    ["a value that comes to no call", name("handlers")],
    ["another call", built(call({ name: "collected" }))],
  ])("says the link is unread for %s", (_what, given) => {
    expect(servedFrom(given)).toEqual(["chainLinkUnread routes"]);
  });
});

describe("a chi router mounted onto another", () => {
  it("serves a mounted router's routes under the mount alone, and at the top level too when the program serves it outside a test", () => {
    const apiRouter = call({ name: "NewRouter", file: API_GO });
    call({
      name: "Get",
      on: apiRouter,
      args: [path("/songs"), name("songs")],
      file: API_GO,
    });
    const r = call({ name: "NewRouter", file: MAIN_GO });
    call({
      name: "Get",
      on: r,
      args: [path("/ping"), name("ping")],
      file: MAIN_GO,
    });
    call({
      name: "Mount",
      on: r,
      args: [path("/api"), built(apiRouter, "api.Router()")],
      file: MAIN_GO,
    });
    const listen = (router: CallOps, file = MAIN_GO) =>
      call({
        name: "ListenAndServe",
        args: [path(":4533"), built(router, "r")],
        file,
        from: { module: "net/http", name: "ListenAndServe" },
      });

    listen(r);
    listen(apiRouter, TEST_GO);
    expect(said(chi())).toEqual(["GET /ping ping", "GET /api/songs songs"]);
    listen(apiRouter);
    expect(said(chi())).toEqual([
      "GET /ping ping",
      "GET /api/songs songs",
      "GET /songs songs",
    ]);
  });

  it("serves a mounted router at the top level as well when a method of its own serves it", () => {
    const table: RouteTableDeclaration = {
      ...CHI_ROUTES,
      roots: { ...CHI_ROUTES.roots, servedBy: { methods: ["Run"] } },
    };
    const sub = call({ name: "NewRouter", file: API_GO });
    call({ name: "Get", on: sub, args: [path("/x"), name("x")], file: API_GO });
    const r = call({ name: "NewRouter", file: MAIN_GO });
    call({
      name: "Mount",
      on: r,
      args: [path("/s"), built(sub)],
      file: MAIN_GO,
    });
    const files = [MAIN_GO, API_GO].map((file) =>
      module(file, { NewRouter: "NewRouter" }),
    );
    expect(said(composeAppRoutes(table, files))).toEqual(["GET /s/x x"]);

    call({ name: "Run", on: sub, file: API_GO });
    expect(said(composeAppRoutes(table, files))).toEqual([
      "GET /s/x x",
      "GET /x x",
    ]);
  });

  it("reads a function that serves by its module alone when the table names none of its exports, in a file whose text writes the module", () => {
    const table: RouteTableDeclaration = {
      ...CHI_ROUTES,
      roots: {
        ...CHI_ROUTES.roots,
        servedBy: {
          handedTo: [{ call: imported({ from: ["net/http"] }), at: 1 }],
        },
      },
    };
    const sub = call({ name: "NewRouter", file: API_GO });
    call({ name: "Get", on: sub, args: [path("/x"), name("x")], file: API_GO });
    const r = call({ name: "NewRouter", file: MAIN_GO });
    call({
      name: "Mount",
      on: r,
      args: [path("/s"), built(sub)],
      file: MAIN_GO,
    });
    call({
      name: "Serve",
      args: [name("listener"), built(sub)],
      file: API_GO,
      from: { module: "net/http", name: "Serve" },
    });
    const files = (writesModule: boolean) =>
      composeAppRoutes(table, [
        module(MAIN_GO, { NewRouter: "NewRouter" }),
        module(API_GO, { NewRouter: "NewRouter" }, (word) =>
          word === "http" ? writesModule : true,
        ),
      ]);

    expect(said(files(true))).toEqual(["GET /s/x x", "GET /x x"]);
    expect(said(files(false))).toEqual(["GET /s/x x"]);
  });

  it("walks a mounted router only through its mount when the table says nothing serves the app", () => {
    const { servedBy: _none, ...roots } = CHI_ROUTES.roots;
    const sub = call({ name: "NewRouter", file: API_GO });
    call({ name: "Get", on: sub, args: [path("/x"), name("x")], file: API_GO });
    const r = call({ name: "NewRouter", file: MAIN_GO });
    call({
      name: "Mount",
      on: r,
      args: [path("/s"), built(sub)],
      file: MAIN_GO,
    });

    expect(
      said(
        composeAppRoutes({ ...CHI_ROUTES, roots }, [
          module(MAIN_GO, { NewRouter: "NewRouter" }),
          module(API_GO, { NewRouter: "NewRouter" }),
        ]),
      ),
    ).toEqual(["GET /s/x x"]);
  });

  it("records a mount of a root it cannot tell apart from another as unread at the mount's path, with the root it is made on", () => {
    const sub = call({ name: "NewRouter", file: API_GO, siteless: true });
    const r = call({ name: "NewRouter", file: MAIN_GO });
    call({
      name: "Mount",
      on: r,
      args: [path("/s"), built(sub)],
      file: MAIN_GO,
    });

    expect(chi().gaps).toEqual([
      { kind: "unread", file: MAIN_GO, name: "Mount", at: "/s", through: [r] },
    ]);
  });
});
