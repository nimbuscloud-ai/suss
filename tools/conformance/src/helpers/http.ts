/** HTTP client helper forms (`fetch`, `axios`, `httpx`, `faraday`). */

import { readHttpMetadata, statusMembersOf } from "@suss/behavioral-ir";

import { sortedSet } from "../rows.js";
import {
  HELPER_LANGUAGES,
  hasSummaryReason,
  isSummaryUnread,
  normalizeUnitName,
} from "./shared.js";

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
  readonly fields?: readonly string[];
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
  {
    name: "taken-apart-options",
    description:
      "Helper takes an object apart in its parameters, or has keyword parameters.",
    helpers: ["request", "sendRequest"],
    invocations: [{ caller: "createOrder" }, { caller: "deleteOrder" }],
  },
  {
    name: "path-from-function",
    description: "Caller passes a function or block that returns the path.",
    helpers: ["load"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "made-by-function",
    description: "A function makes each caller from the path it's given.",
    helpers: ["createLoad", "load"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "client-param",
    description: "Caller passes the client to the helper.",
    helpers: ["load", "get"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "method-passed-on",
    description:
      "Caller passes the client's function to the helper, and `health` calls it directly.",
    helpers: ["safe"],
    invocations: [
      { caller: "health" },
      { caller: "orders" },
      { caller: "users" },
    ],
  },
  {
    name: "client-in-object",
    description: "Helper is a method of an object that was made with a client.",
    helpers: ["load", "get"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "client-in-a-base-class",
    description:
      "An API class gets its client through its base class, takes paths from an object of routes, and one of the client's functions is passed on.",
    helpers: ["load", "remove", "safe"],
    invocations: [{ caller: "orders" }, { caller: "deleteOrder" }],
  },
  {
    name: "client-in-a-module-variable",
    description:
      "One function puts the client in a variable, another gets it from there, and the client adds the method to the options it's given.",
    helpers: ["load", "remove", "request", "getInstance", "instance"],
    invocations: [{ caller: "orders" }, { caller: "deleteOrder" }],
  },
  {
    name: "made-from-options",
    description:
      "A function makes each caller from an object with the method and a function that returns the path.",
    helpers: ["createMutation", "mutate"],
    invocations: [{ caller: "createOrder" }, { caller: "deleteOrder" }],
  },
  {
    name: "mutate-options-url",
    description:
      "Helper mutates the url field of its options object before sending.",
    helpers: ["request"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "mutate-options-url-conditional",
    description:
      "Caller picks method and path in an if branch, and helper mutates options.url.",
    helpers: ["request"],
    invocations: [
      { caller: "loadItem", args: [true] },
      { caller: "loadItem", args: [false] },
    ],
  },
  {
    name: "response-interceptor",
    description:
      "A response interceptor, hook, or middleware unwraps the body, and callers read body fields directly.",
    helpers: ["unwrap", "call"],
    invocations: [
      { caller: "orders", recordFields: true },
      { caller: "users", recordFields: true },
    ],
  },
  {
    name: "response-interceptor-conditional",
    description:
      "Caller picks method and path in an if branch on a client whose response interceptor unwraps the body.",
    helpers: ["unwrap", "call"],
    invocations: [
      { caller: "loadItem", args: [true], recordFields: true },
      { caller: "loadItem", args: [false], recordFields: true },
    ],
  },
  {
    name: "imported-helper-behind-a-name",
    description:
      "Imported helper is stored in an object, dict, or hash and called through that property.",
    helpers: ["request"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "imported-helper-in-a-constant",
    description:
      "Imported helper is assigned to a constant and called through that name.",
    helpers: ["request"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "helper-in-a-constant",
    description:
      "Same-file helper is assigned to a constant or method object and called through it.",
    helpers: ["request"],
    invocations: [{ caller: "orders" }, { caller: "users" }],
  },
  {
    name: "helper-makes-its-own-object",
    description:
      "Helper returns an object holding the parsed body and the response status, and callers read body fields and check status from it.",
    helpers: ["getJson", "get_json"],
    invocations: [
      { caller: "orders", recordFields: true },
      { caller: "users", recordFields: true },
    ],
  },
  {
    name: "helper-with-a-result-union",
    description:
      "Helper returns a tagged result object with either ok and the response or ok false and the error.",
    helpers: ["safeGet", "safe_get"],
    invocations: [
      { caller: "orders", recordFields: true },
      { caller: "users", recordFields: true },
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
      "Path starts as a literal and an if branch overwrites it with an unread parameter.",
    helpers: [],
    invocations: [
      { caller: "orders" },
      { caller: "orders", args: ["/runtime"], unknown: true },
    ],
  },
  {
    name: "one-write-unread-in-a-loop",
    description:
      "Path starts as a literal and a loop overwrites it from an unread list.",
    helpers: [],
    invocations: [
      { caller: "orders", args: [[]] },
      { caller: "orders", args: [["/runtime"]], unknown: true },
    ],
  },
  {
    name: "address-starts-empty",
    description:
      "URL starts empty (null, None, or nil), gets a literal in a branch, and is fetched when set.",
    helpers: [],
    invocations: [{ caller: "orders", args: [true] }],
  },
];

function normalizeHttpRecorded(
  entries: readonly RecordedHttpRequest[],
): ExpectedAccess[] {
  return entries.map((req) => ({
    caller: req.caller,
    verb: req.method.toUpperCase(),
    target: req.path,
    ...(req.fields !== undefined ? { fields: req.fields } : {}),
    ...(req.unknown ? { unknown: true as const } : {}),
    ...(req.mayBeUnread ? { mayBeUnread: true as const } : {}),
  }));
}

function bodyFieldsOf(summary: BehavioralSummary): string[] {
  const declared = readHttpMetadata(summary)?.bodyAccessors;
  const accessors = statusMembersOf(readHttpMetadata(summary) ?? {}).body;
  return sortedSet(
    summary.transitions.flatMap((transition) => {
      const read = transition.expectedInput;
      if (read?.type !== "record") {
        return [];
      }
      if (declared !== undefined && declared.length > 0) {
        return [...accessors].flatMap((accessor) => {
          const shape = read.properties[accessor];
          return shape?.type === "record" ? Object.keys(shape.properties) : [];
        });
      }
      return Object.entries(read.properties).flatMap(([key, shape]) => {
        if (accessors.has(key)) {
          return shape?.type === "record" ? Object.keys(shape.properties) : [];
        }
        return [key];
      });
    }),
  );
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
    const fields = bodyFieldsOf(summary);
    calls.push({
      unit: normalizeUnitName(summary.identity.name),
      verb: semantics.method === null ? null : semantics.method.toUpperCase(),
      target: semantics.path === "" ? null : semantics.path,
      ...(isSummaryUnread(summary) && fields.length === 0 ? {} : { fields }),
      confidence: summary.confidence.level,
      hasReason: hasSummaryReason(summary),
    });
  }
  return calls;
}

export const httpKindSpec: HelperKindSpec<RecordedHttpRequest> = {
  kind: "http",
  languages: HELPER_LANGUAGES,
  runners: {
    typescript: { lang: "typescript", packs: ["fetch", "axios"] },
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
