/**
 * A finding about an outcome suss isn't sure the provider sends is low
 * confidence, whichever check made it.
 */

import { describe, expect, it } from "vitest";

import { optionalShape } from "@suss/behavioral-ir";

import {
  consumer,
  consumerWithPath,
  provider,
  providerWithPath,
  rangeResponse,
  recordBody,
  response,
  statusEq,
  transition,
  withContractBodies,
} from "./__fixtures__/pairs.js";
import { checkAll, checkPair } from "./index.js";

import type {
  BehavioralSummary,
  Finding,
  Transition,
  TypeShape,
} from "@suss/behavioral-ir";

const REASON =
  "the order the route and this middleware are registered in wasn't read";

function doubted(outcome: Transition): Transition {
  return {
    ...outcome,
    confidence: { source: "inferred_static", level: "low", reason: REASON },
  };
}

const text: TypeShape = { type: "text" };
const record = (properties: Record<string, TypeShape>): TypeShape => ({
  type: "record",
  properties,
});
const literal = (value: string): TypeShape => ({ type: "literal", value });

/** A client with one path, run on this status or on any when none is given. */
function reading(status: number | null, body?: TypeShape): BehavioralSummary {
  const path = transition("ct", {
    conditions: status === null ? [] : [statusEq(status)],
    output: { type: "return", value: null },
    isDefault: status === null,
  });
  return consumer("client", [
    body === undefined ? path : { ...path, expectedInput: record({ body }) },
  ]);
}

const OK = transition("t-ok", {
  output: response(200, record({ id: text })),
  isDefault: true,
});

/** A finding about `outcome`, from a pair where the provider sends it beside `others`. */
interface Case {
  outcome: Transition;
  others?: Transition[];
  client: BehavioralSummary;
  says: string;
  route?: (summary: BehavioralSummary) => BehavioralSummary;
}

const CASES: Record<string, Case> = {
  "a status no branch handles": {
    outcome: transition("t", { output: response(401) }),
    others: [OK],
    client: reading(200),
    says: "status 401 but no consumer branch handles it",
  },
  "a range of statuses no branch handles": {
    outcome: transition("t", {
      output: rangeResponse(),
      range: { min: 500, max: 599, spec: "5XX" },
    }),
    others: [OK],
    client: reading(200),
    says: "5XX range but no consumer branch handles any of them",
  },
  "a value in the body no branch tests": {
    outcome: transition("t", {
      output: response(200, record({ status: literal("deleted") })),
    }),
    others: [
      transition("t-active", {
        output: response(200, record({ status: literal("active") })),
        isDefault: true,
      }),
    ],
    client: reading(200),
    says: "has no branch that tests for this value",
  },
  "a field in the body no branch tests": {
    outcome: transition("t", {
      output: response(200, record({ id: text, deletedAt: text })),
    }),
    others: [OK],
    client: reading(200),
    says: "has no branch that tests for this field",
  },
  "a field the body may leave out, read on a branch for the status": {
    outcome: transition("t", {
      output: response(200, record({ email: optionalShape(text) })),
    }),
    client: reading(200, recordBody("email")),
    says: 'reads "email" on status 200, but the provider declares it optional',
  },
  "a field the body may leave out, read on a path for any status": {
    outcome: transition("t", {
      output: response(200, record({ email: optionalShape(text) })),
    }),
    client: reading(null, recordBody("email")),
    says: "on default branch (status 200), but the provider declares it optional",
  },
  "a field the body lacks": {
    outcome: transition("t", {
      output: response(200, record({ id: text })),
    }),
    client: reading(200, recordBody("email")),
    says: 'reads "email", but the 200 body the provider sends does not include it',
  },
  "a field with a default the body lacks": {
    outcome: transition("t", {
      output: response(200, record({ id: text })),
    }),
    client: reading(200, {
      type: "record",
      properties: { items: optionalShape({ type: "unknown" }) },
      readsWithDefault: [{ paths: [["items"]] }],
    }),
    says: "so the default is always used",
  },
  "a body the declared contract doesn't match": {
    outcome: transition("t", {
      output: response(200, record({ id: text })),
    }),
    client: reading(200),
    says: "a body on status 200 that does not match the declared schema",
    route: (summary) =>
      withContractBodies(summary, [
        { statusCode: 200, body: record({ total: { type: "number" } }) },
      ]),
  },
};

function findingFrom(
  { outcome, others = [], client, says, route = (one) => one }: Case,
  sure: boolean,
): Finding | undefined {
  const sent = sure ? outcome : doubted(outcome);
  return checkPair(route(provider("api", [sent, ...others])), client).find(
    (finding) =>
      finding.provider.transitionId === "t" &&
      finding.description.includes(says),
  );
}

describe("a finding about an outcome suss isn't sure the provider sends", () => {
  it.each(Object.entries(CASES))("is low confidence for %s", (_what, one) => {
    const sure = findingFrom(one, true);
    const unsure = findingFrom(one, false);

    expect(sure?.confidence).toBeUndefined();
    expect(unsure?.confidence).toEqual({ level: "low", reasons: [REASON] });
    expect(unsure?.severity).toBe(sure?.severity);
  });

  it("stays high when the provider surely sends the same status another way", () => {
    const refused = (id: string) => transition(id, { output: response(401) });
    const route = (...sent: Transition[]): BehavioralSummary => ({
      ...providerWithPath("api", "GET", "/orders"),
      transitions: [...sent, OK],
    });
    const client = {
      ...consumerWithPath("client", "GET", "/orders"),
      transitions: reading(200).transitions,
    };
    const confidences = (...sent: Transition[]) =>
      checkAll([route(...sent), client])
        .findings.filter((one) => one.description.includes("status 401"))
        .map((one) => one.confidence?.level);

    expect(confidences(doubted(refused("a")), refused("b"))).toEqual(["high"]);
    expect(confidences(doubted(refused("a")), doubted(refused("b")))).toEqual([
      "low",
    ]);
  });

  it("stays high for a field two bodies lack when suss is sure of one of them", () => {
    const lacksIt = (id: string) =>
      transition(id, { output: response(200, record({ id: text })) });
    const defaulted = CASES["a field with a default the body lacks"] as Case;
    const missing = CASES["a field the body lacks"] as Case;

    for (const { client, says } of [defaulted, missing]) {
      const [finding] = checkPair(
        provider("api", [doubted(lacksIt("a")), lacksIt("b")]),
        client,
      ).filter((one) => one.description.includes(says));
      expect(finding?.confidence).toBeUndefined();
    }
  });
});
