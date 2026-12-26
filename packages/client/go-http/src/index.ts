/**
 * @suss/client-go-http: the Go pack for HTTP requests made with the
 * standard library's [net/http](https://pkg.go.dev/net/http) client.
 *
 * A function that sends a request becomes a client of the route in it.
 * `http.Get` and its siblings send at once, on the package or on an
 * `*http.Client`. A request `http.NewRequest` builds is read where a
 * client's `Do` sends it, since that call returns the response. The
 * README lists what the pack reads and where it stops.
 */

import {
  anyOf,
  constructedFrom,
  httpRequests,
  imported,
  requestRecognizersOf,
  typed,
} from "@suss/recognize";

import type { GoPack } from "@suss/adapter-go";
import type { PackDeclaration } from "@suss/ir-core";
import type { RequestEnd, RequestMethod } from "@suss/recognize";

/** The build of this pack, which the extraction cache keys on. */
const PACK_VERSION = "1";

const NET_HTTP = "net/http";

const SENT_BY_DO: { readonly sentBy: RequestEnd } = {
  sentBy: { passedTo: "Do", at: 0 },
};

const METHODS: Record<string, RequestMethod> = {
  Get: { sends: "GET", url: { at: 0 } },
  Head: { sends: "HEAD", url: { at: 0 } },
  // `Post(url, contentType, body)` takes the body after its type.
  Post: { sends: "POST", url: { at: 0 }, body: { at: 2 } },
  PostForm: { sends: "POST", url: { at: 0 }, body: { at: 1 } },
  NewRequest: {
    sends: { from: { at: 0 } },
    url: { at: 1 },
    body: { at: 2 },
    ...SENT_BY_DO,
  },
  NewRequestWithContext: {
    sends: { from: { at: 1 } },
    url: { at: 2 },
    body: { at: 3 },
    ...SENT_BY_DO,
  },
};

/** The calls on the package itself, and the same calls on a client. */
export const GO_HTTP = httpRequests({
  client: anyOf(
    imported({ from: [NET_HTTP], named: ["*", "DefaultClient"] }),
    constructedFrom({ from: [NET_HTTP], named: ["Client"] }),
    typed({ from: [NET_HTTP], named: ["Client"] }),
  ),
})
  .methods(METHODS)
  .response({
    statusCode: ["StatusCode"],
    body: ["Body"],
    headers: ["Header"],
    // The error a call returns is for a request that got no response, so
    // a 4xx or a 5xx comes back as one.
    failureDelivery: "response",
    redirectDelivery: "followed",
  })
  .example('http.Get("https://api.example.com/orders")');

export function goHttpClient(): GoPack {
  return {
    name: "go-http",
    version: PACK_VERSION,
    protocol: "http",
    requestRecognizers: requestRecognizersOf([GO_HTTP]),
  };
}

/** What this pack reads, and what a project has to be using for it to. */
export const declares: PackDeclaration = {
  kind: "client",
  package: "@suss/client-go-http",
  sides: [{ semantics: "rest", role: "consumer" }],
  dependencies: [],
  shippedWith: "go",
  sourcePattern:
    /\bhttp\.(?:(?:Get|Head|Post|PostForm|NewRequest|NewRequestWithContext)\(|Client\b|DefaultClient\b)/,
  reads:
    "net/http call sites (Go): `Get`, `Head`, `Post` and `PostForm` on the package or on an `*http.Client`, and a request built with `NewRequest` or `NewRequestWithContext`, read where a client's `Do` sends it.",
};

export default goHttpClient;
