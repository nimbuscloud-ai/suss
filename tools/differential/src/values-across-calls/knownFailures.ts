/**
 * What suss is still sure of and wrong about. A fix takes its entries out,
 * and the test says which ones those are.
 *
 * The seeds only mean something with the generator as it is: a change to
 * it draws other programs, and then the list has to be written again.
 */

import type { LanguageName } from "./languages.js";

/** Seeds 1 to this one are tried on every run. */
export const RANDOM_PROGRAMS = 100;

interface Known {
  /** Titles of the fixed programs. */
  readonly cases: readonly string[];
  /** Seeds of the random ones, in order. */
  readonly seeds: readonly number[];
}

const IN_EVERY_LANGUAGE: readonly string[] = [
  "a caller passes one object for two parameters",
  "field of a shared object, then a read",
  "field of a shared object, read in a called function",
  "field of a shared object, passed as a path",
  "field of a parameter",
  "shared object that a called function hands to a library",
  "shared name, then a call that writes it",
  "local that changes after a function was stored",
];

export const KNOWN_FAILURES: Readonly<Record<LanguageName, Known>> = {
  javascript: {
    cases: [
      ...IN_EVERY_LANGUAGE,
      "a function makes a new object each time and also keeps the last one",
      "a function gives the same object each time",
      "field of a shared object that a function gives back",
      "field of an object that a function made",
      "shared name that gets an object from a function",
      "class field in a branch",
      "class field in a stored function",
    ],
    seeds: [28, 32, 46, 65, 82, 90, 95],
  },
  python: {
    cases: [
      ...IN_EVERY_LANGUAGE,
      "field of a shared object that a function gives back",
      "class field in a stored function",
      "parameter that changes after a function was stored",
    ],
    seeds: [28, 41],
  },
  ruby: {
    cases: [
      ...IN_EVERY_LANGUAGE,
      "a function gives back a shared value and then replaces it",
      "a function makes a new object each time and also keeps the last one",
      "a function gives the same object each time",
      "field of a copy",
      "field of an object that a function made",
      "class field, then a call that writes it",
      "shared name given back before it changes",
      "parameter that changes after a function was stored",
    ],
    seeds: [28],
  },
};
