/**
 * A project's own HTTP helpers: 12 helper forms across TypeScript, Python,
 * and Ruby. Each program is run once offline against a local HTTP server
 * (`recordClientHelpers.ts`) to capture the exact `(caller, method, path)`
 * requests in `client-helpers/recorded.json`.
 *
 * The Vitest suite extracts the plain source files with `suss`, compares
 * extracted client requests (and `suss ask` caller attribution) against
 * `recorded.json`, grades each `(case, language)` as `right`, `in doubt`,
 * `missing`, or `wrong`, and checks against `client-helpers/bugs.json`.
 */

import fs from "node:fs";
import path from "node:path";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { LanguageRunner } from "./languages.js";
import type { AskJson } from "./suss.js";

export type HelperLanguage = "typescript" | "python" | "ruby";

export const HELPER_LANGUAGES: readonly HelperLanguage[] = [
  "typescript",
  "python",
  "ruby",
];

export const HELPER_RUNNERS: Readonly<Record<HelperLanguage, LanguageRunner>> =
  {
    typescript: { lang: "typescript", packs: ["fetch"] },
    python: { lang: "python", packs: ["httpx"] },
    ruby: { lang: "ruby", packs: ["faraday"] },
  };

export const CLIENT_HELPERS_DIR = path.resolve(
  import.meta.dirname,
  "../client-helpers",
);

export const RECORD_HOST = "127.0.0.1";
export const RECORD_PORT = 18765;

export interface CallerInvocation {
  /** Normalized camelCase caller name (`orders`, `defaultItems`, `createOrder`, ...). */
  readonly caller: string;
  /** Arguments passed to the caller function when recording against the local server. */
  readonly args?: readonly (string | boolean)[];
  /** True when the caller passes a runtime value static analysis cannot know. */
  readonly unknown?: true;
}

export interface HelperCaseSpec {
  readonly name: string;
  readonly description: string;
  /** Normalized camelCase names of helper units whose unread `GET ?` summaries are allowed. */
  readonly helpers: readonly string[];
  /** Invocations the recorder executes to observe every request the case sends. */
  readonly invocations: readonly CallerInvocation[];
}

export const HELPER_CASES: readonly HelperCaseSpec[] = [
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
];

export interface RecordedRequest {
  readonly caller: string;
  readonly method: string;
  readonly path: string;
  readonly unknown?: true;
}

export type RecordedFile = Readonly<
  Record<string, Readonly<Record<HelperLanguage, readonly RecordedRequest[]>>>
>;

export type Verdict = "right" | "in doubt" | "missing" | "wrong";

export interface HelperBugEntry {
  readonly case: string;
  readonly language: HelperLanguage;
  readonly verdict: Exclude<Verdict, "right">;
  readonly detail: string;
}

export interface HelperBugsFile {
  readonly bugs: readonly HelperBugEntry[];
}

/** Normalized client call extracted from one `BehavioralSummary`. */
export interface ExtractedCall {
  readonly unit: string;
  readonly method: string | null;
  readonly path: string | null;
  readonly confidence: string;
}

export interface GradeResult {
  readonly caseName: string;
  readonly language: HelperLanguage;
  readonly verdict: Verdict;
  readonly detail: string;
}

/** Converts snake_case or receiver-qualified names (`Client#create_order`) to camelCase (`createOrder`). */
export function normalizeUnitName(raw: string): string {
  const leaf = raw.split(/[.#:/]/).at(-1) ?? raw;
  return leaf.replace(/_([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

/** Converts camelCase (`createOrder`) to snake_case (`create_order`) for Python/Ruby invocation. */
export function toSnakeCase(name: string): string {
  return name.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);
}

/** Extracts normalized REST client calls from summaries. */
export function extractClientCalls(
  summaries: readonly BehavioralSummary[],
): ExtractedCall[] {
  const calls: ExtractedCall[] = [];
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
      method: semantics.method === null ? null : semantics.method.toUpperCase(),
      path: semantics.path === "" ? null : semantics.path,
      confidence: summary.confidence.level,
    });
  }
  return calls;
}

function hasFullPath(call: ExtractedCall): boolean {
  return call.path !== null && !call.path.includes("{");
}

function isConcreteRequest(call: ExtractedCall): boolean {
  return call.method !== null && hasFullPath(call);
}

function isConfidentRequest(call: ExtractedCall): boolean {
  return isConcreteRequest(call) && call.confidence === "high";
}

function callKey(unit: string, method: string, reqPath: string): string {
  return `${unit} ${method} ${reqPath}`;
}

/**
 * Grades extracted client calls (and optional `suss ask` results) for one
 * `(case, language)` against the recorded requests.
 *
 * Rules:
 * - Unread calls (`path === null` or `{...}`) on a helper unit are allowed.
 * - Any request with a full path (at any confidence level) that is not in the
 *   recorded concrete `(caller, method, path)` set counts as `wrong`
 *   (including requests attributed to a helper or wrong paths on a caller).
 * - For `unknown` caller requests, any full path counts as `wrong`, an unread
 *   call satisfies it, and absence is `missing`.
 * - For concrete caller requests, an exact high-confidence match satisfies it;
 *   a low-confidence match with the recorded method and path, or an unread
 *   call on that caller, is `in doubt`; absence is `missing`.
 */
export function gradeHelperCase(
  spec: HelperCaseSpec,
  language: HelperLanguage,
  recorded: readonly RecordedRequest[],
  extracted: readonly ExtractedCall[],
  askResults: ReadonlyMap<string, AskJson> = new Map(),
): GradeResult {
  const helperNames = new Set(spec.helpers.map(normalizeUnitName));
  const concrete = recorded.filter((req) => req.unknown !== true);
  const unknownReqs = recorded.filter((req) => req.unknown === true);
  const concreteKeys = new Set(
    concrete.map((req) => callKey(req.caller, req.method, req.path)),
  );
  const concretePathsByCaller = new Map<string, Set<string>>();
  for (const req of concrete) {
    let paths = concretePathsByCaller.get(req.caller);
    if (paths === undefined) {
      paths = new Set();
      concretePathsByCaller.set(req.caller, paths);
    }
    paths.add(req.path);
  }
  const unknownCallers = new Set(unknownReqs.map((req) => req.caller));

  const wrong: string[] = [];
  const missing: string[] = [];
  const inDoubt: string[] = [];

  for (const call of extracted) {
    if (!hasFullPath(call)) {
      continue;
    }
    const reqPath = call.path as string;
    const methodLabel = call.method ?? "?";
    if (unknownCallers.has(call.unit)) {
      wrong.push(
        `fabricated ${methodLabel} ${reqPath} on unknown caller ${call.unit}`,
      );
      continue;
    }
    if (call.method !== null) {
      const key = callKey(call.unit, call.method, reqPath);
      if (!concreteKeys.has(key)) {
        wrong.push(`extra ${call.method} ${reqPath} on ${call.unit}`);
      }
      continue;
    }
    if (!concretePathsByCaller.get(call.unit)?.has(reqPath)) {
      wrong.push(`extra ? ${reqPath} on ${call.unit}`);
    }
  }

  for (const req of concrete) {
    const onCaller = extracted.filter((call) => call.unit === req.caller);
    const exact = onCaller.some(
      (call) =>
        isConfidentRequest(call) &&
        call.method === req.method &&
        call.path === req.path,
    );
    const lowExact =
      !exact &&
      onCaller.some(
        (call) =>
          call.confidence !== "high" &&
          call.method === req.method &&
          call.path === req.path,
      );
    if (exact || lowExact) {
      const question = `what calls ${req.method} ${req.path}`;
      const answer = askResults.get(question);
      if (answer !== undefined) {
        const units = answer.items
          .map((item) =>
            item.unit === undefined ? "" : normalizeUnitName(item.unit),
          )
          .filter((name) => name !== "");
        if (!units.includes(req.caller)) {
          wrong.push(
            `ask "${question}" returned [${units.join(", ")}] instead of ${req.caller}`,
          );
        }
        const badHelper = units.find((name) => helperNames.has(name));
        if (badHelper !== undefined) {
          wrong.push(
            `ask "${question}" attributed request to helper ${badHelper}`,
          );
        }
      }
      if (lowExact) {
        inDoubt.push(
          `${req.caller} ${req.method} ${req.path} is low confidence`,
        );
      }
      continue;
    }

    const unreadOnCaller = onCaller.some(
      (call) =>
        !isConcreteRequest(call) &&
        (call.method === null || call.method === req.method) &&
        (!hasFullPath(call) || call.path === req.path),
    );
    if (unreadOnCaller) {
      inDoubt.push(`${req.caller} ${req.method} ${req.path} is unread`);
      continue;
    }

    missing.push(`${req.caller} ${req.method} ${req.path} missing`);
  }

  for (const req of unknownReqs) {
    const onCaller = extracted.filter((call) => call.unit === req.caller);
    const hasUnread = onCaller.some((call) => !hasFullPath(call));
    const hasWrong = onCaller.some(hasFullPath);
    if (!hasUnread && !hasWrong) {
      missing.push(`unknown caller ${req.caller} missing`);
    }
  }

  if (wrong.length > 0) {
    wrong.sort();
    return {
      caseName: spec.name,
      language,
      verdict: "wrong",
      detail: wrong.join("; "),
    };
  }
  if (missing.length > 0) {
    return {
      caseName: spec.name,
      language,
      verdict: "missing",
      detail: missing.join("; "),
    };
  }
  if (inDoubt.length > 0) {
    return {
      caseName: spec.name,
      language,
      verdict: "in doubt",
      detail: inDoubt.join("; "),
    };
  }
  return {
    caseName: spec.name,
    language,
    verdict: "right",
    detail: "matched all recorded caller requests",
  };
}

export function readRecordedFile(
  file = path.join(CLIENT_HELPERS_DIR, "recorded.json"),
): RecordedFile {
  return JSON.parse(fs.readFileSync(file, "utf8")) as RecordedFile;
}

export function readHelperBugs(
  file = path.join(CLIENT_HELPERS_DIR, "bugs.json"),
): readonly HelperBugEntry[] {
  if (!fs.existsSync(file)) {
    return [];
  }
  return (JSON.parse(fs.readFileSync(file, "utf8")) as HelperBugsFile).bugs;
}

export function caseDir(caseName: string, language: HelperLanguage): string {
  return path.join(CLIENT_HELPERS_DIR, caseName, language);
}
