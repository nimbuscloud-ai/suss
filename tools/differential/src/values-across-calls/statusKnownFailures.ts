/**
 * Route-status cases and seeds that suss is still sure of and wrong about,
 * grouped by cause. Each cause names one small fixed program in `STATUS_CASES`.
 */

import type { FailureCause, Known } from "./knownFailures.js";
import type { LanguageName } from "./languages.js";

/** Default count of random status programs tried on a PR run. Nightly runs can raise this. */
export const STATUS_RANDOM_PROGRAMS = Number(
  process.env.SUSS_ACROSS_CALLS_STATUS_RUNS ?? 30,
);

export const STATUS_FAILURE_CAUSES: readonly FailureCause[] = [
  {
    id: "helper-status-writes-ignored",
    summary:
      "A helper sets the response status before returning and the route sends the body, and suss ignores the write and keeps the default 200.",
    example: "helper sets status before returning and route sends the body",
    byLanguage: {
      javascript: {
        cases: [
          "helper sets status before returning and route sends the body",
          "helper sets status conditionally before returning",
          "two helpers set status in sequence before route sends",
        ],
        seeds: [2, 3, 5, 6, 7, 8, 11, 12, 13, 15, 17, 19, 21, 26, 30],
      },
      python: {
        cases: [
          "helper sets status before returning and route sends the body",
          "helper sets status conditionally before returning",
          "two helpers set status in sequence before route sends",
        ],
        seeds: [2, 3, 5, 6, 7, 8, 11, 12, 13, 15, 17, 19, 21, 26, 30],
      },
      ruby: {
        cases: [
          "helper sets status before returning and route sends the body",
          "helper sets status conditionally before returning",
          "two helpers set status in sequence before route sends",
        ],
        seeds: [2, 3, 5, 6, 7, 8, 11, 12, 13, 15, 17, 19, 21, 26, 30],
      },
    },
  },
  {
    id: "shared-object-status-writes",
    summary:
      "A helper updates a field on a shared object before another helper sends or raises that field as a status, and suss keeps the initial status.",
    example:
      "helper sends status from a shared object field written by another call",
    byLanguage: {
      javascript: {
        cases: [
          "helper sends status from a shared object field written by another call",
        ],
        seeds: [10],
      },
      python: {
        cases: [
          "helper sends status from a shared object field written by another call",
        ],
        seeds: [1, 4, 10, 18, 28],
      },
      ruby: {
        cases: [
          "helper sends status from a shared object field written by another call",
        ],
      },
    },
  },
  {
    id: "mutated-param-status-writes",
    summary:
      "A helper mutates a field on a parameter object before another helper sends that field as a status, and suss keeps the initial status.",
    example: "helper sends status from a mutated parameter object",
    byLanguage: {
      javascript: {
        cases: ["helper sends status from a mutated parameter object"],
      },
      python: {
        cases: ["helper sends status from a mutated parameter object"],
      },
    },
  },
  {
    id: "returned-response-from-helper-ignored",
    summary:
      "FastAPI ignores a branching JSONResponse returned by a helper function and reports the route's default 200.",
    example: "helper sends status chosen by a branch inside the helper",
    byLanguage: {
      python: {
        cases: ["helper sends status chosen by a branch inside the helper"],
        seeds: [24],
      },
    },
  },
];

function knownStatusFor(language: LanguageName): Known {
  const cases: string[] = [];
  const seeds: number[] = [];
  for (const cause of STATUS_FAILURE_CAUSES) {
    const entry = cause.byLanguage[language];
    if (entry === undefined) {
      continue;
    }
    cases.push(...(entry.cases ?? []));
    seeds.push(...(entry.seeds ?? []));
  }
  return {
    cases,
    seeds: seeds.sort((a, b) => a - b),
  };
}

export const KNOWN_STATUS_FAILURES: Readonly<Record<LanguageName, Known>> = {
  javascript: knownStatusFor("javascript"),
  python: knownStatusFor("python"),
  ruby: knownStatusFor("ruby"),
};
