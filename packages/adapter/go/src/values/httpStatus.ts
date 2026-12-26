/**
 * net/http's `Status*` and `Method*` constants. `http.StatusCreated` reads
 * as 201 and `http.MethodGet` as "GET" where `http` is net/http. Routers all
 * write these, so they are stated once here and no pack repeats them. A
 * project's own constants come through the facts instead. The spellings
 * are Go's, from its `status.go` and `method.go`.
 */

export const NET_HTTP = "net/http";

export const HTTP_METHOD: Readonly<Record<string, string>> = {
  MethodGet: "GET",
  MethodHead: "HEAD",
  MethodPost: "POST",
  MethodPut: "PUT",
  MethodPatch: "PATCH",
  MethodDelete: "DELETE",
  MethodConnect: "CONNECT",
  MethodOptions: "OPTIONS",
  MethodTrace: "TRACE",
};

/** The verb net/http gives a `Method*` name, or null for any other name. */
export function httpMethodString(name: string): string | null {
  return Object.hasOwn(HTTP_METHOD, name) ? (HTTP_METHOD[name] ?? null) : null;
}

export const HTTP_STATUS: Readonly<Record<string, number>> = {
  StatusContinue: 100,
  StatusSwitchingProtocols: 101,
  StatusProcessing: 102,
  StatusEarlyHints: 103,

  StatusOK: 200,
  StatusCreated: 201,
  StatusAccepted: 202,
  StatusNonAuthoritativeInfo: 203,
  StatusNoContent: 204,
  StatusResetContent: 205,
  StatusPartialContent: 206,
  StatusMultiStatus: 207,
  StatusAlreadyReported: 208,
  StatusIMUsed: 226,

  StatusMultipleChoices: 300,
  StatusMovedPermanently: 301,
  StatusFound: 302,
  StatusSeeOther: 303,
  StatusNotModified: 304,
  StatusUseProxy: 305,
  StatusTemporaryRedirect: 307,
  StatusPermanentRedirect: 308,

  StatusBadRequest: 400,
  StatusUnauthorized: 401,
  StatusPaymentRequired: 402,
  StatusForbidden: 403,
  StatusNotFound: 404,
  StatusMethodNotAllowed: 405,
  StatusNotAcceptable: 406,
  StatusProxyAuthRequired: 407,
  StatusRequestTimeout: 408,
  StatusConflict: 409,
  StatusGone: 410,
  StatusLengthRequired: 411,
  StatusPreconditionFailed: 412,
  StatusRequestEntityTooLarge: 413,
  StatusRequestURITooLong: 414,
  StatusUnsupportedMediaType: 415,
  StatusRequestedRangeNotSatisfiable: 416,
  StatusExpectationFailed: 417,
  StatusTeapot: 418,
  StatusMisdirectedRequest: 421,
  StatusUnprocessableEntity: 422,
  StatusLocked: 423,
  StatusFailedDependency: 424,
  StatusTooEarly: 425,
  StatusUpgradeRequired: 426,
  StatusPreconditionRequired: 428,
  StatusTooManyRequests: 429,
  StatusRequestHeaderFieldsTooLarge: 431,
  StatusUnavailableForLegalReasons: 451,

  StatusInternalServerError: 500,
  StatusNotImplemented: 501,
  StatusBadGateway: 502,
  StatusServiceUnavailable: 503,
  StatusGatewayTimeout: 504,
  StatusHTTPVersionNotSupported: 505,
  StatusVariantAlsoNegotiates: 506,
  StatusInsufficientStorage: 507,
  StatusLoopDetected: 508,
  StatusNotExtended: 510,
  StatusNetworkAuthenticationRequired: 511,
};

/** The number net/http gives a `Status*` name, or null for any other name. */
export function httpStatusNumber(name: string): number | null {
  return Object.hasOwn(HTTP_STATUS, name) ? (HTTP_STATUS[name] ?? null) : null;
}
