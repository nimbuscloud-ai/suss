/**
 * No check reports something because a value was hidden. Each pair here is
 * checked as it was read and again with its values hidden, and the second
 * run may only say less.
 */

import { describe, expect, it } from "vitest";

import { hideSecrets, restBinding } from "@suss/behavioral-ir";

import {
  consumer,
  consumerWithPath,
  provider,
  providerWithPath,
  response,
  statusEq,
  transition,
  withContractBodies,
} from "./__fixtures__/pairs.js";
import { checkAll } from "./index.js";

import type {
  BehavioralSummary,
  Predicate,
  TypeShape,
  ValueRef,
} from "@suss/behavioral-ir";

const FIRST = "Example-Value-1";
const SECOND = "Example-Value-2";

const text: TypeShape = { type: "text" };
const literal = (value: string): TypeShape => ({ type: "literal", value });
const record = (properties: Record<string, TypeShape>): TypeShape => ({
  type: "record",
  properties,
});

function onAccounts(summary: BehavioralSummary): BehavioralSummary {
  const recognition = summary.identity.boundaryBinding?.recognition ?? "fetch";
  return {
    ...summary,
    identity: {
      ...summary.identity,
      boundaryBinding: restBinding({
        transport: "http",
        method: "GET",
        path: "/accounts",
        recognition,
      }),
    },
  };
}

function handler(...bodies: TypeShape[]): BehavioralSummary {
  return onAccounts(
    provider(
      "accounts",
      bodies.map((body, at) =>
        transition(`t-${at}`, {
          output: response(200, body),
          isDefault: at === bodies.length - 1,
        }),
      ),
    ),
  );
}

/** A client that reads `fields` of a 200 body under `conditions`. */
function client(
  fields: Record<string, TypeShape>,
  conditions: Predicate[] = [],
): BehavioralSummary {
  const summary = consumer("loadAccount", [
    {
      ...transition("ct-200", {
        conditions: [statusEq(200), ...conditions],
        output: { type: "return", value: null },
      }),
      expectedInput: record({ body: record(fields) }),
    },
  ]);
  return onAccounts(summary);
}

const bodyField = (property: string): ValueRef => ({
  type: "derived",
  from: { type: "dependency", name: "fetch", accessChain: ["body"] },
  derivation: { type: "propertyAccess", property },
});

const comparedWith = (field: string, value: string): Predicate => ({
  type: "comparison",
  left: bodyField(field),
  op: "eq",
  right: { type: "literal", value },
});

const UNREAD: TypeShape = { type: "unknown" };

const PAIRS: Record<string, BehavioralSummary[]> = {
  "a body and a contract with the same value": [
    withContractBodies(handler(record({ token: literal(FIRST) })), [
      { statusCode: 200, body: record({ token: literal(FIRST) }) },
    ]),
  ],
  "a body and a contract with different values": [
    withContractBodies(handler(record({ token: literal(FIRST) })), [
      { statusCode: 200, body: record({ token: literal(SECOND) }) },
    ]),
  ],
  "a body with a value and a contract with a text": [
    withContractBodies(handler(record({ token: literal(FIRST) })), [
      { statusCode: 200, body: record({ token: text }) },
    ]),
  ],
  "a client that tells two bodies apart by the value": [
    handler(
      record({ credential: literal(FIRST), key: text }),
      record({ credential: literal(SECOND), account: text }),
    ),
    client({ credential: UNREAD, key: UNREAD }, [
      comparedWith("credential", FIRST),
    ]),
    client({ credential: UNREAD, account: UNREAD }, [
      { type: "negation", operand: comparedWith("credential", FIRST) },
    ]),
  ],
  "a client that compares with a value neither body has": [
    handler(record({ token: literal(FIRST) }), record({ account: text })),
    client({ token: UNREAD }, [comparedWith("token", SECOND)]),
  ],
};

const said = (summaries: BehavioralSummary[]): string[] =>
  checkAll(summaries).findings.map(
    (finding) => `${finding.severity} ${finding.kind}`,
  );

describe("checks over hidden values", () => {
  it.each(Object.keys(PAIRS))("report nothing new for %s", (name) => {
    const read = PAIRS[name] ?? [];
    const hidden = hideSecrets(read);
    expect(JSON.stringify(hidden)).not.toMatch(/Example-Value/);

    const before = said(read);
    for (const finding of said(hidden)) {
      expect(before).toContain(finding);
    }
  });

  it("still pairs a client with a server at the path of a webhook", () => {
    const post = "/services/T0EXAMPLE/B0EXAMPLE/Example-Value-1";
    const pair = hideSecrets([
      providerWithPath("receive", "POST", post),
      consumerWithPath("notify", "POST", post),
    ]);
    expect(JSON.stringify(pair)).not.toMatch(/Example-Value/);
    expect(checkAll(pair).pairs).toHaveLength(1);
  });

  it("still reports a field that no body has beside a hidden value", () => {
    const pair = hideSecrets([
      handler(record({ token: literal(FIRST) })),
      client({ token: UNREAD, account: UNREAD }),
    ]);
    expect(said(pair).join()).toContain("misreadProviderResponse");
  });
});
