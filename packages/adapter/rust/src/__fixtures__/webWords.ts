/** What axum sends as a response, as its pack declares it, for the tests of the response reader. */

import type { RustPack } from "../pack.js";
import type { RustResponseWords } from "../values/responses.js";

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
  responses: WEB_RESPONSES,
};
