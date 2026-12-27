import { describe, expect, it } from "vitest";

import {
  readRefusedInputs,
  readWrapperMetadata,
  refusedFor,
  withHttpMetadata,
  withWrapperMetadata,
} from "@suss/behavioral-ir";

import { composeUnits } from "./composeUnits.js";
import { composeWrappers, lowConfidence } from "./composeWrappers.js";
import { contractStatusGaps } from "./contractStatusGaps.js";

import type {
  BehavioralSummary,
  Gap,
  Predicate,
  RaisedClass,
  Transition,
  WrapperMetadata,
  WrapperReference,
} from "@suss/behavioral-ir";
import type { ComposeOptions } from "./composeWrappers.js";

function guard(sourceText: string): Predicate {
  return { type: "opaque", sourceText, reason: "complexExpression" };
}

function responds(
  id: string,
  status: number,
  conditions: Predicate[] = [],
): Transition {
  return {
    id,
    conditions,
    output: {
      type: "response",
      statusCode: { type: "literal", value: status },
      body: null,
      headers: {},
    },
    effects: [],
    location: { start: 1, end: 1 },
    isDefault: conditions.length === 0,
  };
}

function throws(id: string, conditions: Predicate[] = []): Transition {
  return {
    id,
    conditions,
    output: { type: "throw", exceptionType: "Error", message: null },
    effects: [],
    location: { start: 1, end: 1 },
    isDefault: false,
  };
}

function continues(id: string, conditions: Predicate[] = []): Transition {
  return {
    id,
    conditions,
    output: { type: "delegate", to: "next" },
    effects: [],
    location: { start: 1, end: 1 },
    isDefault: true,
  };
}

/**
 * A summary the way assembly leaves it: `contract` declares the route's
 * statuses, and the gaps are what the comparison against the handler's
 * own body gave before anything around it was read.
 */
function unit(
  name: string,
  file: string,
  transitions: Transition[],
  options: {
    path?: string;
    wrappers?: WrapperReference[];
    contract?: number[];
    line?: number;
  } = {},
): BehavioralSummary {
  const declaredContract =
    options.contract === undefined
      ? undefined
      : {
          framework: "hono",
          provenance: "derived" as const,
          responses: options.contract.map((statusCode) => ({ statusCode })),
        };
  const withWrappers =
    options.wrappers === undefined
      ? undefined
      : withWrapperMetadata(undefined, { applied: options.wrappers });
  const metadata =
    declaredContract === undefined
      ? withWrappers
      : withHttpMetadata(withWrappers, { declaredContract });
  const gaps =
    declaredContract === undefined
      ? []
      : contractStatusGaps(declaredContract, transitions);
  return {
    kind: "handler",
    location: {
      file,
      range: { start: options.line ?? 1, end: (options.line ?? 1) + 8 },
      exportName: name,
    },
    identity: {
      name,
      exportPath: [name],
      boundaryBinding:
        options.path === undefined
          ? null
          : {
              transport: "http",
              semantics: { name: "rest", method: "GET", path: options.path },
              recognition: "hono",
            },
    },
    inputs: [],
    transitions,
    gaps,
    confidence: { source: "inferred_static", level: "high" },
    ...(metadata === undefined ? {} : { metadata }),
  };
}

const AUTH: WrapperReference = {
  file: "src/requireCaller.ts",
  name: "requireCaller",
};

const statusesOf = (summary: BehavioralSummary): unknown[] =>
  summary.transitions.map((transition) =>
    transition.output.type === "response"
      ? transition.output.statusCode
      : transition.output.type,
  );

const fromOf = (transition: Transition): string | undefined =>
  readWrapperMetadata(transition)?.from?.name;

describe("composeWrappers", () => {
  it("reports what a middleware returns before the handler runs", () => {
    const route = unit("route", "src/app.ts", [responds("ok", 200)], {
      wrappers: [AUTH],
    });
    const middleware = unit("requireCaller", "src/requireCaller.ts", [
      responds("denied", 401, [guard("noToken")]),
      continues("passed", [{ type: "negation", operand: guard("noToken") }]),
    ]);

    const [composed] = composeWrappers([route, middleware]);

    expect(statusesOf(composed)).toEqual([
      { type: "literal", value: 401 },
      { type: "literal", value: 200 },
    ]);
    expect(composed.transitions.map(fromOf)).toEqual([
      "requireCaller",
      undefined,
    ]);
  });

  it("doubts what a middleware returns once it has tested the request's path", () => {
    const route = unit("route", "src/app.ts", [responds("ok", 200)], {
      wrappers: [AUTH],
    });
    const forAdmins: Transition = {
      ...responds("denied", 401, [guard("isAdminPath")]),
      metadata: withWrapperMetadata(undefined, {
        testsRequestPath: "isAdminPath",
      }),
    };
    const middleware = unit("requireCaller", "src/requireCaller.ts", [
      responds("tooMany", 429, [guard("tooMany")]),
      forAdmins,
      continues("passed"),
    ]);

    const [composed] = composeWrappers([route, middleware]);

    expect(
      composed.transitions.map(({ id, confidence }) => [
        id,
        confidence?.reason,
      ]),
    ).toEqual([
      ["tooMany", undefined],
      [
        "denied",
        "requireCaller tests the request's path first, in `isAdminPath`, and suss didn't work out whether this route passes that test",
      ],
      ["ok", undefined],
    ]);
  });

  it("leaves the wrapped unit's own outcomes as they were written", () => {
    const route = unit(
      "route",
      "src/app.ts",
      [
        responds("missing", 404, [guard("notFound")]),
        responds("ok", 200, [{ type: "negation", operand: guard("notFound") }]),
      ],
      { wrappers: [AUTH] },
    );
    const middleware = unit("requireCaller", "src/requireCaller.ts", [
      responds("denied", 401, [guard("noToken")]),
      continues("passed", [{ type: "negation", operand: guard("noToken") }]),
    ]);

    const [composed] = composeWrappers([route, middleware]);

    expect(statusesOf(composed)).toEqual([
      { type: "literal", value: 401 },
      { type: "literal", value: 404 },
      { type: "literal", value: 200 },
    ]);
    expect(composed.transitions[1].conditions).toEqual([guard("notFound")]);
    expect(composed.transitions.map((t) => t.id)).toEqual([
      "denied",
      "missing",
      "ok",
    ]);
  });

  it("adds nothing for a wrapper that only hands the request on", () => {
    const route = unit("route", "src/app.ts", [responds("ok", 200)], {
      wrappers: [AUTH],
    });
    // A filter ending in `header if crawler?` hands on three ways: once
    // outright, and once per arm.
    const middleware = unit("requireCaller", "src/requireCaller.ts", [
      continues("passed"),
      continues("crawler", [guard("crawler")]),
      continues("browser", [{ type: "negation", operand: guard("crawler") }]),
    ]);

    const [composed] = composeWrappers([route, middleware]);

    expect(composed.transitions).toBe(route.transitions);
  });

  it("keeps what a wrapper does on its way through out of the unit", () => {
    const route = unit("route", "src/app.ts", [responds("ok", 200)], {
      wrappers: [AUTH],
    });
    const read: Transition = {
      ...continues("passed"),
      effects: [
        { type: "invocation", callee: "currentUser", args: [], async: false },
      ],
    };
    const middleware = unit("requireCaller", "src/requireCaller.ts", [read]);

    const [composed] = composeWrappers([route, middleware]);

    expect(composed.transitions).toBe(route.transitions);
    expect(composed.transitions[0].effects).toEqual([]);
  });

  it("lists two branching wrappers' responses once each, not one per pairing", () => {
    const first: WrapperReference = { file: "src/first.ts", name: "first" };
    const second: WrapperReference = { file: "src/second.ts", name: "second" };
    const route = unit(
      "route",
      "src/app.ts",
      [
        responds("missing", 404, [guard("notFound")]),
        responds("ok", 200, [{ type: "negation", operand: guard("notFound") }]),
      ],
      { wrappers: [first, second] },
    );
    // Each wrapper hands on two ways and short-circuits one, so the
    // product of the pass-throughs would be four copies of each outcome.
    const branching = (name: string, file: string, status: number) =>
      unit(name, file, [
        responds("denied", status, [guard(`${name}Denied`)]),
        continues(`${name}A`, [guard(`${name}A`)]),
        continues(`${name}B`, [
          { type: "negation", operand: guard(`${name}A`) },
        ]),
      ]);

    const [composed] = composeWrappers([
      route,
      branching("first", "src/first.ts", 401),
      branching("second", "src/second.ts", 403),
    ]);

    expect(statusesOf(composed)).toEqual([
      { type: "literal", value: 401 },
      { type: "literal", value: 403 },
      { type: "literal", value: 404 },
      { type: "literal", value: 200 },
    ]);
    expect(composed.transitions.map(fromOf)).toEqual([
      "first",
      "second",
      undefined,
      undefined,
    ]);
  });

  it("applies a stack of two, the first registered outermost", () => {
    const outer: WrapperReference = { file: "src/outer.ts", name: "outer" };
    const inner: WrapperReference = { file: "src/inner.ts", name: "inner" };
    const route = unit("route", "src/app.ts", [responds("ok", 200)], {
      wrappers: [outer, inner],
    });
    const summaries = [
      route,
      unit("outer", "src/outer.ts", [
        responds("rateLimited", 429, [guard("tooMany")]),
        continues("outerPassed", [
          { type: "negation", operand: guard("tooMany") },
        ]),
      ]),
      unit("inner", "src/inner.ts", [
        responds("denied", 401, [guard("noToken")]),
        continues("innerPassed", [
          { type: "negation", operand: guard("noToken") },
        ]),
      ]),
    ];

    const [composed] = composeWrappers(summaries);

    expect(statusesOf(composed)).toEqual([
      { type: "literal", value: 429 },
      { type: "literal", value: 401 },
      { type: "literal", value: 200 },
    ]);
    expect(composed.transitions.map(fromOf)).toEqual([
      "outer",
      "inner",
      undefined,
    ]);
    // Each wrapper's response keeps the condition its own body tested.
    expect(composed.transitions[0].conditions).toEqual([guard("tooMany")]);
    expect(composed.transitions[1].conditions).toEqual([guard("noToken")]);
    expect(composed.transitions[2].conditions).toEqual([]);
  });

  it("tells two wrappers with the same name in one file apart by line", () => {
    // Two functions written out at their registrations both go by the
    // registering method. Pairing on the name alone applied the first
    // twice and lost what the second returns.
    const first: WrapperReference = {
      file: "src/app.ts",
      name: "use",
      line: 3,
    };
    const second: WrapperReference = {
      file: "src/app.ts",
      name: "use",
      line: 9,
    };
    const route = unit("route", "src/app.ts", [responds("ok", 200)], {
      wrappers: [first, second],
      line: 15,
    });
    const summaries = [
      unit(
        "use",
        "src/app.ts",
        [
          responds("denied", 401, [guard("noToken")]),
          continues("passed", [
            { type: "negation", operand: guard("noToken") },
          ]),
        ],
        { line: 3 },
      ),
      unit(
        "use",
        "src/app.ts",
        [
          responds("banned", 403, [guard("banned")]),
          continues("allowed", [
            { type: "negation", operand: guard("banned") },
          ]),
        ],
        { line: 9 },
      ),
      route,
    ];

    const composed = composeWrappers(summaries)[2];

    expect(statusesOf(composed)).toEqual([
      { type: "literal", value: 401 },
      { type: "literal", value: 403 },
      { type: "literal", value: 200 },
    ]);
  });

  it("lists the error handler's response beside the throw it covers", () => {
    const onError: WrapperReference = {
      file: "src/app.ts",
      name: "onError",
      onThrow: true,
    };
    const route = unit(
      "route",
      "src/app.ts",
      [responds("ok", 200), throws("boom", [guard("invalid")])],
      { wrappers: [onError] },
    );
    const handler = unit("onError", "src/app.ts", [responds("problem", 500)]);

    const [composed] = composeWrappers([route, handler]);

    expect(statusesOf(composed)).toEqual([
      { type: "literal", value: 200 },
      "throw",
      { type: "literal", value: 500 },
    ]);
    expect(composed.transitions[2].conditions).toEqual([]);
    expect(fromOf(composed.transitions[2])).toBe("onError");
  });

  it("lists the error handler's response beside a throw from a middleware in front of the route", () => {
    const loadAccount: WrapperReference = {
      file: "src/app.ts",
      name: "loadAccount",
    };
    const onError: WrapperReference = {
      file: "src/app.ts",
      name: "onError",
      onThrow: true,
    };
    const route = unit("route", "src/app.ts", [responds("ok", 200)], {
      wrappers: [loadAccount, onError],
    });
    const middleware = unit("loadAccount", "src/app.ts", [
      throws("missing", [guard("account.nil?")]),
      continues("next"),
    ]);
    const handler = unit("onError", "src/app.ts", [responds("gone", 404)]);

    const [composed] = composeWrappers([route, middleware, handler]);

    expect(statusesOf(composed)).toEqual([
      "throw",
      { type: "literal", value: 200 },
      { type: "literal", value: 404 },
    ]);
  });

  it.each([
    {
      what: "one part of the request",
      thrownFor: [["pathParams"]],
      inputs: ["pathParams"],
    },
    {
      what: "every part a throw it catches is for",
      thrownFor: [["pathParams"], ["queryParams", "unread"]],
      inputs: ["pathParams", "queryParams", "unread"],
    },
    {
      what: "none once the handler's own code throws into it too",
      thrownFor: [["pathParams"], undefined],
      inputs: undefined,
    },
  ])("gives an error handler's response $what", ({ thrownFor, inputs }) => {
    const onError: WrapperReference = {
      file: "src/app.ts",
      name: "onError",
      onThrow: true,
    };
    const refusals = thrownFor.map((parts, at) =>
      refusedFor(throws(`refused-${at}`, [guard("invalid")]), parts),
    );
    const [composed] = composeWrappers([
      unit("route", "src/app.ts", refusals, { wrappers: [onError] }),
      unit("onError", "src/app.ts", [responds("problem", 422)]),
    ]);
    const added = composed.transitions.filter(
      (one) => fromOf(one) === "onError",
    );

    expect(added.map(readRefusedInputs)).toEqual([inputs]);
  });

  it("leaves a route that never throws alone, error handler or not", () => {
    const onError: WrapperReference = {
      file: "src/app.ts",
      name: "onError",
      onThrow: true,
    };
    const route = unit("route", "src/app.ts", [responds("ok", 200)], {
      wrappers: [onError],
    });
    const handler = unit("onError", "src/app.ts", [responds("problem", 500)]);

    const [composed] = composeWrappers([route, handler]);

    expect(composed).toBe(route);
  });

  it("adds one outcome per error handler response however many throw", () => {
    const onError: WrapperReference = {
      file: "src/app.ts",
      name: "onError",
      onThrow: true,
    };
    const throwing = Array.from({ length: 40 }, (_, i) =>
      throws(`boom${i}`, [guard(`case${i}`)]),
    );
    const route = unit("route", "src/app.ts", throwing, {
      wrappers: [onError],
    });
    const handler = unit("onError", "src/app.ts", [
      responds("problem", 500, [guard("known")]),
      responds("unavailable", 503, [
        { type: "negation", operand: guard("known") },
      ]),
    ]);

    const [composed] = composeWrappers([route, handler]);

    expect(composed.transitions).toHaveLength(42);
    expect(composed.gaps).toEqual([]);
  });

  it("leaves a route the scope does not cover alone", () => {
    const scoped: WrapperReference = { ...AUTH, scope: "/v1/*" };
    const route = unit("health", "src/app.ts", [responds("ok", 200)], {
      path: "/health",
      wrappers: [scoped],
    });
    const middleware = unit("requireCaller", "src/requireCaller.ts", [
      responds("denied", 401, [guard("noToken")]),
      continues("passed"),
    ]);

    const [composed] = composeWrappers([route, middleware]);

    expect(statusesOf(composed)).toEqual([{ type: "literal", value: 200 }]);
    expect(readWrapperMetadata(composed)?.applied).toEqual([]);
  });

  it("composes into a route the scope does cover", () => {
    const scoped: WrapperReference = { ...AUTH, scope: "/v1/*" };
    const route = unit("tenant", "src/app.ts", [responds("ok", 200)], {
      path: "/v1/tenants/{id}",
      wrappers: [scoped],
    });
    const middleware = unit("requireCaller", "src/requireCaller.ts", [
      responds("denied", 401, [guard("noToken")]),
      continues("passed"),
    ]);

    const [composed] = composeWrappers([route, middleware]);

    expect(statusesOf(composed)).toEqual([
      { type: "literal", value: 401 },
      { type: "literal", value: 200 },
    ]);
  });

  it("reports a wrapper's outcomes beside the route's when nothing says where it continues", () => {
    const route = unit("route", "src/app.ts", [responds("ok", 200)], {
      wrappers: [AUTH],
    });
    const middleware = unit("requireCaller", "src/requireCaller.ts", [
      responds("denied", 401, [guard("noToken")]),
    ]);

    const [composed] = composeWrappers([route, middleware]);

    expect(statusesOf(composed)).toEqual([
      { type: "literal", value: 401 },
      { type: "literal", value: 200 },
    ]);
    expect(composed.gaps).toEqual([]);
  });

  it("adds one outcome per wrapper response however wide the unit is", () => {
    const wide = Array.from({ length: 200 }, (_, i) =>
      responds(`ok${i}`, 200, [guard(`case${i}`)]),
    );
    const route = unit("route", "src/app.ts", wide, { wrappers: [AUTH] });
    const middleware = unit("requireCaller", "src/requireCaller.ts", [
      responds("denied", 401, [guard("noToken")]),
      continues("passedA", [guard("a")]),
      continues("passedB", [guard("b")]),
    ]);

    const [composed] = composeWrappers([route, middleware]);

    expect(composed.transitions).toHaveLength(201);
    expect(composed.gaps).toEqual([]);
  });

  it("leaves a unit whose wrapper this run has no summary for alone", () => {
    const route = unit("route", "src/app.ts", [responds("ok", 200)], {
      wrappers: [AUTH],
    });

    const [composed] = composeWrappers([route]);

    expect(composed).toBe(route);
  });

  it("leaves a unit with no wrappers alone", () => {
    const route = unit("route", "src/app.ts", [responds("ok", 200)]);

    expect(composeWrappers([route])[0]).toBe(route);
  });

  it("sends the framework's status for a throw on a route, and leaves it a throw in a client of the route", () => {
    const missing: Transition = {
      ...throws("missing", [guard("!order")]),
      output: {
        type: "throw",
        exceptionType: "notFound",
        message: null,
        statusWhenUncaught: 404,
      },
    };
    const route = unit("route", "src/app.ts", [missing], { path: "/orders" });
    const client: BehavioralSummary = { ...route, kind: "client" };

    const [served, called] = composeWrappers([route, client]);

    expect(served && statusesOf(served)).toEqual([
      { type: "literal", value: 404 },
    ]);
    expect(called).toBe(client);
  });
});

describe("composeWrappers and the declared contract", () => {
  const descriptionsOf = (summary: BehavioralSummary): string[] =>
    summary.gaps.map((gap) => gap.description);

  it("stops reporting a declared status once a middleware is seen to produce it", () => {
    const route = unit("route", "src/app.ts", [responds("ok", 200)], {
      wrappers: [AUTH],
      contract: [200, 401],
    });
    expect(descriptionsOf(route)).toEqual([
      "Declared response 401 is never produced by the handler",
    ]);
    const auth = unit("requireCaller", "src/requireCaller.ts", [
      responds("denied", 401, [guard("!token")]),
      continues("pass", [guard("token")]),
    ]);

    const [composed] = composeWrappers([route, auth]);

    expect(descriptionsOf(composed)).toEqual([]);
  });

  it("says which wrapper produced a status the contract does not declare", () => {
    const route = unit("route", "src/app.ts", [responds("ok", 200)], {
      wrappers: [AUTH],
      contract: [200],
    });
    const auth = unit("requireCaller", "src/requireCaller.ts", [
      responds("limited", 429, [guard("overLimit")]),
      continues("pass", [guard("!overLimit")]),
    ]);

    const [composed] = composeWrappers([route, auth]);

    expect(descriptionsOf(composed)).toEqual([
      "requireCaller, registered around this handler, produces status 429 which is not declared in the hono contract",
    ]);
  });

  it("counts an error handler's response as produced with no visible throw", () => {
    const onError: WrapperReference = {
      file: "src/app.ts",
      name: "onError",
      onThrow: true,
    };
    const route = unit("route", "src/app.ts", [responds("ok", 200)], {
      wrappers: [onError],
      contract: [200, 500],
    });
    expect(descriptionsOf(route)).toEqual([
      "Declared response 500 is never produced by the handler",
    ]);
    const handler = unit("onError", "src/app.ts", [responds("problem", 500)]);

    const [composed] = composeWrappers([route, handler]);

    expect(descriptionsOf(composed)).toEqual([]);
    expect(composed.transitions).toBe(route.transitions);
  });

  it("keeps reporting a declared status when the wrapper only hands on", () => {
    const route = unit("route", "src/app.ts", [responds("ok", 200)], {
      wrappers: [AUTH],
      contract: [200, 404],
    });
    const auth = unit("requireCaller", "src/requireCaller.ts", [
      continues("pass"),
    ]);

    const [composed] = composeWrappers([route, auth]);

    expect(descriptionsOf(composed)).toEqual([
      "Declared response 404 is never produced by the handler",
    ]);
    expect(composed.gaps).toBe(route.gaps);
  });

  it("keeps the gaps that are not about the contract", () => {
    const route = unit("route", "src/app.ts", [responds("ok", 200)], {
      wrappers: [AUTH],
      contract: [200, 401],
    });
    const other: Gap = {
      type: "unfollowedCall",
      conditions: [],
      consequence: "unknown",
      description: "helper() is not followed",
    };
    const withOther = { ...route, gaps: [other, ...route.gaps] };
    const auth = unit("requireCaller", "src/requireCaller.ts", [
      responds("denied", 401, [guard("!token")]),
      continues("pass", [guard("token")]),
    ]);

    const [composed] = composeWrappers([withOther, auth]);

    expect(composed.gaps).toEqual([other]);
  });

  it("adds no gaps when the run asked for none", () => {
    const route = unit("route", "src/app.ts", [responds("ok", 200)], {
      wrappers: [AUTH],
      contract: [200],
    });
    const silent = { ...route, gaps: [] };
    const auth = unit("requireCaller", "src/requireCaller.ts", [
      responds("limited", 429, [guard("overLimit")]),
      continues("pass", [guard("!overLimit")]),
    ]);

    const [composed] = composeWrappers([silent, auth], {
      gapHandling: "silent",
    });

    expect(composed.gaps).toEqual([]);
    expect(statusesOf(composed)).toEqual([
      { type: "literal", value: 429 },
      { type: "literal", value: 200 },
    ]);
  });
});

describe("composeWrappers and the classes an error handler catches", () => {
  function raises(
    exceptionType: string | null,
    ancestors?: string[],
    ancestryIncomplete?: boolean,
  ): Transition {
    return {
      id: `raise-${exceptionType}`,
      conditions: [guard("denied")],
      output: {
        type: "throw",
        exceptionType,
        message: null,
        ...(ancestors === undefined ? {} : { exceptionAncestors: ancestors }),
        ...(ancestryIncomplete === true ? { ancestryIncomplete } : {}),
      },
      effects: [],
      location: { start: 1, end: 1 },
      isDefault: false,
    };
  }

  function handler(
    name: string,
    catches: string[] | undefined,
    mayCatchUnreadClasses = false,
  ): WrapperReference {
    return {
      file: "app/controllers/base.rb",
      name,
      onThrow: true,
      ...(catches === undefined ? {} : { catches }),
      ...(mayCatchUnreadClasses ? { mayCatchUnreadClasses } : {}),
    };
  }

  const MISSING = handler("respond_missing", ["RecordNotFound"]);
  const LIMIT = handler("respond_limit", ["LimitReached"]);
  const DENIED = handler("respond_denied", ["AccessDenied"], true);
  const ANY_ERROR = handler("respond_error", ["StandardError"], true);

  const handlerUnits = [
    unit("respond_missing", "app/controllers/base.rb", [responds("m", 404)]),
    unit("respond_limit", "app/controllers/base.rb", [responds("l", 402)]),
    unit("respond_denied", "app/controllers/base.rb", [responds("d", 403)]),
    unit("respond_error", "app/controllers/base.rb", [responds("e", 500)]),
  ];

  /** The handler outcomes composition added, each with whether the catch is uncertain. */
  function caught(
    thrown: Transition,
    handlers: WrapperReference[],
  ): Array<[string | undefined, boolean]> {
    const route = unit("update", "app/controllers/settings.rb", [thrown], {
      wrappers: handlers,
    });
    const [composed] = composeWrappers([route, ...handlerUnits]);
    return composed.transitions
      .filter((transition) => fromOf(transition) !== undefined)
      .map((transition) => [
        fromOf(transition),
        readWrapperMetadata(transition)?.catchUncertain === true,
      ]);
  }

  it("adds only the handler registered for the class thrown or one of its ancestors", () => {
    expect(
      caught(raises("LimitReached", ["StandardError", "Exception"]), [
        MISSING,
        LIMIT,
      ]),
    ).toEqual([["respond_limit", false]]);
  });

  it("stops at the first handler, in the order listed, that catches the throw", () => {
    expect(
      caught(raises("LimitReached", ["StandardError", "Exception"]), [
        LIMIT,
        ANY_ERROR,
      ]),
    ).toEqual([["respond_limit", false]]);
    expect(
      caught(raises("LimitReached", ["StandardError", "Exception"]), [
        ANY_ERROR,
        LIMIT,
      ]),
    ).toEqual([["respond_error", false]]);
  });

  it("matches a class the run did not read by name, and leaves out handlers it cannot inherit from", () => {
    expect(
      caught(raises("AccessDenied", ["Exception"], true), [
        MISSING,
        LIMIT,
        DENIED,
      ]),
    ).toEqual([["respond_denied", false]]);
  });

  it("marks a handler a class the run did not read may inherit from as uncertain, and the one after it too", () => {
    expect(
      caught(raises("AccessDenied", ["Exception"], true), [ANY_ERROR, DENIED]),
    ).toEqual([
      ["respond_error", true],
      ["respond_denied", true],
    ]);
  });

  it("keeps a StandardError handler on a throw of a class the run did not read, as uncertain, and an Exception handler as sure", () => {
    const gemError = raises("Gatekeeper::AccessDenied", ["Exception"], true);
    expect(caught(gemError, [MISSING, LIMIT, ANY_ERROR])).toEqual([
      ["respond_error", true],
    ]);
    const anyException = handler("respond_error", ["Exception"], true);
    expect(caught(gemError, [MISSING, anyException])).toEqual([
      ["respond_error", false],
    ]);
  });

  it("gives a handler's outcome the reason a handler in the route may have caught the throw first", () => {
    const why = lowConfidence("the gem's version wasn't read");
    const thrown: Transition = {
      ...raises("LimitReached", ["StandardError", "Exception"]),
      metadata: withWrapperMetadata(undefined, { catchUncertain: true }),
      confidence: why,
    };
    const route = unit("update", "app/controllers/settings.rb", [thrown], {
      wrappers: [LIMIT],
    });
    const [composed] = composeWrappers([route, ...handlerUnits]);
    const handled = composed.transitions.find(
      (transition) => fromOf(transition) === "respond_limit",
    );
    expect(readWrapperMetadata(handled as Transition)?.catchUncertain).toBe(
      true,
    );
    expect(handled?.confidence).toEqual(why);
  });

  it("marks every handler that lists classes as uncertain for a throw with no class", () => {
    expect(caught(raises(null), [MISSING, LIMIT])).toEqual([
      ["respond_missing", true],
      ["respond_limit", true],
    ]);
  });

  it("marks a handler whose classes the run could not all read as uncertain, and the one after it too", () => {
    const network: WrapperReference = {
      ...handler("respond_error", []),
      mayCatchAny: true,
    };
    expect(
      caught(raises("LimitReached", ["StandardError", "Exception"]), [
        network,
        LIMIT,
      ]),
    ).toEqual([
      ["respond_error", true],
      ["respond_limit", true],
    ]);
  });

  describe("where the framework picks the handler for the nearest class", () => {
    const nearest = (reference: WrapperReference): WrapperReference => ({
      ...reference,
      picksNearestClass: true,
    });
    const limitReached = raises("LimitReached", ["StandardError", "Exception"]);

    it("adds the handler for the class nearest the throw, whatever the order listed", () => {
      expect(
        caught(limitReached, [nearest(ANY_ERROR), nearest(LIMIT)]),
      ).toEqual([["respond_limit", false]]);
    });

    it("leaves a handler that lists no classes for a throw no other handler catches", () => {
      const onError = nearest(handler("respond_error", undefined));
      expect(caught(limitReached, [onError, nearest(LIMIT)])).toEqual([
        ["respond_limit", false],
      ]);
      expect(caught(limitReached, [onError, nearest(MISSING)])).toEqual([
        ["respond_error", false],
      ]);
    });

    it("tries a handler kept in the order registered before the app's", () => {
      expect(caught(limitReached, [nearest(LIMIT), ANY_ERROR])).toEqual([
        ["respond_error", false],
      ]);
    });
  });

  it("adds a handler that lists no classes for any throw, as before", () => {
    const onError = handler("respond_error", undefined);
    expect(
      caught(raises("LimitReached", ["StandardError"]), [onError, MISSING]),
    ).toEqual([["respond_error", false]]);
  });

  it("adds a handler registered twice once, through the registration that surely catches", () => {
    const network: WrapperReference = {
      ...handler("respond_error", []),
      mayCatchAny: true,
    };
    const anyError = handler("respond_error", ["StandardError"]);
    const thrown = raises("LimitReached", ["StandardError", "Exception"]);
    expect(caught(thrown, [network, network])).toEqual([
      ["respond_error", true],
    ]);
    expect(caught(thrown, [network, anyError])).toEqual([
      ["respond_error", true],
    ]);
    expect(caught(thrown, [anyError, network])).toEqual([
      ["respond_error", false],
    ]);
  });

  describe("a throw the framework sends a status for when nothing catches it", () => {
    const loadAccount: WrapperReference = {
      file: "app/controllers/base.rb",
      name: "load_account",
    };
    const notFound: Transition = {
      ...raises("RecordNotFound", ["StandardError", "Exception"]),
      output: {
        type: "throw",
        exceptionType: "RecordNotFound",
        message: null,
        exceptionAncestors: ["StandardError", "Exception"],
        statusWhenUncaught: 404,
      },
    };

    /** Each outcome of the composed route as its status or its kind, beside the wrapper that added it. */
    function outcomes(handlers: WrapperReference[]): unknown[] {
      const route = unit(
        "show",
        "app/controllers/posts.rb",
        [responds("ok", 200)],
        { wrappers: [loadAccount, ...handlers] },
      );
      const filter = unit("load_account", loadAccount.file, [
        notFound,
        continues("on"),
      ]);
      const [composed] = composeWrappers([route, filter, ...handlerUnits]);
      return composed.transitions.map((transition) => [
        transition.output.type === "response" &&
        transition.output.statusCode?.type === "literal"
          ? transition.output.statusCode.value
          : transition.output.type,
        fromOf(transition) ?? null,
        readWrapperMetadata(transition)?.catchUncertain === true,
      ]);
    }

    it("sends that status on a route where no handler catches the throw", () => {
      expect(outcomes([LIMIT])).toEqual([
        [404, "load_account", false],
        [200, null, false],
      ]);
    });

    it("leaves the throw on the filter itself, which passes it on to the route", () => {
      const filter = unit("load_account", loadAccount.file, [
        notFound,
        continues("on"),
      ]);

      const [composed] = composeWrappers([filter]);

      expect(composed?.transitions.map((t) => t.output.type)).toEqual([
        "throw",
        "delegate",
      ]);
    });

    it("leaves the throw on a function a route calls, which has a binding of its own", () => {
      const find: BehavioralSummary = {
        ...unit("find", "app/services/accounts.rb", [notFound]),
        identity: {
          name: "find",
          exportPath: ["find"],
          boundaryBinding: {
            transport: "in-process",
            semantics: { name: "function-call" },
            recognition: "reachable",
          },
        },
      };

      const [composed] = composeWrappers([find]);

      expect(composed?.transitions.map((t) => t.output.type)).toEqual([
        "throw",
      ]);
    });

    it("keeps the throw, and the handler's response, where a handler catches it", () => {
      const gone = handler("respond_limit", ["RecordNotFound"]);
      expect(outcomes([gone])).toEqual([
        ["throw", "load_account", false],
        [200, null, false],
        [402, "respond_limit", false],
      ]);
    });

    it("keeps the throw and the status both where a handler only may catch it", () => {
      const network: WrapperReference = {
        ...handler("respond_error", []),
        mayCatchAny: true,
      };
      expect(outcomes([network])).toEqual([
        ["throw", "load_account", false],
        [404, "load_account", false],
        [200, null, false],
        [500, "respond_error", true],
      ]);
    });

    /** The error handler has no summary, so nothing says what it sends. */
    function besideUnread(
      thrown: Transition,
      caught: Partial<WrapperReference>,
    ): unknown[] {
      const filter: WrapperReference = {
        file: "app/filters.rb",
        name: "Problems",
        onThrow: true,
        ...caught,
      };
      const route = unit("show", "app/controllers/posts.rb", [thrown], {
        path: "/posts",
        wrappers: [filter],
      });
      const [composed] = composeWrappers([route]);
      return (composed?.transitions ?? []).map(({ output, confidence }) => [
        output.type,
        confidence?.level ?? "high",
        confidence?.reason,
      ]);
    }

    const mayChange =
      "suss didn't read Problems, which may catch this error and send something else";

    it("doubts the status where an error handler the run didn't read may catch the throw", () => {
      expect(besideUnread(notFound, {})).toEqual([
        ["throw", "high", undefined],
        ["response", "low", mayChange],
      ]);
    });

    it("doubts a response the framework sends for a raise the same way", () => {
      const sent: Transition = {
        ...responds("gone", 404),
        raised: { exceptionType: "NotFound", exceptionAncestors: ["Error"] },
      };
      expect(besideUnread(sent, { mayCatchAny: true })).toEqual([
        ["response", "low", mayChange],
        ["throw", "high", undefined],
      ]);
      expect(besideUnread(sent, { catches: ["Timeout"] })).toEqual([
        ["response", "high", undefined],
      ]);
    });

    it("keeps the status sure where that error handler lists only other classes", () => {
      expect(besideUnread(notFound, { catches: ["Timeout"] })).toEqual([
        ["response", "high", undefined],
      ]);
    });

    /** Whether each throw left on the composed route is marked as caught. */
    function throwsCaught(handlers: WrapperReference[]): boolean[] {
      const route = unit(
        "show",
        "app/controllers/posts.rb",
        [responds("ok", 200)],
        { wrappers: [loadAccount, ...handlers] },
      );
      const filter = unit("load_account", loadAccount.file, [
        notFound,
        continues("on"),
      ]);
      const [composed] = composeWrappers([route, filter, ...handlerUnits]);
      return composed.transitions
        .filter((transition) => transition.output.type === "throw")
        .map((transition) => readWrapperMetadata(transition)?.caught === true);
    }

    it("marks a throw a handler surely catches as caught", () => {
      const gone = handler("respond_limit", ["RecordNotFound"]);
      expect(throwsCaught([gone])).toEqual([true]);
      expect(throwsCaught([handler("respond_error", undefined)])).toEqual([
        true,
      ]);
    });

    it("leaves a throw unmarked where a handler only may catch it", () => {
      const network: WrapperReference = {
        ...handler("respond_error", []),
        mayCatchAny: true,
      };
      expect(throwsCaught([network])).toEqual([false]);
    });
  });

  describe("a throw of what a handler caught, which may be of a class under its own", () => {
    const raisedAgain: Transition = {
      ...raises("StandardError", ["Exception"]),
      output: {
        type: "throw",
        exceptionType: "StandardError",
        message: null,
        exceptionAncestors: ["Exception"],
        mayBeSubclass: "any",
        subclassesFrom: { from: "anyLibrary" },
      },
    };
    const limitUnder: WrapperReference = {
      ...LIMIT,
      catchesAncestry: {
        LimitReached: { ancestors: ["StandardError", "Exception"] },
      },
    };
    const missingBeside: WrapperReference = {
      ...MISSING,
      catchesAncestry: { RecordNotFound: { ancestors: ["Exception"] } },
    };

    it("marks a handler for a class under it as uncertain, and the one after it too", () => {
      expect(
        caught(raisedAgain, [missingBeside, limitUnder, ANY_ERROR]),
      ).toEqual([
        ["respond_limit", true],
        ["respond_error", true],
      ]);
    });

    // The StandardError handler is uncertain only because the one for the
    // class under it was tried first.
    it("tries a handler for a class under it first where the framework picks the nearest class", () => {
      const nearest = (reference: WrapperReference): WrapperReference => ({
        ...reference,
        picksNearestClass: true,
      });
      expect(
        caught(raisedAgain, [nearest(ANY_ERROR), nearest(limitUnder)]),
      ).toEqual([
        ["respond_error", true],
        ["respond_limit", true],
      ]);
    });

    it("leaves the ancestry and libraries of each class off the summaries composeUnits gives back", () => {
      const route = unit(
        "update",
        "app/controllers/settings.rb",
        [raisedAgain],
        {
          wrappers: [limitUnder],
        },
      );
      const composed = composeUnits([route, ...handlerUnits]);
      const written = JSON.stringify(composed);
      expect(written).not.toContain("catchesAncestry");
      expect(written).not.toContain("subclassesFrom");
      expect(
        composed[0].transitions.map(({ output }) =>
          output.type === "throw" ? output.mayBeSubclass : null,
        ),
      ).toContain("any");
      expect(readWrapperMetadata(composed[0])?.applied).toEqual([LIMIT]);
      const fromLimit = composed[0].transitions.find(
        (transition) => fromOf(transition) === "respond_limit",
      );
      expect(
        fromLimit === undefined
          ? undefined
          : readWrapperMetadata(fromLimit)?.from,
      ).toEqual(LIMIT);
    });
  });
});

describe("composeWrappers and the status an error handler reads off the error", () => {
  const ON_ERROR: WrapperReference = {
    file: "src/app.ts",
    name: "onError",
    onThrow: true,
  };

  /** `res.status(err.status || err.statusCode || 500)`, as assembly leaves the path. */
  const sendsErrorStatus: Transition = {
    ...responds("e", 500),
    output: {
      type: "response",
      statusCode: { type: "unresolved", sourceText: "err.status || 500" },
      body: null,
      headers: {},
    },
    handedError: {
      tests: [],
      statusFrom: ["status", "statusCode"],
      fallbackStatus: 500,
    },
  };

  function raising(
    id: string,
    statusFields?: Record<string, number>,
  ): Transition {
    return {
      ...throws(id, [guard(id)]),
      raised: {
        exceptionType: "NotFound",
        exceptionAncestors: ["Error"],
        ...(statusFields === undefined ? {} : { statusFields }),
      },
    };
  }

  /** The status each outcome the handler added sends, beside its confidence and the reason for it. */
  function sent(...thrown: Transition[]): unknown[] {
    const route = unit(
      "show",
      "src/routes.ts",
      [...thrown, responds("ok", 200)],
      {
        wrappers: [ON_ERROR],
      },
    );
    const handlerUnit = unit("onError", "src/app.ts", [sendsErrorStatus]);
    const [composed] = composeWrappers([route, handlerUnit]);
    return composed.transitions
      .filter((transition) => fromOf(transition) === "onError")
      .map((transition) => [
        transition.output.type === "response"
          ? transition.output.statusCode
          : null,
        transition.confidence?.level ?? null,
        transition.confidence?.reason ?? null,
      ]);
  }

  it("sends the status the throw set, from the first field the handler reads that it set", () => {
    expect(sent(raising("missing", { status: 404 }))).toEqual([
      [{ type: "literal", value: 404 }, null, null],
    ]);
    expect(sent(raising("taken", { statusCode: 409 }))).toEqual([
      [{ type: "literal", value: 409 }, null, null],
    ]);
  });

  it("sends one outcome for each status the throws that reach it set", () => {
    expect(
      sent(
        raising("missing", { status: 404 }),
        raising("taken", { status: 409 }),
      ),
    ).toEqual([
      [{ type: "literal", value: 404 }, null, null],
      [{ type: "literal", value: 409 }, null, null],
    ]);
  });

  it("sends the fallback, as low confidence with the reason, where suss didn't read a status on the throw", () => {
    expect(sent(raising("missing"))).toEqual([
      [
        { type: "literal", value: 500 },
        "low",
        "the error handler sends 500 when the error has no status or statusCode, and suss didn't read status or statusCode on the error that reaches it",
      ],
    ]);
  });

  it("leaves the status unresolved when the handler sets no fallback and the throw sets no field", () => {
    const withoutFallback: Transition = {
      ...sendsErrorStatus,
      handedError: { tests: [], statusFrom: ["status"] },
    };
    const route = unit("show", "src/routes.ts", [raising("missing")], {
      wrappers: [ON_ERROR],
    });
    const handlerUnit = unit("onError", "src/app.ts", [withoutFallback]);
    const [composed] = composeWrappers([route, handlerUnit]);
    const fromHandler = composed.transitions.filter(
      (transition) => fromOf(transition) === "onError",
    );
    expect(fromHandler).toHaveLength(1);
    expect(fromHandler[0]?.output).toEqual(withoutFallback.output);
    expect(fromHandler[0]?.confidence).toBeUndefined();
  });

  it("marks a throw with raisedAtCalls caught and does not run error handlers for it", () => {
    const rethrown: Transition = {
      ...raising("again"),
      raisedAtCalls: true,
    };
    const route = unit(
      "show",
      "src/routes.ts",
      [rethrown, responds("ok", 200)],
      {
        wrappers: [ON_ERROR],
      },
    );
    const handlerUnit = unit("onError", "src/app.ts", [responds("e", 500)]);
    const [composed] = composeWrappers([route, handlerUnit]);
    expect(composed.transitions.filter((t) => fromOf(t) === "onError")).toEqual(
      [],
    );
    const caughtThrow = composed.transitions.find((t) => t.id === "again");
    expect(caughtThrow).toBeDefined();
    expect(
      caughtThrow === undefined
        ? undefined
        : readWrapperMetadata(caughtThrow)?.caught,
    ).toBe(true);
  });

  it("leaves a throw with raisedAtCalls alone on a unit with no wrappers", () => {
    const rethrown: Transition = {
      ...raising("again"),
      raisedAtCalls: true,
    };
    const job = unit("handle", "src/jobs.ts", [rethrown, responds("ok", 200)]);

    expect(composeWrappers([job])[0]).toBe(job);
  });

  it("picks the handler for the nearest class in ancestry, putting uncertain matches first", () => {
    const sub: Transition = {
      ...throws("sub", [guard("sub")]),
      raised: {
        exceptionType: "NotFound",
        exceptionAncestors: ["AppError", "Exception"],
      },
    };
    const forBase: WrapperReference = {
      file: "src/app.ts",
      name: "onAppError",
      onThrow: true,
      catches: ["AppError"],
      picksNearestClass: true,
    };
    const forSub: WrapperReference = {
      file: "src/app.ts",
      name: "onNotFound",
      onThrow: true,
      catches: ["NotFound"],
      picksNearestClass: true,
    };
    const forMaybe: WrapperReference = {
      file: "src/app.ts",
      name: "onUnknown",
      onThrow: true,
      catches: [],
      mayCatchAny: true,
      picksNearestClass: true,
    };
    const forAny: WrapperReference = {
      file: "src/app.ts",
      name: "onAny",
      onThrow: true,
      picksNearestClass: true,
    };
    const route = unit("show", "src/routes.ts", [sub, responds("ok", 200)], {
      wrappers: [forBase, forSub, forAny],
    });
    const [composed] = composeWrappers([
      route,
      unit("onAppError", "src/app.ts", [responds("base", 400)]),
      unit("onNotFound", "src/app.ts", [responds("sub", 404)]),
      unit("onAny", "src/app.ts", [responds("any", 500)]),
    ]);
    expect(
      composed.transitions
        .filter((t) => fromOf(t) !== undefined)
        .map((t) => [
          fromOf(t),
          readWrapperMetadata(t)?.catchUncertain ?? false,
        ]),
    ).toEqual([["onNotFound", false]]);

    const routeWithMaybe = unit("show", "src/routes.ts", [sub], {
      wrappers: [forBase, forSub, forMaybe],
    });
    const [withMaybe] = composeWrappers([
      routeWithMaybe,
      unit("onAppError", "src/app.ts", [responds("base", 400)]),
      unit("onNotFound", "src/app.ts", [responds("sub", 404)]),
      unit("onUnknown", "src/app.ts", [responds("maybe", 418)]),
    ]);
    expect(
      withMaybe.transitions
        .filter((t) => fromOf(t) !== undefined)
        .map((t) => [
          fromOf(t),
          readWrapperMetadata(t)?.catchUncertain ?? false,
        ]),
    ).toEqual([
      ["onNotFound", true],
      ["onUnknown", true],
    ]);
  });

  it("handles middleware paths that test the error class and delegate the rest", () => {
    const matchPath: Transition = {
      ...responds("matched", 404),
      handedError: {
        tests: [{ catches: ["NotFound"], matches: true }],
      },
    };
    const passPath: Transition = {
      id: "pass",
      conditions: [],
      output: { type: "delegate", to: "next" },
      effects: [],
      location: { start: 1, end: 1 },
      isDefault: false,
      handedError: {
        tests: [{ catches: ["NotFound"], matches: false }],
      },
    };
    const route = unit(
      "show",
      "src/routes.ts",
      [
        raising("missing"),
        {
          ...throws("other", [guard("other")]),
          raised: {
            exceptionType: "OtherError",
            exceptionAncestors: ["Error"],
          },
        },
      ],
      { wrappers: [ON_ERROR] },
    );
    const [composed] = composeWrappers([
      route,
      unit("onError", "src/app.ts", [matchPath, passPath]),
    ]);
    const missing = composed.transitions.find((t) => t.id === "missing");
    const other = composed.transitions.find((t) => t.id === "other");
    expect(missing).toBeDefined();
    expect(other).toBeDefined();
    expect(
      missing === undefined ? undefined : readWrapperMetadata(missing)?.caught,
    ).toBe(true);
    expect(
      other === undefined ? undefined : readWrapperMetadata(other)?.caught,
    ).toBeUndefined();
  });
});

describe("composeWrappers and a raise the framework sends with its own status", () => {
  /** `raise HTTPException(403)`, as the Python adapter leaves it. */
  const forbidden: Transition = {
    ...responds("forbidden", 403, [guard("denied")]),
    raised: {
      exceptionType: "fastapi.HTTPException",
      exceptionAncestors: ["starlette.exceptions.HTTPException", "Exception"],
      statusFields: { status_code: 403 },
    },
  };

  function onThrow(name: string, catches: string[]): WrapperReference {
    return {
      file: "app/main.py",
      name,
      onThrow: true,
      catches,
      picksNearestClass: true,
    };
  }

  /** Each outcome of the composed route as its status or its kind, beside the wrapper that added it. */
  function outcomes(
    handler: WrapperReference,
    handlerPaths: Transition[],
  ): unknown[] {
    const route = unit(
      "read",
      "app/main.py",
      [forbidden, responds("ok", 200)],
      {
        path: "/items",
        wrappers: [handler],
      },
    );
    const [composed] = composeWrappers([
      route,
      unit(handler.name, handler.file, handlerPaths),
    ]);
    return composed.transitions.map((transition) => [
      transition.output.type === "response" &&
      transition.output.statusCode?.type === "literal"
        ? transition.output.statusCode.value
        : transition.output.type,
      fromOf(transition) ?? null,
      readWrapperMetadata(transition)?.caught === true,
    ]);
  }

  it("keeps its status where no handler is registered for its class", () => {
    expect(
      outcomes(onThrow("on_value", ["builtins.ValueError"]), [
        responds("v", 400),
      ]),
    ).toEqual([
      [403, null, false],
      [200, null, false],
    ]);
  });

  it("sends the handler's response in its place where a handler for a class above it catches it", () => {
    expect(
      outcomes(onThrow("envelope", ["starlette.exceptions.HTTPException"]), [
        responds("e", 499),
      ]),
    ).toEqual([
      ["throw", null, true],
      [200, null, false],
      [499, "envelope", false],
    ]);
  });

  it("sends its own status through a handler that reads it off the exception", () => {
    const sendsStatusCode: Transition = {
      ...responds("e", 500),
      output: {
        type: "response",
        statusCode: { type: "unresolved", sourceText: "exc.status_code" },
        body: null,
        headers: {},
      },
      handedError: { tests: [], statusFrom: ["status_code"] },
    };
    expect(
      outcomes(onThrow("envelope", ["starlette.exceptions.HTTPException"]), [
        sendsStatusCode,
      ]),
    ).toEqual([
      ["throw", null, true],
      [200, null, false],
      [403, "envelope", false],
    ]);
  });
});

describe("composeWrappers and a raise the framework may respond to itself", () => {
  const HTTP = "starlette.exceptions.HTTPException";
  const FRAMEWORK = {
    frameworkCatches: {
      hono: {
        catches: [HTTP],
        turn: "nearestClass" as const,
        everyExceptionIs: "Exception",
      },
    },
  };
  const ON_ANY: WrapperReference = {
    file: "app/main.py",
    name: "on_any",
    onThrow: true,
    catches: ["Exception"],
    picksNearestClass: true,
  };
  const unreadOn = (line: number): Transition => ({
    ...throws(`held:${line}`),
    output: { type: "throw", exceptionType: null, message: null },
    location: { start: line, end: line },
  });
  const gapFor = (place: string): Gap => ({
    type: "unreadOutcome",
    conditions: [],
    consequence: "unknown",
    description: `suss couldn't tell which error ${place}, so it doesn't know what status this route sends for it`,
  });
  const composed = (
    transitions: Transition[],
    wrappers: WrapperReference[],
    options: ComposeOptions = FRAMEWORK,
  ): BehavioralSummary | undefined =>
    composeWrappers(
      [
        unit("read", "app/main.py", transitions, { path: "/items", wrappers }),
        unit("on_any", "app/main.py", [responds("any", 500)]),
        unit("guard", "app/guard.py", [unreadOn(3), continues("next")]),
      ],
      options,
    )[0];

  it("leaves a gap for each raise whose class the run couldn't read, and no handler's status", () => {
    const route = composed(
      [unreadOn(12), unreadOn(20), responds("ok", 200)],
      [{ file: "app/guard.py", name: "guard" }, ON_ANY],
    );
    expect(route?.gaps).toEqual(
      [
        "`guard` raises on line 3",
        "is raised on line 12",
        "is raised on line 20",
      ].map(gapFor),
    );
    expect(route?.transitions.map(fromOf)).not.toContain("on_any");
  });

  it("leaves none where the framework hands every error to the app's handlers", () => {
    const route = composed([unreadOn(12)], [ON_ANY], { frameworkCatches: {} });
    expect(route?.gaps).toEqual([]);
    expect(route?.transitions.map(fromOf)).toContain("on_any");
  });

  it("sends the framework's own response for one of its classes beside a handler for every class", () => {
    const http: Transition = {
      ...responds("forbidden", 403),
      raised: { exceptionType: HTTP, exceptionAncestors: ["Exception"] },
    };
    const route = composed([http], [ON_ANY]);
    expect(route?.transitions.map((one) => one.output)).toEqual([http.output]);
    expect(route?.gaps).toEqual([]);
  });

  describe("in a wrapper outside its error handling", () => {
    const GUARD: WrapperReference = {
      file: "app/guard.py",
      name: "guard",
      outsideErrorHandlers: { exceptFor: ["Exception"] },
    };
    const ON_HTTP: WrapperReference = { ...ON_ANY, catches: [HTTP] };

    it("leaves a gap only where a handler it reaches may or may not get it", () => {
      const gapsWith = (...handlers: WrapperReference[]) =>
        composed([responds("ok", 200)], [GUARD, ...handlers])?.gaps;
      expect(gapsWith()).toEqual([]);
      expect(gapsWith(ON_HTTP)).toEqual([]);
      expect(gapsWith(ON_ANY)).toEqual([]);
      expect(
        gapsWith({ ...ON_ANY, catches: ["app.Unread"], mayCatchAny: true }),
      ).toEqual([gapFor("`guard` raises on line 3")]);
    });

    it("sends no status of the framework's for what is raised there", () => {
      const raising = (output: Transition["output"]): Transition => ({
        ...throws("guard:refused"),
        output,
        raised: { exceptionType: HTTP, exceptionAncestors: ["Exception"] },
      });
      const refusals = [
        raising(responds("refused", 401).output),
        raising({
          type: "throw",
          exceptionType: HTTP,
          message: null,
          statusWhenUncaught: 401,
        }),
      ];
      for (const refused of refusals) {
        const [route] = composeWrappers(
          [
            unit("read", "app/main.py", [responds("ok", 200)], {
              path: "/items",
              wrappers: [GUARD, ON_HTTP],
            }),
            unit("on_any", "app/main.py", [responds("any", 500)]),
            unit("guard", "app/guard.py", [
              refused,
              responds("busy", 503),
              continues("next"),
            ]),
          ],
          FRAMEWORK,
        );
        expect(route?.transitions.map((one) => one.output)).toEqual([
          { type: "throw", exceptionType: HTTP, message: null },
          responds("busy", 503).output,
          responds("ok", 200).output,
        ]);
      }
    });
  });
});

describe("composeWrappers and what the framework does with a throw nothing catches", () => {
  const FALLBACK = {
    thrownStatusFields: { hono: ["status"] },
    thrownStatusFallbacks: { hono: 500 },
  };
  const ON_ERROR: WrapperReference = {
    file: "src/app.ts",
    name: "onError",
    onThrow: true,
  };
  const HANDLER = unit("onError", "src/app.ts", [responds("e", 418)]);
  const READ: RaisedClass = { exceptionType: "Error", exceptionAncestors: [] };
  const DROPPED = "the framework drops a rejected promise";

  function thrown(
    raised?: RaisedClass,
    metadata?: WrapperMetadata,
  ): Transition {
    return {
      ...throws("boom", [guard("boom")]),
      ...(raised === undefined ? {} : { raised }),
      ...(metadata === undefined
        ? {}
        : { metadata: withWrapperMetadata(undefined, metadata) }),
    };
  }

  function route(
    transition: Transition,
    wrappers: WrapperMetadata = {},
  ): BehavioralSummary {
    const summary = unit("show", "src/routes.ts", [transition], {
      path: "/items",
    });
    return {
      ...summary,
      metadata: withWrapperMetadata(summary.metadata, wrappers),
    };
  }

  /** Each outcome but a throw a handler caught, as its type, its literal status and "low" where its confidence is low. */
  const outcomes = (summary: BehavioralSummary | undefined): string[] =>
    (summary?.transitions ?? [])
      .filter((t) => readWrapperMetadata(t)?.caught !== true)
      .map((t) =>
        [
          t.output.type,
          t.output.type === "response" &&
          t.output.statusCode?.type === "literal"
            ? ` ${t.output.statusCode.value}`
            : "",
          t.confidence?.level === "low" ? " low" : "",
        ].join(""),
      );

  it("sends the fallback status for a throw whose class suss read in full", () => {
    const [composed] = composeWrappers([route(thrown(READ))], FALLBACK);

    expect(outcomes(composed)).toEqual(["response 500"]);
  });

  it.each<[string, RaisedClass | undefined]>([
    ["suss read no class", undefined],
    [
      "the class has an ancestor suss didn't read",
      { exceptionType: "AppError", ancestryIncomplete: true },
    ],
    [
      "the value may set a status field to a value suss didn't read",
      { ...READ, statusUnread: ["status"] },
    ],
    [
      "the value may set any field to a value suss didn't read",
      { ...READ, statusUnread: ["*"] },
    ],
  ])("sends the fallback status at low confidence where %s", (_, raised) => {
    const [composed] = composeWrappers([route(thrown(raised))], FALLBACK);

    expect(outcomes(composed)).toEqual(["response 500 low"]);
  });

  it("leaves a throw raised at the calls before it alone on a route with no wrappers", () => {
    const [composed] = composeWrappers(
      [route({ ...thrown(READ), raisedAtCalls: true })],
      FALLBACK,
    );

    expect(outcomes(composed)).toEqual(["throw"]);
  });

  it("keeps the fallback sure where the field suss didn't read is one the framework never sends", () => {
    const [composed] = composeWrappers(
      [route(thrown({ ...READ, statusUnread: ["code"] }))],
      FALLBACK,
    );

    expect(outcomes(composed)).toEqual(["response 500"]);
  });

  it("keeps a rejection the framework never hands on a throw at low confidence, out of the handler's reach", () => {
    const [composed] = composeWrappers(
      [
        route(thrown(READ), {
          applied: [ON_ERROR],
          rejections: { reachHandlers: "no", reason: DROPPED },
        }),
        HANDLER,
      ],
      FALLBACK,
    );

    expect(outcomes(composed)).toEqual(["throw low"]);
    expect(composed?.transitions[0]?.confidence?.reason).toBe(DROPPED);
  });

  it("gives the handler a rejection that may not reach it, at low confidence", () => {
    const [composed] = composeWrappers(
      [
        route(thrown(READ), {
          applied: [ON_ERROR],
          rejections: { reachHandlers: "maybe", reason: DROPPED },
        }),
        HANDLER,
      ],
      FALLBACK,
    );

    expect(outcomes(composed)).toEqual(["response 418 low"]);
  });

  it("gives the handler a throw passed to next whatever the framework does with a rejection", () => {
    const [composed] = composeWrappers(
      [
        route(thrown(READ, { handedOn: true }), {
          applied: [ON_ERROR],
          rejections: { reachHandlers: "no", reason: DROPPED },
        }),
        HANDLER,
      ],
      FALLBACK,
    );

    expect(outcomes(composed)).toEqual(["response 418"]);
  });

  it("keeps what becomes of a rejection once a wrapper whose scope misses the route leaves its list", () => {
    const rejections = { reachHandlers: "maybe" as const, reason: DROPPED };
    const [composed] = composeWrappers(
      [
        route(thrown(READ), {
          applied: [
            ON_ERROR,
            { file: "src/admin.ts", name: "requireAdmin", scope: "/admin/*" },
          ],
          rejections,
        }),
        HANDLER,
      ],
      FALLBACK,
    );

    expect(readWrapperMetadata(composed as BehavioralSummary)).toEqual({
      applied: [ON_ERROR],
      rejections,
    });
  });

  it("gives what a handler only some mounts register sends low confidence, and keeps the throw", () => {
    const [composed] = composeWrappers([
      route(thrown(READ), {
        applied: [{ ...ON_ERROR, mayNotRun: "one mount registers it" }],
      }),
      HANDLER,
    ]);

    expect(outcomes(composed)).toEqual(["throw", "response 418 low"]);
  });

  it("gives what a handler sends for a throw of a wrapper that may not run low confidence", () => {
    const unreadStatus: Transition = {
      ...thrown(READ),
      confidence: {
        source: "inferred_static",
        level: "low",
        reason: "the status it throws with is unread",
      },
    };
    const composedWith = (guard: WrapperReference) =>
      composeWrappers([
        route(responds("ok", 200), { applied: [guard, ON_ERROR] }),
        unit("requireCaller", AUTH.file, [unreadStatus]),
        HANDLER,
      ])[0];

    const sometimes = composedWith({
      ...AUTH,
      mayNotRun: "one mount registers it",
    });
    expect(outcomes(sometimes)).toEqual(["response 200", "response 418 low"]);
    expect(sometimes?.transitions.at(-1)?.confidence?.reason).toBe(
      "one mount registers it",
    );

    // The handler responds whatever the thrown error's status is.
    expect(outcomes(composedWith(AUTH))).toEqual([
      "response 200",
      "response 418",
    ]);
  });
});
