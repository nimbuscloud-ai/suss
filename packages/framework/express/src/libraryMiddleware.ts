/**
 * What the middleware packages people put in front of an Express route
 * send instead of handing the request on, read from the published source
 * of the newest release of each major version the ranges cover. NestJS's
 * pack uses the list too, since a Nest app on Express takes the same
 * middleware.
 *
 * A package that isn't here is one suss can't read, and every route
 * behind it gets a gap that says so. A handler written in the project
 * needs no entry.
 */

import type {
  LibraryMaySend,
  LibraryRefusal,
  LibraryWrapper,
} from "@suss/extractor";

/** A package whose middleware hands every request on, or responds only for a path of its own. */
function handsOn(
  library: string,
  versions: string,
  names: readonly string[] = ["default"],
): LibraryWrapper[] {
  return names.map((name) => ({
    module: library,
    name,
    versions: { library, versions },
    refuses: [],
  }));
}

const HAND_ON: readonly LibraryWrapper[] = [
  ...handsOn("compression", ">=1.0.0 <2.0.0"),
  ...handsOn("connect-flash", ">=0.1.0 <0.2.0"),
  ...handsOn("cookie-parser", ">=1.0.0 <2.0.0"),
  ...handsOn("cookie-session", ">=1.0.0 <3.0.0"),
  // Serves the files of a folder. One that isn't there is handed on.
  ...handsOn("express", ">=4.0.0 <6.0.0", ["static"]),
  ...handsOn("express-flash", ">=0.0.2 <0.1.0"),
  ...handsOn("express-mongo-sanitize", ">=1.0.0 <3.0.0"),
  ...handsOn("express-session", ">=1.0.0 <2.0.0"),
  ...handsOn("express-slow-down", ">=1.0.0 <4.0.0"),
  ...handsOn("express-useragent", ">=1.0.0 <3.0.0", ["express"]),
  // `body("email")`, and `body("email").isEmail()` below. What they find
  // is for the handler to read.
  ...handsOn("express-validator", ">=1.0.0 <8.0.0", ["*"]),
  ...handsOn("helmet", ">=1.0.0 <10.0.0", ["*"]),
  ...handsOn("hpp", ">=0.1.0 <0.3.0"),
  ...handsOn("method-override", ">=1.0.0 <4.0.0"),
  ...handsOn("morgan", ">=1.0.0 <2.0.0"),
  ...handsOn("passport", ">=0.4.0 <0.8.0", ["initialize", "session"]),
  ...handsOn("pino-http", ">=1.0.0 <12.0.0", ["default", "pinoHttp"]),
  ...handsOn("response-time", ">=1.0.0 <3.0.0"),
  ...handsOn("serve-favicon", ">=2.0.0 <3.0.0"),
  ...handsOn("serve-static", ">=1.0.0 <3.0.0"),
  // Its error handler records the error and passes it to the next one.
  ...handsOn("@sentry/node", ">=4.0.0 <12.0.0", ["*"]),
  {
    module: "express-validator",
    name: "*",
    method: "*",
    versions: { library: "express-validator", versions: ">=1.0.0 <8.0.0" },
    refuses: [],
  },
];

// Parsers pass these to `next` with a status, for the app's error handler
// or Express itself to send. A `verify` function that throws gives a 403,
// which is left out because most of them only keep the raw body.
const UNREADABLE_BODY: LibraryMaySend = {
  because:
    "a body it can't parse gets a 400, one that's too large a 413, and one in an unsupported encoding a 415",
  statuses: [400, 413, 415],
};

/** The parsers `express` and `body-parser` both export. */
function bodyParsers(library: string, versions: string): LibraryWrapper[] {
  return ["json", "raw", "text", "urlencoded"].map((name) => ({
    module: library,
    name,
    versions: { library, versions },
    refuses: [],
    mayAlso: UNREADABLE_BODY,
  }));
}

const PASSPORT = { library: "passport", versions: ">=0.4.0 <0.8.0" };
const NO_CREDENTIALS = "the request has no valid credentials";

const FAILURE_REDIRECT = { argument: { at: 1, property: ["failureRedirect"] } };
const FAIL_WITH_ERROR = { argument: { at: 1, property: ["failWithError"] } };

// With a callback, `authenticate(name, callback)` or `authenticate(name,
// options, callback)`, the app's own code sends every response.
const CALLBACK = [
  { argument: { at: 1 }, isFunction: true },
  { argument: { at: 2 }, isFunction: true },
] as const;

const PASSPORT_REFUSES: readonly LibraryRefusal[] = [
  {
    when: NO_CREDENTIALS,
    status: 302,
    onlyWith: FAILURE_REDIRECT,
    offWith: CALLBACK,
  },
  {
    when: NO_CREDENTIALS,
    status: 401,
    raises: ["passport.AuthenticationError", "globalThis.Error"],
    statusFields: ["status"],
    onlyWith: FAIL_WITH_ERROR,
    offWith: [FAILURE_REDIRECT, ...CALLBACK],
  },
  {
    when: NO_CREDENTIALS,
    status: 401,
    offWith: [FAILURE_REDIRECT, FAIL_WITH_ERROR, ...CALLBACK],
  },
];

/** `passport.authenticate(...)`, and `authorize`, which is the same function. Also on a `new Passport()`. */
const PASSPORT_GUARDS: readonly LibraryWrapper[] = [
  "authenticate",
  "authorize",
].flatMap((method) => {
  const sends = {
    module: "passport",
    versions: PASSPORT,
    refuses: PASSPORT_REFUSES,
    mayAlso: {
      because:
        "its strategy may redirect the browser to sign in, or fail with a 400 or a 403",
      statuses: [302, 400, 403],
    },
  };
  return [
    { ...sends, name: method },
    { ...sends, name: "Passport", method },
    { ...sends, name: "Authenticator", method },
  ];
});

const TOO_MANY: LibraryRefusal = {
  when: "the client has sent too many requests",
  status: 429,
  statusFrom: { at: 0, property: ["statusCode"] },
};

/** `rateLimit({ max: 100 })`. Version 1 has no `handler` option. */
const RATE_LIMITS: readonly LibraryWrapper[] = [
  {
    module: "express-rate-limit",
    name: "default",
    versions: { library: "express-rate-limit", versions: ">=1.0.0 <2.0.0" },
    refuses: [TOO_MANY],
  },
  ...["default", "rateLimit"].map((name) => ({
    module: "express-rate-limit",
    name,
    versions: { library: "express-rate-limit", versions: ">=2.0.0 <9.0.0" },
    refuses: [{ ...TOO_MANY, replacedBy: [{ at: 0, property: ["handler"] }] }],
  })),
];

const JWT_MODULE = "express-jwt";

/** `jwt({ secret })` up to version 6, and `expressjwt({ secret })` from 7 on. */
const TOKEN_GUARDS: readonly LibraryWrapper[] = [
  { name: "default", versions: ">=1.0.0 <7.0.0" },
  { name: "expressjwt", versions: ">=7.0.0 <9.0.0" },
].flatMap(({ name, versions }) => {
  const checks = {
    module: JWT_MODULE,
    name,
    versions: { library: JWT_MODULE, versions },
  };
  return [
    {
      ...checks,
      refuses: [
        {
          when: "the request has no valid token",
          status: 401,
          raises: [`${JWT_MODULE}.UnauthorizedError`, "globalThis.Error"],
          statusFields: ["status"],
        },
      ],
    },
    // `.unless({ path: ["/login"] })` lets some paths through.
    {
      ...checks,
      method: "unless",
      refuses: [],
      mayAlso: {
        because:
          "a request without a valid token gets a 401, except on the paths `unless` leaves out",
        statuses: [401],
      },
    },
  ];
});

/** Express middleware that can respond, for the packs of frameworks that run on Express. */
export const EXPRESS_MIDDLEWARE: readonly LibraryWrapper[] = [
  ...HAND_ON,
  ...bodyParsers("express", ">=4.16.0 <6.0.0"),
  ...bodyParsers("body-parser", ">=1.0.0 <3.0.0"),
  ...PASSPORT_GUARDS,
  ...RATE_LIMITS,
  ...TOKEN_GUARDS,
  {
    module: "body-parser",
    name: "default",
    versions: { library: "body-parser", versions: ">=1.0.0 <2.0.0" },
    refuses: [],
    mayAlso: UNREADABLE_BODY,
  },
  {
    module: "connect-timeout",
    name: "default",
    versions: { library: "connect-timeout", versions: ">=1.0.0 <2.0.0" },
    refuses: [],
    mayAlso: {
      because: "a request that takes too long gets a 503",
      statuses: [503],
    },
  },
  // A preflight request is the only one it responds to.
  {
    module: "cors",
    name: "default",
    versions: { library: "cors", versions: ">=1.0.0 <3.0.0" },
    refuses: [],
    mayAlso: {
      because: "an `origin` function that fails gives a 500",
      statuses: [500],
    },
  },
  {
    module: "csurf",
    name: "default",
    versions: { library: "csurf", versions: ">=1.0.0 <2.0.0" },
    refuses: [],
    mayAlso: {
      because:
        "a request without a valid CSRF token gets a 403, unless it's a GET",
      statuses: [403],
    },
  },
  {
    module: "express-basic-auth",
    name: "default",
    versions: { library: "express-basic-auth", versions: ">=1.0.0 <2.0.0" },
    refuses: [{ when: NO_CREDENTIALS, status: 401 }],
  },
  // `upload.single("photo")`, where `upload` is `multer(options)`.
  {
    module: "multer",
    name: "default",
    method: "*",
    versions: { library: "multer", versions: ">=1.0.0 <3.0.0" },
    refuses: [],
    mayAlso: {
      because: "a file it doesn't accept gives a 500",
      statuses: [500],
    },
  },
];
