/** HTTP client helper forms (`fetch`, `httpx`, `faraday`). */

import { HELPER_LANGUAGES, normalizeUnitName } from "./shared.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type {
  ExpectedAccess,
  ExtractedAccess,
  HelperCaseSpec,
  HelperKindSpec,
} from "./shared.js";

export const RECORD_PORT = 18765;

export interface RecordedHttpRequest {
  readonly caller: string;
  readonly method: string;
  readonly path: string;
  readonly unknown?: true;
  readonly mayBeUnread?: true;
}

export const HTTP_HELPER_CASES: readonly HelperCaseSpec[] = [
  {
    name: "plain-param",
    description: "Helper takes a plain path parameter.",
    helpers: ["load"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "default-param",
    description: "Helper parameter has a default that one caller omits.",
    helpers: ["load"],
    invocations: [{ caller: "defaultItems" }, { caller: "orders" }],
  },
  {
    name: "object-param",
    description: "Helper reads the path from an object, dict, or hash.",
    helpers: ["load"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "class-method",
    description: "Helper is a method on a client class.",
    helpers: ["load"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "ctor-base-url",
    description:
      "Client class takes base URL in constructor and path in method.",
    helpers: ["load"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "chained-helpers",
    description: "Two helpers in a row, outer forwarding to inner.",
    helpers: ["sendGet", "apiGet"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "imported-helper",
    description: "Helper is defined in another file and imported.",
    helpers: ["load"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "two-params-path",
    description: "Helper builds the request path from two parameters.",
    helpers: ["load"],
    invocations: [{ caller: "order" }, { caller: "user" }],
  },
  {
    name: "method-param",
    description: "Helper takes both HTTP method and path as parameters.",
    helpers: ["request", "sendRequest"],
    invocations: [{ caller: "createOrder" }, { caller: "deleteOrder" }],
  },
  {
    name: "unknown-arg",
    description:
      "One caller passes an unknown argument while another passes a literal.",
    helpers: ["load"],
    invocations: [
      { caller: "orders" },
      { caller: "dynamicItem", args: ["/runtime"], unknown: true },
    ],
  },
  {
    name: "reassigned-param",
    description: "Helper reassigns its path parameter before sending.",
    helpers: ["load"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "conditional-param",
    description: "Caller chooses between two paths with an `if` branch.",
    helpers: ["load"],
    invocations: [
      { caller: "loadItem", args: [true] },
      { caller: "loadItem", args: [false] },
    ],
  },
  {
    name: "dict-caller",
    description:
      "One caller gets the helper from an object, dict, or hash by a key it's given.",
    helpers: ["load"],
    otherCallers: true,
    invocations: [
      { caller: "orders" },
      { caller: "users", args: ["load"], mayBeUnread: true },
    ],
  },
  {
    name: "library-caller",
    description: "One caller hands the helper to a library, which calls it.",
    helpers: ["load"],
    otherCallers: true,
    invocations: [{ caller: "orders" }, { caller: "users", mayBeUnread: true }],
  },
  {
    name: "spread-caller",
    description: "One caller spreads a list into the helper's parameters.",
    helpers: ["load"],
    otherCallers: true,
    invocations: [{ caller: "orders" }, { caller: "users", mayBeUnread: true }],
  },
  {
    name: "exported-helper",
    description:
      "The package exports the helper, so a project suss doesn't read can call it.",
    helpers: ["load"],
    otherCallers: true,
    invocations: [
      { caller: "orders" },
      { caller: "load", args: ["/runtime"], unknown: true },
    ],
  },
];

function normalizeHttpRecorded(
  entries: readonly RecordedHttpRequest[],
): ExpectedAccess[] {
  return entries.map((req) => ({
    caller: req.caller,
    verb: req.method.toUpperCase(),
    target: req.path,
    ...(req.unknown ? { unknown: true as const } : {}),
    ...(req.mayBeUnread ? { mayBeUnread: true as const } : {}),
  }));
}

function extractHttpAccesses(
  summaries: readonly BehavioralSummary[],
): ExtractedAccess[] {
  const calls: ExtractedAccess[] = [];
  for (const summary of summaries) {
    if (summary.kind !== "client") {
      continue;
    }
    const semantics = summary.identity.boundaryBinding?.semantics;
    if (semantics?.name !== "rest") {
      continue;
    }
    calls.push({
      unit: normalizeUnitName(summary.identity.name),
      verb: semantics.method === null ? null : semantics.method.toUpperCase(),
      target: semantics.path === "" ? null : semantics.path,
      confidence: summary.confidence.level,
    });
  }
  return calls;
}

export const httpKindSpec: HelperKindSpec<RecordedHttpRequest> = {
  kind: "http",
  languages: HELPER_LANGUAGES,
  runners: {
    typescript: { lang: "typescript", packs: ["fetch"] },
    python: { lang: "python", packs: ["httpx"] },
    ruby: { lang: "ruby", packs: ["faraday"] },
  },
  cases: HTTP_HELPER_CASES,
  requiresVerb: true,
  unknownVerbLabel: true,
  normalizeRecorded: normalizeHttpRecorded,
  extractAccesses: extractHttpAccesses,
  askQuestion: (_language, verb, target) => `what calls ${verb} ${target}`,
};
