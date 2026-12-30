/**
 * @suss/client-net-http: the Ruby pack for HTTP requests made with
 * Ruby's built-in
 * [Net::HTTP](https://docs.ruby-lang.org/en/master/Net/HTTP.html).
 *
 * A method that calls Net::HTTP becomes a client of the route in the
 * call. It can call a module method directly, or build a request object
 * and send that. The README lists what the pack reads and where it
 * stops.
 */

import {
  constructedFrom,
  httpRequests,
  imported,
  requestRecognizersOf,
  verbs,
} from "@suss/recognize";

import { RESPONSE_CLASSES } from "./responseClasses.js";

import type { RubyPack } from "@suss/adapter-ruby";
import type { PackDeclaration } from "@suss/ir-core";
import type { RequestMethod, UrlArgument } from "@suss/recognize";

/** The build of this pack, which the extraction cache keys on. */
const PACK_VERSION = "6";

/** Methods that send a request without a request object. */
const VERB_METHODS: Record<string, string> = {
  get: "GET",
  get_response: "GET",
  get_print: "GET",
  post: "POST",
  post_form: "POST",
  put: "PUT",
  patch: "PATCH",
  delete: "DELETE",
  head: "HEAD",
  options: "OPTIONS",
};

const REQUEST_CLASSES: Record<string, string> = {
  "Net::HTTP::Get": "GET",
  "Net::HTTP::Post": "POST",
  "Net::HTTP::Put": "PUT",
  "Net::HTTP::Patch": "PATCH",
  "Net::HTTP::Delete": "DELETE",
  "Net::HTTP::Head": "HEAD",
  "Net::HTTP::Options": "OPTIONS",
};

// These methods take a URI object. `URI(...)` and `URI.parse(...)` are
// part of Ruby, so the adapter already evaluates them and the pack adds
// nothing for them.
const URL_FIRST: UrlArgument = { at: 0 };

// `Net::HTTP.get("api.example.com", "/orders", 8080)` passes the host
// and the path apart. The get methods decide by the second argument: a
// path means this form, and a hash means headers.
const HOST_FIRST: UrlArgument = {
  ...URL_FIRST,
  hostFirst: { host: { at: 0 }, path: { at: 1 }, port: { at: 2 } },
};

// `request(req)` sets the `connection` and `host` headers, the URI and
// the body on the request object it is given, so unlike the verbs, which
// copy their headers into a request of their own, it changes what it gets.
const REQUEST_OBJECT: RequestMethod = {
  sends: { object: 0, classes: REQUEST_CLASSES, url: { at: 0 } },
};

const LEAVES_ARGUMENTS_ALONE = { leavesArgumentsAlone: true } as const;

// `code` is a string, so callers write `response.code.to_i == 404` or
// `response.code == "404"`. The adapter reads both as a test for 404.
const RESPONSE = {
  statusCode: ["code"],
  body: ["body"],
  // `response.value` returns nil for a 2xx status and raises for any other.
  raisesOnFailure: {
    method: "value",
    passes: [200, 299],
    raises: "Net::HTTPExceptions",
  },
  failureDelivery: "response",
  // Net::HTTP never follows a redirect.
  redirectDelivery: "response",
} as const;

const PROTOCOL_ERROR = ["Net::ProtocolError", "StandardError", "Exception"];
const RAISED_FOR_A_STATUS = {
  ancestors: ["Net::HTTPExceptions", ...PROTOCOL_ERROR],
};

/**
 * What `response.value` raises. The class depends on the status, and
 * each one includes `Net::HTTPExceptions`, so the pack says it raises
 * that and lists the others under it. The module gets the ancestors all
 * four classes have.
 */
const EXCEPTIONS: NonNullable<RubyPack["libraryExceptions"]> = {
  "Net::ProtocolError": { ancestors: PROTOCOL_ERROR.slice(1) },
  "Net::HTTPExceptions": { ancestors: PROTOCOL_ERROR },
  "Net::HTTPError": RAISED_FOR_A_STATUS,
  "Net::HTTPRetriableError": RAISED_FOR_A_STATUS,
  "Net::HTTPClientException": RAISED_FOR_A_STATUS,
  // The name `Net::HTTPClientException` had before Ruby 2.6, still there as an alias.
  "Net::HTTPServerException": RAISED_FOR_A_STATUS,
  "Net::HTTPFatalError": RAISED_FOR_A_STATUS,
};

/** The calls on `Net::HTTP` itself. */
export const NET_HTTP = httpRequests({
  client: imported({ from: ["Net::HTTP"], named: ["*"] }),
})
  .methods({
    ...verbs(VERB_METHODS, URL_FIRST, LEAVES_ARGUMENTS_ALONE),
    ...verbs(
      { get: "GET", get_response: "GET", get_print: "GET" },
      HOST_FIRST,
      LEAVES_ARGUMENTS_ALONE,
    ),
    request: REQUEST_OBJECT,
  })
  .response(RESPONSE)
  .example('Net::HTTP.get(URI("https://api.example.com/orders"))');

/**
 * The same calls on a connection `Net::HTTP.new(host, port)` opened,
 * which take a path and go to the connection's host.
 */
export const NET_HTTP_CONNECTION = httpRequests({
  client: constructedFrom({ from: ["Net::HTTP"], named: ["HTTP"] }),
})
  .methods({
    ...verbs(VERB_METHODS, URL_FIRST, LEAVES_ARGUMENTS_ALONE),
    request: REQUEST_OBJECT,
    // `send_request("PATCH", path, data)` sends the method it is given.
    send_request: {
      sends: { from: { at: 0 } },
      url: { at: 1 },
      ...LEAVES_ARGUMENTS_ALONE,
    },
  })
  // Net::HTTP sends the path as the request target exactly as written.
  .baseUrl({ at: 0, reads: "host", port: { at: 1 }, joins: "asWritten" })
  .response(RESPONSE)
  .example('Net::HTTP.new("api.example.com").get("/orders")');

export function netHttpClient(): RubyPack {
  return {
    name: "net-http",
    version: PACK_VERSION,
    protocol: "http",
    discovery: [],
    requestRecognizers: requestRecognizersOf([NET_HTTP, NET_HTTP_CONNECTION]),
    responseClasses: { statusMember: "code", statuses: RESPONSE_CLASSES },
    libraryExceptions: EXCEPTIONS,
  };
}

/** What this pack reads, and what a project has to be using for it to. */
export const declares: PackDeclaration = {
  kind: "client",
  package: "@suss/client-net-http",
  sides: [{ semantics: "rest", role: "consumer" }],
  dependencies: [],
  shippedWith: "ruby",
  sourcePattern: /\bNet::HTTP\b/,
  reads:
    "Net::HTTP call sites (Ruby): the module methods that send on their own, given a URL or a host and a path, and a request object built with \`Net::HTTP::Get\` and its siblings, with the URL read through \`URI\`.",
};

export default netHttpClient;
