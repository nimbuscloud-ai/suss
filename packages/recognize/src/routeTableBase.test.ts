/**
 * The route table composer reading the first piece of a route's path
 * that adds any text, when it does not read, as the base path the
 * deployment serves the app under, for a table that sets
 * `deploymentBase`. The tables are gin's, chi's, a root built from a
 * carrier, and one with blocks and named handlers, stated by hand, over
 * ops written out the same way. A value the deployment sets reads as a
 * URL with a hole in it, as each adapter's `url()` reads one.
 */

import { beforeEach, describe, expect, it } from "vitest";

import { composeAppRoutes, composeRoutes } from "./routeTable.js";

import type {
  CallOps,
  ModuleOps,
  RouteOutcome,
  RouteSet,
  RouteTableDeclaration,
  ServesRole,
  UrlTarget,
  ValueOps,
} from "@suss/extractor";

let written = 0;

/** Every call the file writes, in the order the test writes them, as `calls("file")` lists them. */
const writtenIn: CallOps[] = [];

/** The calls written in each function, as `callsInCallee` lists them. */
const writtenInFunction = new Map<ValueOps, CallOps[]>();

beforeEach(() => {
  writtenIn.length = 0;
  writtenInFunction.clear();
});

const MAIN = "/app/router.go";

interface ValueSpec {
  readonly source: string;
  /** What the value evaluates to, when it settles. */
  readonly word?: string;
  /** What it reads as a URL, when that is not its word. */
  readonly url?: UrlTarget;
  /** The call a value is written as, through names, fields and the functions that return it. */
  readonly built?: CallOps;
  readonly parameterOf?: { readonly fn: ValueOps; readonly position: number };
}

function value(spec: ValueSpec): ValueOps {
  const url: UrlTarget | null =
    spec.url ??
    (spec.word === undefined
      ? null
      : { path: spec.word === "" ? undefined : spec.word, host: undefined });
  return {
    source: () => spec.source,
    form: () => (spec.parameterOf === undefined ? "other" : "name"),
    evaluatedWith: () => spec.word ?? null,
    literal: () => (spec.url === undefined ? (spec.word ?? null) : null),
    nothing: () => false,
    url: () => url,
    asCall: (how?: { follow: string }) =>
      how === undefined ? null : (spec.built ?? null),
    asCalls: () => [],
    element: () => null,
    elementPart: () => null,
    items: () => [],
    shape: () => null,
    parameterAt: (of: ValueOps) =>
      spec.parameterOf?.fn === of ? spec.parameterOf.position : null,
  } as unknown as ValueOps;
}

const path = (word: string) => value({ source: JSON.stringify(word), word });
const name = (source: string) => value({ source });
const built = (call: CallOps, source = "r") => value({ source, built: call });

/** A value the deployment sets, which reads as the URL `url`. */
const setting = (source: string, url: string) =>
  value({ source, url: { path: url, host: undefined } });

/** A value the deployment sets that reads as a whole as one unread value, named `unreadName`. */
const unread = (source: string, unreadName: string) =>
  value({ source, url: { path: undefined, host: undefined, unreadName } });

/** A fallback's default taken over a value that did not read, with `over` as that value's name when the source gives one. */
function defaulted(source: string, fallback: string, over?: string): ValueOps {
  return value({
    source,
    word: fallback,
    url: {
      path: fallback === "" ? undefined : fallback,
      host: undefined,
      tookDefault: true,
      ...(over === undefined ? {} : { unreadName: over }),
      ...(fallback === "" ? { empty: true } : {}),
    },
  });
}

/** A function, with the value each of its parameters is. */
function fn(
  label: string,
  ...params: readonly string[]
): { fn: ValueOps; params: ValueOps[] } {
  written += 10;
  const site = `${MAIN}:${written}-${written + 9}`;
  const made = {
    source: () => label,
    site: () => site,
    form: () => "function",
    function: () => made,
    enclosingBody: () => null,
    passedTo: () => null,
    bodyCalls: () => [],
    parameterAt: () => null,
  } as unknown as ValueOps;
  writtenInFunction.set(made, []);
  const values = params.map((source, position) =>
    value({ source, parameterOf: { fn: made, position } }),
  );
  return { fn: made, params: values };
}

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
  writtenIn.push(made);
  if (spec.in !== undefined) {
    writtenInFunction.get(spec.in)?.push(made);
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
      calls: () => writtenIn,
      decorated: () => [],
      mentions: () => true,
      importedNames: () => new Map(Object.entries(imports)),
      importedWhole: () => new Set(),
    } as unknown as ModuleOps,
    displayPath: MAIN,
  };
}

/** Each outcome by its method, path, handler and wrappers, or by its reason and handler. */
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

const lastHandler = (method: string): ServesRole => ({
  role: "serves",
  methods: [method],
  path: [{ at: 0 }],
  handler: { value: [{ last: true }] },
});

/** gin's route table, with a role whose children are the routes made on the route itself, as a nested route is. */
const GIN_ROUTES: RouteTableDeclaration = {
  roots: { kinds: { New: 0 }, children: { in: "receiver" }, in: "file" },
  from: ["github.com/gin-gonic/gin"],
  loops: [],
  deploymentBase: true,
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
    GET: lastHandler("GET"),
    POST: lastHandler("POST"),
    Page: {
      role: "serves",
      methods: ["GET"],
      path: [{ at: 0 }],
      handler: { value: [{ at: 1 }] },
      children: [{ in: "receiver" }],
    },
  },
};

function gin(table: RouteTableDeclaration = GIN_ROUTES): RouteSet {
  return composeAppRoutes(table, [module({ "gin.New": "New" })]);
}

function engine(): CallOps {
  return call({ name: "gin.New" });
}

describe("a gin engine whose outermost group is a base the deployment sets", () => {
  it("puts the base in front of every route under the group, and under a group below it", () => {
    const e = engine();
    const g = call({
      name: "Group",
      on: e,
      args: [unread("conf.URL.Path", "Path")],
    });
    const api = call({ name: "Group", on: g, args: [path("/api")] });
    call({ name: "GET", on: api, args: [path("/repos"), name("repos.List")] });
    call({ name: "POST", on: g, args: [path("/login"), name("login")] });

    expect(said(gin())).toEqual([
      "GET {Path}/api/repos repos.List",
      "POST {Path}/login login",
    ]);
  });

  it("reads the base after a Use and a group at the root, which add no path", () => {
    const e = engine();
    const used = call({ name: "Use", on: e, args: [name("cors")] });
    const root = call({ name: "Group", on: used, args: [path("/")] });
    const g = call({
      name: "Group",
      on: root,
      args: [setting("conf.URL.Path", "/{Path}")],
    });
    call({ name: "GET", on: g, args: [path("/ping"), name("ping")] });

    expect(said(gin())).toEqual(["GET {Path}/ping ping [cors]"]);
  });

  it("claims no path for a route served at the base itself", () => {
    const e = engine();
    const g = call({
      name: "Group",
      on: e,
      args: [setting("conf.URL.Path", "{Path}")],
    });
    call({ name: "GET", on: g, args: [path(""), name("home")] });
    call({ name: "GET", on: g, args: [path("/"), name("slash")] });

    expect(said(gin())).toEqual(["prefixUnread home", "prefixUnread slash"]);
  });

  it("claims no path under an unread prefix after settled text, a template with two holes, or a second base", () => {
    const e = engine();
    const api = call({ name: "Group", on: e, args: [path("/api")] });
    const version = call({
      name: "Group",
      on: api,
      args: [setting("cfg.Version", "{Version}")],
    });
    call({ name: "GET", on: version, args: [path("/v"), name("settled")] });
    const two = call({
      name: "Group",
      on: e,
      args: [setting("conf.A + conf.B", "{A}{B}")],
    });
    call({ name: "GET", on: two, args: [path("/t"), name("twoHoles")] });
    const joined = call({
      name: "Group",
      on: e,
      args: [setting('"/api/" + version', "/api/{version}")],
    });
    call({ name: "GET", on: joined, args: [path("/j"), name("textFirst")] });
    const first = call({
      name: "Group",
      on: e,
      args: [setting("conf.A", "{A}")],
    });
    call({ name: "GET", on: first, args: [path("/a"), name("underA")] });
    const second = call({
      name: "Group",
      on: first,
      args: [setting("conf.B", "{B}")],
    });
    call({ name: "GET", on: second, args: [path("/b"), name("underB")] });

    expect(said(gin())).toEqual([
      "prefixUnread settled",
      "prefixUnread twoHoles",
      "prefixUnread textFirst",
      "GET {A}/a underA",
      "prefixUnread underB",
    ]);
  });

  it("reads a default of empty text or a slash taken over an unread value as that value's base, and keeps any other default", () => {
    const e = engine();
    const empty = call({
      name: "Group",
      on: e,
      args: [defaulted('process.env.BASE_PATH ?? ""', "", "BASE_PATH")],
    });
    call({ name: "GET", on: empty, args: [path("/x"), name("x")] });
    const slash = call({
      name: "Group",
      on: e,
      args: [defaulted('process.env.ROOT ?? "/"', "/", "ROOT")],
    });
    call({ name: "GET", on: slash, args: [path("/y"), name("y")] });
    const api = call({
      name: "Group",
      on: e,
      args: [defaulted('process.env.API ?? "/api"', "/api", "API")],
    });
    call({ name: "GET", on: api, args: [path("/z"), name("z")] });
    const unnamed = call({
      name: "Group",
      on: e,
      args: [defaulted('lookup() ?? ""', "")],
    });
    call({ name: "GET", on: unnamed, args: [path("/w"), name("w")] });

    expect(said(gin())).toEqual([
      "GET {BASE_PATH}/x x",
      "GET {ROOT}/y y",
      "GET /api/z z",
      "GET /w w",
    ]);
  });

  it("reads a route's own path that opens with a base, and starts a new segment where the text after the hole writes no slash", () => {
    const e = engine();
    call({
      name: "GET",
      on: e,
      args: [
        setting('rootPath + "/favicon.svg"', "{rootPath}/favicon.svg"),
        name("favicon"),
      ],
    });
    call({
      name: "GET",
      on: e,
      args: [setting('urlPrefix + "api"', "{urlPrefix}api"), name("glued")],
    });
    call({
      name: "GET",
      on: e,
      args: [setting("rootPath", "{rootPath}"), name("atBase")],
    });
    const api = call({ name: "Group", on: e, args: [path("/api")] });
    call({
      name: "GET",
      on: api,
      args: [setting('rootPath + "/x"', "{rootPath}/x"), name("inside")],
    });

    expect(said(gin())).toEqual([
      "GET {rootPath}/favicon.svg favicon",
      "GET {urlPrefix}/api glued",
      "pathUnread atBase",
      "pathUnread inside",
    ]);
  });

  it("walks the routes nested under a route whose own path opens with a base under that base, the route at the base itself included", () => {
    const e = engine();
    const admin = call({
      name: "Page",
      on: e,
      args: [setting('rootPath + "/admin"', "{rootPath}/admin"), name("admin")],
    });
    call({ name: "GET", on: admin, args: [path("/stats"), name("stats")] });
    const home = call({
      name: "Page",
      on: e,
      args: [setting("rootPath", "{rootPath}"), name("home")],
    });
    call({ name: "GET", on: home, args: [path("/about"), name("about")] });

    expect(said(gin())).toEqual([
      "GET {rootPath}/admin admin",
      "GET {rootPath}/admin/stats stats",
      "pathUnread home",
      "GET {rootPath}/about about",
    ]);
  });

  it("reads what a project function registers on the router it is handed under the base one call hands it, and with no base at another", () => {
    const apiRoutes = fn("apiRoutes", "r");
    const [r] = apiRoutes.params as [ValueOps];
    call({
      name: "GET",
      onValue: r,
      in: apiRoutes.fn,
      args: [path("/repos"), name("repos")],
    });
    const e = engine();
    const base = call({
      name: "Group",
      on: e,
      args: [setting("server.Config.Server.RootPath", "{RootPath}")],
    });
    const plain = call({ name: "Group", on: e, args: [path("/plain")] });
    call({ name: "apiRoutes", callee: apiRoutes.fn, args: [built(base)] });
    call({ name: "apiRoutes", callee: apiRoutes.fn, args: [built(plain)] });

    expect(said(gin())).toEqual([
      "GET {RootPath}/repos repos",
      "GET /plain/repos repos",
    ]);
  });

  it("reads a prefix a project function is handed through the call that hands it", () => {
    const routes = fn("routes", "r", "prefix");
    const [r, prefix] = routes.params as [ValueOps, ValueOps];
    const g = call({
      name: "Group",
      onValue: r,
      in: routes.fn,
      args: [prefix],
    });
    call({ name: "GET", on: g, in: routes.fn, args: [path("/v"), name("v")] });
    const e = engine();
    call({
      name: "routes",
      callee: routes.fn,
      args: [built(e), setting("cfg.Root", "{Root}")],
    });

    expect(said(gin())).toEqual(["GET {Root}/v v"]);
  });

  it("leaves a table that does not read a base as it was", () => {
    const { deploymentBase: _off, ...table } = GIN_ROUTES;
    const e = engine();
    const g = call({
      name: "Group",
      on: e,
      args: [setting("conf.URL.Path", "{Path}")],
    });
    call({ name: "GET", on: g, args: [path("/ping"), name("ping")] });
    call({
      name: "GET",
      on: e,
      args: [
        setting('rootPath + "/favicon.svg"', "{rootPath}/favicon.svg"),
        name("favicon"),
      ],
    });
    const d = call({
      name: "Group",
      on: e,
      args: [defaulted('process.env.BASE_PATH ?? ""', "", "BASE_PATH")],
    });
    call({ name: "GET", on: d, args: [path("/x"), name("x")] });

    expect(said(gin(table))).toEqual([
      "prefixUnread ping",
      "pathUnread favicon",
      "GET /x x",
    ]);
  });
});

/** chi's route table, whose `Mount` mounts one router onto another. */
const CHI_ROUTES: RouteTableDeclaration = {
  roots: { kinds: { NewRouter: 0 }, children: { in: "receiver" }, in: "file" },
  from: ["github.com/go-chi/chi/v5"],
  joins: "asWritten",
  loops: [],
  deploymentBase: true,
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

/** The same, with a router whose construction states a path of its own. */
const ROOTED: RouteTableDeclaration = {
  ...CHI_ROUTES,
  roots: { ...CHI_ROUTES.roots, path: [{ at: 0 }] },
};

function chi(table: RouteTableDeclaration = CHI_ROUTES): RouteSet {
  return composeAppRoutes(table, [module({ NewRouter: "NewRouter" })]);
}

describe("chi routers mounted under a base the deployment sets", () => {
  it("serves a mounted router under the base and the text after it, and says a mount it cannot read is at that path", () => {
    const sub = call({ name: "NewRouter" });
    call({ name: "Get", on: sub, args: [path("/songs"), name("songs")] });
    const r = call({ name: "NewRouter" });
    call({
      name: "Mount",
      on: r,
      args: [setting('path.Join(base, "/api")', "{base}/api"), built(sub)],
    });
    call({
      name: "Mount",
      on: r,
      args: [
        setting('path.Join(base, "/static")', "{base}/static"),
        name("http.FileServer(dir)"),
      ],
    });

    const set = chi();
    expect(said(set)).toEqual(["GET {base}/api/songs songs"]);
    expect(set.gaps).toEqual([
      {
        kind: "unread",
        file: MAIN,
        name: "Mount",
        at: "{base}/static",
        through: [r],
      },
    ]);
  });

  it("reads a mounted root's own unread path as the base under a mount at the root, and claims no path for it under a mount with a path", () => {
    const atRoot = call({
      name: "NewRouter",
      args: [setting("cfg.Prefix", "{Prefix}")],
    });
    call({ name: "Get", on: atRoot, args: [path("/x"), name("x")] });
    const underV1 = call({
      name: "NewRouter",
      args: [setting("cfg.Prefix", "{Prefix}")],
    });
    call({ name: "Get", on: underV1, args: [path("/y"), name("y")] });
    const app = call({ name: "NewRouter" });
    call({ name: "Mount", on: app, args: [path("/"), built(atRoot)] });
    call({ name: "Mount", on: app, args: [path("/v1"), built(underV1)] });
    const alone = call({
      name: "NewRouter",
      args: [setting("cfg.Prefix", "{Prefix}")],
    });
    call({ name: "Get", on: alone, args: [path("/z"), name("z")] });

    expect(said(chi(ROOTED))).toEqual([
      "GET {Prefix}/x x",
      "rootPrefixUnread y",
      "GET {Prefix}/z z",
    ]);
  });

  it("claims no path for a mounted root's own base under a mount that is a base itself", () => {
    const sub = call({
      name: "NewRouter",
      args: [setting("cfg.Prefix", "{Prefix}")],
    });
    call({ name: "Get", on: sub, args: [path("/x"), name("x")] });
    const app = call({ name: "NewRouter" });
    call({
      name: "Mount",
      on: app,
      args: [setting("cfg.Root", "{Root}"), built(sub)],
    });

    expect(said(chi(ROOTED))).toEqual(["rootPrefixUnread x"]);
  });
});

/** A root built from a carrier whose construction states a path, as flask-restx's `Api(bp)` is. */
const CARRIED: RouteTableDeclaration = {
  ...CHI_ROUTES,
  roots: {
    kinds: { Api: 0 },
    children: { in: "receiver" },
    in: "file",
    path: [{ at: 1 }],
    noValue: "unstated",
    carrier: {
      at: [{ at: 0 }],
      from: ["flask"],
      paths: { Blueprint: [{ at: 1 }] },
      noValue: "unstated",
    },
  },
};

describe("a root whose carrier's path is a base the deployment sets", () => {
  it("puts the root's own path after the carrier's base, and claims no path for a root whose own path does not read either", () => {
    const bp = call({
      name: "Blueprint",
      args: [path("bp"), setting("cfg.BASE", "{BASE}")],
    });
    const api = call({ name: "Api", args: [built(bp), path("/v1")] });
    call({ name: "Get", on: api, args: [path("/items"), name("items")] });
    const other = call({
      name: "Api",
      args: [built(bp), setting("cfg.API", "{API}")],
    });
    call({ name: "Get", on: other, args: [path("/o"), name("o")] });

    expect(
      said(
        composeAppRoutes(CARRIED, [
          module({ Api: "Api", Blueprint: "Blueprint" }),
        ]),
      ),
    ).toEqual(["GET {BASE}/v1/items items", "rootPrefixUnread o"]);
  });
});

interface BlockSpec {
  readonly args?: readonly ValueOps[];
  readonly block?: readonly CallOps[];
}

/** A call written bare with a block, as a routes file writes its entries. */
function entry(entryName: string, spec: BlockSpec = {}): CallOps {
  const args = spec.args ?? [];
  const block = spec.block ?? null;
  return {
    method: () => null,
    calleeText: () => entryName,
    receiver: () => null,
    argumentCount: () => args.length,
    valueAt: (at: number) => args[at] ?? null,
    keywordAt: () => null,
    block: () =>
      block === null
        ? null
        : ({ bodyCalls: () => block } as unknown as ValueOps),
  } as unknown as CallOps;
}

/** A table written as blocks, whose handlers are names, as Rails' is. */
const BLOCKS: RouteTableDeclaration = {
  roots: { kinds: { draw: 0 }, children: { in: "block" } },
  handler: { separator: "#", namespaceJoin: "/" },
  loops: [],
  deploymentBase: true,
  roles: {
    scope: { role: "scopes", path: [{ at: 0 }], children: { in: "block" } },
    get: {
      role: "serves",
      methods: ["GET"],
      path: [{ at: 0 }],
      handler: [{ at: 1 }],
    },
    root: {
      role: "serves",
      methods: ["GET"],
      path: { fixed: "scope" },
      handler: [{ at: 0 }],
    },
    resources: {
      role: "expands",
      name: { at: 0 },
      path: { at: 1 },
      rows: {
        index: [{ method: "GET", suffix: "" }],
        show: [{ method: "GET", suffix: "{member}" }],
      },
      controllerNaming: "asWritten",
      nested: "self",
      member: "id",
      children: { in: "block" },
    },
  },
};

describe("a table written as blocks under a scope whose path is a base the deployment sets", () => {
  it("serves its named routes and expansions under the base, and claims no path for one at the base itself", () => {
    const draw = entry("draw", {
      block: [
        entry("scope", {
          args: [setting('ENV.fetch("BASE_PATH")', "{BASE_PATH}")],
          block: [
            entry("get", { args: [path("/carts"), path("orders#carts")] }),
            entry("resources", { args: [path("orders")] }),
            entry("root", { args: [path("home#index")] }),
            entry("get", { args: [path(""), path("home#show")] }),
            entry("resources", { args: [path("pages"), path("")] }),
          ],
        }),
      ],
    });
    const set = composeRoutes(BLOCKS, {
      files: [
        {
          module: {
            calls: () => [draw],
            bodyCalls: () => [draw],
          } as unknown as ModuleOps,
          displayPath: "config/routes.rb",
        },
      ],
      ownerOf: () => ({ table: "app" }),
      include: () => null,
      naming: { singular: (word) => word, plural: (word) => word },
    });

    expect(
      set.routed.map(
        ({ controllerKey, action, route }) =>
          `${route.method} ${route.path} ${controllerKey}#${action}`,
      ),
    ).toEqual([
      "GET {BASE_PATH}/carts orders#carts",
      "GET {BASE_PATH}/orders orders#index",
      "GET {BASE_PATH}/orders/:id orders#show",
    ]);
    expect(set.gaps.map((gap) => gap.name)).toEqual([
      "root",
      "get",
      "resources",
    ]);
  });
});
