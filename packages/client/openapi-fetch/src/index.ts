/**
 * @suss/client-openapi-fetch: the pack for HTTP requests made with
 * openapi-fetch.
 *
 * A function that calls a client `createClient` from openapi-fetch made
 * becomes a client of the route in the call. Each method is named for
 * the verb it sends, `client.GET("/items/{id}", init)`, and the path is
 * the OpenAPI path template, so it pairs with the route as written. The
 * client's `baseUrl` goes in front of it. The README lists what the pack
 * reads and where it stops.
 */

import {
  constructedFrom,
  httpRequests,
  requestRecognizersOf,
} from "@suss/recognize";

import type { ClientResponse, PatternPack } from "@suss/extractor";
import type { PackDeclaration } from "@suss/ir-core";
import type { RequestMethod } from "@suss/recognize";

/** The build of this pack, which the extraction cache keys on. */
const PACK_VERSION = "2";

/**
 * What a caller reads off the `{ data, error, response }` a call
 * resolves to. openapi-fetch hands a refused request back with `error`
 * set, and follows a redirect because fetch does. The result is an
 * object literal, so a spread copy of it keeps `error` and `response`.
 */
const RESPONSE: ClientResponse = {
  body: ["data"],
  failureDelivery: "response",
  redirectDelivery: "followed",
  redirectOption: { name: "redirect", handsBack: ["manual", "error"] },
  plainObject: true,
};

/**
 * A verb method, which takes the path first and the request init after
 * it. Every method spreads the init into a new object before it sends.
 */
function verb(sends: string): RequestMethod {
  return {
    sends,
    url: { at: 0 },
    options: { at: 1 },
    leavesArgumentsAlone: true,
  };
}

/** The verb methods, and `request(method, path, init)`, which takes the verb as written. */
const METHODS: Record<string, RequestMethod> = {
  GET: verb("GET"),
  PUT: verb("PUT"),
  POST: verb("POST"),
  DELETE: verb("DELETE"),
  OPTIONS: verb("OPTIONS"),
  HEAD: verb("HEAD"),
  PATCH: verb("PATCH"),
  TRACE: verb("TRACE"),
  request: {
    sends: { from: { at: 0 } },
    url: { at: 1 },
    options: { at: 2 },
    leavesArgumentsAlone: true,
  },
};

/**
 * The clients `createClient` makes, under the default import or the
 * named one. openapi-fetch strips one trailing slash from `baseUrl` and
 * writes the path after it.
 */
export const OPENAPI_FETCH = httpRequests({
  client: constructedFrom({
    from: ["openapi-fetch"],
    named: ["createClient", "default"],
  }),
})
  .methods(METHODS)
  .baseUrl({ at: 0, property: ["baseUrl"], joins: "appended" })
  .response(RESPONSE)
  .example(
    'createClient({ baseUrl: "https://api.example.com" }).GET("/orders")',
  );

export function openapiFetchPack(): PatternPack {
  return {
    name: "openapi-fetch",
    version: PACK_VERSION,
    protocol: "http",
    languages: ["typescript", "javascript"],

    discovery: [],
    requestRecognizers: requestRecognizersOf([OPENAPI_FETCH]),
    requiresImport: ["openapi-fetch"],

    terminals: [
      {
        kind: "return",
        match: { type: "returnStatement" },
        extraction: {},
      },
      {
        kind: "throw",
        match: { type: "throwExpression" },
        extraction: {},
      },
    ],

    inputMapping: {
      type: "positionalParams",
      params: [],
    },

    responseSemantics: [
      { name: "data", access: "property", semantics: { type: "body" } },
      // openapi-fetch sets `error` exactly when the response is not ok.
      {
        name: "error",
        access: "property",
        semantics: { type: "statusRange", min: 200, max: 299, outside: true },
      },
    ],
    failureDelivery: "response",
    redirectDelivery: "followed",
  };
}

/** What this pack reads, and what a project has to be using for it to. */
export const declares: PackDeclaration = {
  kind: "client",
  package: "@suss/client-openapi-fetch",
  sides: [{ semantics: "rest", role: "consumer" }],
  dependencies: [{ ecosystem: "npm", name: "openapi-fetch" }],
  reads:
    "openapi-fetch call sites: \`client.GET(path)\` and the other verb methods on a client \`createClient\` made.",
};

export default openapiFetchPack;
