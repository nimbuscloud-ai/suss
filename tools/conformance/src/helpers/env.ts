/**
 * Environment variable lookup helper forms (`process.env[name]`,
 * `os.environ[name]`, `ENV[name]`, `os.Getenv(name)`, `env::var(name)`).
 * `method-param` is omitted because environment lookups have no HTTP method
 * or read/write verb. Where Go or Rust doesn't have a form, the program has
 * what people write there instead, and a comment at its top says which.
 */

import { LANGUAGE_NAMES } from "../languages.js";
import { hasSummaryReason, normalizeUnitName } from "./shared.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type {
  ExpectedAccess,
  ExtractedAccess,
  HelperCaseSpec,
  HelperKindSpec,
} from "./shared.js";

export interface RecordedEnvRead {
  readonly caller: string;
  readonly variable: string;
  readonly unknown?: true;
  readonly mayBeUnread?: true;
}

export const ENV_HELPER_CASES: readonly HelperCaseSpec[] = [
  {
    name: "plain-param",
    description: "Helper takes a plain variable name parameter.",
    helpers: ["setting"],
    invocations: [{ caller: "region" }, { caller: "bucket" }],
  },
  {
    name: "default-param",
    description: "Helper parameter has a default that one caller omits.",
    helpers: ["setting"],
    invocations: [{ caller: "defaultRegion" }, { caller: "bucket" }],
  },
  {
    name: "object-param",
    description:
      "Helper reads the variable name from an object, dict, or hash.",
    helpers: ["setting"],
    invocations: [{ caller: "region" }, { caller: "bucket" }],
  },
  {
    name: "class-method",
    description: "Helper is a method on a config class.",
    helpers: ["setting"],
    invocations: [{ caller: "region" }, { caller: "bucket" }],
  },
  {
    name: "subscript-method",
    description:
      "Helper is the method that a subscript on a config object runs.",
    helpers: ["[]", "__getitem__", "get"],
    invocations: [{ caller: "region" }, { caller: "bucket" }],
  },
  {
    name: "ctor-prefix",
    description:
      "Config class takes a variable prefix in constructor and key in method.",
    helpers: ["setting"],
    invocations: [{ caller: "region" }, { caller: "bucket" }],
  },
  {
    name: "chained-helpers",
    description: "Two helpers in a row, outer prepending a prefix for inner.",
    helpers: ["rawSetting", "appSetting"],
    invocations: [{ caller: "region" }, { caller: "bucket" }],
  },
  {
    name: "imported-helper",
    description: "Helper is defined in another file and imported.",
    helpers: ["setting"],
    invocations: [{ caller: "region" }, { caller: "bucket" }],
  },
  {
    name: "two-params",
    description: "Helper builds the variable name from two parameters.",
    helpers: ["setting"],
    invocations: [{ caller: "ordersHost" }, { caller: "usersPort" }],
  },
  {
    name: "unknown-arg",
    description:
      "One caller passes an unknown argument while another passes a literal.",
    helpers: ["setting"],
    invocations: [
      { caller: "region" },
      { caller: "dynamicSetting", args: ["RUNTIME_KEY"], unknown: true },
    ],
  },
  {
    name: "reassigned-param",
    description: "Helper reassigns its parameter before reading the variable.",
    helpers: ["setting"],
    invocations: [{ caller: "region" }, { caller: "bucket" }],
  },
  {
    name: "conditional-param",
    description:
      "Caller chooses between two variable names with an `if` branch.",
    helpers: ["setting"],
    invocations: [
      { caller: "loadSetting", args: [true] },
      { caller: "loadSetting", args: [false] },
    ],
  },
  {
    name: "dict-caller",
    description:
      "One caller gets the helper from an object, dict, or hash by a key it's given.",
    helpers: ["setting"],
    otherCallers: true,
    invocations: [
      { caller: "region" },
      { caller: "bucket", args: ["setting"], mayBeUnread: true },
    ],
  },
  {
    name: "library-caller",
    description: "One caller hands the helper to a library, which calls it.",
    helpers: ["setting"],
    otherCallers: true,
    invocations: [
      { caller: "region" },
      { caller: "bucket", mayBeUnread: true },
    ],
  },
  {
    name: "spread-caller",
    description: "One caller spreads a list into the helper's parameters.",
    helpers: ["setting"],
    otherCallers: true,
    invocations: [
      { caller: "region" },
      { caller: "bucket", mayBeUnread: true },
    ],
  },
  {
    name: "exported-helper",
    description:
      "The package exports the helper, so a project suss doesn't read can call it.",
    helpers: ["setting"],
    otherCallers: true,
    exportsHelper: true,
    invocations: [
      { caller: "region" },
      { caller: "setting", args: ["RUNTIME_KEY"], unknown: true },
    ],
  },
  {
    name: "function-as-a-default",
    description:
      "Helper parameter defaults to another function, and one caller omits that parameter.",
    helpers: ["withDefault", "plain", "prefixed"],
    invocations: [
      { caller: "region" },
      { caller: "bucket" },
      { caller: "commit", only: "rust", readsNothing: true },
    ],
  },
  {
    name: "one-write-unread",
    description:
      "Variable name starts as a literal and an if branch overwrites it with an unread parameter.",
    helpers: [],
    invocations: [
      { caller: "region", everyArg: [""] },
      { caller: "region", args: ["RUNTIME_KEY"], unknown: true },
    ],
  },
  {
    name: "address-starts-empty",
    description:
      "Variable name starts empty (null, None, or nil), gets a literal in a branch, and is read when set.",
    helpers: [],
    invocations: [{ caller: "region", args: [true] }],
  },
];

function normalizeEnvRecorded(
  entries: readonly RecordedEnvRead[],
): ExpectedAccess[] {
  return entries.map((read) => ({
    caller: read.caller,
    verb: null,
    target: read.variable,
    ...(read.unknown ? { unknown: true as const } : {}),
    ...(read.mayBeUnread ? { mayBeUnread: true as const } : {}),
  }));
}

function extractEnvAccesses(
  summaries: readonly BehavioralSummary[],
): ExtractedAccess[] {
  const reads: ExtractedAccess[] = [];
  for (const summary of summaries) {
    const unit = normalizeUnitName(summary.identity.name);
    const hasReason = hasSummaryReason(summary);
    for (const transition of summary.transitions) {
      for (const effect of transition.effects) {
        if (
          effect.type !== "interaction" ||
          effect.interaction.class !== "config-read"
        ) {
          continue;
        }
        const raw = effect.interaction.name;
        reads.push({
          unit,
          verb: null,
          target: raw === null || raw === "" ? null : raw,
          confidence: summary.confidence.level,
          hasReason,
        });
      }
    }
  }
  return reads;
}

export const envKindSpec: HelperKindSpec<RecordedEnvRead> = {
  kind: "env",
  languages: LANGUAGE_NAMES,
  runners: {
    typescript: { lang: "typescript", packs: ["node"] },
    // The other languages have no pack for the environment. They get one of
    // their client packs because `suss extract` requires at least one `-f`.
    python: { lang: "python", packs: ["httpx"] },
    ruby: { lang: "ruby", packs: ["faraday"] },
    go: { lang: "go", packs: ["go-http"] },
    // A Rust program without a route or a client call has no units yet.
    rust: { lang: "rust", packs: ["reqwest"], allowEmpty: true },
  },
  cases: ENV_HELPER_CASES,
  requiresVerb: false,
  normalizeRecorded: normalizeEnvRecorded,
  extractAccesses: extractEnvAccesses,
};
