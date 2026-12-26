import { afterAll, describe, expect, it } from "vitest";

import {
  JSON_MACROS,
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { lines } from "../__fixtures__/rustProject.js";
import { WEB_PACK, WEB_RESPONSES } from "../__fixtures__/webWords.js";
import { rustResponseBranches } from "./branches.js";
import { ResponsesSent } from "./sent.js";

import type { RawBranch } from "@suss/extractor";

afterAll(removePackProjects);

const USES = [
  "use axum::http::{header, HeaderMap, StatusCode};",
  "use axum::response::{Html, IntoResponse, Redirect, Response};",
  "use axum::body::Body;",
  "use axum::Json;",
];

/** The types with a response of their own that the handlers below return. */
const FAULTS = [
  "enum Fault { Missing, Denied(String), Broken(sqlx::Error) }",
  "impl IntoResponse for Fault {",
  "    fn into_response(self) -> Response {",
  "        match self {",
  "            Fault::Missing => StatusCode::NOT_FOUND.into_response(),",
  "            Fault::Denied(why) => (StatusCode::FORBIDDEN, why).into_response(),",
  "            Fault::Broken(_) => (StatusCode::INTERNAL_SERVER_ERROR, Json(1)).into_response(),",
  "        }",
  "    }",
  "}",
  "impl From<sqlx::Error> for Fault { fn from(e: sqlx::Error) -> Self { Fault::Broken(e) } }",
];

/** Each branch as its status, with a `?` for one suss doesn't know and the conditions it is under. */
function shown({ terminal, conditions }: RawBranch): string {
  const status =
    terminal.statusCode?.type === "literal"
      ? String(terminal.statusCode.value)
      : `${terminal.kind} ?`;
  const tested = conditions.map(
    ({ polarity, sourceText }) =>
      `${polarity === "negative" ? "not " : ""}${sourceText}`,
  );
  return [
    `${status}${terminal.statusDoubt === undefined ? "" : " maybe"}`,
    ...tested,
  ].join(" | ");
}

async function branchesOf(
  source: readonly string[],
  ...names: string[]
): Promise<Record<string, RawBranch[]>> {
  const at = await packProject(
    { "src/main.rs": lines(...USES, ...source) },
    { macros: JSON_MACROS },
    {},
    [WEB_PACK],
  );
  const file = at.path("src/main.rs");
  const sent = new ResponsesSent(at.db, WEB_RESPONSES);
  const [parsed] = at.files();
  const functions =
    parsed?.parsed.root.descendantsOfType("function_item") ?? [];
  return Object.fromEntries(
    names.map((name) => {
      const fn = functions.find(
        (one) => one.childForFieldName("name")?.text === name,
      );
      return [
        name,
        fn === undefined
          ? []
          : rustResponseBranches(fn, file, { db: at.db, read: at.read }, sent),
      ];
    }),
  );
}

async function statusesOf(
  source: readonly string[],
  ...names: string[]
): Promise<Record<string, string[]>> {
  const branches = await branchesOf(source, ...names);
  return Object.fromEntries(
    Object.entries(branches).map(([name, each]) => [name, each.map(shown)]),
  );
}

describe("the status axum sends for a value a handler returns", () => {
  it("reads every kind of value the running framework was asked about", async () => {
    const handlers = {
      unit: ["", "", "200"],
      text: ["&'static str", '"x"', "200"],
      html: ["Html<&'static str>", 'Html("x")', "200"],
      json: ["Json<u8>", "Json(1)", "200"],
      code: ["StatusCode", "StatusCode::ACCEPTED", "202"],
      pair: ["(StatusCode, Json<u8>)", "(StatusCode::CREATED, Json(1))", "201"],
      head_pair: [
        "impl IntoResponse",
        '([(header::ETAG, "a")], Json(1))',
        "200",
      ],
      triple: [
        "impl IntoResponse",
        '(StatusCode::CREATED, [(header::ETAG, "a")], Json(1))',
        "201",
      ],
      to: ["Redirect", 'Redirect::to("/x")', "303"],
      temporary: ["Redirect", 'Redirect::temporary("/x")', "307"],
      permanent: ["Redirect", 'Redirect::permanent("/x")', "308"],
      ok: ["Result<&'static str, StatusCode>", 'Ok("x")', "200"],
      ok_unit: ["Result<(), StatusCode>", "Ok(())", "200"],
      ok_pair: [
        "Result<(StatusCode, &'static str), StatusCode>",
        'Ok((StatusCode::CREATED, "x"))',
        "201",
      ],
      err: ["Result<(), StatusCode>", "Err(StatusCode::CONFLICT)", "409"],
      err_text: ["Result<(), &'static str>", 'Err("bad")', "200"],
      err_pair: [
        "Result<(), (StatusCode, &'static str)>",
        'Err((StatusCode::BAD_GATEWAY, "bad"))',
        "502",
      ],
      fault: ["Result<(), Fault>", "Err(Fault::Missing)", "404"],
      denied: ["Result<(), Fault>", 'Err(Fault::Denied("no".into()))', "403"],
      code_over_code: [
        "impl IntoResponse",
        "(StatusCode::CREATED, StatusCode::ACCEPTED)",
        "201",
      ],
      code_over_redirect: [
        "impl IntoResponse",
        '(StatusCode::CREATED, Redirect::to("/x"))',
        "201",
      ],
      builder: [
        "Response",
        "Response::builder().status(StatusCode::ACCEPTED).body(Body::empty()).unwrap()",
        "202",
      ],
      builder_number: [
        "Response",
        'Response::builder().header("a", "b").status(503).body(Body::empty()).unwrap()',
        "503",
      ],
      builder_none: [
        "Response",
        "Response::builder().body(Body::empty()).unwrap()",
        "200",
      ],
      response: ["Response", "Response::new(Body::empty())", "200"],
      text_response: ["Response", '"x".into_response()', "200"],
    };
    const source = Object.entries(handlers).map(
      ([name, [type, value]]) =>
        `async fn ${name}()${type === "" ? "" : ` -> ${type}`} { ${value} }`,
    );

    expect(
      await statusesOf([...FAULTS, ...source], ...Object.keys(handlers)),
    ).toEqual(
      Object.fromEntries(
        Object.entries(handlers).map(([name, [, , status]]) => [
          name,
          [status],
        ]),
      ),
    );
  });
});

/** Reads one handler per body, each with a return type, and gives what each one can send. */
async function sentBy(
  handlers: Readonly<Record<string, readonly [string, ...string[]]>>,
  ...items: string[]
): Promise<Record<string, string[]>> {
  const source = Object.entries(handlers).flatMap(([name, [type, ...body]]) => [
    `async fn ${name}(id: u32, pool: Pool) -> ${type} {`,
    ...body,
    "}",
  ]);
  return statusesOf([...FAULTS, ...items, ...source], ...Object.keys(handlers));
}

describe("the error a `?` sends", () => {
  it("goes through the From impl for the error's type, and through the error type's own response", async () => {
    expect(
      await sentBy(
        {
          converted: [
            "Result<Json<u8>, Fault>",
            "let n = find(&pool).await?;",
            "Ok(Json(n))",
          ],
          same: [
            "Result<Json<u8>, Fault>",
            "let n = check(id)?;",
            "Ok(Json(n))",
          ],
        },
        "async fn find(pool: &Pool) -> Result<u8, sqlx::Error> { pool.one().await }",
        "fn check(id: u32) -> Result<u8, Fault> {",
        "    if id == 0 { return Err(Fault::Missing); }",
        "    Ok(1)",
        "}",
      ),
    ).toEqual({
      converted: [
        "500 | find(&pool).await failed",
        "200 | not find(&pool).await failed",
      ],
      same: ["404 | check(id) failed", "200 | not check(id) failed"],
    });
  });

  it("reads the error map_err, ok_or and ok_or_else give", async () => {
    const statuses = Object.entries(
      await sentBy(
        {
          variant: [
            "Result<Json<u8>, Fault>",
            "let n = pool.one().await.map_err(Fault::Broken)?;",
            "Ok(Json(n))",
          ],
          closure: [
            "Result<Json<u8>, Fault>",
            "let n = pool.one().await.map_err(|_| Fault::Missing)?;",
            "Ok(Json(n))",
          ],
          tuple: [
            "Result<Json<u8>, (StatusCode, String)>",
            "let n = pool.one().await.map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;",
            "Ok(Json(n))",
          ],
          helper: [
            "Result<Json<u8>, (StatusCode, String)>",
            "let n = pool.one().await.map_err(internal)?;",
            "Ok(Json(n))",
          ],
          or: [
            "Result<Json<u8>, Fault>",
            "let n = pool.maybe().await.ok_or(Fault::Missing)?;",
            "Ok(Json(n))",
          ],
          or_else: [
            "Result<Json<u8>, StatusCode>",
            "let n = pool.maybe().await.ok_or_else(|| StatusCode::NOT_FOUND)?;",
            "Ok(Json(n))",
          ],
        },
        "fn internal(e: sqlx::Error) -> (StatusCode, String) { (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()) }",
      ),
    ).map(([name, each]) => [name, ...each.map((one) => one.split(" | ")[0])]);

    expect(statuses).toEqual([
      ["variant", "500", "200"],
      ["closure", "404", "200"],
      ["tuple", "400", "200"],
      ["helper", "500", "200"],
      ["or", "404", "200"],
      ["or_else", "404", "200"],
    ]);
  });

  it("knows the status of an error it can't read only when its type sends one for all of them", async () => {
    expect(
      await sentBy(
        {
          wrapped: [
            "Result<Json<u8>, Wrapped>",
            'let n = std::fs::read("x")?;',
            "Ok(Json(1))",
          ],
          several: [
            "Result<Json<u8>, Fault>",
            "let n = pool.one().await?;",
            "Ok(Json(n))",
          ],
          marked: [
            "ApiResult<Json<u8>>",
            "let n = find(&pool).await?;",
            "Ok(Json(n))",
          ],
        },
        "struct Wrapped(anyhow::Error);",
        "impl IntoResponse for Wrapped {",
        '    fn into_response(self) -> Response { (StatusCode::INTERNAL_SERVER_ERROR, format!("{}", self.0)).into_response() }',
        "}",
        "impl<E> From<E> for Wrapped where E: Into<anyhow::Error> { fn from(err: E) -> Self { Self(err.into()) } }",
        "async fn find(pool: &Pool) -> Result<u8, sqlx::Error> { pool.one().await }",
        "#[derive(thiserror::Error, Debug)]",
        "enum ApiError {",
        '    #[error("missing")] Missing,',
        "    #[error(transparent)] Db(#[from] sqlx::Error),",
        "}",
        "impl IntoResponse for ApiError {",
        "    fn into_response(self) -> Response {",
        "        let status = match &self {",
        "            ApiError::Missing => StatusCode::NOT_FOUND,",
        "            ApiError::Db(_) => StatusCode::SERVICE_UNAVAILABLE,",
        "        };",
        "        (status, self.to_string()).into_response()",
        "    }",
        "}",
        "type ApiResult<T> = Result<T, ApiError>;",
      ),
    ).toEqual({
      wrapped: [
        '500 | std::fs::read("x") failed',
        '200 | not std::fs::read("x") failed',
      ],
      several: [
        "response ? maybe | pool.one().await failed",
        "200 | not pool.one().await failed",
      ],
      marked: [
        "503 | find(&pool).await failed",
        "200 | not find(&pool).await failed",
      ],
    });
  });
});

describe("the error type a `?` converts to", () => {
  const first = (each: Record<string, string[]>): (string | undefined)[][] =>
    Object.entries(each).map(([name, [one]]) => [name, one?.split(" | ")[0]]);

  it("tells the project's error types apart, and a library's by where they are imported from", async () => {
    const handler = (call: string): [string, ...string[]] => [
      "Result<Json<u8>, Failure>",
      `let n = ${call}?;`,
      "Ok(Json(n))",
    ];
    expect(
      first(
        await sentBy(
          {
            stored: handler("store_one(id)"),
            sent: handler("send_one(id)"),
            unlisted: handler("ask_one(id)"),
          },
          "use lib::Error as LibError;",
          "enum StoreError { Full }",
          "enum Failure { Store, Lib }",
          "impl From<StoreError> for Failure { fn from(e: StoreError) -> Self { Failure::Store } }",
          "impl From<LibError> for Failure { fn from(e: LibError) -> Self { Failure::Lib } }",
          "impl IntoResponse for Failure {",
          "    fn into_response(self) -> Response {",
          "        match self {",
          "            Failure::Store => StatusCode::INSUFFICIENT_STORAGE.into_response(),",
          "            Failure::Lib => StatusCode::BAD_GATEWAY.into_response(),",
          "        }",
          "    }",
          "}",
          "fn store_one(id: u32) -> Result<u8, StoreError> { lib::store(id) }",
          "fn send_one(id: u32) -> Result<u8, lib::Error> { lib::send(id) }",
          "fn ask_one(id: u32) -> Result<u8, lib::Other> { lib::ask(id) }",
        ),
      ),
    ).toEqual([
      ["stored", "507"],
      ["sent", "502"],
      ["unlisted", "response ? maybe"],
    ]);
  });

  it("leaves the status unread when the function that maps the error, or the error itself, isn't in the project", async () => {
    expect(
      first(
        await sentBy(
          {
            mapped: [
              "Result<Json<u8>, Fault>",
              "let n = pool.one().await.map_err(lib::convert)?;",
              "Ok(Json(n))",
            ],
            passed: [
              "Result<Json<u8>, Fault>",
              "let n = passed_on(id)?;",
              "Ok(Json(n))",
            ],
          },
          "fn passed_on(id: u32) -> Result<u8, Fault> { lib::check(id) }",
        ),
      ),
    ).toEqual([
      ["mapped", "response ? maybe"],
      ["passed", "response ? maybe"],
    ]);
  });

  it("is one response with a reason for all the places where the status of the error isn't known", async () => {
    const { save } = await branchesOf(
      [
        ...FAULTS,
        "async fn save(id: u32) -> Result<StatusCode, Fault> {",
        "    if id == 0 { return Err(Fault::Missing); }",
        "    lib::begin(id)?;",
        "    lib::write(id)?;",
        "    if id > 9 { lib::write(id)?; lib::audit(id)?; }",
        "    lib::commit(id)?;",
        "    Ok(StatusCode::ACCEPTED)",
        "}",
      ],
      "save",
    );

    expect(save?.map((one) => shown(one).split(" | ").slice(0, 2))).toEqual([
      ["404", "id == 0"],
      ["response ? maybe", "the handler fails at one of 4 places"],
      ["202", "not id == 0"],
      ["202", "not id == 0"],
    ]);
    expect(save?.[1]?.terminal.statusDoubt).toBe(
      "suss couldn't read which status the handler sends when it fails at `lib::begin(id)`, `lib::write(id)`, `lib::audit(id)` and 1 more",
    );
  });
});

describe("a handler that returns impl IntoResponse", () => {
  it("sends what the value it gives sends, a Result and a type of the project included", async () => {
    expect(
      await sentBy(
        {
          code: ["impl IntoResponse", "checked(id)"],
          fault: ["impl IntoResponse", "loaded(id)"],
          bare: ["impl IntoResponse", "Fault::Missing"],
          plain: ["Plain", "Plain { id }"],
        },
        "struct Plain { id: u32 }",
        "fn checked(id: u32) -> Result<&'static str, StatusCode> {",
        "    if id == 0 { return Err(StatusCode::GONE); }",
        '    Ok("x")',
        "}",
        "fn loaded(id: u32) -> Result<&'static str, Fault> {",
        "    if id == 0 { return Err(Fault::Missing); }",
        '    Ok("x")',
        "}",
      ),
    ).toEqual({
      code: ["410 maybe", "200 maybe"],
      fault: ["200 maybe", "404 maybe"],
      bare: ["404"],
      plain: ["response ?"],
    });
  });
});

describe("a value suss can't see", () => {
  it("has the status every value of the declared type has, and an unread one where the value states it", async () => {
    expect(
      await sentBy({
        text: ["&'static str", "lib::text()"],
        mapped: ["(HeaderMap, Json<u8>)", "lib::mapped()"],
        listed: [
          "([(HeaderName, &'static str); 1], Json<u8>)",
          "lib::listed()",
        ],
        coded: ["(StatusCode, Json<u8>)", "lib::coded()"],
        headers: [
          "HeaderMap",
          "let res = Json(1).into_response();",
          "res.headers().clone()",
        ],
        nothing: ["()", "if id == 0 { return; }", "lib::run();"],
      }),
    ).toEqual({
      text: ["200"],
      mapped: ["200"],
      listed: ["200"],
      coded: ["response ?"],
      headers: ["response ?"],
      nothing: ["200 | id == 0", "200 | not id == 0"],
    });
  });
});

describe("the responses on each path of a handler", () => {
  it("gives a branch for each arm, each early return and the end", async () => {
    expect(
      await sentBy(
        {
          arms: [
            "Response",
            "match id {",
            "    0 => StatusCode::NOT_FOUND.into_response(),",
            "    _ => Json(1).into_response(),",
            "}",
          ],
          early: [
            "Result<impl IntoResponse, Fault>",
            "if id == 0 { return Err(Fault::Missing); }",
            'if id > 9 { panic!("too big"); }',
            "Ok((StatusCode::CREATED, Json(1)))",
          ],
          chosen: [
            "impl IntoResponse",
            "let status = if id == 0 { StatusCode::OK } else { StatusCode::CREATED };",
            "(status, Json(1))",
          ],
          helper: ["Response", "created(id)"],
          whole: ["Result<StatusCode, Fault>", "save(id).await"],
        },
        "fn created(id: u32) -> Response { (StatusCode::CREATED, Json(id)).into_response() }",
        "async fn save(id: u32) -> Result<StatusCode, Fault> {",
        "    if id == 0 { return Err(Fault::Missing); }",
        "    Ok(StatusCode::ACCEPTED)",
        "}",
      ),
    ).toEqual({
      arms: ["404 | id == 0", "200 | not id == 0"],
      early: [
        "404 | id == 0",
        "throw ? | not id == 0 | id > 9",
        "201 | not id == 0 | not id > 9",
      ],
      chosen: ["200 maybe", "201 maybe"],
      helper: ["201"],
      whole: ["202 | save(id).await succeeds", "404 | save(id).await fails"],
    });
  });

  it("takes the status from the declared type when it can't read the value, and leaves it unread when that has none", async () => {
    expect(
      await sentBy({
        json: ["Json<u8>", "pool.report(id).await"],
        response: ["Response", "pool.report(id).await"],
        given: [
          "impl IntoResponse",
          "let status = pool.status();",
          '(status, "x")',
        ],
      }),
    ).toEqual({
      json: ["200"],
      response: ["response ?"],
      given: ["response ?"],
    });
  });

  it("reads the async block a closure gives as the body", async () => {
    const at = await packProject(
      {
        "src/main.rs": lines(
          ...USES,
          "fn main() {",
          "    let health = |id: u32| async move {",
          "        if id == 0 { return StatusCode::NOT_FOUND.into_response(); }",
          '        "ok".into_response()',
          "    };",
          "}",
        ),
      },
      {},
      {},
      [WEB_PACK],
    );
    const file = at.path("src/main.rs");
    const [parsed] = at.files();
    const [closure] =
      parsed?.parsed.root.descendantsOfType("closure_expression") ?? [];
    const branches =
      closure === undefined
        ? []
        : rustResponseBranches(
            closure,
            file,
            { db: at.db, read: at.read },
            new ResponsesSent(at.db, WEB_RESPONSES),
          );

    expect(branches.map(shown)).toEqual(["404 | id == 0", "200 | not id == 0"]);
  });
});

describe("the body of a response", () => {
  it("is the JSON of the value, or of the declared type, and text for a string", async () => {
    const branches = await branchesOf(
      [
        ...FAULTS,
        "#[derive(serde::Serialize)]",
        "struct Order { id: u32, note: Option<String> }",
        "async fn order(o: Order) -> Json<Order> { Json(o) }",
        "async fn unread(db: Db) -> Result<Json<Order>, Fault> { db.order().await }",
        'async fn literal() -> impl IntoResponse { (StatusCode::CREATED, Json(json!({ "ok": true }))) }',
        'async fn text() -> &\'static str { "x" }',
        "async fn code() -> StatusCode { StatusCode::OK }",
        "async fn turned(o: Order) -> Response { Json(o).into_response() }",
        "async fn kept(o: Order) -> Response { let sent = Json(o); sent.into_response() }",
        "async fn inside(o: Order) -> impl IntoResponse { Ok::<_, Fault>(Json(o)) }",
        'async fn page() -> Html<&\'static str> { Html("x") }',
        "async fn name(db: Db) -> String { db.name().await }",
        "async fn stored_page(db: Db) -> Html<String> { db.page().await }",
      ],
      "order",
      "unread",
      "literal",
      "text",
      "code",
      "turned",
      "kept",
      "inside",
      "page",
      "name",
      "stored_page",
    );

    const order = {
      type: "record",
      properties: {
        id: { type: "integer" },
        note: { type: "union", variants: [{ type: "text" }, { type: "null" }] },
      },
    };
    expect(
      Object.fromEntries(
        Object.entries(branches).map(([name, each]) => [
          name,
          each.map(({ terminal }) => terminal.body?.shape ?? null),
        ]),
      ),
    ).toEqual({
      order: [order],
      unread: [order, null],
      literal: [{ type: "record", properties: { ok: { type: "boolean" } } }],
      text: [{ type: "text" }],
      code: [null],
      turned: [order],
      kept: [order],
      inside: [order],
      page: [{ type: "text" }],
      name: [{ type: "text" }],
      stored_page: [{ type: "text" }],
    });
  });
});
