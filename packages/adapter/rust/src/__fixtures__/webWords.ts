/** A short version of what axum's pack declares, for the tests of the route and response readers. */

import type { RouteTableDeclaration, ServesRole } from "@suss/extractor";
import type { RustPack } from "../pack.js";
import type { RustResponseWords } from "../values/responses.js";

const serves = (method: string): ServesRole => ({
  role: "serves",
  methods: [method],
  path: { fixed: "scope" },
  handler: { value: [{ at: 0 }] },
});

/** axum's router: its type, its method functions, and how one router goes onto another. */
export const WEB_ROUTER: RouteTableDeclaration = {
  roots: {
    kinds: { Router: 0 },
    children: { in: "chain", passes: ["layer", "with_state"] },
    in: "file",
  },
  from: ["axum", "axum::routing"],
  joins: "nested",
  loops: [],
  roles: {
    route: {
      role: "scopes",
      path: [{ at: 0 }],
      noValue: "unreadable",
      children: { in: "chain", at: 1, passes: ["layer"] },
    },
    get: serves("GET"),
    post: serves("POST"),
    nest: {
      role: "mount",
      table: [{ at: 1 }],
      at: [{ at: 0 }],
      prefix: "inFront",
    },
    merge: { role: "mount", table: [{ at: 0 }], at: [], prefix: "inFront" },
  },
};

export const WEB_RESPONSES: RustResponseWords = {
  converts: {
    paths: ["axum::response::IntoResponse"],
    method: "into_response",
  },
  unstated: 200,
  types: [
    {
      paths: ["axum::Json", "axum::response::Json"],
      status: 200,
      body: { at: 0, as: "json" },
    },
    {
      paths: ["axum::response::Html"],
      status: 200,
      body: { at: 0, as: "text" },
    },
  ],
  makers: [
    { paths: ["axum::response::Redirect::to"], status: 303 },
    { paths: ["axum::response::Redirect::temporary"], status: 307 },
    { paths: ["axum::response::Redirect::permanent"], status: 308 },
    { paths: ["axum::response::Response::new"], status: 200 },
  ],
  builders: [
    {
      starts: [
        "axum::response::Response::builder",
        "axum::http::Response::builder",
      ],
      status: 200,
      setsStatus: "status",
      keeps: ["header", "extension", "version"],
      ends: "body",
    },
  ],
  headers: ["axum::http::HeaderMap", "axum::response::AppendHeaders"],
  parts: ["headers", "headers_mut", "extensions", "extensions_mut"],
};

export const WEB_PACK: RustPack = {
  name: "web",
  protocol: "http",
  routes: [{ table: WEB_ROUTER }],
  responses: WEB_RESPONSES,
  extractors: [
    {
      paths: ["axum::extract::Path"],
      role: "pathParams",
      refuses: { status: 400, when: "the path is wrong", takesText: true },
    },
    {
      paths: ["axum::Json"],
      role: "requestBody",
      refuses: { status: 422, when: "the body is wrong", others: { GET: 400 } },
    },
  ],
  fallbacks: ["fallback"],
  otherMethods: { headOnGet: { library: "axum", versions: ">=0.8.0" } },
};
