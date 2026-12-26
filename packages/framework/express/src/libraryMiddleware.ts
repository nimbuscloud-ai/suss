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

/** A package whose middleware hands every request on, or responds only for a path of its own. One with such a path has an entry in `PACKAGES` too. */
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
  ...handsOn("@promster/express", ">=16.0.0 <17.0.0", ["createMiddleware"]),
  // Its error handler records the error and passes it to the next one.
  ...handsOn("@sentry/node", ">=4.0.0 <12.0.0", ["*"]),
  ...handsOn("aws-xray-sdk-express", ">=2.0.0 <4.0.0", [
    "openSegment",
    "closeSegment",
  ]),
  ...handsOn("cls-rtracer", ">=1.0.0 <4.0.0", ["expressMiddleware"]),
  ...handsOn("compression", ">=1.0.0 <2.0.0"),
  ...handsOn("connect-busboy", ">=0.0.3 <2.0.0"),
  ...handsOn("connect-flash", ">=0.1.0 <0.2.0"),
  ...handsOn("connect-history-api-fallback", ">=1.0.0 <3.0.0"),
  ...handsOn("connect-livereload", ">=0.5.0 <0.7.0"),
  ...handsOn("connect-pause", ">=1.0.0 <2.0.0", ["default", "pause"]),
  ...handsOn("cookie-parser", ">=1.0.0 <2.0.0"),
  ...handsOn("cookie-session", ">=1.0.0 <3.0.0"),
  ...handsOn("dns-prefetch-control", ">=0.3.0 <0.4.0"),
  ...handsOn("dont-sniff-mimetype", ">=1.0.0 <2.0.0"),
  ...handsOn("expect-ct", ">=0.3.0 <2.0.0"),
  // Serves the files of a folder. One that isn't there is handed on.
  ...handsOn("express", ">=4.0.0 <6.0.0", ["static"]),
  ...handsOn("express-ejs-layouts", ">=1.0.0 <3.0.0"),
  ...handsOn("express-flash", ">=0.0.2 <0.1.0"),
  ...handsOn("express-http-context", ">=1.0.0 <3.0.0", ["middleware"]),
  ...handsOn("express-logging", ">=1.0.0 <2.0.0"),
  ...handsOn("express-mongo-sanitize", ">=1.0.0 <3.0.0"),
  ...handsOn("express-pino-logger", ">=4.0.0 <8.0.0"),
  ...handsOn("express-prom-bundle", ">=5.0.0 <10.0.0"),
  ...handsOn("express-request-id", ">=1.0.0 <4.0.0"),
  ...handsOn("express-session", ">=1.0.0 <2.0.0"),
  ...handsOn("express-slow-down", ">=1.0.0 <4.0.0"),
  ...handsOn("express-urlrewrite", ">=1.0.0 <3.0.0"),
  ...handsOn("express-useragent", ">=1.0.0 <3.0.0", ["express"]),
  // `body("email")`, and `body("email").isEmail()` below. What they find
  // is for the handler to read.
  ...handsOn("express-validator", ">=1.0.0 <8.0.0", ["*"]),
  ...handsOn("express-winston", ">=2.0.0 <5.0.0", ["logger", "errorLogger"]),
  ...handsOn("express-xss-sanitizer", ">=1.0.0 <3.0.0", ["xss"]),
  ...handsOn("feature-policy", ">=0.6.0 <0.7.0"),
  ...handsOn("frameguard", ">=3.0.0 <5.0.0"),
  ...handsOn("helmet", ">=1.0.0 <10.0.0", ["*"]),
  ...handsOn("helmet-crossdomain", ">=0.5.0 <0.6.0"),
  ...handsOn("helmet-csp", ">=2.0.0 <6.0.0"),
  ...handsOn("hide-powered-by", ">=1.0.0 <2.0.0"),
  ...handsOn("hpp", ">=0.1.0 <0.3.0"),
  ...handsOn("hsts", ">=1.0.0 <5.0.0"),
  ...handsOn("i18next-http-middleware", ">=1.0.0 <4.0.0", ["handle"]),
  ...handsOn("ienoopen", ">=1.0.0 <2.0.0"),
  ...handsOn("lusca", ">=1.0.0 <2.0.0", [
    "csp",
    "hsts",
    "nosniff",
    "p3p",
    "referrerPolicy",
    "xframe",
    "xssProtection",
  ]),
  ...handsOn("method-override", ">=1.0.0 <4.0.0"),
  ...handsOn("morgan", ">=1.0.0 <2.0.0"),
  ...handsOn("nocache", ">=1.0.0 <5.0.0"),
  ...handsOn("passport", ">=0.4.0 <0.8.0", ["initialize", "session"]),
  ...handsOn("pino-http", ">=1.0.0 <12.0.0", ["default", "pinoHttp"]),
  ...handsOn("referrer-policy", ">=1.0.0 <3.0.0"),
  ...handsOn("request-ip", ">=1.0.0 <4.0.0", ["mw"]),
  ...handsOn("response-time", ">=1.0.0 <3.0.0"),
  ...handsOn("serve-favicon", ">=2.0.0 <3.0.0"),
  ...handsOn("serve-static", ">=1.0.0 <3.0.0"),
  ...handsOn("shrink-ray-current", ">=4.0.0 <5.0.0"),
  ...handsOn("sirv", ">=1.0.0 <4.0.0"),
  // `setup` sends the page to every request it gets, so it isn't here.
  ...handsOn("swagger-ui-express", ">=2.0.0 <6.0.0", [
    "serve",
    "serveFiles",
    "serveWithOptions",
  ]),
  ...handsOn("webpack-hot-middleware", ">=2.0.0 <3.0.0"),
  ...handsOn("x-xss-protection", ">=1.0.0 <3.0.0"),
  ...handsOn("xss-clean", ">=0.1.0 <0.2.0"),
  {
    module: "express-validator",
    name: "*",
    method: "*",
    versions: { library: "express-validator", versions: ">=1.0.0 <8.0.0" },
    refuses: [],
  },
  // Rollbar's error handler passes the error on too.
  {
    module: "rollbar",
    name: "default",
    method: "errorHandler",
    versions: { library: "rollbar", versions: ">=2.0.0 <5.0.0" },
    refuses: [],
  },
];

/** A package whose middleware may respond, where the app's code doesn't say for which requests. */
function maySend(
  library: string,
  versions: string,
  mayAlso: LibraryMaySend,
  names: readonly string[] = ["default"],
): LibraryWrapper[] {
  return handsOn(library, versions, names).map((entry) => ({
    ...entry,
    mayAlso,
  }));
}

const NO_CSRF_TOKEN: LibraryMaySend = {
  because: "a request without a valid CSRF token gets a 403, unless it's a GET",
  statuses: [403],
};

const OPENID = "express-openid-connect";
const OPENID_VERSIONS = ">=2.0.0 <4.0.0";
const BEARER = "express-oauth2-jwt-bearer";
const BEARER_VERSIONS = ">=1.0.0 <2.0.0";
const UPLOADS = "graphql-upload";
const UNREADABLE_UPLOAD: LibraryMaySend = {
  because:
    "an upload it can't parse gets a 400, and one that's too large or has too many files a 413",
  statuses: [400, 413],
};

const MAY_SEND: readonly LibraryWrapper[] = [
  ...maySend(
    "@clerk/express",
    ">=1.0.0 <3.0.0",
    {
      because:
        "a browser may be redirected to renew its session, and a request it can't pass on to Clerk gets a 400",
      statuses: [307, 400],
    },
    ["clerkMiddleware"],
  ),
  ...maySend(
    "@clerk/express",
    ">=1.0.0 <3.0.0",
    {
      because: "a browser that isn't signed in is redirected to sign in",
      statuses: [302, 307, 400],
    },
    ["requireAuth"],
  ),
  ...maySend(
    "apicache",
    ">=1.0.0 <2.0.0",
    {
      because: "a response it has kept may be sent as a 304",
      statuses: [304],
    },
    ["middleware"],
  ),
  // An app without the package's `errors()` sends the 500.
  ...maySend(
    "celebrate",
    ">=10.0.0 <17.0.0",
    {
      because:
        "a request that isn't valid gets a 400 from the package's `errors()`, and a 500 without it",
      statuses: [400, 500],
    },
    ["celebrate", "errors"],
  ),
  ...maySend("connect-slashes", ">=1.0.0 <2.0.0", {
    because: "a path without a slash at its end is redirected",
    statuses: [301],
  }),
  ...maySend("connect-timeout", ">=1.0.0 <2.0.0", {
    because: "a request that takes too long gets a 503",
    statuses: [503],
  }),
  // A preflight request is the only one it responds to.
  ...maySend("cors", ">=1.0.0 <3.0.0", {
    because: "an `origin` function that fails gives a 500",
    statuses: [500],
  }),
  ...maySend("csurf", ">=1.0.0 <2.0.0", NO_CSRF_TOKEN),
  ...maySend("express-bearer-token", ">=2.0.0 <4.0.0", {
    because: "a request with a token in two places gets a 400",
    statuses: [400],
  }),
  ...maySend("express-fileupload", ">=1.0.0 <2.0.0", {
    because:
      "with `abortOnLimit` a file that's too large gets a 413, and a form it can't parse gives a 500",
    statuses: [413, 500],
  }),
  ...maySend("express-formidable", ">=1.0.0 <2.0.0", {
    because: "a form it can't parse gives a 500",
    statuses: [500],
  }),
  ...maySend(
    "express-ipfilter",
    ">=1.0.0 <3.0.0",
    {
      because: "an address that isn't let in gets a 403",
      statuses: [403],
    },
    ["IpFilter"],
  ),
  ...maySend(
    "express-openapi-validator",
    ">=4.0.0 <6.0.0",
    {
      because:
        "a request the OpenAPI document doesn't allow gets an error status, and so may a response",
      statuses: [400, 401, 403, 404, 405, 406, 413, 415, 500],
    },
    ["middleware"],
  ),
  // `authRequired: false` turns this off for `auth`.
  ...maySend(
    OPENID,
    OPENID_VERSIONS,
    {
      because:
        "a request without a session is redirected to sign in or gets a 401, and a sign-in that fails a 400",
      statuses: [302, 400, 401],
    },
    ["auth"],
  ),
  ...maySend(
    OPENID,
    OPENID_VERSIONS,
    {
      because:
        "a request without the session it asks for is redirected to sign in or gets a 401",
      statuses: [302, 401],
    },
    ["requiresAuth", "claimCheck", "claimEquals", "claimIncludes"],
  ),
  ...maySend(
    BEARER,
    BEARER_VERSIONS,
    {
      because:
        "a token without the claim gets a 401, and one without the scope a 403",
      statuses: [401, 403],
    },
    [
      "claimCheck",
      "claimEquals",
      "claimIncludes",
      "requiredScopes",
      "scopeIncludesAny",
    ],
  ),
  ...maySend("express-static-gzip", ">=1.0.0 <4.0.0", {
    because: "a path it can't decode gets a 400",
    statuses: [400],
  }),
  ...maySend(
    "express-validation",
    ">=3.0.0 <5.0.0",
    {
      because: "a request that isn't valid gets a 400",
      statuses: [400],
    },
    ["validate"],
  ),
  ...maySend("express-xml-bodyparser", ">=0.4.0 <0.5.0", {
    because: "a body it can't parse gets a 400, and one without a length a 411",
    statuses: [400, 411],
  }),
  ...maySend(UPLOADS, ">=8.0.0 <15.0.0", UNREADABLE_UPLOAD, [
    "graphqlUploadExpress",
  ]),
  // From version 13 on, each function has a module of its own.
  ...[
    `${UPLOADS}/public/graphqlUploadExpress.js`,
    `${UPLOADS}/graphqlUploadExpress.js`,
    `${UPLOADS}/graphqlUploadExpress.mjs`,
  ].map((module) => ({
    module,
    name: "default",
    versions: { library: UPLOADS, versions: ">=13.0.0 <19.0.0" },
    refuses: [],
    mayAlso: UNREADABLE_UPLOAD,
  })),
  ...maySend("lusca", ">=1.0.0 <2.0.0", NO_CSRF_TOKEN, ["default", "csrf"]),
  ...maySend("serve-index", ">=1.9.0 <2.0.0", {
    because:
      "a request that isn't a GET gets a 405, and one for a folder it won't list another error",
    statuses: [400, 403, 405, 406, 414],
  }),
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
  // `guard({ permissionsProperty: "roles" }).check("admin")`.
  {
    module: "express-jwt-permissions",
    name: "default",
    method: "check",
    versions: {
      library: "express-jwt-permissions",
      versions: ">=1.0.0 <2.0.0",
    },
    refuses: [],
    mayAlso: {
      because: "a user without the permission gets a 403",
      statuses: [403],
    },
  },
  // Each gives an object with the check in it: `csrf.doubleCsrfProtection`.
  {
    module: "csrf-csrf",
    name: "doubleCsrf",
    method: "doubleCsrfProtection",
    versions: { library: "csrf-csrf", versions: ">=2.0.0 <5.0.0" },
    refuses: [],
    mayAlso: NO_CSRF_TOKEN,
  },
  {
    module: "csrf-sync",
    name: "csrfSync",
    method: "csrfSynchronisedProtection",
    versions: { library: "csrf-sync", versions: ">=2.0.0 <5.0.0" },
    refuses: [],
    mayAlso: NO_CSRF_TOKEN,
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
  ...MAY_SEND,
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
    module: "express-basic-auth",
    name: "default",
    versions: { library: "express-basic-auth", versions: ">=1.0.0 <2.0.0" },
    refuses: [{ when: NO_CREDENTIALS, status: 401 }],
  },
  // `auth.connect(basic)`, and from version 4 of `http-auth` on a package of its own.
  ...[
    { library: "http-auth", name: "connect", versions: ">=3.0.0 <4.0.0" },
    {
      library: "http-auth-connect",
      name: "default",
      versions: ">=1.0.0 <2.0.0",
    },
  ].map(({ library, name, versions }) => ({
    module: library,
    name,
    versions: { library, versions },
    refuses: [{ when: NO_CREDENTIALS, status: 401 }],
    mayAlso: {
      because: "its `proxy` option makes the 401 a 407",
      statuses: [407],
    },
  })),
  {
    module: BEARER,
    name: "auth",
    versions: { library: BEARER, versions: BEARER_VERSIONS },
    refuses: [
      {
        when: "the request has no valid token",
        status: 401,
        raises: [`${BEARER}.UnauthorizedError`, "globalThis.Error"],
        statusFields: ["status", "statusCode"],
        offWith: { argument: { at: 0, property: ["authRequired"] }, is: false },
      },
    ],
    mayAlso: {
      because: "a request with a token in two places gets a 400",
      statuses: [400],
    },
  },
];
