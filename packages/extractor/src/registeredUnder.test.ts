import { describe, expect, it } from "vitest";

import {
  formatConditions,
  helperTesting,
  ownConditions,
  readWrapperMetadata,
  withWrapperMetadata,
} from "@suss/behavioral-ir";

import { composeWrappers } from "./composeWrappers.js";

import type {
  BehavioralSummary,
  Effect,
  Predicate,
  Transition,
  WrapperReference,
} from "@suss/behavioral-ir";

const test = (sourceText: string): Predicate => ({
  type: "opaque",
  sourceText,
  reason: "complexExpression",
});

const not = (operand: Predicate): Predicate => ({ type: "negation", operand });

const calls = (callee: string, preconditions?: Predicate[]): Effect => ({
  type: "invocation",
  callee,
  args: [],
  async: false,
  ...(preconditions === undefined ? {} : { preconditions }),
});

function path(
  output: Transition["output"],
  conditions: Predicate[] = [],
  effects: Effect[] = [],
): Transition {
  return {
    id: `path-${JSON.stringify([output, conditions])}`,
    conditions,
    output,
    effects,
    location: { start: 1, end: 1 },
    isDefault: conditions.length === 0,
  };
}

const sends = (value: number): Transition["output"] => ({
  type: "response",
  statusCode: { type: "literal", value },
  body: null,
  headers: {},
});

const throws = (exceptionType: string): Transition["output"] => ({
  type: "throw",
  exceptionType,
  message: null,
});

function unit(
  kind: BehavioralSummary["kind"],
  name: string,
  transitions: Transition[],
): BehavioralSummary {
  return {
    kind,
    location: {
      file: "app/orders.rb",
      range: { start: 1, end: 9 },
      exportName: name,
    },
    identity: {
      name,
      exportPath: [name],
      boundaryBinding:
        kind === "middleware"
          ? null
          : {
              transport: "http",
              semantics: { name: "rest", method: "GET", path: "/orders" },
              recognition: "test",
            },
    },
    inputs: [],
    transitions,
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

/** The route with these registrations around it, once composed. */
function composed(
  wrapper: Transition[],
  registrations: Array<Partial<WrapperReference>>,
  own: Transition[] = [path(sends(200))],
): BehavioralSummary {
  const route = unit("handler", "index", own);
  const applied = registrations.map((registration) => ({
    file: "app/orders.rb",
    name: "check",
    ...registration,
  }));
  const [result] = composeWrappers([
    { ...route, metadata: withWrapperMetadata(undefined, { applied }) },
    unit("middleware", "check", wrapper),
  ]);
  return result as BehavioralSummary;
}

/** Each outcome of the route, `403 when signed_in? && !admin?`. */
const outcomes = (route: BehavioralSummary): string[] =>
  route.transitions.map(({ output, conditions }) => {
    const what =
      output.type === "response" && output.statusCode?.type === "literal"
        ? String(output.statusCode.value)
        : output.type;
    const when = formatConditions(conditions);
    return when === "" ? what : `${what} when ${when}`;
  });

describe("a wrapper registered with conditions", () => {
  const denies = path(sends(403), [not(test("admin?"))]);
  const passes = path({ type: "delegate", to: "next" }, [test("admin?")]);

  it("puts them in front of the conditions of each of its outcomes", () => {
    const route = composed(
      [denies, passes],
      [{ conditions: [test("signed_in?"), not(test("local?"))] }],
    );

    expect(outcomes(route)).toEqual([
      "403 when signed_in? && !(local?) && !(admin?)",
      "200",
    ]);
  });

  it("leaves an outcome of a path with no test to those requests, at high confidence", () => {
    const route = composed(
      [path(sends(403))],
      [{ conditions: [test("locked?")] }],
    );

    const [locked] = route.transitions;
    expect(outcomes(route)).toEqual(["403 when locked?", "200"]);
    expect(locked?.isDefault).toBe(false);
    expect(locked?.confidence).toBeUndefined();
  });

  it("keeps apart what a helper tests on the outcome, with the registration's condition in front of it", () => {
    const helper = { file: "app/tokens.rb", name: "check_token" };
    const expired = not(test("fresh?"));
    const denied: Transition = {
      ...path(sends(403), [test("token"), expired]),
      metadata: withWrapperMetadata(undefined, {
        tested: [{ from: helper, conditions: [expired] }],
      }),
    };

    const [outcome] = composed([denied], [{ conditions: [test("signed_in?")] }])
      .transitions as [Transition];

    expect(formatConditions(outcome.conditions)).toBe(
      "signed_in? && token && !(fresh?)",
    );
    expect(ownConditions(outcome)).toEqual([test("signed_in?"), test("token")]);
    expect(helperTesting(outcome, expired)).toEqual(helper);
  });

  it("says where the outcome came from without the conditions, which the outcome lists", () => {
    const route = composed([denies], [{ conditions: [test("signed_in?")] }]);

    expect(readWrapperMetadata(route.transitions[0])?.from).toEqual({
      file: "app/orders.rb",
      name: "check",
    });
    expect(readWrapperMetadata(route)?.applied).toEqual([
      {
        file: "app/orders.rb",
        name: "check",
        conditions: [test("signed_in?")],
      },
    ]);
  });

  it("takes off a wrapper whose conditions no request can meet", () => {
    const route = composed(
      [denies],
      [{ conditions: [test("admin?"), not(test("admin?"))] }],
    );

    expect(outcomes(route)).toEqual(["200"]);
    expect(readWrapperMetadata(route)?.applied ?? []).toEqual([]);
  });

  it("leaves out a path that starts by testing the opposite", () => {
    const denied = path(
      sends(403),
      [not(test("admin?"))],
      [calls("admin?"), calls("audit", [not(test("admin?"))])],
    );
    const missing = path(sends(404), [test("admin?"), not(test("found?"))]);
    const route = composed(
      [denied, missing],
      [{ conditions: [test("admin?")] }],
    );

    expect(outcomes(route)).toEqual([
      "404 when admin? && admin? && !(found?)",
      "200",
    ]);
  });

  it("keeps a path that calls something before it tests the opposite", () => {
    const lockedOut = path(
      sends(403),
      [test("signed_in?"), test("banned?")],
      [calls("sign_in"), calls("signed_in?"), calls("banned?")],
    );
    const route = composed(
      [lockedOut],
      [{ conditions: [not(test("signed_in?"))] }],
    );

    expect(outcomes(route)).toEqual([
      "403 when !(signed_in?) && signed_in? && banned?",
      "200",
    ]);
  });

  it("doesn't take a call for part of a test whose name only starts the same", () => {
    const denied = path(
      sends(403),
      [test("authenticated?")],
      [calls("authenticate"), calls("authenticated?")],
    );
    const route = composed(
      [denied],
      [{ conditions: [not(test("authenticated?"))] }],
    );

    expect(outcomes(route)[0]).toBe(
      "403 when !(authenticated?) && authenticated?",
    );
  });
});

describe("an error handler registered with conditions", () => {
  const boom = path(throws("Missing"), [test("gone?")]);

  it("only may catch, so the throw can still reach a handler after it", () => {
    const route = unit("handler", "index", [boom]);
    const handlers: WrapperReference[] = [
      {
        file: "app/orders.rb",
        name: "json_error",
        onThrow: true,
        catches: ["Missing"],
        conditions: [test("api?")],
      },
      {
        file: "app/orders.rb",
        name: "page_error",
        onThrow: true,
        catches: ["Missing"],
      },
    ];
    const [result] = composeWrappers([
      {
        ...route,
        metadata: withWrapperMetadata(undefined, { applied: handlers }),
      },
      unit("middleware", "json_error", [path(sends(404))]),
      unit("middleware", "page_error", [path(sends(500))]),
    ]);

    expect(outcomes(result as BehavioralSummary)).toEqual([
      "throw when gone?",
      "404 when api?",
      "500",
    ]);
  });

  it("may not catch when it's the only one, whether or not it lists a class", () => {
    const route = composed(
      [path(sends(500))],
      [{ onThrow: true, conditions: [test("api?")] }],
      [boom],
    );

    const [thrown, handled] = route.transitions;
    expect(readWrapperMetadata(thrown)?.caught).toBeUndefined();
    expect(readWrapperMetadata(handled)?.catchUncertain).toBe(true);
  });
});
