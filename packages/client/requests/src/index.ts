/**
 * @suss/client-requests: the Python pack for HTTP requests made with
 * [requests](https://requests.readthedocs.io/).
 *
 * A function that calls requests becomes a client of the route in the
 * call. Each of the seven verb functions sends one method, `request`
 * takes the method as its first argument, and a `Session` has the same
 * calls. A `Request` built first is read where `send` sends it. The
 * README lists what the pack reads and where it stops.
 */

import {
  anyOf,
  constructedFrom,
  httpRequests,
  imported,
  requestRecognizersOf,
  verbs,
} from "@suss/recognize";

import { REQUESTS_CODES } from "./codes.js";

import type { PythonPack } from "@suss/adapter-python";
import type { PackDeclaration } from "@suss/ir-core";
import type { OneArgument, RequestMethod } from "@suss/recognize";

/** The build of this pack, which the extraction cache keys on. */
const PACK_VERSION = "4";

// The verb functions take the URL first and `request` takes it second.
// All of them accept it as `url=`.
const URL_FIRST: OneArgument = { at: 0, keyword: "url" };

const VERBS: Record<string, string> = {
  get: "GET",
  post: "POST",
  put: "PUT",
  patch: "PATCH",
  delete: "DELETE",
  options: "OPTIONS",
};

const METHOD_THEN_URL = {
  sends: { from: { at: 0, keyword: "method" } },
  url: { at: 1, keyword: "url" },
} as const;

// `head` defaults `allow_redirects` to False, and every other call,
// `request("HEAD", url)` included, defaults it to True. A `Request` is
// sent when a session's `send` is passed it, after `prepare()`.
const METHODS: Record<string, RequestMethod> = {
  ...verbs(VERBS, URL_FIRST),
  head: { sends: "HEAD", url: URL_FIRST, redirects: "response" },
  request: METHOD_THEN_URL,
  Request: { ...METHOD_THEN_URL, sentBy: { passedTo: "send", at: 0 } },
};

/** The module's own functions, and the same calls on a `Session`. */
export const REQUESTS = httpRequests({
  client: anyOf(
    imported({ from: ["requests"], named: ["*", ...Object.keys(METHODS)] }),
    constructedFrom({ from: ["requests"], named: ["Session"] }),
  ),
})
  .methods(METHODS)
  // A caller's condition on one of these members shows which statuses
  // it handles.
  .response({
    statusCode: ["status_code"],
    success: ["ok"],
    raisesOnFailure: {
      method: "raise_for_status",
      passes: [100, 399],
      raises: "requests.exceptions.HTTPError",
    },
    body: ["json", "text", "content"],
    failureDelivery: "response",
    redirectDelivery: "followed",
    redirectOption: { name: "allow_redirects", handsBack: [false] },
  })
  .example('requests.get("https://api.example.com/orders")');

export function requestsClient(): PythonPack {
  return {
    name: "requests",
    version: PACK_VERSION,
    protocol: "http",
    discovery: [],
    requestRecognizers: requestRecognizersOf([REQUESTS]),
    statusCodeConstants: REQUESTS_CODES,
    libraryExceptions: {
      "requests.exceptions.RequestException": {
        extends: "builtins.OSError",
        alsoAt: ["requests.RequestException"],
      },
      "requests.exceptions.HTTPError": {
        extends: "requests.exceptions.RequestException",
        alsoAt: ["requests.HTTPError"],
      },
    },
    // `Session.__enter__` returns the session, so `with
    // requests.Session() as s` puts the constructed session in s.
    contextManagers: [{ module: "requests", returnsSelf: ["Session"] }],
  };
}

/** What this pack reads, and what a project has to be using for it to. */
export const declares: PackDeclaration = {
  kind: "client",
  package: "@suss/client-requests",
  sides: [{ semantics: "rest", role: "consumer" }],
  dependencies: [{ ecosystem: "pypi", name: "requests" }],
  reads:
    "requests call sites (Python): the seven verb functions, \`requests.request\`, a \`Session\`, and a \`Request\` a session's \`send\` sends, each bound to the method and path the call states.",
};

export default requestsClient;
