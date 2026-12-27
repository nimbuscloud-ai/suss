/**
 * What suss is still sure of and wrong about, grouped by cause. Each cause
 * names one small fixed program that shows it. A fix takes its entries out,
 * and the test says which ones those are.
 *
 * The seeds only mean something with the generator as it is: a change to
 * it draws other programs, and then the list has to be written again.
 */

import type { LanguageName } from "./languages.js";

/** Seeds 1 to this one are tried on every run. */
export const RANDOM_PROGRAMS = 100;

export interface Known {
  /** Titles of the fixed programs. */
  readonly cases: readonly string[];
  /** Seeds of the random ones, in order. */
  readonly seeds: readonly number[];
}

export interface LanguageFailures {
  readonly cases?: readonly string[];
  readonly seeds?: readonly number[];
}

export interface FailureCause {
  readonly id: string;
  readonly summary: string;
  /** Title of one small fixed program that shows this cause. */
  readonly example: string;
  readonly byLanguage: Partial<
    Readonly<Record<LanguageName, LanguageFailures>>
  >;
}

export const FAILURE_CAUSES: readonly FailureCause[] = [
  {
    id: "shared-object-field-writes",
    summary:
      "Field writes on a shared object are ignored, so suss keeps the object's initial field value.",
    example: "field of a shared object, then a read",
    byLanguage: {
      javascript: {
        cases: [
          "field of a shared object, then a read",
          "field of a shared object, read in a called function",
          "field of a shared object, passed as a path",
          "field of a shared object that a function gives back",
        ],
        seeds: [28, 41, 82, 90],
      },
      python: {
        cases: [
          "field of a shared object, then a read",
          "field of a shared object, read in a called function",
          "field of a shared object, passed as a path",
          "field of a shared object that a function gives back",
        ],
        seeds: [28, 41],
      },
      ruby: {
        cases: [
          "field of a shared object, then a read",
          "field of a shared object, read in a called function",
          "field of a shared object, passed as a path",
          "field of a shared object that a function gives back",
        ],
        seeds: [28],
      },
    },
  },
  {
    id: "returned-object-field-writes",
    summary:
      "Field writes on an object returned by a function are ignored, so suss keeps the returned literal's field value.",
    example: "a function gives the same object each time",
    byLanguage: {
      ruby: {
        cases: ["a function gives the same object each time"],
      },
    },
  },
  {
    id: "parameter-field-writes",
    summary:
      "Field writes on a parameter object are ignored, so suss keeps the field value passed by the caller.",
    example: "field of a parameter",
    byLanguage: {
      javascript: {
        cases: [
          "field of a parameter",
          "a caller passes one object for two parameters",
        ],
      },
      python: {
        cases: [
          "field of a parameter",
          "a caller passes one object for two parameters",
        ],
      },
      ruby: {
        cases: [
          "field of a parameter",
          "a caller passes one object for two parameters",
        ],
      },
    },
  },
  {
    id: "shared-object-handed-to-library",
    summary:
      "A shared object passed through a helper to an unknown library call may be mutated, but suss keeps its initial field value.",
    example: "shared object that a called function hands to a library",
    byLanguage: {
      javascript: {
        cases: ["shared object that a called function hands to a library"],
      },
      python: {
        cases: ["shared object that a called function hands to a library"],
      },
      ruby: {
        cases: ["shared object that a called function hands to a library"],
      },
    },
  },
  {
    id: "shared-name-written-by-call",
    summary:
      "A call between writing and reading a shared name or class field overwrites it, but suss keeps the write before the call.",
    example: "shared name, then a call that writes it",
    byLanguage: {
      ruby: {
        cases: [
          "shared name, then a call that writes it",
          "class field, then a call that writes it",
        ],
      },
    },
  },
  {
    id: "class-field-writes",
    summary:
      "Writes to a class field are ignored, so suss keeps the field's initial value.",
    example: "class field in a branch",
    byLanguage: {
      javascript: {
        cases: ["class field in a branch", "class field in a stored function"],
        seeds: [32, 46, 65, 95],
      },
      python: {
        cases: ["class field in a stored function"],
      },
    },
  },
  {
    id: "copy-treated-as-alias",
    summary:
      "Writing a field on a shallow copy makes suss attribute that field value to the original object.",
    example: "field of a copy",
    byLanguage: {
      ruby: {
        cases: ["field of a copy"],
      },
    },
  },
];

function knownFor(language: LanguageName): Known {
  const cases: string[] = [];
  const seeds: number[] = [];
  for (const cause of FAILURE_CAUSES) {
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

export const KNOWN_FAILURES: Readonly<Record<LanguageName, Known>> = {
  javascript: knownFor("javascript"),
  python: knownFor("python"),
  ruby: knownFor("ruby"),
};
