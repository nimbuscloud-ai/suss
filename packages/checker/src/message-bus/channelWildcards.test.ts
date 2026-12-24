import { describe, expect, it } from "vitest";

import { type ChannelWildcards, wildcardMatch } from "./channelWildcards.js";

type Rule = ChannelWildcards["rules"][number];

const NATS: Rule = { separator: ".", matches: { "*": "word", ">": "rest" } };
const MQTT: Rule = {
  separator: "/",
  matches: { "+": "word", "#": "anything" },
  sharedPrefix: "$share",
};
const RABBITMQ: Rule = {
  separator: ".",
  matches: { "*": "word", "#": "anything" },
};
const REDIS: Rule = {
  separator: "",
  matches: { "*": "anything", "?": "word" },
};

describe("wildcardMatch", () => {
  it.each([
    ["NATS", NATS, "math.*", "math.sum", "math.sum.sync"],
    ["NATS", NATS, "math.>", "math.sum.sync", "math"],
    ["NATS", NATS, "*.sum", "math.sum", "sum"],
    ["MQTT", MQTT, "orders/+/paid", "orders/1/paid", "orders/1/2/paid"],
    ["MQTT", MQTT, "orders/#", "orders/1/paid", "order/1"],
    ["MQTT", MQTT, "$share/workers/orders/#", "orders/1", "workers/orders/1"],
    ["MQTT", MQTT, "$share/workers/orders", "orders", "workers"],
    ["RabbitMQ", RABBITMQ, "orders.*.*", "orders.1.paid", "orders.1"],
    ["RabbitMQ", RABBITMQ, "app.#.error", "app.a.b.error", "app.a.b"],
    ["RabbitMQ", RABBITMQ, "#.error.#", "app.error", "app.errors"],
    ["Redis", REDIS, "user:*", "user:1:renamed", "users:1"],
    ["Redis", REDIS, "user:?:*d", "user:1:renamed", "user:12:renamed"],
  ])("on %s, reads %#", (_, rule, handled, reached, missed) => {
    const wildcards = { rules: [rule] };

    expect(wildcardMatch(handled, wildcards, reached)).toBe("certain");
    expect(wildcardMatch(handled, wildcards, missed)).toBeNull();
  });

  it.each([
    [MQTT, "orders/#", "orders"],
    [RABBITMQ, "orders.#", "orders"],
    [RABBITMQ, "app.#.error", "app.error"],
    [REDIS, "user:*", "user:"],
  ])(
    "lets a wildcard that can be empty take no word, %#",
    (rule, handled, sent) => {
      expect(wildcardMatch(handled, { rules: [rule] }, sent)).toBe("certain");
    },
  );

  it("reads a wildcard that is only a part of a word as that character", () => {
    expect(wildcardMatch("math.s*", { rules: [NATS] }, "math.sum")).toBeNull();
    expect(wildcardMatch("a#/+", { rules: [MQTT] }, "ab/c")).toBeNull();
  });

  it("doesn't take a word for a wildcard because objects have a property with its name", () => {
    expect(
      wildcardMatch("constructor.*", { rules: [NATS] }, "orders.find"),
    ).toBeNull();
  });

  it("is only possible when the transport is unknown", () => {
    const wildcards = { rules: [NATS, MQTT], transportUnknown: true };

    expect(wildcardMatch("orders.*", wildcards, "orders.find")).toBe(
      "possible",
    );
    expect(wildcardMatch("orders/+", wildcards, "orders/1")).toBe("possible");
    expect(wildcardMatch("orders.*", wildcards, "audit.find")).toBeNull();
  });

  it("is only possible for a send whose channel was read in part", () => {
    expect(wildcardMatch("orders.*", { rules: [NATS] }, "orders.{id}")).toBe(
      "possible",
    );
  });
});
