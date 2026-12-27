/**
 * What the layers people put around an axum router send, read from the
 * published source of each crate, for the versions the ranges cover.
 *
 * A layer that isn't here is one suss doesn't read, and every route it
 * runs around gets a gap that says so. That goes for the project's own
 * `from_fn` functions too, since the pack can't know what they send.
 */

import type { LayerBuilder } from "@suss/adapter-rust";
import type { LibraryMaySend, LibraryWrapper } from "@suss/extractor";

/** The crate, as Cargo writes it, and the versions whose source was read. */
type Crate = readonly [library: string, versions: string];

const AXUM: Crate = ["axum", ">=0.6.0 <0.9.0"];
const TOWER: Crate = ["tower", ">=0.4.0 <0.6.0"];
const TOWER_HTTP: Crate = ["tower-http", ">=0.3.0 <0.7.0"];

/** Layers that hand every request on, by the module of their type. `*` is for everything in the module. */
function handsOn(
  [library, versions]: Crate,
  module: string,
  names: readonly string[] = ["*"],
): LibraryWrapper[] {
  return names.map((name) => ({
    module,
    name,
    versions: { library, versions },
    refuses: [],
  }));
}

/** A layer that turns a request away with these statuses only. */
function maySend(
  [library, versions]: Crate,
  module: string,
  name: string,
  mayAlso: LibraryMaySend,
): LibraryWrapper {
  return {
    module,
    name,
    versions: { library, versions },
    refuses: [],
    mayAlso,
  };
}

const BODY_TOO_LARGE: LibraryMaySend = {
  because: "the body may be larger than the layer allows",
  statuses: [413],
};

export const AXUM_LAYERS: readonly LibraryWrapper[] = [
  ...handsOn(AXUM, "axum", ["Extension"]),
  ...handsOn(AXUM, "axum::extract", ["Extension"]),
  maySend(AXUM, "axum::extract", "DefaultBodyLimit", BODY_TOO_LARGE),

  // It makes a request wait and sends nothing.
  ...handsOn(TOWER, "tower::limit", [
    "ConcurrencyLimitLayer",
    "GlobalConcurrencyLimitLayer",
  ]),

  ...handsOn(TOWER_HTTP, "tower_http::add_extension"),
  ...handsOn(TOWER_HTTP, "tower_http::compression"),
  // It responds to a browser's preflight request, which no route is for.
  ...handsOn(TOWER_HTTP, "tower_http::cors"),
  ...handsOn(TOWER_HTTP, "tower_http::decompression", ["DecompressionLayer"]),
  ...handsOn(TOWER_HTTP, "tower_http::map_request_body"),
  ...handsOn(TOWER_HTTP, "tower_http::map_response_body"),
  ...handsOn(TOWER_HTTP, "tower_http::metrics"),
  ...handsOn(TOWER_HTTP, "tower_http::normalize_path"),
  ...handsOn(TOWER_HTTP, "tower_http::propagate_header"),
  ...handsOn(TOWER_HTTP, "tower_http::request_id"),
  ...handsOn(TOWER_HTTP, "tower_http::sensitive_headers"),
  ...handsOn(TOWER_HTTP, "tower_http::set_header"),
  ...handsOn(TOWER_HTTP, "tower_http::trace"),
  // Only `new`, since `custom` takes a function that writes the response.
  maySend(TOWER_HTTP, "tower_http::catch_panic", "CatchPanicLayer::new", {
    because: "the handler may panic",
    statuses: [500],
  }),
  maySend(
    TOWER_HTTP,
    "tower_http::decompression",
    "RequestDecompressionLayer",
    {
      because: "the body may have an encoding the layer doesn't take",
      statuses: [415],
    },
  ),
  maySend(
    TOWER_HTTP,
    "tower_http::limit",
    "RequestBodyLimitLayer",
    BODY_TOO_LARGE,
  ),
  // Only `new`, since `with_status_code` takes the status.
  maySend(TOWER_HTTP, "tower_http::timeout", "TimeoutLayer::new", {
    because: "the handler may take too long",
    statuses: [408],
  }),

  ...handsOn(["axum-prometheus", ">=0.1.0 <0.12.0"], "axum_prometheus"),
  ...handsOn(
    ["axum-tracing-opentelemetry", ">=0.2.0 <0.43.0"],
    "axum_tracing_opentelemetry",
  ),
  ...handsOn(["sentry-tower", ">=0.24.0 <0.50.0"], "sentry_tower"),
  ...handsOn(
    ["sentry-tower", ">=0.24.0 <0.50.0"],
    "sentry::integrations::tower",
  ),
  ...handsOn(["tower-cookies", ">=0.1.0 <0.12.0"], "tower_cookies"),
];

/** tower's builder, with the methods that tower-http's `ServiceBuilderExt` adds to it. */
export const AXUM_LAYER_BUILDERS: readonly LayerBuilder[] = [
  {
    starts: [
      "tower::ServiceBuilder::new",
      "tower::builder::ServiceBuilder::new",
    ],
    adds: ["layer", "option_layer"],
    handsOn: [
      "add_extension",
      "append_request_header",
      "append_response_header",
      "check_clone",
      "compression",
      "concurrency_limit",
      "decompression",
      "insert_request_header_if_not_present",
      "insert_response_header_if_not_present",
      "into_inner",
      "map_request_body",
      "map_response_body",
      "override_request_header",
      "override_response_header",
      "propagate_header",
      "propagate_request_id",
      "propagate_x_request_id",
      "sensitive_headers",
      "sensitive_request_headers",
      "sensitive_response_headers",
      "set_request_id",
      "set_x_request_id",
      "trace_for_http",
      "trim_trailing_slash",
    ],
  },
];
