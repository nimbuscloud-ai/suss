/**
 * Helper forms for route responses (status, body, or error) and job outcomes
 * (return value or raised error) across Express/BullMQ (TypeScript),
 * FastAPI/Celery (Python), and Rails/ActiveJob (Ruby).
 */

import fs from "node:fs";
import path from "node:path";

import { valueWords } from "../project.js";
import { sortedSet } from "../rows.js";
import { HELPERS_DIR } from "./shared.js";

import type { BehavioralSummary, TypeShape } from "@suss/behavioral-ir";
import type { LanguageRunner } from "../languages.js";
import type { Status } from "../rows.js";
import type {
  HelperBugEntry,
  HelperBugsFile,
  HelperLanguage,
  Verdict,
} from "./shared.js";

export type ResponseCaseSubject = "route" | "job";

export interface RouteProbe {
  readonly method: string;
  readonly path: string;
  readonly query?: string;
}

export interface JobProbe {
  readonly job: string;
  readonly args: readonly unknown[];
}

export interface ResponseHelperCaseSpec {
  readonly name: string;
  readonly subject: ResponseCaseSubject;
  readonly description: string;
  readonly recordBody?: true;
  readonly unknownStatusRoutes?: readonly string[];
  readonly routeProbes?: readonly RouteProbe[];
  readonly jobProbes?: readonly JobProbe[];
}

export const RESPONSE_HELPER_CASES: readonly ResponseHelperCaseSpec[] = [
  {
    name: "status-param",
    subject: "route",
    description: "Helper sends a response with a status code parameter.",
    routeProbes: [
      { method: "GET", path: "/orders" },
      { method: "GET", path: "/users" },
    ],
  },
  {
    name: "status-default",
    subject: "route",
    description:
      "Helper status parameter has a default that one route omits and another overrides.",
    routeProbes: [
      { method: "GET", path: "/orders" },
      { method: "GET", path: "/users" },
    ],
  },
  {
    name: "status-object",
    subject: "route",
    description: "Helper reads the status code from an options object.",
    routeProbes: [
      { method: "GET", path: "/orders" },
      { method: "GET", path: "/users" },
    ],
  },
  {
    name: "status-chained",
    subject: "route",
    description: "Two helpers in a row forwarding a status code.",
    routeProbes: [
      { method: "GET", path: "/orders" },
      { method: "GET", path: "/users" },
    ],
  },
  {
    name: "status-imported",
    subject: "route",
    description:
      "Status-sending helper is defined in another file and imported.",
    routeProbes: [
      { method: "GET", path: "/orders" },
      { method: "GET", path: "/users" },
    ],
  },
  {
    name: "status-set-before-send",
    subject: "route",
    description:
      "Helper sets the response status and returns while the route sends the body.",
    routeProbes: [
      { method: "GET", path: "/orders" },
      { method: "GET", path: "/users" },
    ],
  },
  {
    name: "status-conditional",
    subject: "route",
    description:
      "Route chooses between two status codes with a conditional before calling the helper.",
    routeProbes: [
      { method: "GET", path: "/orders", query: "active=1" },
      { method: "GET", path: "/orders", query: "active=0" },
      { method: "GET", path: "/users", query: "active=1" },
      { method: "GET", path: "/users", query: "active=0" },
    ],
  },
  {
    name: "status-unknown",
    subject: "route",
    description:
      "One route passes a literal status while another passes a runtime query parameter.",
    unknownStatusRoutes: ["GET /dynamic"],
    routeProbes: [
      { method: "GET", path: "/orders" },
      { method: "GET", path: "/dynamic", query: "code=418" },
    ],
  },
  {
    name: "body-helper",
    subject: "route",
    description:
      "Helper builds and returns a response body record that the route sends.",
    recordBody: true,
    routeProbes: [
      { method: "GET", path: "/orders" },
      { method: "GET", path: "/users" },
    ],
  },
  {
    name: "body-and-status",
    subject: "route",
    description: "Helper takes both status and body kind and sends the reply.",
    recordBody: true,
    routeProbes: [
      { method: "GET", path: "/orders" },
      { method: "GET", path: "/users" },
    ],
  },
  {
    name: "raise-helper",
    subject: "route",
    description:
      "Helper raises a route error mapped to a status code based on an argument.",
    routeProbes: [
      { method: "GET", path: "/orders", query: "fail=0" },
      { method: "GET", path: "/orders", query: "fail=1" },
      { method: "GET", path: "/users", query: "fail=0" },
      { method: "GET", path: "/users", query: "fail=1" },
    ],
  },
  {
    name: "raise-param",
    subject: "route",
    description:
      "Helper raises an error object or class passed by the route as a parameter.",
    routeProbes: [
      { method: "GET", path: "/orders", query: "fail=0" },
      { method: "GET", path: "/orders", query: "fail=1" },
      { method: "GET", path: "/users", query: "fail=0" },
      { method: "GET", path: "/users", query: "fail=1" },
    ],
  },
  {
    name: "job-raise-helper",
    subject: "job",
    description: "Job calls a helper that raises an error class by kind.",
    jobProbes: [
      { job: "processOrders", args: [false] },
      { job: "processOrders", args: [true] },
      { job: "processUsers", args: [false] },
      { job: "processUsers", args: [true] },
    ],
  },
  {
    name: "job-raise-param",
    subject: "job",
    description:
      "Job calls a helper that raises an error instance or class passed as a parameter.",
    jobProbes: [
      { job: "processOrders", args: [false] },
      { job: "processOrders", args: [true] },
      { job: "processUsers", args: [false] },
      { job: "processUsers", args: [true] },
    ],
  },
  {
    name: "job-raise-imported",
    subject: "job",
    description: "Job calls a raising helper defined in another file.",
    jobProbes: [
      { job: "processOrders", args: [false] },
      { job: "processOrders", args: [true] },
      { job: "processUsers", args: [false] },
      { job: "processUsers", args: [true] },
    ],
  },
  {
    name: "job-return-helper",
    subject: "job",
    description:
      "Job returns a structured value built by a helper (checked where the library records return values).",
    recordBody: true,
    jobProbes: [
      { job: "processOrders", args: [] },
      { job: "processUsers", args: [] },
    ],
  },
];

export interface RecordedRouteOutcome {
  readonly method: string;
  readonly path: string;
  readonly statuses: readonly number[];
  readonly unknownStatus?: true;
  readonly body?: Readonly<Record<string, readonly string[]>>;
}

export interface RecordedJobOutcome {
  readonly job: string;
  readonly ends: readonly string[];
  readonly returnBody?: Readonly<Record<string, readonly string[]>>;
}

export interface RecordedResponseCase {
  readonly routes?: readonly RecordedRouteOutcome[];
  readonly jobs?: readonly RecordedJobOutcome[];
}

export type ResponseRecordedFile = Record<
  string,
  Record<HelperLanguage, RecordedResponseCase>
>;

export interface ExtractedRouteOutcome {
  readonly method: string;
  readonly path: string;
  readonly statuses: readonly Status[];
  readonly body: Readonly<Record<string, readonly string[]>>;
  readonly hasUnreadBody: boolean;
}

export interface ExtractedJobOutcome {
  readonly job: string;
  readonly ends: readonly string[];
  readonly returnBody: Readonly<Record<string, readonly string[]>>;
  readonly hasUnreadReturn: boolean;
}

export interface ExtractedResponseOutcomes {
  readonly routes: readonly ExtractedRouteOutcome[];
  readonly jobs: readonly ExtractedJobOutcome[];
}

export interface ResponseGradeResult {
  readonly caseName: string;
  readonly language: HelperLanguage;
  readonly verdict: Verdict;
  readonly detail: string;
}

const RESPONSE_RUNNERS: Readonly<
  Record<ResponseCaseSubject, Readonly<Record<HelperLanguage, LanguageRunner>>>
> = {
  route: {
    typescript: { lang: "typescript", packs: ["express"] },
    python: { lang: "python", packs: ["fastapi"] },
    ruby: { lang: "ruby", packs: ["rails"] },
  },
  job: {
    typescript: { lang: "typescript", packs: ["bullmq"] },
    python: { lang: "python", packs: ["celery"] },
    ruby: { lang: "ruby", packs: ["activejob"] },
  },
};

export function responseDir(): string {
  return path.join(HELPERS_DIR, "response");
}

export function responseCaseDir(
  caseName: string,
  language: HelperLanguage,
): string {
  return path.join(responseDir(), caseName, language);
}

export function responseRunnerFor(
  subject: ResponseCaseSubject,
  language: HelperLanguage,
): LanguageRunner {
  return RESPONSE_RUNNERS[subject][language];
}

export function normalizeJobChannel(channel: string): string {
  const withoutPrefix = channel.includes(".")
    ? (channel.split(".").at(-1) ?? channel)
    : channel;
  const withoutSuffix = withoutPrefix.replace(/Job$/, "");
  const camel = withoutSuffix.replace(
    /[-_]+([a-zA-Z0-9])/g,
    (_, next: string) => next.toUpperCase(),
  );
  return camel.length === 0
    ? camel
    : camel.charAt(0).toLowerCase() + camel.slice(1);
}

function mergeRecordBody(
  target: Map<string, string[]>,
  shape: TypeShape | null | undefined,
): boolean {
  if (shape === null || shape === undefined) {
    return true;
  }
  if (shape.type === "record") {
    for (const [field, fieldShape] of Object.entries(shape.properties)) {
      target.set(
        field,
        sortedSet([...(target.get(field) ?? []), ...valueWords(fieldShape)]),
      );
    }
    return false;
  }
  return true;
}

export function extractResponseOutcomes(
  summaries: readonly BehavioralSummary[],
): ExtractedResponseOutcomes {
  const routesByKey = new Map<
    string,
    {
      method: string;
      path: string;
      statuses: Status[];
      body: Map<string, string[]>;
      hasUnreadBody: boolean;
    }
  >();
  const jobsByName = new Map<
    string,
    {
      job: string;
      ends: string[];
      returnBody: Map<string, string[]>;
      hasUnreadReturn: boolean;
    }
  >();

  for (const summary of summaries) {
    const semantics = summary.identity.boundaryBinding?.semantics;
    if (semantics?.name === "rest" && summary.kind === "handler") {
      const method = semantics.method?.toUpperCase();
      const routePath = semantics.path;
      if (
        method === undefined ||
        routePath === undefined ||
        routePath === null
      ) {
        continue;
      }
      const key = `${method} ${routePath}`;
      let entry = routesByKey.get(key);
      if (entry === undefined) {
        entry = {
          method,
          path: routePath,
          statuses: [],
          body: new Map(),
          hasUnreadBody: false,
        };
        routesByKey.set(key, entry);
      }
      for (const transition of summary.transitions) {
        if (transition.output.type !== "response") {
          continue;
        }
        const code = transition.output.statusCode;
        if (code?.type === "literal" && typeof code.value === "number") {
          entry.statuses.push(code.value);
        } else {
          entry.statuses.push("unread");
        }
        if (mergeRecordBody(entry.body, transition.output.body)) {
          entry.hasUnreadBody = true;
        }
      }
      continue;
    }

    if (
      semantics?.name === "message-bus" &&
      summary.kind === "consumer" &&
      semantics.channel !== undefined &&
      semantics.channel !== null
    ) {
      const job = normalizeJobChannel(semantics.channel);
      let entry = jobsByName.get(job);
      if (entry === undefined) {
        entry = {
          job,
          ends: [],
          returnBody: new Map(),
          hasUnreadReturn: false,
        };
        jobsByName.set(job, entry);
      }
      for (const transition of summary.transitions) {
        if (transition.output.type === "throw") {
          entry.ends.push(
            `raises ${transition.output.exceptionType ?? "unread"}`,
          );
        } else if (transition.output.type === "return") {
          entry.ends.push("returns");
          if (mergeRecordBody(entry.returnBody, transition.output.value)) {
            entry.hasUnreadReturn = true;
          }
        }
      }
    }
  }

  return {
    routes: [...routesByKey.values()]
      .sort((a, b) =>
        `${a.method} ${a.path}`.localeCompare(`${b.method} ${b.path}`),
      )
      .map((entry) => ({
        method: entry.method,
        path: entry.path,
        statuses: sortedSet(entry.statuses),
        body: Object.fromEntries(entry.body),
        hasUnreadBody: entry.hasUnreadBody,
      })),
    jobs: [...jobsByName.values()]
      .sort((a, b) => a.job.localeCompare(b.job))
      .map((entry) => ({
        job: entry.job,
        ends: sortedSet(entry.ends),
        returnBody: Object.fromEntries(entry.returnBody),
        hasUnreadReturn: entry.hasUnreadReturn,
      })),
  };
}

const GENERAL_VALUE_WORDS = new Set([
  "text",
  "number",
  "boolean",
  "record",
  "list",
  "unread",
]);

function gradeRecordBody(
  owner: string,
  prefix: string,
  expected: Readonly<Record<string, readonly string[]>>,
  actual: Readonly<Record<string, readonly string[]>>,
  hasUnread: boolean,
  wrong: string[],
  missing: string[],
  inDoubt: string[],
): void {
  for (const field of Object.keys(actual).sort()) {
    if (!(field in expected)) {
      wrong.push(`extra ${prefix}.${field} on ${owner}`);
    }
  }
  for (const field of Object.keys(expected).sort()) {
    const expectedValues = expected[field] ?? [];
    const actualValues = actual[field];
    if (actualValues === undefined || actualValues.length === 0) {
      if (hasUnread) {
        inDoubt.push(`${owner} ${prefix}.${field} is unread`);
      } else {
        missing.push(`${owner} ${prefix}.${field} missing`);
      }
      continue;
    }
    const extraLiterals = actualValues.filter(
      (value) =>
        !expectedValues.includes(value) && !GENERAL_VALUE_WORDS.has(value),
    );
    if (extraLiterals.length > 0) {
      wrong.push(
        `extra ${prefix}.${field} [${extraLiterals.join(", ")}] on ${owner}`,
      );
      continue;
    }
    const generalWords = actualValues.filter(
      (value) =>
        !expectedValues.includes(value) && GENERAL_VALUE_WORDS.has(value),
    );
    const missingValues = expectedValues.filter(
      (value) => !actualValues.includes(value),
    );
    if (missingValues.length > 0) {
      if (generalWords.length > 0) {
        inDoubt.push(
          `${owner} ${prefix}.${field} is ${generalWords.join("/")}`,
        );
      } else {
        missing.push(
          `${owner} ${prefix}.${field} missing [${missingValues.join(", ")}]`,
        );
      }
    }
  }
}

export function gradeResponseCase(
  spec: ResponseHelperCaseSpec,
  language: HelperLanguage,
  recorded: RecordedResponseCase,
  extracted: ExtractedResponseOutcomes,
): ResponseGradeResult {
  const wrong: string[] = [];
  const missing: string[] = [];
  const inDoubt: string[] = [];

  const expectedRoutes = recorded.routes ?? [];
  const extractedRouteMap = new Map(
    extracted.routes.map((route) => [`${route.method} ${route.path}`, route]),
  );
  const expectedRouteKeys = new Set(
    expectedRoutes.map((route) => `${route.method} ${route.path}`),
  );

  for (const route of extracted.routes) {
    const key = `${route.method} ${route.path}`;
    if (!expectedRouteKeys.has(key)) {
      wrong.push(`extra route ${key}`);
    }
  }

  for (const expected of expectedRoutes) {
    const key = `${expected.method} ${expected.path}`;
    const actual = extractedRouteMap.get(key);
    if (actual === undefined) {
      missing.push(`${key} missing`);
      continue;
    }
    const concreteStatuses = actual.statuses.filter(
      (status): status is number => typeof status === "number",
    );
    const hasUnreadStatus = actual.statuses.includes("unread");

    if (expected.unknownStatus === true) {
      for (const status of concreteStatuses) {
        wrong.push(`fabricated status ${status} on ${key}`);
      }
      if (concreteStatuses.length === 0 && !hasUnreadStatus) {
        missing.push(`unknown status on ${key} missing`);
      }
    } else {
      for (const status of concreteStatuses) {
        if (!expected.statuses.includes(status)) {
          wrong.push(`extra status ${status} on ${key}`);
        }
      }
      for (const status of expected.statuses) {
        if (!concreteStatuses.includes(status)) {
          if (hasUnreadStatus) {
            inDoubt.push(`${key} status ${status} is unread`);
          } else {
            missing.push(`${key} status ${status} missing`);
          }
        }
      }
    }

    if (expected.body !== undefined) {
      gradeRecordBody(
        key,
        "body",
        expected.body,
        actual.body,
        actual.hasUnreadBody,
        wrong,
        missing,
        inDoubt,
      );
    }
  }

  const expectedJobs = recorded.jobs ?? [];
  const extractedJobMap = new Map(extracted.jobs.map((job) => [job.job, job]));
  const expectedJobNames = new Set(expectedJobs.map((job) => job.job));

  for (const job of extracted.jobs) {
    if (!expectedJobNames.has(job.job)) {
      wrong.push(`extra job ${job.job}`);
    }
  }

  for (const expected of expectedJobs) {
    const actual = extractedJobMap.get(expected.job);
    if (actual === undefined) {
      missing.push(`job ${expected.job} missing`);
      continue;
    }
    const hasUnreadRaise = actual.ends.includes("raises unread");
    for (const end of actual.ends) {
      if (end !== "raises unread" && !expected.ends.includes(end)) {
        wrong.push(`extra ${end} on ${expected.job}`);
      }
    }
    for (const end of expected.ends) {
      if (!actual.ends.includes(end)) {
        if (end.startsWith("raises ") && hasUnreadRaise) {
          inDoubt.push(`${expected.job} ${end} is unread`);
        } else {
          missing.push(`${expected.job} ${end} missing`);
        }
      }
    }
    if (expected.returnBody !== undefined) {
      gradeRecordBody(
        expected.job,
        "return",
        expected.returnBody,
        actual.returnBody,
        actual.hasUnreadReturn,
        wrong,
        missing,
        inDoubt,
      );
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
    detail: "matched all recorded outcomes",
  };
}

export function readResponseRecordedFile(
  file = path.join(responseDir(), "recorded.json"),
): ResponseRecordedFile {
  return JSON.parse(fs.readFileSync(file, "utf8")) as ResponseRecordedFile;
}

export function readResponseBugs(
  file = path.join(responseDir(), "bugs.json"),
): readonly HelperBugEntry[] {
  if (!fs.existsSync(file)) {
    return [];
  }
  return (JSON.parse(fs.readFileSync(file, "utf8")) as HelperBugsFile).bugs;
}
