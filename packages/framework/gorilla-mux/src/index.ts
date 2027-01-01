/**
 * Routes registered on [gorilla/mux](https://github.com/gorilla/mux)'s
 * `Router` and `Route`, for the Go adapter. A router is built with
 * `mux.NewRouter()`, `new(mux.Router)`, or `&mux.Router{}`. Any route-starting
 * call on a router (`HandleFunc`, `Handle`, `Path`, `PathPrefix`, `Methods`,
 * `Queries`, `Host`, `Schemes`, `Headers`, `HeadersRegexp`, `MatcherFunc`,
 * `Name`, `NewRoute`) opens a `*mux.Route` builder chain that states its path,
 * HTTP methods, handler, or `Subrouter()` in any order across chained or
 * unconditional statement calls.
 *
 * Narrowing matchers (`Queries`, `Host`, `Schemes`, `Headers`, `HeadersRegexp`,
 * `MatcherFunc`) keep the route's method and path and mark the summary at low
 * confidence with the matchers that narrow it. A handler has `net/http`'s
 * `(w http.ResponseWriter, r *http.Request)` signature and writes its response
 * through `w` or standard-library writers, with the first `w.WriteHeader` on
 * the path deciding the status, or 200 when none is called.
 */

import type { GoResponsePatterns, GoRoutePack } from "@suss/adapter-go";
import type {
  BuildsRole,
  InputMappingPattern,
  RouteTableDeclaration,
  StatusFrom,
  TerminalExtraction,
  TerminalPattern,
  WrapsRole,
} from "@suss/extractor";
import type { PackDeclaration } from "@suss/ir-core";

/**
 * What the extraction cache keys this pack's results on. Bump it on any
 * change to the units it finds or what it reads into them.
 */
const VERSION = "2";

const GORILLA_MUX = "github.com/gorilla/mux";
const NET_HTTP = "net/http";

/**
 * Router configuration setters (`StrictSlash`, `SkipClean`, `UseEncodedPath`)
 * return the same `*mux.Router` without adding middleware.
 */
const ROUTER_SETTING: WrapsRole = {
  role: "wraps",
  wrappers: { from: 1 },
  children: { in: "receiver" },
};

/**
 * Every method on `*mux.Router` or `*mux.Route` that builds a route or opens
 * a `Subrouter()`. A link not listed here leaves the route unread with the
 * link's name in the reason.
 */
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
    HeadersRegexp: { narrows: true },
    MatcherFunc: { narrows: true },
    Name: {},
    BuildVarsFunc: {},
    BuildOnly: { serves: false },
  },
  unstatedMethods: ["*"],
};

export const GORILLA_MUX_ROUTES: RouteTableDeclaration = {
  roots: {
    kinds: { NewRouter: 0, Router: 0 },
    children: { in: "receiver" },
    in: "file",
  },
  from: [GORILLA_MUX],
  joins: "merged",
  deploymentBase: true,
  loops: ["for"],
  roles: {
    Use: { role: "wraps", wrappers: { from: 0 } },
    StrictSlash: ROUTER_SETTING,
    SkipClean: ROUTER_SETTING,
    UseEncodedPath: ROUTER_SETTING,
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
    HeadersRegexp: PART_OF_ROUTE,
    MatcherFunc: PART_OF_ROUTE,
    Name: PART_OF_ROUTE,
    BuildVarsFunc: PART_OF_ROUTE,
  },
};

/** `func(w http.ResponseWriter, r *http.Request)`. */
const HANDLER_PARAMETERS: InputMappingPattern = {
  type: "positionalParams",
  params: [
    { position: 0, role: "response" },
    { position: 1, role: "request" },
  ],
};

/** net/http sends the first `WriteHeader` and ignores later ones, and sends 200 when the handler never calls it. */
const FIRST_WRITE_HEADER: StatusFrom = {
  earlier: { method: "WriteHeader", at: 0, on: "response", keeps: "first" },
  otherwise: 200,
};

function netHttpResponse(
  functionName: string,
  extraction: TerminalExtraction,
): TerminalPattern {
  return {
    kind: "response",
    match: { type: "functionCall", functionName, requiresImport: [NET_HTTP] },
    extraction,
  };
}

function writesTo(module: string, functionName: string): TerminalPattern {
  return {
    kind: "response",
    match: {
      type: "parameterArgumentCall",
      parameterRole: "response",
      callee: { functionName, requiresImport: [module] },
    },
    extraction: {},
    statusFrom: FIRST_WRITE_HEADER,
  };
}

export const GORILLA_MUX_TERMINALS: readonly TerminalPattern[] = [
  netHttpResponse("Error", {
    statusCode: { from: "argument", position: 2 },
    body: { from: "argument", position: 1 },
  }),
  netHttpResponse("NotFound", { defaultStatusCode: 404 }),
  netHttpResponse("Redirect", {
    statusCode: { from: "argument", position: 3 },
  }),
  {
    kind: "response",
    match: {
      type: "parameterMethodCall",
      parameterRole: "response",
      methodChain: ["Write"],
    },
    extraction: {},
    statusFrom: FIRST_WRITE_HEADER,
  },
  writesTo("encoding/json", "NewEncoder"),
  writesTo("fmt", "Fprint"),
  writesTo("fmt", "Fprintf"),
  writesTo("fmt", "Fprintln"),
  writesTo("io", "WriteString"),
  writesTo("io", "Copy"),
  writesTo("io", "CopyBuffer"),
  writesTo("io", "CopyN"),
  // A handler that returns without writing a body still sends a response.
  ...(["returnStatement", "functionFallthrough"] as const).map(
    (type): TerminalPattern => ({
      kind: "response",
      match: { type },
      extraction: {},
      statusFrom: FIRST_WRITE_HEADER,
    }),
  ),
];

export const GORILLA_MUX_FLUSHES: NonNullable<GoResponsePatterns["flushes"]> = [
  { on: "response", method: "Flush", otherwise: 200 },
];

/** Standard-library calls that take `http.ResponseWriter` and never send a response. */
export const GORILLA_MUX_NEVER_SENDS: NonNullable<
  GoResponsePatterns["neverSends"]
> = [
  { functionName: "SetCookie", requiresImport: [NET_HTTP] },
  { functionName: "MaxBytesReader", requiresImport: [NET_HTTP] },
  {
    functionName: "NewResponseController",
    requiresImport: [NET_HTTP],
    returnsResponse: true,
  },
  { methodName: "SetReadDeadline" },
  { methodName: "SetWriteDeadline" },
  { methodName: "EnableFullDuplex" },
  { methodName: "Push" },
];

/** A Go pack that declares gorilla/mux's routes and how its handlers respond. */
export type GoGorillaMuxPack = GoRoutePack & GoResponsePatterns;

export function gorillaMuxFramework(): GoGorillaMuxPack {
  return {
    name: "gorilla-mux",
    version: VERSION,
    protocol: "http",
    routesInOrder: true,
    routes: [
      {
        table: GORILLA_MUX_ROUTES,
        pathSyntax: "braces",
        inputMapping: HANDLER_PARAMETERS,
        wrapperForm: "takesNext",
        handlerPasses: { importedFrom: [NET_HTTP], named: ["HandlerFunc"] },
        stripsPrefix: {
          importedFrom: [NET_HTTP],
          named: ["StripPrefix"],
          prefix: { at: 0 },
          handler: { at: 1 },
        },
        servedThrough: "ServeHTTP",
      },
    ],
    terminals: GORILLA_MUX_TERMINALS,
    flushes: GORILLA_MUX_FLUSHES,
    neverSends: GORILLA_MUX_NEVER_SENDS,
  };
}

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-gorilla-mux",
  sides: [{ semantics: "rest", role: "provider" }],
  dependencies: [{ ecosystem: "go", name: GORILLA_MUX }],
  reads:
    "gorilla/mux routes on `mux.NewRouter()` (Go, v1.7 and v1.8), chained `Methods` / `Path` / `PathPrefix` / `Subrouter` builders, `Use` middleware, narrowing matchers (`Queries`, `Host`, `Schemes`, `Headers`), and responses sent through `http.ResponseWriter`.",
};

export default gorillaMuxFramework;
