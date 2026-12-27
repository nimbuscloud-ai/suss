/**
 * Queue and job helper forms (SQS, Celery, Sidekiq). `body-param` replaces
 * `method-param`, because a send has no verb but does have a body, and
 * `env-prefix` is here because queue names often start with the stage.
 */

import {
  extractMessageSends,
  HELPER_LANGUAGES,
  RECORD_HOST,
} from "./shared.js";

import type { Language } from "../languages.js";
import type {
  ExpectedAccess,
  HelperCaseSpec,
  HelperKindSpec,
} from "./shared.js";

export const SQS_RECORD_PORT = 18766;
export const SQS_QUEUE_PREFIX = `http://${RECORD_HOST}:${SQS_RECORD_PORT}/000000000000/`;

export interface RecordedQueueSend {
  readonly caller: string;
  readonly queue: string;
  readonly payload?: readonly string[];
  readonly partialSuffix?: string;
  readonly unknown?: true;
  readonly mayBeUnread?: true;
}

export const QUEUE_HELPER_CASES: readonly HelperCaseSpec[] = [
  {
    name: "plain-param",
    description: "Helper takes a plain queue name parameter.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "default-param",
    description:
      "Helper parameter has a default queue name that one caller omits.",
    helpers: ["publish"],
    invocations: [{ caller: "defaultOrders" }, { caller: "users" }],
  },
  {
    name: "object-param",
    description: "Helper reads the queue name from an object, dict, or hash.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "class-method",
    description: "Helper is a method on a queue client class.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "ctor-prefix",
    description:
      "Queue client class takes a prefix in constructor and name in method.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "chained-helpers",
    description: "Two helpers in a row, outer prepending a prefix for inner.",
    helpers: ["rawPublish", "appPublish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "imported-helper",
    description: "Helper is defined in another file and imported.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "two-params",
    description: "Helper builds the queue name from two parameters.",
    helpers: ["publish"],
    invocations: [{ caller: "createOrder" }, { caller: "deleteUser" }],
  },
  {
    name: "body-param",
    description: "Helper takes both the queue name and the message body.",
    helpers: ["publish"],
    invocations: [
      { caller: "enqueueOrder", recordPayload: true },
      { caller: "enqueueUser", recordPayload: true },
    ],
  },
  {
    name: "unknown-arg",
    description:
      "One caller passes an unknown queue name while another passes a literal.",
    helpers: ["publish"],
    invocations: [
      { caller: "orders" },
      { caller: "dynamicSend", args: ["runtime-queue"], unknown: true },
    ],
  },
  {
    name: "reassigned-param",
    description: "Helper reassigns its queue parameter before sending.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "conditional-param",
    description: "Caller chooses between two queues with an `if` branch.",
    helpers: ["publish"],
    invocations: [
      { caller: "enqueueItem", args: [true] },
      { caller: "enqueueItem", args: [false] },
    ],
  },
  {
    name: "env-prefix",
    description:
      "Helper prepends a stage from an environment variable before the queue name.",
    helpers: ["publish"],
    invocations: [
      { caller: "orders", partialSuffix: "-orders" },
      { caller: "users", partialSuffix: "-users" },
    ],
  },
  {
    name: "dict-caller",
    description:
      "One caller gets the helper from an object, dict, or hash by a key it's given.",
    helpers: ["publish"],
    invocations: [
      { caller: "orders" },
      { caller: "users", args: ["publish"], mayBeUnread: true },
    ],
  },
  {
    name: "library-caller",
    description: "One caller hands the helper to a library, which calls it.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users", mayBeUnread: true }],
  },
  {
    name: "spread-caller",
    description: "One caller spreads a list into the helper's parameters.",
    helpers: ["publish"],
    invocations: [{ caller: "orders" }, { caller: "users", mayBeUnread: true }],
  },
  {
    name: "exported-helper",
    description:
      "The package exports the helper, so a project suss doesn't read can call it.",
    helpers: ["publish"],
    invocations: [
      { caller: "orders" },
      { caller: "publish", args: ["runtime-queue"], unknown: true },
    ],
  },
  {
    name: "function-as-a-default",
    description:
      "Helper parameter defaults to another function, and one caller omits that parameter.",
    helpers: ["withDefault", "plain", "prefixed"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "one-write-unread",
    description:
      "Queue name starts as a literal and an if branch overwrites it with an unread parameter.",
    helpers: [],
    invocations: [
      { caller: "orders" },
      { caller: "orders", args: ["runtime-queue"], unknown: true },
    ],
  },
  {
    name: "one-write-unread-in-a-loop",
    description:
      "Queue name starts as a literal and a loop overwrites it from an unread list.",
    helpers: [],
    invocations: [
      { caller: "orders", args: [[]] },
      { caller: "orders", args: [["runtime-queue"]], unknown: true },
    ],
  },
  {
    name: "address-starts-empty",
    description:
      "Queue name starts empty (null, None, or nil), gets a literal in a branch, and is sent when set.",
    helpers: [],
    invocations: [{ caller: "orders", args: [true] }],
  },
];

function normalizeQueueRecorded(
  entries: readonly RecordedQueueSend[],
): ExpectedAccess[] {
  return entries.map((send) => ({
    caller: send.caller,
    verb: null,
    target: send.queue,
    ...(send.payload === undefined ? {} : { payload: send.payload }),
    ...(send.partialSuffix === undefined
      ? {}
      : { partialSuffix: send.partialSuffix }),
    ...(send.unknown ? { unknown: true as const } : {}),
    ...(send.mayBeUnread ? { mayBeUnread: true as const } : {}),
  }));
}

function normalizeQueueChannel(
  messageBus: string,
  raw: string | null,
): string | null {
  if (raw === null || raw === "") {
    return null;
  }
  if (messageBus === "aws_sqs" && raw.startsWith(SQS_QUEUE_PREFIX)) {
    const trimmed = raw.slice(SQS_QUEUE_PREFIX.length);
    return trimmed === "" ? null : trimmed;
  }
  if (messageBus === "sidekiq" && raw.includes("#")) {
    const [queue] = raw.split("#");
    return queue === undefined || queue === "" ? null : queue;
  }
  return raw;
}

function queueAskQuestion(language: Language, queue: string): string {
  if (language === "typescript") {
    return `what writes bus:aws_sqs ${SQS_QUEUE_PREFIX}${queue}`;
  }
  if (language === "python") {
    return `what writes bus:celery ${queue}`;
  }
  return `what writes bus:sidekiq ${queue}#WorkJob`;
}

export const queueKindSpec: HelperKindSpec<RecordedQueueSend> = {
  kind: "queue",
  languages: HELPER_LANGUAGES,
  runners: {
    typescript: { lang: "typescript", packs: ["aws-sqs", "node"] },
    python: { lang: "python", packs: ["celery"] },
    ruby: { lang: "ruby", packs: ["sidekiq"] },
  },
  cases: QUEUE_HELPER_CASES,
  requiresVerb: false,
  normalizeRecorded: normalizeQueueRecorded,
  extractAccesses: (summaries) =>
    extractMessageSends(summaries, normalizeQueueChannel),
  askQuestion: (language, _verb, target) => queueAskQuestion(language, target),
};
