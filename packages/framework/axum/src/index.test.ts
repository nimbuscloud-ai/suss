/**
 * The pack over axum programs. The routes and statuses in the first two
 * tests are what running axum 0.6, 0.7 and 0.8 sent for the same
 * routers, and one test covers the way 0.6 and 0.7 write a parameter.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { discoverRustProject, extractRustProject } from "@suss/adapter-rust";
import {
  bindingIs,
  readRefusedInputs,
  readServedBesideMetadata,
  readWrapperMetadata,
} from "@suss/behavioral-ir";

import { axumFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const MANIFEST = [
  "[package]",
  'name = "app"',
  'version = "0.1.0"',
  'edition = "2021"',
  "[dependencies]",
  'axum = "0.8"',
  'serde = "1"',
  'serde_json = "1"',
  'sqlx = "0.8"',
  'tower = "0.5"',
  'tower-http = "0.6"',
  'utoipa = "5"',
  'utoipa-axum = "0.2"',
  'aide = "0.15"',
  'loco-rs = "0.16"',
  "",
].join("\n");

const USES = [
  "use axum::{Json, Router, extract::{Form, Path, Query, State}, http::StatusCode};",
  "use axum::response::{IntoResponse, Response};",
  "use axum::routing::{any, delete, get, post};",
];

const summariesOf = async (
  ...files: readonly (readonly string[])[]
): Promise<BehavioralSummary[]> => (await extracted(...files)).summaries;

async function extracted(
  ...files: readonly (readonly string[])[]
): ReturnType<typeof extractRustProject> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-axum-"));
  roots.push(root);
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "Cargo.toml"), MANIFEST);
  files.forEach((lines, at) => {
    fs.writeFileSync(
      path.join(root, "src", at === 0 ? "main.rs" : `part${at}.rs`),
      [...USES, ...lines, ""].join("\n"),
    );
  });
  return extractRustProject({
    project: discoverRustProject(root),
    packs: [axumFramework()],
  });
}

/** A route as its method and path, with a `?` for one that has none. */
function routeOf({ identity }: BehavioralSummary): string {
  const binding = identity.boundaryBinding;
  return binding !== null && bindingIs(binding, "rest")
    ? `${binding.semantics.method ?? "?"} ${binding.semantics.path ?? "?"}`
    : "no route";
}

/** Each route with the function that serves it. */
function routes(summaries: readonly BehavioralSummary[]): string[] {
  return summaries.map((one) => `${routeOf(one)} ${one.identity.name}`);
}

/** The statuses of a route, each once, in the order its branches send them. */
function statuses({ transitions }: BehavioralSummary): (number | string)[] {
  const sent = transitions.flatMap(({ output }) =>
    output.type === "response"
      ? [
          output.statusCode?.type === "literal"
            ? Number(output.statusCode.value)
            : "?",
        ]
      : [],
  );
  return [...new Set(sent)];
}

function sentBy(
  summaries: readonly BehavioralSummary[],
): Record<string, (number | string)[]> {
  return Object.fromEntries(
    summaries.map((one) => [routeOf(one), statuses(one)]),
  );
}

/** The layers each route says run around it, outermost first: the statuses one may send, or `?` for one suss didn't read. */
function layers(
  summaries: readonly BehavioralSummary[],
): Record<string, string[]> {
  return Object.fromEntries(
    summaries.map((one) => [
      routeOf(one),
      (readWrapperMetadata(one)?.applied ?? []).map(
        ({ name, library }) =>
          `${name} ${library?.mayAlso?.statuses?.join() ?? "?"}`,
      ),
    ]),
  );
}

const LAYER_USES = [
  "use axum::{extract::{DefaultBodyLimit, Request}, middleware::{self, from_fn, Next}, Extension};",
  "use tower::ServiceBuilder;",
  "use tower_http::{cors::CorsLayer, limit::RequestBodyLimitLayer, timeout::TimeoutLayer, trace::TraceLayer};",
  "async fn auth(request: Request, next: Next) -> Response { next.run(request).await }",
];

const HANDLERS = ["at", "list", "show", "create", "remove"].map(
  (name) => `async fn ${name}() {}`,
);

describe("the routes of an axum router", () => {
  it("are at the paths axum serves them, through nest and merge", async () => {
    const found = await summariesOf([
      ...HANDLERS,
      "fn orders() -> Router {",
      "    Router::new()",
      '        .route("/", get(list).post(create))',
      '        .route("/open/", get(list))',
      '        .route("/{id}", get(show).delete(remove))',
      "}",
      "fn slashed() -> Router {",
      '    Router::new().route("/", get(list)).route("/open", get(show))',
      "}",
      "fn app() -> Router {",
      '    let inner = Router::new().route("/", get(at)).route("/c", get(at));',
      "    Router::new()",
      '        .route("/any", any(at))',
      '        .route("/files/{*rest}", get(at))',
      '        .nest("/orders", orders())',
      '        .nest("/late/", slashed())',
      '        .nest("/teams/{team}", Router::new().route("/open", get(at)))',
      '        .nest("/a", Router::new().nest("/b", inner))',
      '        .merge(Router::new().route("/y", post(at)))',
      "}",
    ]);

    expect(routes(found).sort()).toEqual([
      "* /any at",
      "DELETE /orders/{id} remove",
      "GET /a/b at",
      "GET /a/b/c at",
      "GET /files/{rest+} at",
      "GET /late/ list",
      "GET /late/open show",
      "GET /orders list",
      "GET /orders/open/ list",
      "GET /orders/{id} show",
      "GET /teams/{team}/open at",
      "POST /orders create",
      "POST /y at",
    ]);
  });

  it("include the ones added to a router another function returns, or is given", async () => {
    const found = await summariesOf([
      ...HANDLERS,
      'fn base() -> Router { Router::new().route("/health", get(at)) }',
      "fn with_orders(router: Router) -> Router {",
      '    router.route("/orders", get(list))',
      "}",
      "fn app() -> Router {",
      '    let app = with_orders(base().route("/any", any(at)));',
      '    app.route("/late", get(show))',
      "}",
    ]);

    expect(routes(found).sort()).toEqual([
      "* /any at",
      "GET /health at",
      "GET /late show",
      "GET /orders list",
    ]);
  });

  it.each([
    [
      "a block with one value for each build",
      "",
      '{ #[cfg(feature = "x")] { one() } #[cfg(not(feature = "x"))] two() }',
      ["GET /api/one list", "GET /api/two create"],
    ],
    [
      "the parts of a tuple such a block gives",
      'fn both() -> Router { let (a, b) = { #[cfg(feature = "x")] { (one(), two()) } #[cfg(not(feature = "x"))] { (Router::new(), Router::new()) } }; Router::new().nest("/a", a).nest("/b", b) }',
      "both()",
      ["GET /api/a/one list", "GET /api/b/two create"],
    ],
    [
      "an if",
      "",
      "if flag { one() } else { two() }",
      ["GET /api/one list", "GET /api/two create"],
    ],
    [
      "a function that returns early, with links after the call",
      'fn early() -> Router { let router = Router::new(); if flag { return router.nest("/early", one()); } router }',
      "early().layer(cors()).merge(two())",
      ["GET /api/early/one list", "GET /api/two create"],
    ],
    [
      "two functions of one name, with a route after the call",
      '#[cfg(feature = "x")]\nfn either() -> Router { one() }\n#[cfg(not(feature = "x"))]\nfn either() -> Router { two() }',
      'either().route("/three", get(create))',
      ["GET /api/one list", "GET /api/three create", "GET /api/two create"],
    ],
    [
      "a name that a branch nests in another router",
      'fn under(app: Router) -> Router { Router::new().nest("/in", app) }\nfn moved() -> Router { let mut app = one(); if flag { app = under(app); } app.merge(two()) }',
      "moved()",
      ["GET /api/in/one list", "GET /api/one list", "GET /api/two create"],
    ],
    [
      "a module that a glob brings in",
      "mod inner { pub mod orders { pub fn all() -> axum::Router { crate::one().merge(crate::two()) } } }\nmod outer { pub use super::inner::*; }",
      "outer::orders::all()",
      ["GET /api/one list", "GET /api/two create"],
    ],
  ])(
    "start with the path a router is nested at, for a router from %s",
    async (_from, functions, router, expected) => {
      const found = await summariesOf([
        "async fn list() {}",
        "async fn create() {}",
        'fn one() -> Router { Router::new().route("/one", get(list)) }',
        'fn two() -> Router { Router::new().route("/two", get(create)) }',
        functions,
        "async fn run() {",
        `    axum::serve(listener, Router::new().nest("/api", ${router})).await;`,
        "}",
      ]);

      expect(routes(found).sort()).toEqual(expected);
    },
  );

  it("say the path may be missing a prefix when nothing serves their router, and the program nests one suss can't follow", async () => {
    const inDoubt = async (nested: string): Promise<string[]> => {
      const found = await summariesOf([
        "async fn list() {}",
        "async fn create() {}",
        'fn beside() -> Router { Router::new().route("/beside", get(list)) }',
        "async fn run() {",
        `    let app = Router::new().route("/", get(create)).nest("/api", ${nested});`,
        "    axum::serve(listener, app).await;",
        "}",
      ]);
      expect(routes(found).sort()).toEqual([
        "GET / create",
        "GET /beside list",
      ]);
      return routes(
        found.filter(
          ({ confidence }) =>
            confidence.reason?.includes("may be missing a prefix") === true,
        ),
      );
    };

    expect(await inDoubt("plugin.router()")).toEqual(["GET /beside list"]);
    expect(await inDoubt("Router::new()")).toEqual([]);
    expect(await inDoubt('tower_http::services::docs("docs")')).toEqual([]);
  });

  it("are the ones on the way to where the app is served, when a function that builds part of it is called twice", async () => {
    const found = await summariesOf([
      ...HANDLERS,
      'fn base() -> Router { Router::new().route("/health", get(at)) }',
      "fn add(router: Router, path: &str, methods: MethodRouter) -> Router {",
      "    router.route(path, methods)",
      "}",
      "#[tokio::main]",
      "async fn main() {",
      '    let api = add(base(), "/orders", get(list).post(create));',
      '    let app = add(base().nest("/api", api), "/late", get(show));',
      "    axum::serve(listener, app.into_make_service()).await.unwrap();",
      "}",
    ]);

    expect(routes(found).sort()).toEqual([
      "GET /api/health at",
      "GET /api/orders list",
      "GET /health at",
      "GET /late show",
      "POST /api/orders create",
    ]);
  });

  it("have a parameter for a path as axum 0.6 and 0.7 write it", async () => {
    const found = await summariesOf([
      ...HANDLERS,
      "fn app() -> Router {",
      '    Router::new().route("/orders/:id", get(show)).route("/files/*rest", get(at))',
      "}",
    ]);

    expect(routes(found)).toEqual([
      "GET /orders/{id} show",
      "GET /files/{rest+} at",
    ]);
  });

  it("are the ones utoipa's attributes state, for the handlers a utoipa-axum router lists", async () => {
    const found = await summariesOf([
      "use utoipa_axum::{router::OpenApiRouter, routes};",
      '#[utoipa::path(get, path = "", responses((status = 200, body = Vec<Order>)))]',
      "async fn list() {}",
      '#[utoipa::path(path = "", post, request_body = Option<Order>)]',
      "async fn create() {}",
      '#[utoipa::path(method(get, head), path = "/{id}")]',
      "async fn show() {}",
      '#[utoipa::path(delete, context_path = "/old", path = "/{id}")]',
      "async fn remove() {}",
      '#[utoipa::path(get, path = "/a")]',
      "async fn at() {}",
      '#[utoipa::path(post, path = "/b")]',
      "async fn also() {}",
      "async fn undocumented() {}",
      "fn orders() -> OpenApiRouter {",
      "    OpenApiRouter::new()",
      "        .routes(routes!(list, create))",
      "        .routes(routes!(show).layer(cors))",
      "        .routes(routes!(remove))",
      "}",
      "fn app() -> Router {",
      "    let (router, api) = OpenApiRouter::with_openapi(Docs::openapi())",
      '        .nest("/orders", orders())',
      "        .routes(routes!(at, also))",
      "        .routes(routes!(undocumented))",
      "        .split_for_parts();",
      '    router.route("/docs", get(at))',
      "}",
    ]);

    expect(routes(found).sort()).toEqual([
      "? ? undocumented",
      "DELETE /orders/old/{id} remove",
      "GET /a at",
      "GET /b at",
      "GET /docs at",
      "GET /orders list",
      "GET /orders/{id} show",
      "HEAD /orders/{id} show",
      "POST /a also",
      "POST /b also",
      "POST /orders create",
    ]);
  });

  it("are the ones an aide router has, in its documentation or not", async () => {
    const found = await summariesOf([
      "use aide::axum::{ApiRouter, routing::{get_with, post}};",
      ...HANDLERS,
      "fn show_docs(op: TransformOperation) -> TransformOperation { op }",
      "fn orders() -> ApiRouter<Db> {",
      '    let tag = |op: TransformPathItem| op.tag("Orders");',
      "    ApiRouter::new()",
      '        .api_route("/", post(create).get_with(list, show_docs))',
      "        .api_route_with(",
      '            "/{id}",',
      "            get_with(show, |op| op.response::<204, ()>()).delete_with(remove, show_docs),",
      "            tag,",
      "        )",
      '        .route("/hidden", axum::routing::get(at))',
      "}",
      "async fn main() {",
      "    let mut api = OpenApi::default();",
      "    let app = ApiRouter::new()",
      '        .nest_api_service("/orders", orders().with_state(db))',
      "        .finish_api(&mut api)",
      '        .route("/openapi.json", get(at));',
      "    axum::serve(listener, app.into_make_service()).await.unwrap();",
      "}",
    ]);

    expect(routes(found).sort()).toEqual([
      "DELETE /orders/{id} remove",
      "GET /openapi.json at",
      "GET /orders list",
      "GET /orders/hidden at",
      "GET /orders/{id} show",
      "POST /orders create",
    ]);
  });

  it("don't come from a macro that has the name of a method", async () => {
    const found = await summariesOf([
      "use axum::routing::*;",
      ...HANDLERS,
      "fn app() -> Router {",
      '    trace!("building the router");',
      '    Router::new().route("/orders", trace(list))',
      "}",
    ]);

    expect(routes(found)).toEqual(["TRACE /orders list"]);
  });

  it("have no path when the router they're added to is in a struct's field", async () => {
    const found = await summariesOf([
      "use utoipa_axum::{router::OpenApiRouter, routes};",
      ...HANDLERS,
      '#[utoipa::path(get, path = "/a")]',
      "async fn documented() {}",
      "struct App { router: OpenApiRouter }",
      "impl App {",
      "    fn add(&mut self) {",
      '        self.router = self.router.route("/orders", get(list));',
      "        self.router = self.router.routes(routes!(documented));",
      "    }",
      "}",
    ]);

    expect(routes(found).sort()).toEqual(["? ? documented", "GET ? list"]);
  });

  it.each([
    [
      "a use beside a module of the same name",
      "mod routes {}\nuse utoipa_axum::routes;",
      "routes!",
      1,
    ],
    ["its path", "", "utoipa_axum::routes!", 1],
    ["macro_use", "#[macro_use]\nextern crate utoipa_axum;", "routes!", 1],
    ["a glob", "use utoipa_axum::*;", "routes!", 1],
    ["a name nothing imports", "", "routes!", 0],
    [
      "the project's own macro",
      "macro_rules! routes { ($h:path) => { $h } }\nuse utoipa_axum::*;",
      "routes!",
      0,
    ],
  ])(
    "are read from routes! written through %s",
    async (_how, top, call, expected) => {
      const found = await summariesOf([
        top,
        '#[utoipa::path(get, path = "/orders")]',
        "async fn list() {}",
        "fn app() -> utoipa_axum::router::OpenApiRouter {",
        `    utoipa_axum::router::OpenApiRouter::new().routes(${call}(list))`,
        "}",
      ]);

      expect(
        routes(found).filter((one) => one === "GET /orders list"),
      ).toHaveLength(expected);
    },
  );

  it("start with the base path the deployment sets, and have no path when any other part of it isn't known", async () => {
    const found = await summariesOf([
      ...HANDLERS,
      "fn app(base: String, shop: String) -> Router {",
      "    Router::new()",
      '        .route(&format!("{base}/list"), get(list))',
      '        .route(&format!("/shops/{shop}"), get(show))',
      "}",
    ]);

    expect(routes(found)).toEqual(["GET {base}/list list", "GET ? show"]);
    expect(found[1]?.gaps.map(({ description }) => description)).toEqual([
      "the path of the route, or of a router it is nested under, isn't a string suss could read, so the binding has no path and doesn't pair with anything",
    ]);
  });

  it("say which call this pack doesn't know, and what else may serve a path", async () => {
    const found = await summariesOf([
      ...HANDLERS,
      "fn app() -> Router {",
      "    Router::new()",
      '        .route("/x", get(at))',
      "        .plugged(create)",
      "        .fallback(show)",
      "}",
    ]);

    expect(routes(found)).toEqual(["GET /x at", "? ? plugged"]);
    expect(found[1]?.gaps[0]?.description).toBe(
      "suss doesn't read `plugged`, which may serve routes of its own, so the binding has no path and doesn't pair with anything",
    );
    expect(
      found[0] && readServedBesideMetadata(found[0])?.entries,
    ).toMatchObject([
      { by: "unread", file: "src/main.rs", line: 12, written: "plugged" },
      { by: "unread", file: "src/main.rs", line: 13, written: "fallback" },
    ]);
  });

  it("have no path on loco's own router, and the run says where one is made", async () => {
    const { summaries, unread } = await extracted([
      "use loco_rs::prelude::*;",
      ...HANDLERS,
      "pub fn routes() -> Routes {",
      '    Routes::new().prefix("orders").add("/", get(list))',
      "}",
    ]);

    expect(routes(summaries)).toEqual(["GET ? list"]);
    expect(
      unread.registrationsUnread.map(
        ({ written, file, line }) =>
          `${written} ${path.basename(file)}:${line}`,
      ),
    ).toEqual(["loco_rs::prelude::Routes main.rs:11"]);
  });
});

describe("what a route sends", () => {
  it("is the handler's statuses, after what axum sends when a parameter doesn't match", async () => {
    const found = await summariesOf([
      "#[derive(serde::Deserialize)] struct NewOrder { note: String }",
      "#[derive(serde::Serialize)] struct Order { id: u32 }",
      "enum AppError { Missing, Db(sqlx::Error) }",
      "impl IntoResponse for AppError {",
      "    fn into_response(self) -> Response {",
      "        match self {",
      "            AppError::Missing => StatusCode::NOT_FOUND.into_response(),",
      '            AppError::Db(_) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({ "error": "db" }))).into_response(),',
      "        }",
      "    }",
      "}",
      "impl From<sqlx::Error> for AppError { fn from(e: sqlx::Error) -> Self { AppError::Db(e) } }",
      "async fn find(id: u32) -> Result<Option<Order>, sqlx::Error> { sqlx::query_as(id).await }",
      "async fn show(Path(id): Path<u32>) -> Result<Json<Order>, AppError> {",
      "    let order = find(id).await?.ok_or(AppError::Missing)?;",
      "    Ok(Json(order))",
      "}",
      "async fn create(Json(new): Json<NewOrder>) -> (StatusCode, Json<Order>) {",
      "    (StatusCode::CREATED, Json(Order { id: 1 }))",
      "}",
      "async fn named(Path(name): Path<String>, new: Option<Json<NewOrder>>) -> StatusCode { StatusCode::NO_CONTENT }",
      'async fn search(Query(q): Query<NewOrder>) -> &\'static str { "x" }',
      "async fn form(Form(q): Form<NewOrder>) {}",
      "fn app() -> Router {",
      "    Router::new()",
      '        .route("/orders/{id}", get(show))',
      '        .route("/orders", post(create))',
      '        .route("/named/{name}", post(named))',
      '        .route("/search", get(search))',
      '        .route("/form", get(form).post(form))',
      "}",
    ]);

    expect(sentBy(found)).toEqual({
      "GET /orders/{id}": [400, 500, 404, 200],
      "POST /orders": [422, 201],
      "POST /named/{name}": [204],
      "GET /search": [400, 200],
      "GET /form": [400, 200],
      "POST /form": [422, 200],
    });
    expect(found[0]?.inputs).toMatchObject([
      { name: "id", role: "pathParams", field: "id" },
    ]);
    expect(
      found.map(({ transitions }) => transitions.map(readRefusedInputs)),
    ).toEqual([
      [["pathParams"], undefined, undefined, undefined],
      [["requestBody"], undefined],
      [undefined],
      [["queryParams"], undefined],
      [["requestBody"], undefined],
      [["requestBody"], undefined],
    ]);
  });
});

describe("the layers around an axum route", () => {
  it("are on the routes added before them, the outermost first", async () => {
    const found = await summariesOf([
      ...LAYER_USES,
      ...HANDLERS,
      "fn orders(state: App) -> Router {",
      "    Router::new()",
      '        .route("/", get(list))',
      "        .route_layer(middleware::from_fn_with_state(state, signed_in))",
      "}",
      "fn app(state: App) -> Router {",
      "    Router::new()",
      '        .route("/early", get(at))',
      '        .nest("/orders", orders(state))',
      '        .merge(Router::new().route("/merged", get(at)))',
      "        .layer(from_fn(auth))",
      "        .layer(Limited)",
      '        .route("/late", get(at).layer(from_fn(auth)).post(create))',
      "}",
    ]);

    expect(layers(found)).toEqual({
      "GET /early": ["Limited ?", "from_fn(auth) ?"],
      "GET /orders": [
        "Limited ?",
        "from_fn(auth) ?",
        "middleware::from_fn_with_state(state, signed_in) ?",
      ],
      "GET /merged": ["Limited ?", "from_fn(auth) ?"],
      "GET /late": ["from_fn(auth) ?"],
      "POST /late": [],
    });
    expect(found[0]?.gaps).toMatchObject([
      { type: "unfollowedCall" },
      { type: "unfollowedCall" },
    ]);
  });

  it("aren't mentioned when they never respond, and have their statuses when the pack lists them", async () => {
    const found = await summariesOf([
      ...LAYER_USES,
      ...HANDLERS,
      "fn cors() -> CorsLayer { CorsLayer::new() }",
      "fn app() -> Router {",
      "    let trace = TraceLayer::new_for_http().make_span_with(span);",
      '    let quiet = Router::new().route("/quiet", get(at))',
      "        .layer(Extension(1)).layer(trace.clone()).layer(cors())",
      "        .layer(CorsLayer::permissive().allow_origin(origins));",
      '    let listed = Router::new().route("/listed", get(at))',
      "        .layer(DefaultBodyLimit::max(4))",
      "        .layer((TraceLayer::new_for_http(), TimeoutLayer::new(LIMIT)))",
      "        .layer(TimeoutLayer::with_status_code(StatusCode::GATEWAY_TIMEOUT, LIMIT));",
      '    let built = Router::new().route("/built", get(at)).layer(',
      "        ServiceBuilder::new().layer(TraceLayer::new_for_http()).clone()",
      "            .trace_for_http()",
      "            .layer(from_fn(auth))",
      "            .load_shed()",
      "            .layer(RequestBodyLimitLayer::new(4)),",
      "    );",
      "    Router::new().merge(quiet).merge(listed).merge(built)",
      "}",
    ]);

    expect(layers(found)).toEqual({
      "GET /quiet": [],
      "GET /listed": [
        "TimeoutLayer::with_status_code(..., LIMIT) ?",
        "TimeoutLayer::new(LIMIT) 408",
        "DefaultBodyLimit::max(4) 413",
      ],
      "GET /built": [
        "from_fn(auth) ?",
        "load_shed ?",
        "RequestBodyLimitLayer::new(4) 413",
      ],
    });
    expect(found[0]?.gaps).toEqual([]);
  });

  it("are read when the router is given a layer in another statement or function", async () => {
    const found = await summariesOf([
      ...LAYER_USES,
      ...HANDLERS,
      "fn secured(inner: Router) -> Router { inner.layer(from_fn(auth)) }",
      "fn app(open: bool) -> Router {",
      '    let mut one = Router::new().route("/one", get(at));',
      "    one = one.layer(from_fn(auth));",
      "    let two = Router::new();",
      '    let two = two.route("/two", get(at));',
      "    let two = two.layer(from_fn(auth));",
      '    let three = secured(Router::new().route("/three", get(at)));',
      '    let mut four = Router::new().route("/four", get(at));',
      "    if !open { four = four.layer(from_fn(auth)); }",
      '    let five = limited(Router::new().route("/five", get(at)), open);',
      "    Router::new().merge(one).merge(two).merge(three).merge(four).merge(five)",
      "}",
      "fn limited(mut router: Router, open: bool) -> Router {",
      "    if !open { router = router.layer(from_fn(auth)); }",
      '    router = router.route("/six", get(at));',
      "    router.layer(middleware::from_fn_with_state(Limits { most: 4, each: 2 }, limits::slow_down))",
      "}",
    ]);

    expect(layers(found)).toEqual({
      "GET /one": ["from_fn(auth) ?"],
      "GET /two": ["from_fn(auth) ?"],
      "GET /three": ["from_fn(auth) ?"],
      "GET /four": ["from_fn(auth) ?"],
      "GET /five": [
        "middleware::from_fn_with_state(..., limits::slow_down) ?",
        "from_fn(auth) ?",
      ],
      "GET /six": ["middleware::from_fn_with_state(..., limits::slow_down) ?"],
    });
  });
});
