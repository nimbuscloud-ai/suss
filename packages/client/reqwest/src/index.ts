/**
 * @suss/client-reqwest: the Rust pack for HTTP requests made with
 * [reqwest](https://docs.rs/reqwest).
 *
 * A function that sends a request becomes a client of the route in it.
 * `client.get(url)` and its siblings build a request that `send` sends,
 * with calls in between that set its body, its query and its headers.
 * `reqwest::get(url)` sends at once. The blocking client and the client
 * of reqwest-middleware have the same calls. The README lists what the
 * pack reads and where it stops.
 */

import {
  anyOf,
  constructedFrom,
  httpRequests,
  imported,
  requestRecognizersOf,
  typed,
  verbs,
} from "@suss/recognize";

import type { RustPack } from "@suss/adapter-rust";
import type { ClientResponse } from "@suss/extractor";
import type { PackDeclaration } from "@suss/ir-core";
import type {
  BuiltRequestDeclaration,
  OneArgument,
  RequestMethod,
} from "@suss/recognize";

/** The build of this pack, which the extraction cache keys on. */
const PACK_VERSION = "1";

const REQWEST = ["reqwest", "reqwest::blocking"];

const MIDDLEWARE = ["reqwest_middleware"];

const FIRST: OneArgument = { at: 0 };

const SENT_LATER: Pick<BuiltRequestDeclaration, "sentBy" | "parts"> = {
  sentBy: { chained: "send" },
  parts: {
    json: "body",
    form: "body",
    body: "body",
    multipart: "body",
    query: "query",
    header: "headers",
    headers: "headers",
    basic_auth: "auth",
    bearer_auth: "auth",
  },
};

const METHODS: Record<string, RequestMethod> = {
  ...verbs(
    {
      get: "GET",
      post: "POST",
      put: "PUT",
      patch: "PATCH",
      delete: "DELETE",
      head: "HEAD",
    },
    FIRST,
    SENT_LATER,
  ),
  request: { sends: { from: FIRST }, url: { at: 1 }, ...SENT_LATER },
};

const RESPONSE: ClientResponse = {
  statusCode: ["status"],
  body: ["json", "text", "bytes"],
  headers: ["headers"],
  raisesOnFailure: {
    method: "error_for_status",
    passes: [100, 399],
    raises: "reqwest::Error",
  },
  // `send` fails for a request that got no response, so a 4xx or a 5xx
  // comes back as one.
  failureDelivery: "response",
  redirectDelivery: "followed",
};

/** The calls on a client, each sent by the `send` at the end of its chain. */
export const CLIENT_REQUESTS = httpRequests({
  client: anyOf(
    constructedFrom({ from: REQWEST, named: ["Client", "ClientBuilder"] }),
    typed({ from: REQWEST, named: ["Client"] }),
    constructedFrom({ from: MIDDLEWARE, named: ["ClientBuilder"] }),
    typed({ from: MIDDLEWARE, named: ["ClientWithMiddleware"] }),
  ),
})
  .methods(METHODS)
  .response(RESPONSE)
  .example('client.get("https://api.example.com/orders").send()');

/** `reqwest::get(url)`, which sends the request itself. */
export const REQWEST_GET = httpRequests({
  client: imported({ from: REQWEST, named: ["*", "get"] }),
})
  .methods({ get: { sends: "GET", url: FIRST } })
  .response(RESPONSE)
  .example('reqwest::get("https://api.example.com/orders")');

export function reqwestClient(): RustPack {
  return {
    name: "reqwest",
    version: PACK_VERSION,
    protocol: "http",
    requestRecognizers: requestRecognizersOf([CLIENT_REQUESTS, REQWEST_GET]),
  };
}

/** What this pack reads, and what a project has to be using for it to. */
export const declares: PackDeclaration = {
  kind: "client",
  package: "@suss/client-reqwest",
  sides: [{ semantics: "rest", role: "consumer" }],
  dependencies: [
    { ecosystem: "crates", name: "reqwest" },
    { ecosystem: "crates", name: "reqwest-middleware" },
  ],
  reads:
    "reqwest call sites (Rust): `get`, `post`, `put`, `patch`, `delete`, `head` and `request` on a `Client`, a blocking one or one with middleware, read where `send` sends the request, and `reqwest::get`.",
};

export default reqwestClient;
