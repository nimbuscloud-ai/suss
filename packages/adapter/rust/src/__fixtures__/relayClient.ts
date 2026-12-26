/** A made-up HTTP client whose response is read the way reqwest's is, for the tests of the client reader. */

import {
  anyOf,
  constructedFrom,
  httpRequests,
  imported,
  requestRecognizersOf,
  typed,
} from "@suss/recognize";

import type { RustPack } from "../pack.js";

export const RELAY: RustPack = {
  name: "relay",
  protocol: "http",
  requestRecognizers: requestRecognizersOf([
    httpRequests({
      client: anyOf(
        imported({ from: ["relay"], named: ["*", "get"] }),
        constructedFrom({ from: ["relay"], named: ["Client"] }),
        typed({ from: ["relay"], named: ["Client"] }),
      ),
    })
      .methods({
        get: { sends: "GET", url: { at: 0 } },
        put: {
          sends: "PUT",
          url: { at: 0 },
          sentBy: { chained: "send" },
          parts: { json: "body" },
        },
      })
      .response({
        statusCode: ["status"],
        body: ["json", "text"],
        raisesOnFailure: {
          method: "checked",
          passes: [100, 399],
          raises: "relay::Error",
        },
        failureDelivery: "response",
      })
      .example('relay::get("https://example.com/orders")'),
  ]),
};
