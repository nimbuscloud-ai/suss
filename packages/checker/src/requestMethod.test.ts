import { describe, expect, it } from "vitest";

import { restBinding, withHttpMetadata } from "@suss/behavioral-ir";

import {
  consumer,
  negated,
  provider,
  recordBody,
  response,
  statusEq,
  transition,
} from "./__fixtures__/pairs.js";
import { checkAll, checkPair } from "./index.js";

import type {
  BehavioralSummary,
  Predicate,
  Transition,
} from "@suss/behavioral-ir";

function methodIs(method: string): Predicate {
  return {
    type: "comparison",
    left: {
      type: "derived",
      from: { type: "input", inputRef: "req", path: [] },
      derivation: { type: "propertyAccess", property: "method" },
    },
    op: "eq",
    right: { type: "literal", value: method },
  };
}

function at(
  summary: BehavioralSummary,
  method: string | null,
): BehavioralSummary {
  return {
    ...summary,
    identity: {
      ...summary.identity,
      boundaryBinding: restBinding({
        transport: "http",
        method,
        path: "/api/orders",
        recognition: "nextjs",
      }),
    },
  };
}

function handler(transitions: Transition[], method = "*"): BehavioralSummary {
  return {
    ...at(provider("orders", transitions), method),
    inputs: [
      {
        type: "parameter",
        name: "req",
        position: 0,
        role: "request",
        shape: null,
      },
    ],
    metadata: withHttpMetadata(undefined, {
      requestMethod: [["request", "method"]],
    }),
  };
}

const SENDS = {
  get: transition("get", {
    conditions: [methodIs("GET")],
    output: response(200, recordBody("orders")),
  }),
  post: transition("post", {
    conditions: [negated(methodIs("GET")), methodIs("POST")],
    output: response(201, recordBody("id")),
  }),
  conflict: transition("conflict", {
    conditions: [negated(methodIs("GET")), methodIs("POST")],
    output: response(409, recordBody("error")),
  }),
  other: transition("other", {
    conditions: [negated(methodIs("GET")), negated(methodIs("POST"))],
    output: response(405),
    isDefault: true,
  }),
};

/** A client that reads `field` off a success and has no branch for a failure. */
function client(method: string | null, field = "orders"): BehavioralSummary {
  return at(
    consumer("OrdersPage", [
      {
        ...transition("ct-default", {
          output: { type: "return", value: null },
          isDefault: true,
        }),
        expectedInput: recordBody(field),
      },
    ]),
    method,
  );
}

function said(
  serving: BehavioralSummary,
  calling: BehavioralSummary,
): string[] {
  return checkPair(serving, calling).map((f) => f.description);
}

const UNHANDLED = (status: number): string =>
  `Provider produces status ${status} but no consumer branch handles it`;

describe("a handler that tests the request's method", () => {
  const everyMethod = handler([
    SENDS.get,
    SENDS.post,
    SENDS.conflict,
    SENDS.other,
  ]);

  it("is compared with a client on the responses for the client's method", () => {
    expect(said(everyMethod, client("GET"))).toEqual([]);
    expect(said(everyMethod, client("POST", "id"))).toEqual([UNHANDLED(409)]);
  });

  it("still reports a field the response for that method leaves out", () => {
    const found = checkPair(everyMethod, client("GET", "id"));
    expect(found).not.toEqual([]);
    expect(found.every((f) => f.severity === "error")).toBe(true);
  });

  it("keeps the refusal it sends to a method it doesn't serve", () => {
    expect(said(everyMethod, client("DELETE"))).toContain(UNHANDLED(405));
  });

  it("takes the method of the route when the route has one", () => {
    const onlyPost = handler([SENDS.get, SENDS.post, SENDS.other], "POST");
    expect(said(onlyPost, client("POST", "id"))).toEqual([]);
  });

  it("gives a HEAD client the responses for HEAD when the route is for every method", () => {
    const testsHead = handler([
      SENDS.get,
      transition("ready", {
        conditions: [negated(methodIs("GET")), methodIs("HEAD")],
        output: response(503),
      }),
    ]);
    expect(said(testsHead, client("HEAD"))).toEqual([UNHANDLED(503)]);
    expect(said(everyMethod, client("HEAD"))).toEqual([UNHANDLED(405)]);
  });

  it("keeps the responses for GET and for HEAD only where a GET route says it also serves HEAD", () => {
    const refusals = [
      transition("busy", {
        conditions: [methodIs("GET")],
        output: response(429),
      }),
      transition("ready", {
        conditions: [methodIs("HEAD")],
        output: response(503),
      }),
    ];
    const fastapiRoute = handler(refusals, "GET");
    const expressRoute = {
      ...fastapiRoute,
      metadata: withHttpMetadata(undefined, {
        requestMethod: [["request", "method"]],
        alsoServes: ["HEAD"],
      }),
    };

    expect(said(fastapiRoute, client("HEAD"))).toEqual([UNHANDLED(429)]);
    expect(said(expressRoute, client("HEAD"))).toEqual([
      UNHANDLED(429),
      UNHANDLED(503),
    ]);
    expect(said(expressRoute, client("GET"))).toEqual([UNHANDLED(429)]);
  });

  it("is compared whole with a client whose method suss couldn't read", () => {
    const [pair] = checkAll([everyMethod, client(null)]).pairs;
    expect(pair).toBeDefined();
    expect(said(everyMethod, client(null))).toContain(UNHANDLED(409));
  });

  it("counts a status it sends for another method as one it produces", () => {
    const expects201 = at(
      consumer("OrdersPage", [
        transition("ct-201", {
          conditions: [statusEq(201)],
          output: { type: "return", value: null },
        }),
        transition("ct-default", {
          output: { type: "return", value: null },
          isDefault: true,
        }),
      ]),
      "GET",
    );
    expect(checkPair(everyMethod, expects201).map((f) => f.kind)).not.toContain(
      "deadConsumerBranch",
    );
  });

  it("lists a client as unchecked when no response is left for its method", () => {
    const result = checkAll([
      handler([SENDS.get, SENDS.post]),
      client("DELETE"),
    ]);

    expect(result.findings).toEqual([]);
    expect(result.unmatched.consumers).toEqual([]);
    expect(result.unchecked.routes).toEqual([
      {
        consumer: "src/ui/OrdersPage.ts::OrdersPage",
        name: "OrdersPage",
        call: "DELETE /api/orders",
        reason:
          "the handler tests the request's method, and suss didn't read a response to this one (src/handlers/orders.ts:1)",
      },
    ]);
  });

  it("doesn't list a client of a handler suss read no response of", () => {
    const silent = handler([
      transition("t", { output: { type: "return", value: null } }),
    ]);
    expect(checkAll([silent, client("GET")]).unchecked.routes).toEqual([]);
  });
});
