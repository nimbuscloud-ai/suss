import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { bindingIs, readServedBesideMetadata } from "@suss/behavioral-ir";

import { RELAY } from "./__fixtures__/relayClient.js";
import { CARGO_TOML } from "./__fixtures__/rustProject.js";
import { WEB_PACK } from "./__fixtures__/webWords.js";
import { extractRustProject } from "./extractProject.js";
import { discoverRustProject } from "./project.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { ExtractRustOptions, ExtractRustResult } from "./index.js";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const USES = [
  "use axum::{Json, Router, extract::Path, http::StatusCode};",
  "use axum::routing::{get, post};",
];

/** Reads a project of the given files, each with the imports in front of it. */
async function reading(
  files: Readonly<Record<string, readonly string[]>>,
  options: Partial<ExtractRustOptions> = {},
): Promise<ExtractRustResult> {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-rust-project-")),
  );
  roots.push(root);
  fs.writeFileSync(
    path.join(root, "Cargo.toml"),
    `${CARGO_TOML}\n[dependencies]\naxum = "0.8"\nrelay = "1"\nwrap = "1"\n`,
  );
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), [...USES, ...text, ""].join("\n"));
  }
  return extractRustProject({
    project: discoverRustProject(root),
    packs: [WEB_PACK],
    ...options,
  });
}

function routeOf({ identity }: BehavioralSummary): string {
  const binding = identity.boundaryBinding;
  return binding !== null && bindingIs(binding, "rest")
    ? `${binding.semantics.method ?? "?"} ${binding.semantics.path ?? "?"}`
    : "no route";
}

const HANDLER = "async fn show() -> StatusCode { StatusCode::OK }";

describe("a route in a summary", () => {
  it("is on the function that serves it, wherever that is, and on a closure under the route's own label", async () => {
    const { summaries } = await reading({
      "src/main.rs": [
        "mod shop;",
        "struct Api;",
        "impl Api { async fn list() {} }",
        "fn app() -> Router {",
        "    Router::new()",
        '        .route("/orders/{id}", get(shop::show))',
        '        .route("/orders", get(Api::list))',
        '        .route("/up", get(|| async { StatusCode::ACCEPTED }))',
        "}",
      ],
      "src/shop.rs": ["", `pub ${HANDLER}`],
    });

    expect(
      summaries.map((one) => [
        routeOf(one),
        one.identity.name,
        one.identity.exportPath,
        `${one.location.file}:${one.location.range.start}`,
      ]),
    ).toEqual([
      ["GET /orders/{id}", "show", ["show"], "src/shop.rs:4"],
      ["GET /orders", "list", ["Api", "list"], "src/main.rs:5"],
      ["GET /up", "GET /up", null, "src/main.rs:10"],
    ]);
  });

  it("isn't made from code that only tests run", async () => {
    const { summaries } = await reading({
      "src/main.rs": [
        HANDLER,
        "#[cfg(test)]",
        "mod tests {",
        "    use super::*;",
        '    fn app() -> Router { Router::new().route("/a", get(show)) }',
        "}",
      ],
      "tests/api.rs": [
        HANDLER,
        'fn app() -> Router { Router::new().route("/b", get(show)) }',
      ],
    });

    expect(summaries.map(routeOf)).toEqual([]);
  });

  it("says which parameter takes which part of the path, and what the library sends when one doesn't match", async () => {
    const { summaries } = await reading({
      "src/main.rs": [
        "struct New { note: String }",
        "async fn add(Path((shop, id)): Path<(u32, u32)>, state: Db, Json(new): Json<New>) {}",
        "async fn named(Path(name): Path<String>, new: Option<Json<New>>) {}",
        "fn app() -> Router {",
        "    Router::new()",
        '        .route("/shops/{shop}/orders/{order}", post(add).get(add))',
        '        .route("/named/{name}", post(named))',
        "}",
      ],
    });

    expect(
      summaries.map((one) => [
        routeOf(one),
        one.inputs.map((input) =>
          input.type === "parameter"
            ? [input.name, input.role, input.field ?? null]
            : input.type,
        ),
        one.transitions.map(({ output }) =>
          output.type === "response" && output.statusCode?.type === "literal"
            ? output.statusCode.value
            : null,
        ),
      ]),
    ).toEqual([
      ["POST /shops/{shop}/orders/{order}", ADD_INPUTS, [400, 422, 200]],
      ["GET /shops/{shop}/orders/{order}", ADD_INPUTS, [400, 400, 200]],
      [
        "POST /named/{name}",
        [
          ["name", "pathParams", "name"],
          ["new", "requestBody", null],
        ],
        [200],
      ],
    ]);
  });
});

const ADD_INPUTS = [
  ["shop", "pathParams", "shop"],
  ["id", "pathParams", "order"],
  ["state", null, null],
  ["new", "requestBody", null],
];

/** Each route with the function that serves it and its gaps. */
function withGaps(summaries: readonly BehavioralSummary[]): unknown[] {
  return summaries.map((one) => [
    routeOf(one),
    one.identity.name,
    one.gaps.map(({ description }) => description),
  ]);
}

const ELSEWHERE =
  "The handler on this boundary comes from outside the code that registers it, so what it does wasn't read here";

const PATH_UNREAD =
  "the path of the route, or of a router it is nested under, isn't a string suss could read, so the binding has no path and doesn't pair with anything";

const UNREACHED =
  "suss read no code that serves the router this route is registered on, or that nests it in one that is served, so the binding has no path and doesn't pair with anything";

const CYCLE =
  "the routers above this route nest one another in a loop, so the binding has no path and doesn't pair with anything";

describe("a route suss can't read all of", () => {
  it("keeps its handler and says why it has no path", async () => {
    const { summaries } = await reading({
      "src/main.rs": [
        HANDLER,
        "fn app(prefix: Settings) -> Router {",
        "    Router::new()",
        "        .route(prefix.path(), get(show))",
        '        .nest(prefix.path(), Router::new().route("/in", get(show)))',
        '        .route("/made", get(make(1)))',
        "}",
      ],
    });

    expect(withGaps(summaries)).toEqual([
      ["GET ?", "show", [PATH_UNREAD]],
      ["GET ?", "show", [PATH_UNREAD]],
      ["GET /made", "make(1)", [ELSEWHERE]],
    ]);
  });

  it("is listed where it is written when the library's call isn't one the pack reads, and every route says what may serve more", async () => {
    const { summaries } = await reading({
      "src/main.rs": [
        HANDLER,
        "fn app() -> Router {",
        "    Router::new()",
        '        .route("/a", get(show))',
        "        .plugged(show)",
        '        .nest("/v1", Router::new().fallback(show))',
        "}",
      ],
    });

    expect(withGaps(summaries)).toEqual([
      ["GET /a", "show", []],
      [
        "? ?",
        "plugged",
        [
          "suss doesn't read `plugged`, which may serve routes of its own, so the binding has no path and doesn't pair with anything",
          ELSEWHERE,
        ],
      ],
    ]);
    const entries = [
      { by: "unread", file: "src/main.rs", line: 7, written: "plugged" },
      {
        by: "mount",
        path: "/v1/*",
        file: "src/main.rs",
        line: 8,
        written: "fallback",
      },
    ];
    expect(
      summaries.map((one) => readServedBesideMetadata(one)?.entries),
    ).toMatchObject([entries, entries]);
  });
});

describe("the routes of a router other functions build", () => {
  const served = async (
    files: Readonly<Record<string, readonly string[]>>,
  ): Promise<string[]> =>
    (await reading(files)).summaries
      .map((one) => `${routeOf(one)} ${one.identity.name}`)
      .sort();
  const HANDLERS = ["a", "b", "c"].map((name) => `async fn ${name}() {}`);

  it("are its own when one function builds several", async () => {
    const found = await served({
      "src/main.rs": [
        ...HANDLERS,
        'fn base() -> Router { Router::new().route("/a", get(a)) }',
        "fn app() -> Router {",
        "    Router::new()",
        '        .nest("/x", base().route("/b", get(b)))',
        '        .nest("/y", base().route("/c", get(c)))',
        "}",
      ],
    });

    expect(found).toEqual([
      "GET /x/a a",
      "GET /x/b b",
      "GET /y/a a",
      "GET /y/c c",
    ]);
  });

  it("are the ones of the router a function is given, and read what each call passes", async () => {
    const found = await served({
      "src/main.rs": [
        ...HANDLERS,
        "fn logged(router: Router) -> Router { router.layer(Trace) }",
        "fn one(at: &str, methods: MethodRouter) -> Router {",
        "    Router::new().route(at, methods)",
        "}",
        "fn app() -> Router {",
        "    Router::new()",
        '        .nest("/x", logged(one("/a", get(a).post(b))))',
        '        .nest("/y", logged(one("/c", get(c))))',
        "}",
      ],
    });

    expect(found).toEqual(["GET /x/a a", "GET /y/c c", "POST /x/a b"]);
  });

  it("are the ones of each router a mounted value can be", async () => {
    const found = await served({
      "src/main.rs": [
        ...HANDLERS,
        "fn app(open: bool) -> Router {",
        "    let inner = if open {",
        '        Router::new().route("/a", get(a))',
        "    } else {",
        '        Router::new().route("/b", get(b))',
        "    };",
        '    Router::new().nest("/x", inner)',
        "}",
      ],
    });

    expect(found).toEqual(["GET /x/a a", "GET /x/b b"]);
  });

  it("are under the mount's path through a module that exports all of another", async () => {
    const found = await served({
      "src/main.rs": [
        "mod api;",
        "mod shop;",
        'fn app() -> Router { Router::new().nest("/shop", api::router()) }',
      ],
      "src/api.rs": ["pub use crate::shop::*;"],
      "src/shop.rs": [
        ...HANDLERS,
        'pub fn router() -> Router { Router::new().route("/a", get(a)) }',
      ],
    });

    expect(found).toEqual(["GET /shop/a a"]);
  });

  it("have no path, and say why, when suss doesn't find where the router is served", async () => {
    const { summaries } = await reading({
      "src/main.rs": [
        ...HANDLERS,
        "struct App { router: Router }",
        'fn field(app: App) -> Router { app.router.route("/a", get(a)) }',
        'fn uncalled(router: Router) -> Router { router.route("/b", get(b)) }',
        'fn listed() { register(vec![("/c", get(c))]); }',
      ],
    });

    expect(withGaps(summaries)).toEqual([
      ["GET ?", "a", [UNREACHED]],
      ["GET ?", "b", [UNREACHED]],
      ["GET ?", "c", [UNREACHED]],
    ]);
  });

  it("stop at a router that nests itself", async () => {
    const { summaries } = await reading({
      "src/main.rs": [
        ...HANDLERS,
        "fn left() -> Router {",
        '    Router::new().route("/a", get(a)).nest("/right", right())',
        "}",
        "fn right() -> Router {",
        '    Router::new().route("/b", get(b)).nest("/left", left())',
        "}",
        'fn app() -> Router { Router::new().nest("/x", left()) }',
      ],
    });

    expect(withGaps(summaries)).toEqual([
      ["GET /x/a", "a", []],
      ["GET /x/right/b", "b", []],
      ["GET ?", "a", [CYCLE]],
      ["GET ?", "b", [CYCLE]],
    ]);
  });
});

/** The statuses each route sends, by the function that serves it, with a `?` for one suss can't settle. */
function statusesOf(
  summaries: readonly BehavioralSummary[],
): Record<string, unknown[]> {
  return Object.fromEntries(
    summaries.map(({ identity, transitions }) => [
      identity.name,
      transitions.map(({ output }) =>
        output.type === "response" && output.statusCode?.type === "literal"
          ? output.statusCode.value
          : "?",
      ),
    ]),
  );
}

describe("a handler that calls a method through a trait", () => {
  it("sends what the one type outside tests with an impl block for the trait gives", async () => {
    const { summaries } = await reading({
      "src/main.rs": [
        "trait Shop {",
        "    fn found(&self) -> StatusCode;",
        "    fn added(&self) -> StatusCode { StatusCode::CREATED }",
        "    fn removed(&self) -> StatusCode { StatusCode::OK }",
        "}",
        "struct Live;",
        "impl Shop for Live {",
        "    fn found(&self) -> StatusCode { StatusCode::ACCEPTED }",
        "    fn removed(&self) -> StatusCode { StatusCode::NO_CONTENT }",
        "}",
        "#[cfg(test)]",
        "struct Fake;",
        "#[cfg(test)]",
        "impl Shop for Fake { fn found(&self) -> StatusCode { StatusCode::IM_A_TEAPOT } }",
        "async fn found(shop: std::sync::Arc<dyn Shop>) -> StatusCode { shop.found() }",
        "async fn added(shop: std::sync::Arc<dyn Shop>) -> StatusCode { shop.added() }",
        "async fn removed(shop: std::sync::Arc<dyn Shop>) -> StatusCode { shop.removed() }",
        "fn app() -> Router {",
        "    Router::new()",
        '        .route("/a", get(found).post(added))',
        '        .route("/b", get(removed))',
        "}",
      ],
    });

    expect(statusesOf(summaries)).toEqual({
      found: [202],
      added: [201],
      removed: [204],
    });
  });

  it("is found in a router that a method of the trait returns", async () => {
    const { summaries } = await reading({
      "src/main.rs": [
        "trait Module { fn routes(&self) -> Router; }",
        "struct Orders;",
        "impl Module for Orders {",
        '    fn routes(&self) -> Router { Router::new().route("/orders", get(list)) }',
        "}",
        "async fn list() -> StatusCode { StatusCode::OK }",
        "fn app(module: &dyn Module) -> Router {",
        '    Router::new().nest("/v1", module.routes())',
        "}",
      ],
    });

    expect(summaries.map(routeOf)).toEqual(["GET /v1/orders"]);
  });

  it("sends a status suss can't settle when two types have one", async () => {
    const { summaries } = await reading({
      "src/main.rs": [
        "trait Shop { fn found(&self) -> StatusCode; }",
        "struct Live;",
        "impl Shop for Live { fn found(&self) -> StatusCode { StatusCode::ACCEPTED } }",
        "struct Kept;",
        "impl Shop for Kept { fn found(&self) -> StatusCode { StatusCode::OK } }",
        "async fn found(shop: std::sync::Arc<dyn Shop>) -> StatusCode { shop.found() }",
        'fn app() -> Router { Router::new().route("/a", get(found)) }',
      ],
    });

    expect(statusesOf(summaries)).toEqual({ found: ["?"] });
  });
});

describe("a run over a Rust project", () => {
  it("has a summary for a request beside the one for the route that sends it", async () => {
    const { summaries } = await reading(
      {
        "src/main.rs": [
          "async fn show(Path(id): Path<u32>) -> StatusCode {",
          '    let sent = relay::get(format!("https://shop.example.com/orders/{id}")).await;',
          "    match sent { Ok(_) => StatusCode::OK, Err(_) => StatusCode::BAD_GATEWAY }",
          "}",
          'fn app() -> Router { Router::new().route("/shown/{id}", get(show)) }',
        ],
      },
      { packs: [WEB_PACK, RELAY] },
    );

    expect(
      summaries.map((one) => [one.kind, routeOf(one), one.identity.name]),
    ).toEqual([
      ["handler", "GET /shown/{id}", "show"],
      ["client", "GET /orders/{id}", "show"],
    ]);
  });

  it("lists the first call in each file that makes a router the pack doesn't read", async () => {
    const { summaries, unread } = await reading(
      {
        "src/main.rs": [
          "use wrap::web::{self, Router as Wrapped};",
          "mod orders;",
          HANDLER,
          "fn app() -> Wrapped {",
          '    Wrapped::new().api_route("/", get(show)).merge(web::Router::new())',
          "}",
        ],
        "src/orders.rs": [
          HANDLER,
          'fn orders() -> wrap::web::Router { wrap::web::Router::new().api_route("/", get(show)) }',
          "#[cfg(test)]",
          "mod tests { fn it() { wrap::web::Router::default(); } }",
        ],
        "src/other.rs": ["struct Router;", "fn wrap() { Router::new(); }"],
        "tests/all.rs": ["fn it() { wrap::web::Router::new(); }"],
      },
      {
        packs: [
          {
            ...WEB_PACK,
            unreadRouters: [{ from: ["wrap::web"], named: ["Router"] }],
          },
        ],
      },
    );

    expect(summaries.map(routeOf)).toEqual(["GET ?", "GET ?"]);
    expect(
      unread.registrationsUnread.map(
        ({ pack, written, file, line }) =>
          `${pack} ${path.basename(file)}:${line} ${written}`,
      ),
    ).toEqual([
      "web main.rs:7 wrap::web::Router",
      "web orders.rs:4 wrap::web::Router",
    ]);
  });

  it("reports the files it walked and its time, and lists a file it couldn't parse", async () => {
    let walked = 0;
    let stages: string[] = [];
    const { summaries, unreadFiles } = await reading(
      { "src/main.rs": [HANDLER] },
      {
        onExtractionReport: (report) => {
          walked = report.filesWalked;
        },
        onTiming: (report) => {
          stages = Object.keys(report);
        },
      },
    );

    expect(summaries).toEqual([]);
    expect(unreadFiles).toEqual([]);
    expect(walked).toBe(1);
    expect(stages.length).toBeGreaterThan(0);
  });
});
