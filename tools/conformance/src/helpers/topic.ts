/**
 * SNS topic publish helper forms (`@aws-sdk/client-sns` in TypeScript). Python
 * and Ruby are omitted because suss has no SNS or Kafka pack for them yet.
 */

import { extractMessageSends } from "./shared.js";

import type {
  ExpectedAccess,
  HelperCaseSpec,
  HelperKindSpec,
} from "./shared.js";

export const SNS_RECORD_PORT = 18770;
export const SNS_TOPIC_PREFIX = "arn:aws:sns:us-east-1:000000000000:";

export interface RecordedTopicPublish {
  readonly caller: string;
  readonly topic: string;
  readonly payload?: readonly string[];
  readonly partialSuffix?: string;
  readonly unknown?: true;
  readonly mayBeUnread?: true;
}

export const TOPIC_HELPER_CASES: readonly HelperCaseSpec[] = [
  {
    name: "plain-param",
    description: "Helper takes a plain topic name parameter.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "default-param",
    description: "Helper topic parameter has a default that one caller omits.",
    helpers: ["publish"],
    invocations: [{ caller: "defaultOrders" }, { caller: "users" }],
  },
  {
    name: "object-param",
    description: "Helper reads the topic name from an options object.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "class-method",
    description: "Helper is a method on a topic bus class.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "ctor-prefix",
    description:
      "Class takes a topic prefix in constructor and suffix in method.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "chained-helpers",
    description: "Two helpers in a row forwarding a topic name.",
    helpers: ["publish", "emit"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "imported-helper",
    description: "SNS helper is defined in another file and imported.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "two-params",
    description: "Helper builds the topic name from two parameters.",
    helpers: ["publish"],
    invocations: [{ caller: "orderCreated" }, { caller: "userDeleted" }],
  },
  {
    name: "body-param",
    description: "Helper takes both topic name and message payload.",
    helpers: ["publish"],
    invocations: [
      { caller: "publishOrder", recordPayload: true },
      { caller: "publishUser", recordPayload: true },
    ],
  },
  {
    name: "unknown-arg",
    description:
      "One caller passes an unknown topic while another passes a literal.",
    helpers: ["publish"],
    invocations: [
      { caller: "orders" },
      { caller: "dynamicPublish", args: ["runtime-topic"], unknown: true },
    ],
  },
  {
    name: "reassigned-param",
    description: "Helper reassigns its topic parameter before publishing.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "conditional-param",
    description: "Caller picks one of two topics in a conditional expression.",
    helpers: ["publish"],
    invocations: [
      { caller: "emitEvent", args: [true] },
      { caller: "emitEvent", args: [false] },
    ],
  },
  {
    name: "env-prefix",
    description:
      "Helper prepends STAGE from process.env before the topic name.",
    helpers: ["publish"],
    invocations: [
      { caller: "orders", partialSuffix: "-orders" },
      { caller: "users", partialSuffix: "-users" },
    ],
  },
  {
    name: "dict-caller",
    description: "One caller gets the SNS helper from an object by key.",
    helpers: ["publish"],
    otherCallers: true,
    invocations: [
      { caller: "orders" },
      { caller: "users", args: ["publish"], mayBeUnread: true },
    ],
  },
  {
    name: "library-caller",
    description: "One caller hands the SNS helper to Promise.then.",
    helpers: ["publish"],
    otherCallers: true,
    invocations: [{ caller: "orders" }, { caller: "users", mayBeUnread: true }],
  },
  {
    name: "spread-caller",
    description: "One caller spreads a tuple into the SNS helper.",
    helpers: ["publish"],
    otherCallers: true,
    invocations: [{ caller: "orders" }, { caller: "users", mayBeUnread: true }],
  },
  {
    name: "exported-helper",
    description:
      "The package exports the SNS helper so another project can call it.",
    helpers: ["publish"],
    otherCallers: true,
    invocations: [
      { caller: "orders" },
      { caller: "publish", args: ["runtime-topic"], unknown: true },
    ],
  },
  {
    name: "one-write-unread",
    description:
      "Topic name starts as a literal and an if branch overwrites it with an unread parameter.",
    helpers: [],
    invocations: [
      { caller: "orders" },
      { caller: "orders", args: ["runtime-topic"], unknown: true },
    ],
  },
];

function normalizeTopicRecorded(
  entries: readonly RecordedTopicPublish[],
): ExpectedAccess[] {
  return entries.map((entry) => ({
    caller: entry.caller,
    verb: null,
    target: entry.topic,
    ...(entry.payload === undefined ? {} : { payload: entry.payload }),
    ...(entry.partialSuffix === undefined
      ? {}
      : { partialSuffix: entry.partialSuffix }),
    ...(entry.unknown ? { unknown: true as const } : {}),
    ...(entry.mayBeUnread ? { mayBeUnread: true as const } : {}),
  }));
}

function normalizeTopicChannel(
  messageBus: string,
  raw: string | null,
): string | null {
  if (raw === null || raw === "") {
    return null;
  }
  if (messageBus === "aws.sns" && raw.startsWith(SNS_TOPIC_PREFIX)) {
    const trimmed = raw.slice(SNS_TOPIC_PREFIX.length);
    return trimmed === "" ? null : trimmed;
  }
  return raw;
}

export const topicKindSpec: HelperKindSpec<RecordedTopicPublish> = {
  kind: "topic",
  languages: ["typescript"],
  runners: {
    typescript: { lang: "typescript", packs: ["aws-sns", "node"] },
  },
  cases: TOPIC_HELPER_CASES,
  requiresVerb: false,
  normalizeRecorded: normalizeTopicRecorded,
  extractAccesses: (summaries) =>
    extractMessageSends(summaries, normalizeTopicChannel),
  askQuestion: (_language, _verb, target) =>
    `what writes bus:aws.sns ${SNS_TOPIC_PREFIX}${target}`,
};
