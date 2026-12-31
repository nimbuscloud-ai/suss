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

const onOrders = (recognition: string) => ({
  transport: "eventbridge",
  semantics: {
    name: "message-bus" as const,
    messageBus: "eventbridge" as const,
    channel: "OrderBus#OrderPlaced",
  },
  recognition,
});

/** A handler that publishes an event with its source as the routing key. */
function publisher(name: string, routingKey: string): BehavioralSummary {
  const base = provider(name, [
    {
      ...transition("t-0", { output: { type: "void" }, isDefault: true }),
      effects: [
        {
          type: "interaction",
          binding: onOrders("@suss/framework-aws-eventbridge"),
          interaction: { class: "message-send", routingKey },
        },
      ],
    },
  ]);
  return { ...base, identity: { ...base.identity, boundaryBinding: null } };
}

/** A rule that takes the events of one source. */
function ruleFor(source: string): BehavioralSummary {
  const base = consumer("onOrder", []);
  return {
    ...base,
    identity: { ...base.identity, boundaryBinding: onOrders("cloudformation") },
    metadata: {
      messageBus: {
        patternResolution: "exact",
        rule: "OrdersRule",
        eventBus: "OrderBus",
        eventPattern: { detailTypes: ["OrderPlaced"], sources: [source] },
      },
    },
  };
}

const SLACK = "/services/T0EXAMPLE/B0EXAMPLE/Example-Value-1";
const OTHER_SLACK = "/services/T0EXAMPLE/B0OTHER/Example-Value-2";
const DISCORD = "/api/webhooks/123456789012345678/Example-Value-1";
const TELEGRAM = "/bot123456789:Example-Value-1/sendMessage";

/** Sides that pair, or don't, by a value beside a name such as `routingKey` or by a path with a token in it, and how many pairs they are. */
const BY_VALUE: Record<string, [BehavioralSummary[], number]> = {
  "an event and a rule for its routing key": [
    [publisher("placeOrder", "orders.created"), ruleFor("orders.created")],
    1,
  ],
  "an event and a rule for another routing key": [
    [publisher("placeOrder", "orders.created"), ruleFor("orders.deleted")],
    0,
  ],
  "a Slack webhook on both sides": [
    [
      providerWithPath("receive", "POST", SLACK),
      consumerWithPath("notify", "POST", SLACK),
    ],
    1,
  ],
  // `<hidden>` stays one literal segment, so hiding the token pairs with the same parameterized route.
  "a Slack webhook and a route with three parameters": [
    [
      providerWithPath("receive", "POST", "/services/{team}/{channel}/{token}"),
      consumerWithPath("notify", "POST", SLACK),
    ],
    1,
  ],
  "two Slack webhooks in one app, each with its own server": [
    [
      providerWithPath("receiveOrders", "POST", SLACK),
      providerWithPath("receiveAlerts", "POST", OTHER_SLACK),
      consumerWithPath("notifyOrders", "POST", SLACK),
      consumerWithPath("notifyAlerts", "POST", OTHER_SLACK),
    ],
    2,
  ],
  "a Discord webhook on both sides": [
    [
      providerWithPath("receive", "POST", DISCORD),
      consumerWithPath("notify", "POST", DISCORD),
    ],
    1,
  ],
  "a Telegram bot on both sides": [
    [
      providerWithPath("receive", "POST", TELEGRAM),
      consumerWithPath("notify", "POST", TELEGRAM),
    ],
    1,
  ],
};

/** Who pairs with whom, and who is left over. A key can have a hidden path in it, so it isn't compared. */
function paired(summaries: BehavioralSummary[]) {
  const { pairs, unmatched } = checkAll(summaries);
  return {
    pairs: pairs.map((pair) => `${pair.provider} with ${pair.consumer}`).sort(),
    left: [...unmatched.providers, ...unmatched.consumers]
      .map((side) => side.name)
      .sort(),
  };
}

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

  it.each(Object.keys(BY_VALUE))("pair as before for %s", (name) => {
    const [read, pairs] = BY_VALUE[name] ?? [[], 0];
    const hidden = hideSecrets(read);
    expect(paired(read).pairs).toHaveLength(pairs);
    expect(JSON.stringify(hidden)).not.toMatch(/Example-Value/);
    expect(paired(hidden)).toEqual(paired(read));
    expect(said(hidden)).toEqual(said(read));
  });

  it("still reports a field that no body has beside a hidden value", () => {
    const pair = hideSecrets([
      handler(record({ token: literal(FIRST) })),
      client({ token: UNREAD, account: UNREAD }),
    ]);
    expect(said(pair).join()).toContain("misreadProviderResponse");
  });
});
