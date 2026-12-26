import { describe, expect, it } from "vitest";

import { restBinding } from "@suss/ir-core";

import { ownConditions } from "../helperTests.js";
import { withHttpMetadata, withWrapperMetadata } from "../metadata.js";
import { servingMethods } from "./requestMethod.js";

import type {
  BehavioralSummary,
  Predicate,
  Transition,
  ValueRef,
} from "../index.js";

const read = (from: ValueRef, property: string): ValueRef => ({
  type: "derived",
  from,
  derivation: { type: "propertyAccess", property },
});
const called = (from: ValueRef, method: string): ValueRef => ({
  type: "derived",
  from,
  derivation: { type: "methodCall", method, args: [] },
});
const text = (value: string): ValueRef => ({ type: "literal", value });
const is = (left: ValueRef, value: string): Predicate => ({
  type: "comparison",
  left,
  op: "eq",
  right: text(value),
});
const not = (operand: Predicate): Predicate => ({ type: "negation", operand });

const request: ValueRef = { type: "input", inputRef: "req", path: [] };
const method = read(request, "method");
const cached: Predicate = {
  type: "truthinessCheck",
  subject: read(request, "cached"),
  negated: false,
};

function path(id: string, conditions: Predicate[]): Transition {
  return {
    id,
    conditions,
    output: {
      type: "response",
      statusCode: { type: "literal", value: 200 },
      body: null,
      headers: {},
    },
    effects: [],
    location: { start: 1, end: 1 },
    isDefault: conditions.length === 0,
  };
}

function handler(transitions: Transition[]): BehavioralSummary {
  return {
    kind: "handler",
    location: {
      file: "pages/api/orders.ts",
      range: { start: 1, end: 9 },
      exportName: "default",
    },
    identity: { name: "handler", exportPath: null, boundaryBinding: null },
    inputs: [
      {
        type: "parameter",
        name: "req",
        position: 0,
        role: "request",
        shape: null,
      },
    ],
    transitions,
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
    metadata: withHttpMetadata(undefined, {
      requestMethod: [["request", "method"]],
    }),
  };
}

/** The ids of the paths left, for a handler with a path under the condition and one under its negation. */
function left(condition: Predicate, ...methods: string[]): string[] {
  return servingMethods(
    handler([path("then", [condition]), path("else", [not(condition)])]),
    methods,
  ).transitions.map((one) => one.id);
}

describe("servingMethods", () => {
  it.each<[string, ValueRef]>([
    ["a property", method],
    [
      "a destructured name",
      {
        type: "derived",
        from: request,
        derivation: { type: "destructured", field: "method" },
      },
    ],
    [
      "an index",
      {
        type: "derived",
        from: request,
        derivation: { type: "indexAccess", index: "method" },
      },
    ],
    ["a path on the input", { ...request, path: ["method"] } as ValueRef],
    ["a raised method", called(method, "toUpperCase")],
  ])("decides a test that reads the method through %s", (_, ref) => {
    expect(left(is(ref, "GET"), "GET")).toEqual(["then"]);
    expect(left(is(ref, "GET"), "POST")).toEqual(["else"]);
  });

  it("keeps apart what a helper tests on a path it takes the method's test out of", () => {
    const get = is(method, "GET");
    const inHelper: Transition = {
      ...path("then", [get, not(cached), cached]),
      metadata: withWrapperMetadata(undefined, {
        tested: [
          {
            from: { file: "lib/cache.ts", name: "serve" },
            conditions: [cached],
          },
        ],
      }),
    };

    const [served] = servingMethods(handler([inHelper]), ["GET"]).transitions;

    expect(served?.conditions).toEqual([not(cached), cached]);
    expect(served && ownConditions(served)).toEqual([not(cached)]);
  });

  it("compares a lowered method with lower case text", () => {
    expect(left(is(called(method, "toLowerCase"), "get"), "GET")).toEqual([
      "then",
    ]);
    expect(left(is(called(method, "toLowerCase"), "GET"), "GET")).toEqual([
      "else",
    ]);
  });

  it("decides a list of methods, and a test joined to one that isn't about the method", () => {
    const listed: Predicate = {
      type: "compound",
      op: "or",
      operands: [is(method, "GET"), is(method, "HEAD")],
    };
    expect(left(listed, "HEAD")).toEqual(["then"]);
    expect(left(listed, "POST")).toEqual(["else"]);

    const alsoCached: Predicate = {
      type: "compound",
      op: "and",
      operands: [is(method, "GET"), cached],
    };
    expect(left(alsoCached, "GET")).toEqual(["then", "else"]);
    expect(left(alsoCached, "POST")).toEqual(["else"]);
  });

  it("keeps a path any of the methods can take", () => {
    expect(left(is(method, "GET"), "HEAD", "GET")).toEqual(["then", "else"]);
    expect(left(is(method, "POST"), "HEAD", "GET")).toEqual(["else"]);
  });

  it.each<[string, ValueRef]>([
    ["another method call on it", called(method, "trim")],
    ["another field of the request", read(request, "url")],
    ["a value nothing resolved", { type: "unresolved", sourceText: "verb" }],
  ])("keeps both paths of a test on %s", (_, ref) => {
    expect(left(is(ref, "GET"), "POST")).toEqual(["then", "else"]);
  });

  it("decides a question about the method, on a request the handler isn't handed", () => {
    const asks: Predicate = {
      type: "truthinessCheck",
      subject: { type: "input", inputRef: "request", path: ["post?"] },
      negated: false,
    };
    const action: BehavioralSummary = {
      ...handler([path("then", [asks]), path("else", [not(asks)])]),
      inputs: [],
      metadata: withHttpMetadata(undefined, {
        requestMethodTests: [{ path: ["request", "post?"], method: "POST" }],
      }),
    };
    const ids = (method: string): string[] =>
      servingMethods(action, [method]).transitions.map((one) => one.id);
    expect(ids("POST")).toEqual(["then"]);
    expect(ids("GET")).toEqual(["else"]);
  });

  it("drops the test it decided and keeps the others", () => {
    const [kept] = servingMethods(
      handler([path("cached", [is(method, "GET"), cached])]),
      ["GET"],
    ).transitions;
    expect(kept?.conditions).toEqual([cached]);
  });

  it("gives the same summary back with no method, no declared read, or nothing to decide", () => {
    const tested = handler([path("get", [is(method, "GET")])]);
    expect(servingMethods(tested, [])).toBe(tested);

    const { metadata: _, ...undeclared } = tested;
    expect(servingMethods(undeclared, ["POST"])).toBe(undeclared);

    const untested = handler([path("cached", [cached]), path("rest", [])]);
    expect(servingMethods(untested, ["POST"])).toBe(untested);
  });

  it("decides once for every copy of a handler, and gives back the copy's own paths", () => {
    const extracted = handler([
      path("get", [is(method, "GET"), cached]),
      path("post", [not(is(method, "GET"))]),
    ]);
    const { metadata } = extracted;
    let reads = 0;
    Object.defineProperty(extracted, "metadata", {
      get: () => {
        reads += 1;
        return metadata;
      },
    });
    const copy = (start: number): BehavioralSummary => ({
      ...handler([]),
      transitions: extracted.transitions.map((one) => ({
        ...one,
        location: { start, end: start },
      })),
    });

    const [first, second, other] = [
      servingMethods(copy(3), ["GET"], extracted),
      servingMethods(copy(5), ["GET"], extracted),
      servingMethods(copy(7), ["POST"], extracted),
    ];
    const left = (summary: BehavioralSummary) =>
      summary.transitions.map((one) => [
        one.id,
        one.conditions,
        one.location.start,
      ]);
    expect(left(first)).toEqual([["get", [cached], 3]]);
    expect(left(second)).toEqual([["get", [cached], 5]]);
    expect(left(other)).toEqual([["post", [], 7]]);
    expect(reads).toBe(2);
  });
});

describe("servingMethods for a handler that several routes share", () => {
  /** The ids of the paths left for one route, tested the way `left` does. */
  function leftFor(
    route: { method: string; path: string },
    condition: Predicate,
  ): string[] {
    const shared = handler([
      path("then", [condition]),
      path("else", [not(condition)]),
    ]);
    return servingMethods(
      {
        ...shared,
        identity: {
          ...shared.identity,
          boundaryBinding: restBinding({
            transport: "http",
            recognition: "test",
            ...route,
          }),
        },
        metadata: withHttpMetadata(undefined, {
          requestRoute: {
            key: [["request", "routeKey"]],
            template: [["request", "resource"]],
            path: [["request", "path"]],
          },
        }),
      },
      [],
    ).transitions.map((one) => one.id);
  }

  const order = { method: "GET", path: "/orders/{id}" };
  const orders = { method: "GET", path: "/orders" };
  const seen = read(request, "path");

  it("decides a test of the route's method and path in one text", () => {
    const key = read(request, "routeKey");
    expect(leftFor(order, is(key, "GET /orders/{id}"))).toEqual(["then"]);
    expect(leftFor(order, is(key, "POST /orders/{id}"))).toEqual(["else"]);
    expect(leftFor(order, is(key, "GET /orders"))).toEqual(["else"]);
    expect(leftFor(order, is(key, "$default"))).toEqual(["else"]);
  });

  it("decides a test of the route's own path", () => {
    const template = read(request, "resource");
    expect(leftFor(order, is(template, "/orders/{id}"))).toEqual(["then"]);
    expect(leftFor(order, is(template, "/orders"))).toEqual(["else"]);
  });

  it("decides a test of the path the request used when no other path fits the route", () => {
    expect(leftFor(orders, is(seen, "/orders"))).toEqual(["then"]);
    expect(leftFor(orders, is(seen, "/health"))).toEqual(["else"]);
    expect(leftFor(order, is(seen, "/orders"))).toEqual(["else"]);
  });

  it("keeps both paths of a test on a path the request may have used", () => {
    expect(leftFor(order, is(seen, "/orders/7"))).toEqual(["then", "else"]);
    expect(leftFor(orders, is(seen, "/prod/orders"))).toEqual(["then", "else"]);
    expect(
      leftFor({ method: "GET", path: "/{proxy+}" }, is(seen, "/orders/7")),
    ).toEqual(["then", "else"]);
  });

  it("keeps both paths when the summary has no one route", () => {
    const key = is(read(request, "routeKey"), "GET /orders");
    expect(leftFor({ method: "*", path: "/orders" }, key)).toEqual([
      "then",
      "else",
    ]);
  });
});
