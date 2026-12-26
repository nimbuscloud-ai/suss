/**
 * What Hono's own middleware, and the validators published beside it,
 * send instead of calling the next one, from the published source of
 * each major version the ranges cover.
 *
 * One that isn't here is one suss can't read, such as `some(...)` from
 * `hono/combine`, and every route behind it gets a gap that says so.
 */

import type {
  LibraryMaySend,
  LibraryRefusal,
  LibraryWrapper,
} from "@suss/extractor";

const HONO = { library: "hono", versions: ">=3.0.0 <6.0.0" };

function fromHono(
  module: string,
  name: string,
  refuses: readonly LibraryRefusal[] = [],
  mayAlso?: LibraryMaySend,
): LibraryWrapper {
  return {
    module: `hono/${module}`,
    name,
    versions: HONO,
    refuses,
    ...(mayAlso === undefined ? {} : { mayAlso }),
  };
}

/** Every one of these throws, for an `onError` handler to catch. */
function throws(refusal: LibraryRefusal): LibraryRefusal {
  return {
    ...refusal,
    raises: ["hono.HTTPException", "globalThis.Error"],
    statusFields: ["status"],
  };
}

const NO_CREDENTIALS = "the request has no valid credentials";
const NO_TOKEN = "the request has no valid token";

const BAD_REQUEST: LibraryRefusal = {
  when: "a value fails its schema",
  status: 400,
  // The hook gets the result first, and what it returns is sent instead.
  replacedBy: [{ at: 2 }],
};

export const HONO_MIDDLEWARE: readonly LibraryWrapper[] = [
  // These hand every request on. `cors` responds to a preflight request
  // alone, and `serveStatic` to one for a file that's there.
  fromHono("compress", "compress"),
  fromHono("context-storage", "contextStorage"),
  fromHono("cors", "cors"),
  fromHono("etag", "etag"),
  fromHono("jsx-renderer", "jsxRenderer"),
  fromHono("language", "languageDetector"),
  fromHono("logger", "logger"),
  fromHono("method-override", "methodOverride"),
  fromHono("powered-by", "poweredBy"),
  fromHono("pretty-json", "prettyJSON"),
  fromHono("request-id", "requestId"),
  fromHono("secure-headers", "secureHeaders"),
  fromHono("timing", "timing"),
  fromHono("bun", "serveStatic"),
  fromHono("cloudflare-workers", "serveStatic"),
  fromHono("deno", "serveStatic"),
  {
    module: "@hono/node-server/serve-static",
    name: "serveStatic",
    versions: { library: "@hono/node-server", versions: ">=1.0.0 <3.0.0" },
    refuses: [],
  },

  fromHono("basic-auth", "basicAuth", [
    throws({ when: NO_CREDENTIALS, status: 401 }),
  ]),
  fromHono("bearer-auth", "bearerAuth", [
    throws({ when: NO_TOKEN, status: 401 }),
    throws({ when: "the token isn't written the way one is", status: 400 }),
  ]),
  fromHono("jwt", "jwt", [throws({ when: NO_TOKEN, status: 401 })]),
  fromHono("jwk", "jwk", [throws({ when: NO_TOKEN, status: 401 })]),
  fromHono("body-limit", "bodyLimit", [
    throws({
      when: "the body is larger than the limit",
      status: 413,
      replacedBy: [{ at: 0, property: ["onError"] }],
    }),
  ]),
  fromHono("ip-restriction", "ipRestriction", [
    throws({
      when: "the client's address isn't allowed",
      status: 403,
      replacedBy: [{ at: 2 }],
    }),
  ]),

  fromHono("csrf", "csrf", [], {
    because: "a form sent from another origin gets a 403",
    statuses: [403],
  }),
  fromHono("timeout", "timeout", [], {
    because: "a request that takes too long gets a 504",
    statuses: [504],
  }),
  ...["appendTrailingSlash", "trimTrailingSlash"].map((name) =>
    fromHono("trailing-slash", name, [], {
      because: "a path with the other ending is redirected with a 301",
      statuses: [301],
    }),
  ),

  {
    module: "@hono/zod-validator",
    name: "zValidator",
    versions: { library: "@hono/zod-validator", versions: ">=0.2.0 <0.10.0" },
    refuses: [BAD_REQUEST],
  },
  {
    module: "@hono/standard-validator",
    name: "sValidator",
    versions: {
      library: "@hono/standard-validator",
      versions: ">=0.1.0 <0.5.0",
    },
    refuses: [BAD_REQUEST],
  },
];
