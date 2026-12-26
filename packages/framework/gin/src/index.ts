/**
 * Routes registered on [Gin](https://gin-gonic.com/)'s `Engine` and
 * `RouterGroup`, for the Go adapter. An engine is found by the call that
 * built it, `gin.Default()`, `gin.New()`, or `new(gin.Engine)`. Each verb
 * method, `Any`, `Handle`, and `Match` registers a route whose handler is
 * the last argument and whose earlier handler arguments run as middleware
 * before it, and each call returns its router so chained registrations stay
 * on the same group.
 *
 * A Gin handler takes one `*gin.Context` and writes its status and body
 * through methods on that context (`c.JSON(201, order)`,
 * `c.AbortWithStatusJSON(401, err)`, `c.String(200, "ok")`), or sets the
 * status with `c.Status(204)` before returning. When a path finishes
 * without calling a response method, Gin sends the last `c.Status` written
 * on that path, or 200. The README lists what this pack reads and where it
 * stops.
 */

import type {
  FillingMethod,
  GoResponsePatterns,
  GoRoutePack,
} from "@suss/adapter-go";
import type {
  InputMappingPattern,
  RouteTableDeclaration,
  ServesRole,
  StatusFrom,
  StatusWritePattern,
  TerminalExtraction,
  TerminalPattern,
} from "@suss/extractor";
import type { PackDeclaration } from "@suss/ir-core";

/**
 * What the extraction cache keys this pack's results on. Bump it on any
 * change to the units it finds or what it reads into them.
 */
const VERSION = "1";

const GIN = "github.com/gin-gonic/gin";
const CONTEXT_PKG = "context";
const NET_HTTP = "net/http";

/** Methods on `*gin.Engine` that start an HTTP server serving that engine. */
export const GIN_STARTS_SERVER = [
  "Run",
  "RunTLS",
  "RunUnix",
  "RunFd",
  "RunListener",
] as const;

/** A verb call whose handler is the last argument, after any per-route middleware, and which returns its router. */
function verbRoute(method: string): ServesRole {
  return {
    role: "serves",
    returnsRouter: true,
    methods: [method],
    path: [{ at: 0 }],
    handler: { value: [{ last: true }] },
  };
}

/** `r.Handle(httpMethod, path, handlers...)` and `r.Match(methods, path, handlers...)`. */
const PICKED_METHODS_ROUTE: ServesRole = {
  role: "serves",
  returnsRouter: true,
  methods: { pick: { at: 0 } },
  path: [{ at: 1 }],
  handler: { value: [{ last: true }] },
};

export const GIN_ROUTES: RouteTableDeclaration = {
  roots: {
    // `new(gin.Engine)` builds an `Engine` alongside `gin.Default()` and `gin.New()`.
    kinds: { Default: 0, New: 0, Engine: 0 },
    children: { in: "receiver" },
    in: "file",
  },
  from: [GIN],
  joins: "cleaned",
  deploymentBase: true,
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
    GET: verbRoute("GET"),
    POST: verbRoute("POST"),
    PUT: verbRoute("PUT"),
    DELETE: verbRoute("DELETE"),
    PATCH: verbRoute("PATCH"),
    HEAD: verbRoute("HEAD"),
    OPTIONS: verbRoute("OPTIONS"),
    Any: verbRoute("*"),
    Handle: PICKED_METHODS_ROUTE,
    Match: PICKED_METHODS_ROUTE,
  },
};

/** `func(c *gin.Context)`. */
const HANDLER_PARAMETERS: InputMappingPattern = {
  type: "positionalParams",
  params: [{ position: 0, role: "context" }],
};

/**
 * Gin's `c.Status(code)` overwrites the pending status on `c.Writer` until
 * headers are flushed, and Gin sends 200 when a handler finishes without
 * setting one.
 */
const LAST_STATUS: StatusFrom = {
  earlier: { method: "Status", at: 0, on: "context", keeps: "last" },
  otherwise: 200,
};

/** A `gin.Context` method that writes both a status at argument 0 and a serialized body at argument 1. */
function contextBodyResponse(method: string): TerminalPattern {
  return {
    kind: "response",
    match: {
      type: "parameterMethodCall",
      parameterRole: "context",
      methodChain: [method],
    },
    extraction: {
      statusCode: { from: "argument", position: 0 },
      body: { from: "argument", position: 1 },
    },
  };
}

/** A `gin.Context` method that sends the status at argument 0 without a structured body at argument 1. */
function contextStatusResponse(method: string): TerminalPattern {
  return {
    kind: "response",
    match: {
      type: "parameterMethodCall",
      parameterRole: "context",
      methodChain: [method],
    },
    extraction: {
      statusCode: { from: "argument", position: 0 },
    },
  };
}

/** A `gin.Context` method that sends a file or stream using the status set earlier on the path, or 200. */
function contextStreamResponse(method: string): TerminalPattern {
  return {
    kind: "response",
    match: {
      type: "parameterMethodCall",
      parameterRole: "context",
      methodChain: [method],
    },
    extraction: {},
    statusFrom: LAST_STATUS,
  };
}

/** A `net/http` helper called directly with `c.Writer`. */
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

/** A method on `c.Writer` (`gin.ResponseWriter`) that flushes headers and sends a body or status. */
function writerMethodResponse(method: string): TerminalPattern {
  return {
    kind: "response",
    match: {
      type: "parameterMethodCall",
      parameterRole: "context",
      parameterProperty: "Writer",
      methodChain: [method],
    },
    extraction: {},
    statusFrom: LAST_STATUS,
  };
}

/** A standard-library writer function passed `c.Writer`, such as `json.NewEncoder(c.Writer)` or `io.Copy(c.Writer, src)`. */
function writesToWriter(module: string, functionName: string): TerminalPattern {
  return {
    kind: "response",
    match: {
      type: "parameterArgumentCall",
      parameterRole: "context",
      parameterProperty: "Writer",
      callee: { functionName, requiresImport: [module] },
    },
    extraction: {},
    statusFrom: LAST_STATUS,
  };
}

const BODY_METHODS = [
  "JSON",
  "IndentedJSON",
  "SecureJSON",
  "JSONP",
  "AsciiJSON",
  "PureJSON",
  "AbortWithStatusJSON",
  "AbortWithStatusPureJSON",
  "XML",
  "YAML",
  "TOML",
  "ProtoBuf",
  "BSON",
] as const;

const STATUS_METHODS = [
  "String",
  "HTML",
  "Data",
  "DataFromReader",
  "Render",
  "Negotiate",
  "Redirect",
  "AbortWithStatus",
  "AbortWithError",
] as const;

const STREAM_METHODS = [
  "File",
  "FileFromFS",
  "FileAttachment",
  "SSEvent",
  "Stream",
] as const;

const WRITER_METHODS = [
  "Write",
  "WriteString",
  "WriteHeaderNow",
  "Flush",
] as const;

export const GIN_TERMINALS: readonly TerminalPattern[] = [
  ...BODY_METHODS.map(contextBodyResponse),
  ...STATUS_METHODS.map(contextStatusResponse),
  ...STREAM_METHODS.map(contextStreamResponse),
  ...WRITER_METHODS.map(writerMethodResponse),
  writesToWriter("encoding/json", "NewEncoder"),
  writesToWriter("fmt", "Fprint"),
  writesToWriter("fmt", "Fprintf"),
  writesToWriter("fmt", "Fprintln"),
  writesToWriter("io", "WriteString"),
  writesToWriter("io", "Copy"),
  writesToWriter("io", "CopyBuffer"),
  writesToWriter("io", "CopyN"),
  netHttpResponse("Error", {
    statusCode: { from: "argument", position: 2 },
    body: { from: "argument", position: 1 },
  }),
  netHttpResponse("NotFound", { defaultStatusCode: 404 }),
  netHttpResponse("Redirect", {
    statusCode: { from: "argument", position: 3 },
  }),
  // A handler that returns after `c.Status(204)` or without writing a body still sends a response.
  ...(["returnStatement", "functionFallthrough"] as const).map(
    (type): TerminalPattern => ({
      kind: "response",
      match: { type },
      extraction: {},
      statusFrom: LAST_STATUS,
    }),
  ),
];

export const GIN_STATUS_WRITES: readonly StatusWritePattern[] = [
  {
    type: "parameterMethodCall",
    parameterRole: "context",
    parameterProperty: "Writer",
    method: "WriteHeader",
    statusArgument: 0,
  },
];

const MUST_BIND_METHODS = [
  "Bind",
  "BindJSON",
  "BindXML",
  "BindQuery",
  "BindYAML",
  "BindTOML",
  "BindHeader",
  "BindUri",
  "BindPlain",
  "MustBindWith",
] as const;

/**
 * Enforcing `Bind*` methods (without `Should`) and `MustBindWith` call
 * `c.AbortWithError(400, err)` when binding fails, flushing 400 to `c.Writer`
 * before returning the non-nil error.
 */
export const GIN_SENDS_ON_ERROR: NonNullable<
  GoResponsePatterns["sendsOnError"]
> = MUST_BIND_METHODS.map((method) => ({
  on: "context",
  method,
  status: 400,
}));

export const GIN_FLUSHES: NonNullable<GoResponsePatterns["flushes"]> = [
  { on: "context", method: "Flush", otherwise: 200 },
];

/**
 * Standard-library calls that take `*gin.Context` (as a `context.Context`) or
 * an `http.ResponseWriter` in a helper and never send a response.
 */
export const GIN_NEVER_SENDS: NonNullable<GoResponsePatterns["neverSends"]> = [
  { functionName: "WithCancel", requiresImport: [CONTEXT_PKG] },
  { functionName: "WithCancelCause", requiresImport: [CONTEXT_PKG] },
  { functionName: "WithDeadline", requiresImport: [CONTEXT_PKG] },
  { functionName: "WithDeadlineCause", requiresImport: [CONTEXT_PKG] },
  { functionName: "WithTimeout", requiresImport: [CONTEXT_PKG] },
  { functionName: "WithTimeoutCause", requiresImport: [CONTEXT_PKG] },
  { functionName: "WithValue", requiresImport: [CONTEXT_PKG] },
  { functionName: "WithoutCancel", requiresImport: [CONTEXT_PKG] },
  { functionName: "NewRequestWithContext", requiresImport: [NET_HTTP] },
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

const BIND_METHODS = [
  "BindJSON",
  "ShouldBindJSON",
  "ShouldBindBodyWithJSON",
] as const;

/** `gin.Context` methods that decode a JSON request body into their first pointer argument. */
export const GIN_BINDERS: readonly FillingMethod[] = BIND_METHODS.map(
  (method): FillingMethod => ({
    codec: "json",
    on: { origin: "typed", importedFrom: [GIN], named: ["Context"] },
    method,
    into: 0,
  }),
);

/** A Go pack that declares Gin's routes, response terminals, and request-body binders. */
export type GoGinPack = GoRoutePack &
  GoResponsePatterns & {
    readonly binders: readonly FillingMethod[];
  };

export function ginFramework(): GoGinPack {
  return {
    name: "gin",
    version: VERSION,
    protocol: "http",
    routes: [
      {
        table: GIN_ROUTES,
        startsServer: GIN_STARTS_SERVER,
        pathSyntax: "colons",
        inputMapping: HANDLER_PARAMETERS,
        wrapperForm: "handler",
        handlerType: {
          importedFrom: [GIN],
          named: ["HandlerFunc", "Engine"],
          takes: ["Context"],
        },
        handlerPasses: {
          importedFrom: [GIN, NET_HTTP],
          named: ["WrapF", "WrapH", "HandlerFunc"],
        },
        servedThrough: "ServeHTTP",
      },
    ],
    servedBeside: {
      fallbacks: ["NoRoute"],
      statics: {
        Static: { at: 0 },
        StaticFS: { at: 0 },
        StaticFile: { at: 0, exact: true },
        StaticFileFS: { at: 0, exact: true },
      },
    },
    terminals: GIN_TERMINALS,
    statusWrites: GIN_STATUS_WRITES,
    sendsOnError: GIN_SENDS_ON_ERROR,
    contextRole: { role: "context", knownTo: ["gin", "otelgin"] },
    flushes: GIN_FLUSHES,
    // The `AbortWith` methods send too, and a sent response ends the path anyway.
    stopsChain: [{ on: "context", method: "Abort" }],
    neverSends: GIN_NEVER_SENDS,
    binders: GIN_BINDERS,
  };
}

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-gin",
  sides: [{ semantics: "rest", role: "provider" }],
  dependencies: [{ ecosystem: "go", name: GIN }],
  reads:
    "Gin routes on `gin.Default()` and `gin.New()` (Go), groups, `Use` and per-route middleware, and responses sent through `*gin.Context`.",
};

export default ginFramework;
