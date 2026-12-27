/**
 * Routes registered on an axum `Router`, for the Rust adapter. A router
 * is a chain of calls that starts at `Router::new()`, and each `route` on
 * it has a path and the methods that serve it. A router another one
 * nests or merges is read at that place.
 *
 * axum turns whatever a handler returns into a response, so `responses`
 * says which of its types and functions have a status of their own. The
 * README lists what this pack reads for axum 0.6 to 0.8, and what it
 * leaves out.
 */

import { imported } from "@suss/recognize";

import { AXUM_LAYER_BUILDERS, AXUM_LAYERS } from "./layers.js";

import type {
  RustExtractor,
  RustPack,
  RustResponseWords,
} from "@suss/adapter-rust";
import type {
  EntryPick,
  HandlersRole,
  MountRole,
  RouteTableDeclaration,
  ScopesRole,
  ServesRole,
  WrapsRole,
} from "@suss/extractor";
import type { PackDeclaration } from "@suss/ir-core";

/**
 * What the extraction cache keys this pack's results on. Bump it on any
 * change to the units it finds or what it reads into them.
 */
const VERSION = "4";

const ROUTING = [
  "axum",
  "axum::routing",
  "utoipa_axum::router",
  "aide::axum",
  "aide::axum::routing",
];

const HANDLER: readonly EntryPick[] = [{ at: 0 }];

/** `get(list)`, which serves a method at the path of the `route` it is written in. */
function serves(method: string): ServesRole {
  return {
    role: "serves",
    methods: [method],
    path: { fixed: "scope" },
    handler: { value: HANDLER },
  };
}

/** The method each function of `axum::routing` serves. `utoipa::path` takes the same words. */
const METHODS: Readonly<Record<string, string>> = {
  get: "GET",
  head: "HEAD",
  post: "POST",
  put: "PUT",
  patch: "PATCH",
  delete: "DELETE",
  options: "OPTIONS",
  trace: "TRACE",
  connect: "CONNECT",
  any: "*",
};

/** Each of those functions, with the one that takes a tower service and aide's, which takes a function for the documentation too. */
const SERVES: Readonly<Record<string, ServesRole>> = Object.fromEntries(
  Object.entries(METHODS).flatMap(([name, method]) => [
    [name, serves(method)],
    [`${name}_service`, serves(method)],
    [`${name}_with`, serves(method)],
  ]),
);

const NESTS: MountRole = {
  role: "mount",
  table: [{ at: 1 }],
  at: [{ at: 0 }],
  prefix: "inFront",
};

/** The links that hand the router on and add no route. */
const PASSES = [
  "layer",
  "route_layer",
  "with_state",
  "without_v07_checks",
  "handle_error",
];

/** `layer(auth)`, which runs around the routes the router has so far. */
const LAYER: WrapsRole = {
  role: "wraps",
  wrappers: { from: 0 },
  covers: "earlier",
};

/** `route(path, methods)`, whose second argument lists the methods at the path. */
const ROUTE: ScopesRole = {
  role: "scopes",
  path: [{ at: 0 }],
  noValue: "unreadable",
  children: { in: "chain", at: 1, passes: PASSES },
};

/** The calls on a utoipa-axum or an aide router that are only about its OpenAPI document. */
const DOCUMENT_CALLS = [
  "split_for_parts",
  "into_openapi",
  "to_openapi",
  "get_openapi",
  "get_openapi_mut",
  "finish_api",
  "finish_api_with",
  "api_route_docs",
  "api_route_docs_with",
  "with_path_items",
];

/** `.routes(routes!(list, create))`, whose handlers each have their method and path in a `utoipa::path` attribute. */
const DOCUMENTED: HandlersRole = {
  role: "handlers",
  list: {
    at: 0,
    madeBy: imported({ from: ["utoipa_axum"], named: ["routes"] }),
  },
  decorator: imported({ from: ["utoipa"], named: ["path"] }),
  methods: METHODS,
  several: "method",
  path: [{ keyword: "path" }],
  prefix: { keyword: "context_path" },
};

export const AXUM_ROUTES: RouteTableDeclaration = {
  roots: {
    kinds: { Router: 0, OpenApiRouter: 0, ApiRouter: 0 },
    children: { in: "chain", passes: [...PASSES, ...DOCUMENT_CALLS] },
    in: "file",
    servedBy: {
      methods: [
        "into_make_service",
        "into_make_service_with_connect_info",
        "into_service",
        "as_service",
      ],
      handedTo: [
        {
          call: imported({ from: ["axum"], named: ["serve"] }),
          at: 1,
        },
      ],
    },
  },
  from: ROUTING,
  joins: "nested",
  deploymentBase: true,
  loops: ["for"],
  roles: {
    ...SERVES,
    route: ROUTE,
    api_route: ROUTE,
    api_route_with: ROUTE,
    route_service: {
      role: "serves",
      methods: ["*"],
      path: [{ at: 0 }],
      handler: { value: [{ at: 1 }] },
    },
    nest: NESTS,
    nest_service: NESTS,
    nest_api_service: NESTS,
    merge: { role: "mount", table: [{ at: 0 }], at: [], prefix: "inFront" },
    routes: DOCUMENTED,
    layer: LAYER,
    route_layer: LAYER,
  },
};

/** The modules axum and the http crate export the same type or function from. */
function exportedFrom(modules: readonly string[], name: string): string[] {
  return modules.map((module) => `${module}::${name}`);
}

const RESPONSE = [
  "axum::response",
  "axum_core::response",
  "axum::http",
  "http",
];

export const AXUM_RESPONSES: RustResponseWords = {
  converts: {
    paths: [
      "axum::response::IntoResponse",
      "axum_core::response::IntoResponse",
    ],
    method: "into_response",
  },
  unstated: 200,
  types: [
    {
      paths: [
        "axum::Json",
        "axum::response::Json",
        "axum::extract::Json",
        "axum::json::Json",
      ],
      status: 200,
      body: { at: 0, as: "json" },
    },
    {
      paths: ["axum::response::Html"],
      status: 200,
      body: { at: 0, as: "text" },
    },
    { paths: ["axum::Form", "axum::response::Form"], status: 200 },
    { paths: ["axum::response::Sse", "axum::response::sse::Sse"], status: 200 },
    { paths: ["axum::response::NoContent"], status: 204 },
    {
      paths: ["axum::body::Body", "axum::body::Bytes", "bytes::Bytes"],
      status: 200,
    },
  ],
  makers: [
    { paths: ["axum::response::Redirect::to"], status: 303 },
    { paths: ["axum::response::Redirect::temporary"], status: 307 },
    { paths: ["axum::response::Redirect::permanent"], status: 308 },
    { paths: exportedFrom(RESPONSE, "Response::new"), status: 200 },
  ],
  builders: [
    {
      starts: exportedFrom(RESPONSE, "Response::builder"),
      status: 200,
      setsStatus: "status",
      keeps: ["header", "extension", "version"],
      ends: "body",
    },
  ],
  headers: [
    "axum::http::HeaderMap",
    "http::HeaderMap",
    "axum::response::AppendHeaders",
    "axum::Extension",
    "axum_extra::TypedHeader",
    ...["CookieJar", "SignedCookieJar", "PrivateCookieJar"].flatMap((jar) => [
      `axum_extra::extract::${jar}`,
      `axum_extra::extract::cookie::${jar}`,
    ]),
  ],
  parts: ["headers", "headers_mut", "extensions", "extensions_mut"],
};

/** The paths axum exports an extractor under. */
function extractor(name: string): string[] {
  return [`axum::extract::${name}`, `axum::${name}`];
}

/**
 * What a handler's parameters take from the request, with what axum
 * sends when the request has a value of another type there. A body that
 * isn't JSON at all gets a 400 or a 415, and only a client that sends
 * something other than JSON sees one, so those are left out.
 */
export const AXUM_EXTRACTORS: readonly RustExtractor[] = [
  {
    paths: extractor("Path"),
    role: "pathParams",
    refuses: {
      status: 400,
      when: "the path has a value of another type",
      takesText: true,
    },
  },
  {
    paths: [...extractor("Query"), "axum_extra::extract::Query"],
    role: "queryParams",
    refuses: { status: 400, when: "the query has a value of another type" },
  },
  {
    paths: extractor("Json"),
    role: "requestBody",
    refuses: { status: 422, when: "the body has a value of another type" },
  },
  {
    paths: [...extractor("Form"), "axum_extra::extract::Form"],
    role: "requestBody",
    refuses: {
      status: 422,
      when: "the form has a value of another type",
      // axum reads the form of a GET from its query.
      others: { GET: 400, HEAD: 400 },
    },
  },
  { paths: extractor("Multipart"), role: "requestBody" },
  { paths: ["axum::body::Bytes", "bytes::Bytes"], role: "requestBody" },
  { paths: ["axum::http::HeaderMap", "http::HeaderMap"], role: "headers" },
  {
    paths: ["axum::extract::Request", "axum::http::Request", "http::Request"],
    role: "request",
  },
];

export function axumFramework(): RustPack {
  return {
    name: "axum",
    version: VERSION,
    protocol: "http",
    macros: [{ path: ["serde_json::json", "json"], form: "jsonBody" }],
    receiverInTuple: { split_for_parts: 0 },
    routes: [{ table: AXUM_ROUTES }],
    responses: AXUM_RESPONSES,
    extractors: AXUM_EXTRACTORS,
    layers: {
      kind: "layer",
      listed: AXUM_LAYERS,
      builders: AXUM_LAYER_BUILDERS,
    },
    fallbacks: ["fallback", "fallback_service", "method_not_allowed_fallback"],
    unreadRouters: [
      { from: ["loco_rs::prelude", "loco_rs::controller"], named: ["Routes"] },
    ],
    otherMethods: {
      headOnGet: { library: "axum", versions: ">=0.6.0 <0.9.0" },
    },
  };
}

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-axum",
  sides: [{ semantics: "rest", role: "provider" }],
  dependencies: [{ ecosystem: "crates", name: "axum" }],
  reads:
    "Routes registered on an axum `Router` (Rust), through `nest` and `merge`. The status comes from what the handler returns, through the project's own `IntoResponse` and `From` impls, and from what `Path`, `Query`, `Json` and `Form` send when the request doesn't match.",
};

export default axumFramework;
