import { describe, expect, it } from "vitest";

import { restBinding } from "@suss/behavioral-ir";

import { withOnlyWhen } from "./onlyWhen.js";

import type {
  BehavioralSummary,
  Finding,
  Predicate,
  Transition,
  WrapperReference,
} from "@suss/behavioral-ir";

const FILE = "app/controllers/orders_controller.rb";
const BINDING = restBinding({
  transport: "http",
  recognition: "rails",
  method: "GET",
  path: "/orders",
});

function test(sourceText: string): Predicate {
  return { type: "opaque", sourceText, reason: "complexExpression" };
}

const SIGNED_IN = test("signed_in?");
const LOCKED = test("locked?");

/** An outcome of a filter, or of the route itself when \`from\` is left out. */
function outcome(
  id: string,
  conditions: Predicate[],
  from?: WrapperReference,
): Transition {
  return {
    id,
    conditions,
    output: {
      type: "response",
      statusCode: { type: "literal", value: 403 },
      body: null,
      headers: {},
    },
    effects: [],
    location: { start: 3, end: 3 },
    isDefault: false,
    ...(from === undefined ? {} : { metadata: { wrappers: { from } } }),
  };
}

function route(
  transitions: Transition[],
  applied: WrapperReference[],
): BehavioralSummary {
  return {
    kind: "handler",
    location: { file: FILE, range: { start: 1, end: 9 }, exportName: "index" },
    identity: {
      name: "index",
      exportPath: ["OrdersController", "index"],
      boundaryBinding: BINDING,
    },
    inputs: [],
    transitions,
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
    metadata: { wrappers: { applied } },
  };
}

function finding(...transitionIds: string[]): Finding {
  const side = {
    summary: `${FILE}::index`,
    location: { file: FILE, range: { start: 1, end: 9 }, exportName: "index" },
  };
  return {
    kind: "unhandledProviderCase",
    boundary: BINDING,
    provider: {
      ...side,
      transitionId: transitionIds[0],
      ...(transitionIds.length > 1 ? { transitionIds } : {}),
    },
    consumer: side,
    description: "the client doesn't handle 403",
    severity: "error",
  };
}

const LOGIN = { file: FILE, name: "require_login" };
const MEMBER = { file: FILE, name: "require_member" };

function onlyWhen(
  cited: Finding,
  transitions: Transition[],
  applied: WrapperReference[],
): string | undefined {
  const [settled] = withOnlyWhen([cited], [route(transitions, applied)]);
  return settled?.provider.onlyWhen;
}

describe("the condition on the outcome a finding cites", () => {
  it("is what the filter's registration tests, without the filter's own test", () => {
    expect(
      onlyWhen(
        finding("login"),
        [outcome("login", [SIGNED_IN, LOCKED], LOGIN)],
        [{ ...LOGIN, conditions: [SIGNED_IN] }],
      ),
    ).toBe("signed_in?");
  });

  it("is left out for an outcome of the route itself, and for a filter that always runs", () => {
    expect(
      onlyWhen(finding("own"), [outcome("own", [SIGNED_IN])], []),
    ).toBeUndefined();
    expect(
      onlyWhen(finding("login"), [outcome("login", [LOCKED], LOGIN)], [LOGIN]),
    ).toBeUndefined();
  });

  it("lists each condition when several filters send the status", () => {
    const transitions = [
      outcome("login", [SIGNED_IN], LOGIN),
      outcome("member", [LOCKED], MEMBER),
    ];
    expect(
      onlyWhen(finding("login", "member"), transitions, [
        { ...LOGIN, conditions: [SIGNED_IN] },
        { ...MEMBER, conditions: [LOCKED] },
      ]),
    ).toBe("signed_in?, or locked?");
    expect(
      onlyWhen(finding("login", "member"), transitions, [
        { ...LOGIN, conditions: [SIGNED_IN] },
        MEMBER,
      ]),
    ).toBeUndefined();
  });

  it("is left out when the run doesn't have the outcome", () => {
    expect(onlyWhen(finding("gone"), [], [])).toBeUndefined();
  });
});
