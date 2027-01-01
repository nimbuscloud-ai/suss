import { z } from "zod";

import {
  httpRouteDiscovery,
  routeHelperIndex,
  wrapperDiscovery,
} from "@suss/extractor";
import {
  nodeContentTypeWrites,
  nodeResponseTerminals,
  nodeStatusWrites,
} from "@suss/runtime-node";

import { EXPRESS_MIDDLEWARE } from "./libraryMiddleware.js";
import { PACKAGES } from "./packages.js";

import type {
  ContentTypeWritePattern,
  ParameterAddress,
  PatternPack,
  ServedBesideDeclaration,
  StatusWritePattern,
  TerminalMatch,
  TerminalPattern,
} from "@suss/extractor";
import type { PackDeclaration } from "@suss/ir-core";

export { EXPRESS_MIDDLEWARE };

// Express accepts every verb in the `methods` package. This list has the
// ones projects use, and `router.search` turns up in batch-read APIs.
const METHODS = [
  ".get",
  ".post",
  ".put",
  ".delete",
  ".patch",
  ".head",
  ".options",
  ".search",
  ".all",
];

// Routes go on `Router()` or on what the package's default export makes. A
// function the app is passed to often types its parameter `Express` or
// `Application`, and what it registers there goes on the app too.
const ROUTABLES = ["Router", "default", "Express", "Application"];

// These methods return `res`, so `res.set(...).status(404).json(body)`
// sends the same response as it would without the header call.
const HEADER_SETTERS = [
  "set",
  "header",
  "type",
  "contentType",
  "location",
  "cookie",
  "clearCookie",
  "append",
  "vary",
  "links",
  "attachment",
];

function responseChain(
  response: ParameterAddress,
  ...methodChain: string[]
): TerminalMatch {
  return {
    type: "parameterMethodCall",
    ...response,
    methodChain,
    passThroughMethods: HEADER_SETTERS,
  };
}

// An Express handler gets the response object second.
const RES: ParameterAddress = { parameterPosition: 1 };

/**
 * What a handler sends through Express's response object. Nest on
 * Express hands a handler the same object through `@Res()`, so its pack
 * reads these at the parameter with that role.
 */
export function expressResponseTerminals(
  response: ParameterAddress,
): TerminalPattern[] {
  return [
    {
      // res.status(N).json(body)
      kind: "response",
      match: responseChain(response, "status", "json"),
      extraction: {
        statusCode: { from: "argument", position: 0 },
        body: { from: "argument", position: 0 },
      },
    },
    {
      // res.json(body): the status set before it, or 200
      kind: "response",
      match: responseChain(response, "json"),
      extraction: {
        body: { from: "argument", position: 0 },
        defaultStatusCode: 200,
        sendsWrittenStatus: true,
      },
    },
    {
      // res.status(N).send(body)
      kind: "response",
      match: responseChain(response, "status", "send"),
      extraction: {
        statusCode: { from: "argument", position: 0 },
        body: { from: "argument", position: 0 },
      },
    },
    {
      // res.send(body): the status set before it, or 200
      kind: "response",
      match: responseChain(response, "send"),
      extraction: {
        body: { from: "argument", position: 0 },
        defaultStatusCode: 200,
        sendsWrittenStatus: true,
      },
    },
    {
      // res.status(N).end(): a status with no body, 204 most often
      kind: "response",
      match: responseChain(response, "status", "end"),
      extraction: {
        statusCode: { from: "argument", position: 0 },
        body: { from: "argument", position: 0 },
      },
    },
    {
      // res.sendStatus(N): sends status code with status text as body
      kind: "response",
      match: responseChain(response, "sendStatus"),
      extraction: {
        statusCode: { from: "argument", position: 0 },
      },
    },
    {
      // res.redirect(url) or res.redirect(status, url)
      // Arg 0 is a status code only in the 2-arg form; minArgs prevents
      // extracting the URL string as a status code in the 1-arg form.
      kind: "response",
      match: responseChain(response, "redirect"),
      extraction: {
        statusCode: { from: "argument", position: 0, minArgs: 2 },
        defaultStatusCode: 302,
      },
    },
    // Express's response is Node's, so `res.end()` and a stream piped
    // into it send it.
    ...nodeResponseTerminals(response, { passThroughMethods: HEADER_SETTERS }),
  ];
}

/**
 * A handler can set the status on a line of its own and send the
 * response after it. `res.redirect(url)` writes 302 over it.
 */
export function expressStatusWrites(
  response: ParameterAddress,
): StatusWritePattern[] {
  return [
    {
      type: "parameterMethodCall",
      ...response,
      method: "status",
      statusArgument: 0,
      passThroughMethods: HEADER_SETTERS,
    },
    ...nodeStatusWrites(response),
  ];
}

/** The calls on Express's response that set `Content-Type`. */
export function expressContentTypeWrites(
  response: ParameterAddress,
): ContentTypeWritePattern[] {
  const passThroughMethods = [...HEADER_SETTERS, "status"];
  return [
    {
      type: "parameterMethodCall",
      ...response,
      method: "type",
      mimeArgument: 0,
      shorthands: ["json"],
      passThroughMethods,
    },
    {
      type: "parameterMethodCall",
      ...response,
      method: "contentType",
      mimeArgument: 0,
      shorthands: ["json"],
      passThroughMethods,
    },
    {
      type: "parameterMethodCall",
      ...response,
      method: "set",
      nameArgument: 0,
      valueArgument: 1,
      headersArgument: 0,
      passThroughMethods,
    },
    {
      type: "parameterMethodCall",
      ...response,
      method: "header",
      nameArgument: 0,
      valueArgument: 1,
      headersArgument: 0,
      passThroughMethods,
    },
    ...nodeContentTypeWrites(response, { passThroughMethods }),
  ];
}

/**
 * The libraries whose middleware serves requests of its own when it is
 * mounted: a static file server, or a proxy to another service. A mount
 * of anything else the pack does not read covers its prefix too, since
 * it may be a router whose routes suss did not see.
 */
const SERVED_BESIDE: ServedBesideDeclaration = {
  // Settings, lifecycle and lookups. `param` runs only for a route that
  // matched, so it cannot serve a path no route serves.
  inert: [
    "listen",
    "set",
    "enable",
    "disable",
    "engine",
    "locals",
    "param",
    "on",
    "render",
  ],
  // An HTTP server and a test client serve the app with the routes it has.
  runners: [
    {
      origin: "imported",
      importedFrom: ["http", "node:http", "https", "node:https"],
      named: ["createServer"],
    },
    { origin: "imported", importedFrom: ["supertest"], named: ["default"] },
  ],
  servingCalls: [
    { module: "express", names: ["static"], by: "static" },
    { module: "serve-static", names: ["default"], by: "static" },
    { module: "express-static-gzip", names: ["default"], by: "static" },
    { module: "sirv", names: ["default"], by: "static" },
    {
      module: "http-proxy-middleware",
      names: ["createProxyMiddleware", "legacyCreateProxyMiddleware"],
      by: "proxy",
    },
    { module: "express-http-proxy", names: ["default"], by: "proxy" },
    // Sends a 204 for every OPTIONS request, whether or not a route is there.
    {
      module: "cors",
      names: ["default"],
      by: "middleware",
      methods: ["OPTIONS"],
    },
  ],
  packages: PACKAGES,
  // Express calls a GET handler for HEAD, and responds to OPTIONS with the
  // methods a path has when no handler there does.
  otherMethods: {
    headOnGet: { library: "express", versions: ">=4.0.0 <6.0.0" },
    optionsOnRoutes: { library: "express", versions: ">=4.0.0 <6.0.0" },
  },
};

/** The express pack takes no options, so the CLI refuses any key. */
export const optionsSchema = z.object({}).strict();

export type ExpressPackOptions = z.infer<typeof optionsSchema>;

export function expressFramework(
  _options: ExpressPackOptions = {},
): PatternPack {
  return {
    name: "express",
    protocol: "http",
    languages: ["typescript", "javascript"],
    routesInOrder: true,
    servedBeside: SERVED_BESIDE,

    // Express 4 drops a promise a handler returns, so an async route's
    // throw reaches an error handler only through a patch or a wrapper.
    asyncRejections: {
      package: "express",
      handledFrom: 5,
      patchedBy: ["express-async-errors"],
      handedOnBy: [{ module: "express-async-handler", name: "default" }],
      continuationParam: 2,
    },
    transparentWrappers: [
      { module: "express-async-handler", name: "default", argument: 0 },
    ],
    libraryWrappers: EXPRESS_MIDDLEWARE,

    // An app or a router can be mounted with `app.use(prefix, router)`. A
    // route on a mounted router is summarized with the mount's prefix in
    // front of its path.
    discovery: [
      ...httpRouteDiscovery({
        importModule: "express",
        importNames: ROUTABLES,
        methods: METHODS,
        mount: {
          method: "use",
          prefixPosition: 0,
          targetPosition: 1,
          servesOnlyMounted: ["Router"],
          slashBefore: "wildcard",
        },
      }),
      // `app.use(path?, ...fns)` registers middleware, or an error handler for
      // a four-argument function. Middleware runs for the routes registered
      // after it, and an error handler for the routes registered before it.
      ...wrapperDiscovery({
        importModule: "express",
        importNames: ROUTABLES,
        wraps: [
          {
            method: "use",
            targetPosition: 0,
            continuationParam: 2,
            variadic: { pathCovers: "everythingBelow" },
            runs: "inOrder",
          },
          {
            method: "use",
            targetPosition: 0,
            continuationParam: 3,
            throwParam: 0,
            arity: 4,
            variadic: { pathCovers: "everythingBelow" },
            runs: "inOrder",
          },
        ],
      }),
    ],

    // A route a project helper registers is read from the helper's own
    // body, before extraction, and expanded at each call site.
    projectHelpers: routeHelperIndex({
      importModule: "express",
      importNames: ROUTABLES,
      methods: METHODS,
    }),

    terminals: [
      ...expressResponseTerminals(RES),
      {
        // Express's own error handler sends a thrown error's `status`, else
        // its `statusCode`, else 500, when the app's handlers pass it on.
        kind: "throw",
        match: { type: "throwExpression" },
        extraction: {},
        thrownStatusFields: ["status", "statusCode"],
        thrownStatusFallback: 500,
      },
    ],

    statusWrites: expressStatusWrites(RES),
    contentTypeWrites: expressContentTypeWrites(RES),

    inputMapping: {
      type: "positionalParams",
      params: [
        { position: 0, role: "request" },
        { position: 1, role: "response" },
        { position: 2, role: "next" },
      ],
    },

    // Express puts all four parts on the request object, and a handler
    // reads a field of each by name.
    requestSpelling: {
      headers: { path: ["request", "headers"], saysWhichField: true },
      query: { path: ["request", "query"], saysWhichField: true },
      params: { path: ["request", "params"], saysWhichField: true },
      body: { path: ["request", "body"], saysWhichField: true },
    },
    requestMethod: [["request", "method"]],
  };
}

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-express",
  sides: [{ semantics: "rest", role: "provider" }],
  dependencies: [{ ecosystem: "npm", name: "express" }],
  reads: "Express handlers.",
};

export default expressFramework;
