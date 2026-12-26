/**
 * Routes registered on [chi](https://go-chi.io/)'s `Router` and `Mux`, for
 * the Go adapter. A router is found by `chi.NewRouter()`, `chi.NewMux()`,
 * or `new(chi.Mux)`. Routes nest inside `r.Route(prefix, func(r chi.Router) { ... })`
 * and `r.Group(func(r chi.Router) { ... })`, inline middleware attaches
 * with `r.With(mw...).Get(...)` and `r.Use(mw...)`, and sub-routers attach
 * with `r.Mount(prefix, sub)` using `merged` slash joining so mounting at
 * `"/"` doesn't double slashes.
 *
 * A chi handler has `net/http`'s `(w http.ResponseWriter, r *http.Request)`
 * signature. It writes its response through `w`, standard-library writers,
 * or `github.com/go-chi/render` helpers (`render.JSON(w, r, v)`,
 * `render.NoContent(w, r)`), with the first `w.WriteHeader` on the path
 * deciding the status, or 200 when none is called. The README lists what
 * this pack reads and where it stops.
 */

import type {
  FillingFunction,
  GoResponsePatterns,
  GoRoutePack,
  GoStatusWritePattern,
} from "@suss/adapter-go";
import type {
  InputMappingPattern,
  RouteTableDeclaration,
  ServesRole,
  StatusFrom,
  TerminalExtraction,
  TerminalPattern,
} from "@suss/extractor";
import type { PackDeclaration } from "@suss/ir-core";

/**
 * What the extraction cache keys this pack's results on. Bump it on any
 * change to the units it finds or what it reads into them.
 */
const VERSION = "1";

const CHI_V5 = "github.com/go-chi/chi/v5";
const CHI_V1 = "github.com/go-chi/chi";
const CHI_RENDER = "github.com/go-chi/render";
const NET_HTTP = "net/http";

function verbRoute(method: string): ServesRole {
  return {
    role: "serves",
    methods: [method],
    path: [{ at: 0 }],
    handler: { value: [{ at: 1 }] },
  };
}

/** `r.Handle("GET /orders", h)` or `r.Handle("/orders", h)` and `r.HandleFunc(...)`. */
const HANDLE_ROUTE: ServesRole = {
  role: "serves",
  methods: { inPath: { unstated: ["*"] } },
  path: [{ at: 0 }],
  handler: { value: [{ at: 1 }] },
};

/** `r.Method("GET", "/orders", h)` and `r.MethodFunc("POST", "/orders", fn)`. */
const METHOD_ROUTE: ServesRole = {
  role: "serves",
  methods: { pick: { at: 0 } },
  path: [{ at: 1 }],
  handler: { value: [{ at: 2 }] },
};

export const CHI_ROUTES: RouteTableDeclaration = {
  roots: {
    // `chi.NewRouter()`, `chi.NewMux()`, and `new(chi.Mux)` each build a `Mux`.
    kinds: { NewRouter: 0, NewMux: 0, Mux: 0 },
    children: { in: "receiver" },
    in: "file",
  },
  from: [CHI_V5, CHI_V1],
  joins: "merged",
  deploymentBase: true,
  loops: ["for"],
  roles: {
    Use: { role: "wraps", wrappers: { from: 0 } },
    With: {
      role: "scopes",
      wrappers: { from: 0 },
      children: { in: "receiver" },
    },
    Group: { role: "scopes", children: { in: "callback", at: 0 } },
    Route: {
      role: "scopes",
      path: [{ at: 0 }],
      noValue: "unreadable",
      children: { in: "callback", at: 1 },
    },
    Mount: {
      role: "mount",
      table: [{ at: 1 }],
      at: [{ at: 0 }],
      prefix: "inFront",
    },
    Get: verbRoute("GET"),
    Post: verbRoute("POST"),
    Put: verbRoute("PUT"),
    Delete: verbRoute("DELETE"),
    Patch: verbRoute("PATCH"),
    Head: verbRoute("HEAD"),
    Options: verbRoute("OPTIONS"),
    Connect: verbRoute("CONNECT"),
    Trace: verbRoute("TRACE"),
    Handle: HANDLE_ROUTE,
    HandleFunc: HANDLE_ROUTE,
    Method: METHOD_ROUTE,
    MethodFunc: METHOD_ROUTE,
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

function chiRenderResponse(
  functionName: string,
  extraction: TerminalExtraction = {},
): TerminalPattern {
  return {
    kind: "response",
    match: { type: "functionCall", functionName, requiresImport: [CHI_RENDER] },
    extraction: {
      ...extraction,
      defaultStatusCode: 200,
      sendsWrittenStatus: true,
    },
  };
}

export const CHI_TERMINALS: readonly TerminalPattern[] = [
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
      type: "functionCall",
      functionName: "NoContent",
      requiresImport: [CHI_RENDER],
    },
    extraction: { defaultStatusCode: 204 },
  },
  chiRenderResponse("JSON", { body: { from: "argument", position: 2 } }),
  chiRenderResponse("XML", { body: { from: "argument", position: 2 } }),
  chiRenderResponse("PlainText"),
  chiRenderResponse("Data"),
  chiRenderResponse("HTML"),
  chiRenderResponse("Respond"),
  chiRenderResponse("Render"),
  chiRenderResponse("RenderList"),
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

export const CHI_STATUS_WRITES: readonly GoStatusWritePattern[] = [
  {
    type: "parameterArgumentCall",
    parameterRole: "request",
    callee: { functionName: "Status", requiresImport: [CHI_RENDER] },
    statusArgument: 1,
  },
];

export const CHI_FLUSHES: NonNullable<GoResponsePatterns["flushes"]> = [
  { on: "response", method: "Flush", otherwise: 200 },
];

/** Standard-library calls that take `http.ResponseWriter` and never send a response. */
export const CHI_NEVER_SENDS: NonNullable<GoResponsePatterns["neverSends"]> = [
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

export const CHI_BINDERS: readonly FillingFunction[] = [
  {
    codec: "json",
    importedFrom: [CHI_RENDER],
    functionName: "DecodeJSON",
    from: 0,
    into: 1,
  },
];

/** A Go pack that declares chi's routes, response terminals, and request-body decoders. */
export type GoChiPack = GoRoutePack &
  GoResponsePatterns & {
    readonly binders: readonly FillingFunction[];
  };

export function chiFramework(): GoChiPack {
  return {
    name: "chi",
    version: VERSION,
    protocol: "http",
    routes: [
      {
        table: CHI_ROUTES,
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
    servedBeside: { fallbacks: ["NotFound"] },
    terminals: CHI_TERMINALS,
    statusWrites: CHI_STATUS_WRITES,
    flushes: CHI_FLUSHES,
    neverSends: CHI_NEVER_SENDS,
    binders: CHI_BINDERS,
  };
}

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-chi",
  sides: [{ semantics: "rest", role: "provider" }],
  dependencies: [
    { ecosystem: "go", name: CHI_V5 },
    { ecosystem: "go", name: CHI_V1 },
  ],
  reads:
    "chi routes on `chi.NewRouter()` (Go, v1 and v5), `Route` / `Group` / `With` / `Use` scopes, `Mount` sub-routers, and responses sent through `http.ResponseWriter` or `github.com/go-chi/render`.",
};

export default chiFramework;
