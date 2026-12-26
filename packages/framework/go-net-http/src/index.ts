/**
 * Routes registered on net/http's `ServeMux`, for the Go adapter. A mux
 * is found by the call that built it, `http.NewServeMux()` or
 * `new(http.ServeMux)`, and each `HandleFunc` or `Handle` on it is a
 * route. Since Go 1.22 the pattern string can start with a method, as
 * `"GET /orders/{id}"` does, and one without a method serves them all.
 *
 * A net/http handler returns nothing. It writes its response through the
 * `http.ResponseWriter` it is given, so the terminals here are the calls
 * that write to it, and the status is the first `WriteHeader` on the
 * path, or 200. The README lists the registrations and the responses
 * this pack can't read.
 */

import type { GoResponsePatterns, GoRoutePack } from "@suss/adapter-go";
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

const NET_HTTP = "net/http";

const REGISTERS: ServesRole = {
  role: "serves",
  methods: { inPath: { unstated: ["*"] } },
  path: [{ at: 0 }],
  handler: { value: [{ at: 1 }] },
};

export const SERVE_MUX_ROUTES: RouteTableDeclaration = {
  roots: {
    // `new(http.ServeMux)` is a call that builds a `ServeMux`.
    kinds: { NewServeMux: 0, ServeMux: 0 },
    children: { in: "receiver" },
    in: "file",
  },
  from: [NET_HTTP],
  joins: "asWritten",
  deploymentBase: true,
  loops: ["for"],
  roles: { HandleFunc: REGISTERS, Handle: REGISTERS },
};

/**
 * The mux `http.HandleFunc` and `http.Handle` register on. Importing one
 * of these packages puts its own patterns on it, for any method up to Go
 * 1.22 and for `GET` alone from 1.23. The method is left out here.
 */
const DEFAULT_SERVE_MUX = {
  named: "DefaultServeMux",
  builtBy: "NewServeMux",
  registeredBy: {
    "net/http/pprof": [
      "/debug/pprof/",
      "/debug/pprof/cmdline",
      "/debug/pprof/profile",
      "/debug/pprof/symbol",
      "/debug/pprof/trace",
    ],
    expvar: ["/debug/vars"],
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

/** A net/http function that writes a whole response, status included. */
function sends(
  functionName: string,
  extraction: TerminalExtraction,
): TerminalPattern {
  return {
    kind: "response",
    match: { type: "functionCall", functionName, requiresImport: [NET_HTTP] },
    extraction,
  };
}

/** A standard library function that writes a body to the writer it is handed. */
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

export const SERVE_MUX_TERMINALS: readonly TerminalPattern[] = [
  sends("Error", {
    statusCode: { from: "argument", position: 2 },
    body: { from: "argument", position: 1 },
  }),
  sends("NotFound", { defaultStatusCode: 404 }),
  sends("Redirect", { statusCode: { from: "argument", position: 3 } }),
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

type QuietCallee = NonNullable<GoResponsePatterns["neverSends"]>[number];

/** A standard library function that takes the writer and sends nothing. */
function takes(module: string, functionName: string): QuietCallee {
  return { functionName, requiresImport: [module] };
}

/** Without these a status sent after one of the calls would be in doubt. The methods are the ones of a response controller and of an `http.Pusher`. */
export const SERVE_MUX_NEVER_SENDS: readonly QuietCallee[] = [
  takes(NET_HTTP, "MaxBytesReader"),
  takes(NET_HTTP, "SetCookie"),
  { ...takes(NET_HTTP, "NewResponseController"), returnsResponse: true },
  { methodName: "SetReadDeadline" },
  { methodName: "SetWriteDeadline" },
  { methodName: "EnableFullDuplex" },
  { methodName: "Push" },
];

/** A Go pack that says how a handler responds, beside the routes it reads. */
export type GoNetHttpPack = GoRoutePack & GoResponsePatterns;

export function goNetHttpFramework(): GoNetHttpPack {
  return {
    name: "go-net-http",
    version: VERSION,
    protocol: "http",
    routes: [
      {
        table: SERVE_MUX_ROUTES,
        sharedRouter: DEFAULT_SERVE_MUX,
        pathSyntax: "serveMux",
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
    terminals: SERVE_MUX_TERMINALS,
    flushes: [{ on: "response", method: "Flush", otherwise: 200 }],
    neverSends: SERVE_MUX_NEVER_SENDS,
  };
}

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-go-net-http",
  sides: [{ semantics: "rest", role: "provider" }],
  dependencies: [],
  shippedWith: "go",
  sourcePattern: /\bhttp\.(?:NewServeMux\(|HandleFunc\(|Handle\(|ServeMux\b)/,
  reads:
    "Routes registered on net/http's `ServeMux` (Go), with the method and wildcards of Go 1.22 patterns. The status is the first `WriteHeader` on the path, or 200, and `http.Error`, `http.NotFound` and `http.Redirect` send their own.",
};

export default goNetHttpFramework;
