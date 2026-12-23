// The members of the `HttpStatus` enum `@nestjs/common` exports, with the
// number each one is. A project read without its dependencies installed
// has no declaration of the enum to read them from.

const HTTP_STATUS: Record<string, number> = {
  CONTINUE: 100,
  SWITCHING_PROTOCOLS: 101,
  PROCESSING: 102,
  EARLYHINTS: 103,
  OK: 200,
  CREATED: 201,
  ACCEPTED: 202,
  NON_AUTHORITATIVE_INFORMATION: 203,
  NO_CONTENT: 204,
  RESET_CONTENT: 205,
  PARTIAL_CONTENT: 206,
  MULTI_STATUS: 207,
  ALREADY_REPORTED: 208,
  CONTENT_DIFFERENT: 210,
  AMBIGUOUS: 300,
  MOVED_PERMANENTLY: 301,
  FOUND: 302,
  SEE_OTHER: 303,
  NOT_MODIFIED: 304,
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
  REQUESTED_RANGE_NOT_SATISFIABLE: 416,
  EXPECTATION_FAILED: 417,
  I_AM_A_TEAPOT: 418,
  MISDIRECTED: 421,
  UNPROCESSABLE_ENTITY: 422,
  LOCKED: 423,
  FAILED_DEPENDENCY: 424,
  PRECONDITION_REQUIRED: 428,
  TOO_MANY_REQUESTS: 429,
  UNRECOVERABLE_ERROR: 456,
  INTERNAL_SERVER_ERROR: 500,
  NOT_IMPLEMENTED: 501,
  BAD_GATEWAY: 502,
  SERVICE_UNAVAILABLE: 503,
  GATEWAY_TIMEOUT: 504,
  HTTP_VERSION_NOT_SUPPORTED: 505,
  INSUFFICIENT_STORAGE: 507,
  LOOP_DETECTED: 508,
};

/** Each member keyed by the path a decorator reads it under, `HttpStatus.NO_CONTENT`. */
export const HTTP_STATUS_CONSTANTS: Record<string, number> = Object.fromEntries(
  Object.entries(HTTP_STATUS).map(([member, status]) => [
    `HttpStatus.${member}`,
    status,
  ]),
);

/** The status each exception class `@nestjs/common` exports sends, and which argument has it for `new HttpException(body, status)`. */
export const NEST_EXCEPTIONS = {
  codes: {
    BadRequestException: 400,
    UnauthorizedException: 401,
    ForbiddenException: 403,
    NotFoundException: 404,
    MethodNotAllowedException: 405,
    NotAcceptableException: 406,
    RequestTimeoutException: 408,
    ConflictException: 409,
    GoneException: 410,
    PreconditionFailedException: 412,
    PayloadTooLargeException: 413,
    UnsupportedMediaTypeException: 415,
    ImATeapotException: 418,
    MisdirectedException: 421,
    UnprocessableEntityException: 422,
    InternalServerErrorException: 500,
    NotImplementedException: 501,
    BadGatewayException: 502,
    ServiceUnavailableException: 503,
    GatewayTimeoutException: 504,
    HttpVersionNotSupportedException: 505,
  },
  statusArgument: { HttpException: 1 },
};

/** The exception Nest itself throws for each status, for an exception filter to catch. */
export const NEST_RAISES: Record<number, string[]> = Object.fromEntries(
  Object.entries(NEST_EXCEPTIONS.codes).map(([name, status]) => [
    status,
    [
      `@nestjs/common.${name}`,
      "@nestjs/common.HttpException",
      "globalThis.Error",
    ],
  ]),
);
