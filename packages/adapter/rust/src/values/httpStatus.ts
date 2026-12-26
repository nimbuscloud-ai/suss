/**
 * The http crate's `StatusCode` constants, so `StatusCode::CREATED` is 201
 * and `StatusCode::from_u16(404)` is 404 whichever crate the code imports
 * `StatusCode` from. axum, hyper, reqwest and actix-web each give the
 * http crate's own type under their own path, so the adapter states the
 * table once and no pack repeats it. The names and numbers are the
 * `status_codes!` list in the http crate's `status.rs`. A project's own
 * status constants come through the facts and need no table. The crate's
 * `Method` constants are read the same way, `Method::PUT` as `PUT`.
 */

import type { StatusBounds } from "@suss/behavioral-ir";

/** The paths `StatusCode` is the http crate's type under. */
export const STATUS_TYPES: readonly string[] = [
  "http::StatusCode",
  "http::status::StatusCode",
  "axum::http::StatusCode",
  "axum::http::status::StatusCode",
  "hyper::StatusCode",
  "hyper::http::StatusCode",
  "reqwest::StatusCode",
  "actix_web::http::StatusCode",
  "actix_http::StatusCode",
];

/** The paths `Method` is the http crate's type under. */
const METHOD_TYPES: ReadonlySet<string> = new Set([
  "http::Method",
  "http::method::Method",
  "axum::http::Method",
  "axum::http::method::Method",
  "hyper::Method",
  "hyper::http::Method",
  "reqwest::Method",
  "actix_web::http::Method",
  "actix_http::Method",
]);

const STATUS_CODES: Readonly<Record<string, number>> = {
  CONTINUE: 100,
  SWITCHING_PROTOCOLS: 101,
  PROCESSING: 102,
  EARLY_HINTS: 103,
  OK: 200,
  CREATED: 201,
  ACCEPTED: 202,
  NON_AUTHORITATIVE_INFORMATION: 203,
  NO_CONTENT: 204,
  RESET_CONTENT: 205,
  PARTIAL_CONTENT: 206,
  MULTI_STATUS: 207,
  ALREADY_REPORTED: 208,
  IM_USED: 226,
  MULTIPLE_CHOICES: 300,
  MOVED_PERMANENTLY: 301,
  FOUND: 302,
  SEE_OTHER: 303,
  NOT_MODIFIED: 304,
  USE_PROXY: 305,
  TEMPORARY_REDIRECT: 307,
  PERMANENT_REDIRECT: 308,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  PAYMENT_REQUIRED: 402,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  NOT_ACCEPTABLE: 406,
  PROXY_AUTHENTICATION_REQUIRED: 407,
  REQUEST_TIMEOUT: 408,
  CONFLICT: 409,
  GONE: 410,
  LENGTH_REQUIRED: 411,
  PRECONDITION_FAILED: 412,
  PAYLOAD_TOO_LARGE: 413,
  URI_TOO_LONG: 414,
  UNSUPPORTED_MEDIA_TYPE: 415,
  RANGE_NOT_SATISFIABLE: 416,
  EXPECTATION_FAILED: 417,
  IM_A_TEAPOT: 418,
  MISDIRECTED_REQUEST: 421,
  UNPROCESSABLE_ENTITY: 422,
  LOCKED: 423,
  FAILED_DEPENDENCY: 424,
  TOO_EARLY: 425,
  UPGRADE_REQUIRED: 426,
  PRECONDITION_REQUIRED: 428,
  TOO_MANY_REQUESTS: 429,
  REQUEST_HEADER_FIELDS_TOO_LARGE: 431,
  UNAVAILABLE_FOR_LEGAL_REASONS: 451,
  INTERNAL_SERVER_ERROR: 500,
  NOT_IMPLEMENTED: 501,
  BAD_GATEWAY: 502,
  SERVICE_UNAVAILABLE: 503,
  GATEWAY_TIMEOUT: 504,
  HTTP_VERSION_NOT_SUPPORTED: 505,
  VARIANT_ALSO_NEGOTIATES: 506,
  INSUFFICIENT_STORAGE: 507,
  LOOP_DETECTED: 508,
  NOT_EXTENDED: 510,
  NETWORK_AUTHENTICATION_REQUIRED: 511,
};

/** Each `StatusCode` constant, by its path. */
const CODES_BY_PATH: ReadonlyMap<string, number> = new Map(
  STATUS_TYPES.flatMap((type) =>
    Object.entries(STATUS_CODES).map(([name, status]): [string, number] => [
      `${type}::${name}`,
      status,
    ]),
  ),
);

/** The number of `StatusCode::NAME` or the text of `Method::NAME`, for a name the http crate defines, or null. `type` is the type's path as its import gives it. */
export function httpConstant(
  type: string,
  name: string,
): string | number | null {
  // Each of the crate's `Method` constants has its own name as its text.
  return METHOD_TYPES.has(type) && /^[A-Z]+$/.test(name)
    ? name
    : (CODES_BY_PATH.get(`${type}::${name}`) ?? null);
}

/** The statuses each method of `StatusCode` that asks for a range is true for. */
export const STATUS_RANGE_METHODS: ReadonlyMap<string, StatusBounds> = new Map([
  ["is_informational", [100, 199]],
  ["is_success", [200, 299]],
  ["is_redirection", [300, 399]],
  ["is_client_error", [400, 499]],
  ["is_server_error", [500, 599]],
]);

/** The lowest and highest numbers `StatusCode::from_u16` accepts. */
export const STATUS_RANGE = { lowest: 100, highest: 999 } as const;
