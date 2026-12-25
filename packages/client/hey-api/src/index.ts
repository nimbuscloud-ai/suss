/**
 * @suss/client-hey-api: the pack for the clients `@hey-api/openapi-ts`
 * generates.
 *
 * The generated SDK writes one function per operation, and each one
 * calls the client with the operation's path template:
 * `client.get({ url: "/items/{id}", ...options })`. A function that
 * makes that call becomes a client of the route, as one that calls axios
 * does. The older SDK's `request(OpenAPI, { method, url })` is read the
 * same way. The generator copies the client into the project, and the
 * pack knows that copy by the files the generator writes beside it. The
 * README lists what the pack reads and where it stops.
 */

import {
  constructedFrom,
  httpRequests,
  imported,
  requestRecognizersOf,
} from "@suss/recognize";

import type { ClientResponse, PatternPack } from "@suss/extractor";
import type { PackDeclaration } from "@suss/ir-core";
import type { RequestMethod } from "@suss/recognize";

/** The build of this pack, which the extraction cache keys on. */
const PACK_VERSION = "2";

/**
 * The package the generated client counts as. Newer versions of the
 * generator ship the client runtimes themselves and copy one in.
 */
const GENERATOR = "@hey-api/openapi-ts";

/** The client packages the SDK imported before the generator copied the client in. */
const CLIENT_PACKAGES = [
  "@hey-api/client-fetch",
  "@hey-api/client-axios",
  "@hey-api/client-next",
  "@hey-api/client-nuxt",
  "@hey-api/client-ofetch",
];

/**
 * Files the generator writes into the directory of the client it copies
 * in, and nowhere else in its output: the client's helpers, and the
 * options type of the older request function.
 */
const CLIENT_MARKERS = ["utils.gen.ts", "ApiRequestOptions.ts"];

/**
 * What a caller reads off the `{ data, error, response }` a call
 * resolves to. Unless a call or the client sets `throwOnError`, a
 * refused request comes back with `error` set. The clients build the
 * result as an object literal, so a spread copy of it keeps its members.
 */
const RESPONSE: ClientResponse = {
  body: ["data"],
  failureDelivery: "response",
  failureOption: { name: "throwOnError", throwsOn: [true] },
  redirectDelivery: "followed",
  plainObject: true,
};

/**
 * The older request function resolves to the body itself, and throws an
 * `ApiError` for every status outside 2xx.
 */
const REQUEST_RESPONSE: ClientResponse = {
  body: [],
  failureDelivery: "exception",
  redirectDelivery: "followed",
};

/** A verb method, which takes one options object with the path template as `url`. */
function verb(sends: string): RequestMethod {
  return { sends, url: { at: 0, property: ["url"] }, options: { at: 0 } };
}

const METHODS: Record<string, RequestMethod> = {
  get: verb("GET"),
  put: verb("PUT"),
  post: verb("POST"),
  delete: verb("DELETE"),
  options: verb("OPTIONS"),
  head: verb("HEAD"),
  patch: verb("PATCH"),
  trace: verb("TRACE"),
  connect: verb("CONNECT"),
  request: {
    sends: { from: { at: 0, property: ["method"] }, default: "GET" },
    url: { at: 0, property: ["url"] },
    options: { at: 0 },
  },
};

/** The function the generated client builds its config with, which keeps every option it is passed. */
const CREATE_CONFIG = imported({
  from: [GENERATOR, ...CLIENT_PACKAGES],
  named: ["createConfig"],
});

/**
 * The SDK's calls on the client `createClient` makes. The base URL is in
 * the config the client is made with, `baseUrl` for the fetch client and
 * `baseURL` for the axios one, which the generated client passes through
 * `createConfig`. The client writes the path after it.
 */
export const HEY_API_CLIENT = httpRequests({
  client: constructedFrom({
    from: [GENERATOR, ...CLIENT_PACKAGES],
    named: ["createClient"],
  }),
})
  .methods(METHODS)
  .baseUrl({
    of: [{ to: "argument", at: 0, origin: CREATE_CONFIG }],
    itself: true,
    at: 0,
    property: ["baseUrl", "baseURL"],
    joins: "appended",
    resetBy: ["setConfig"],
  })
  .response(RESPONSE)
  .example(
    'createClient({ baseUrl: "https://api.example.com" }).get({ url: "/orders" })',
  );

/** The older SDK's one request function, which takes the method and the path template after the config. */
const REQUEST_FUNCTION: Record<string, RequestMethod> = {
  request: {
    sends: { from: { at: 1, property: ["method"] }, default: "GET" },
    url: { at: 1, property: ["url"] },
    options: { at: 1 },
  },
};

/**
 * The older SDK's calls of `request(OpenAPI, options)`. The `OpenAPI`
 * config states the base, and counts as part of the client, since an
 * application sets `OpenAPI.BASE` at run time.
 */
export const HEY_API_REQUEST = httpRequests({
  client: imported({
    from: [GENERATOR],
    named: [...Object.keys(REQUEST_FUNCTION), "OpenAPI"],
  }),
})
  .methods(REQUEST_FUNCTION)
  .baseUrl({
    on: "call",
    at: 0,
    property: ["BASE"],
    joins: "appended",
    resetBy: ["BASE"],
  })
  .response(REQUEST_RESPONSE);

export function heyApiPack(): PatternPack {
  return {
    name: "hey-api",
    version: PACK_VERSION,
    protocol: "http",
    languages: ["typescript", "javascript"],

    discovery: [],
    requestRecognizers: requestRecognizersOf([HEY_API_CLIENT, HEY_API_REQUEST]),
    requiresImport: [GENERATOR, ...CLIENT_PACKAGES],
    generatedModules: { of: GENERATOR, markers: CLIENT_MARKERS },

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
      // A client that hands a refused request back sets `error` exactly
      // when the response is not ok, as openapi-fetch does.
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
  package: "@suss/client-hey-api",
  sides: [{ semantics: "rest", role: "consumer" }],
  dependencies: [GENERATOR, ...CLIENT_PACKAGES].map((name) => ({
    ecosystem: "npm",
    name,
  })),
  reads:
    "The SDK functions \`@hey-api/openapi-ts\` generates, each a client of the operation whose path it states.",
};

export default heyApiPack;
