import { z } from "zod";

import type {
  DiscoveryPattern,
  PatternPack,
  RouteTableDeclaration,
  RouteUnread,
  ServesRole,
} from "@suss/extractor";
import type { PackDeclaration } from "@suss/ir-core";

/**
 * What the extraction cache keys this pack's results on. Bump it on any
 * change to the units it finds or what it reads into them.
 */
const VERSION = "1";

/**
 * The response helpers moved between packages as Remix became React
 * Router, and projects on every version write the same call. Prefix
 * matching covers sub-paths such as `@remix-run/node/dist/...`, so only
 * the package roots are listed.
 */
const RESPONSE_MODULES = [
  "react-router",
  "react-router-dom",
  "@remix-run/node",
  "@remix-run/cloudflare",
  "@remix-run/deno",
  "@remix-run/server-runtime",
];

/**
 * Status codes for the `http-errors` constructors. A loader that throws
 * through a project helper passes one of these, and the status comes
 * from the argument's class name.
 */
const HTTP_ERRORS_CODES: Record<string, number> = {
  BadRequest: 400,
  Unauthorized: 401,
  PaymentRequired: 402,
  Forbidden: 403,
  NotFound: 404,
  MethodNotAllowed: 405,
  NotAcceptable: 406,
  RequestTimeout: 408,
  Conflict: 409,
  Gone: 410,
  PayloadTooLarge: 413,
  UnsupportedMediaType: 415,
  ImATeapot: 418,
  UnprocessableEntity: 422,
  TooManyRequests: 429,
  InternalServerError: 500,
  NotImplemented: 501,
  BadGateway: 502,
  ServiceUnavailable: 503,
  GatewayTimeout: 504,
};

/**
 * A project on v6 imports the route element and the router factories
 * from `react-router-dom`, and a project on v7 imports them from
 * `react-router`. The declarations are the same in both.
 */
const ROUTER_MODULES = ["react-router", "react-router-dom"];

/**
 * `<Route path element>` and `{ path, element, children }` are one route,
 * as `createRoutesFromElements` makes the one from the other. A
 * navigation is a GET, so the route pairs with a client's GET to the same
 * path.
 */
const ROUTE: ServesRole = {
  role: "serves",
  methods: ["GET"],
  path: [{ key: "path" }],
  index: { key: "index" },
  handler: { value: [{ key: "element" }] },
  children: [{ in: "elements" }, { in: "list", pick: { key: "children" } }],
};

/**
 * Routes the app declares in its own code, as nested `Route` elements or
 * as the same keys in objects passed to `createBrowserRouter`. The README
 * describes how nested and index routes build their paths.
 */
export const REACT_ROUTER_ROUTES: RouteTableDeclaration = {
  roots: {
    kinds: { createBrowserRouter: 0 },
    children: { in: "list", pick: { at: 0 } },
    in: "file",
    elements: true,
  },
  roles: { Route: ROUTE },
  objects: "Route",
  from: ROUTER_MODULES,
  absolutePaths: "standAlone",
  elementLists: ["createRoutesFromElements"],
  loops: [],
};

/** Why a route element or a route object claims no route, said to whoever reads the unit. */
export const JSX_ROUTE_UNREAD: Readonly<Record<RouteUnread, string>> = {
  pathUnread:
    "The path this route declares is not written as a string literal, so this route has no path and doesn't pair with anything",
  prefixUnread:
    "A route this one is nested under declares its path as something other than a string literal, so this route has no full path and doesn't pair with anything",
  spread:
    "A spread stands in for routes declared elsewhere in this array, and they are not read here, so none of them has a path here",
  notAnEntry:
    "This route is built by a call rather than written out where the router is created, so none of it is read and it has no path here",
  rootListUnread:
    "The routes this router is created from are not written as an array literal within reach, so none of them are read here",
  listUnread:
    "The routes nested under this one are not written as an array literal within reach, so none of them are read here",
};

/**
 * Each route is a unit on the component its element renders. Every name
 * the table matches comes from the router, so it needs the router import.
 */
const ROUTES: DiscoveryPattern = {
  kind: "component",
  match: {
    type: "routeTable",
    table: REACT_ROUTER_ROUTES,
    through: "element",
    unread: JSX_ROUTE_UNREAD,
  },
  requiresImport: ROUTER_MODULES,
};

/**
 * The CLI checks a `-f react-router=config.json` file against this schema
 * before it calls the factory.
 */
export const optionsSchema = z
  .object({
    /**
     * Helpers this project throws HTTP errors through, as in
     * `throw myHelper(new HttpError.NotFound(), body)`. React Router has
     * no such helper, so the list is empty by default, and the pack never
     * matches a call on a name another codebase happened to use. The
     * status comes from the class name of the thrown argument, looked up
     * in the `http-errors` constructors.
     */
    errorHelpers: z.array(z.string()).optional(),
  })
  .strict();

export type ReactRouterPackOptions = z.infer<typeof optionsSchema>;

export function reactRouterFramework(
  options: ReactRouterPackOptions = {},
): PatternPack {
  return {
    name: "react-router",
    version: VERSION,
    protocol: "http",
    languages: ["typescript", "javascript"],

    discovery: [
      {
        kind: "loader",
        // The README explains why no route comes from the file name.
        match: { type: "namedExport", names: ["loader"] },
        // Route files often re-export `loader` and `action` from modules
        // that never import the router. The match reads only named
        // exports, so running it on every file costs little.
        requiresImport: [],
      },
      {
        kind: "action",
        match: { type: "namedExport", names: ["action"] },
        requiresImport: [],
      },
      {
        kind: "component",
        match: { type: "namedExport", names: ["default"] },
        requiresImport: [],
      },
      ROUTES,
    ],

    terminals: [
      {
        // json(data, init?), for example `return json({ user })`
        kind: "response",
        match: {
          type: "functionCall",
          functionName: "json",
          // A project helper with the same name may order its arguments
          // differently, so only the router's own helpers match.
          requiresImport: RESPONSE_MODULES,
        },
        extraction: {
          body: { from: "argument", position: 0 },
          defaultStatusCode: 200,
        },
      },
      {
        // data(value, init?), React Router v7's replacement for json()
        kind: "response",
        match: {
          type: "functionCall",
          functionName: "data",
          requiresImport: RESPONSE_MODULES,
        },
        extraction: {
          body: { from: "argument", position: 0 },
          defaultStatusCode: 200,
        },
      },
      {
        // redirect(url, status?), for example `return redirect("/login")`
        kind: "response",
        match: {
          type: "functionCall",
          functionName: "redirect",
          requiresImport: RESPONSE_MODULES,
        },
        extraction: {
          statusCode: { from: "argument", position: 1 },
          defaultStatusCode: 302,
        },
      },
      {
        // The route gives the URL and the returned JSX gives what that
        // URL renders, so a routed component records both.
        kind: "render",
        match: { type: "jsxReturn" },
        extraction: {},
      },
      {
        // A loader can return plain data without a helper.
        kind: "return",
        match: { type: "returnShape" },
        extraction: {
          body: { from: "argument", position: 0 },
        },
      },
      // The status is in the class name of the helper's argument, so it is
      // read through `argumentConstructor`.
      ...(options.errorHelpers ?? []).map((helper) => ({
        kind: "throw" as const,
        match: {
          type: "throwExpression" as const,
          constructorPattern: helper,
        },
        extraction: {
          statusCode: {
            from: "argumentConstructor" as const,
            position: 0,
            codes: HTTP_ERRORS_CODES,
          },
          body: { from: "argument" as const, position: 1 },
        },
        // The router turns the thrown error's status into the wire response.
        producesResponse: true,
      })),
    ],

    inputMapping: {
      type: "objectParam",
      knownProperties: {
        request: "request",
        params: "pathParams",
        context: "context",
      },
    },

    // `matchPath` compares a pattern with a path and changes neither.
    words: {
      leavesArgumentsAlone: ROUTER_MODULES.map((module) => ({
        module,
        name: "matchPath",
      })),
    },
  };
}

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-react-router",
  sides: [{ semantics: "rest", role: "provider" }],
  dependencies: [
    { ecosystem: "npm", name: "react-router" },
    { ecosystem: "npm", name: "react-router-dom" },
  ],
  // Every page with a link imports the library, and only these serve.
  servesWhen:
    /\bexport\s+(?:async\s+)?(?:function|const)\s+(?:loader|action)\b/,
  reads: "React Router loaders, actions and routes.",
};

export default reactRouterFramework;
