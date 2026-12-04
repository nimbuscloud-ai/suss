/**
 * The rules a library's alias generators apply to an attribute's name. A
 * pack says which generator applies which rule. Two generators that both
 * make camel case can disagree on a name with a digit, a capital or an
 * underscore in front. Each rule follows its library's steps, and the
 * tests pin the names where they part.
 */

import type { PyKeyRule } from "./pack.js";

type KeyRule = (name: string) => string;

const KEY_RULES: Record<PyKeyRule, KeyRule> = {
  camelFromWords,
  pascalFromWords,
  snakeFromWords,
  camelAtSeparators,
  pascalAtSeparators,
  snakeAtCapitals: (name) =>
    isUpper(name) || isNumeric(name) ? name : wordsAtCapitals(name, "_"),
  kebabAtCapitals,
  underscoresForHyphens: (name) =>
    isNumeric(name) ? name : name.replaceAll("-", "_"),
};

/** The key the generator gives an attribute of this name. */
export function keyUnder(rule: PyKeyRule, name: string): string {
  return KEY_RULES[rule](name);
}

function pascalFromWords(name: string): string {
  return titled(name).replace(/([0-9A-Za-z])_(?=[0-9A-Z])/g, "$1");
}

function camelFromWords(name: string): string {
  if (/^[a-z]+[A-Za-z0-9]*$/.test(name) && !/\d[a-z]/.test(name)) {
    return name;
  }
  return pascalFromWords(name).replace(/^_*[A-Z]/, (first) =>
    first.toLowerCase(),
  );
}

function snakeFromWords(name: string): string {
  return name
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .replace(/([0-9])([A-Z])/g, "$1_$2")
    .replace(/([a-z])([0-9])/g, "$1_$2")
    .replaceAll("-", "_")
    .toLowerCase();
}

/** A run of `_` or `-`, with the letter after it, past the name's first letter. */
const AFTER_SEPARATORS = /(?<=[^\-_])[-_]+[^\-_]/g;

function camelAtSeparators(name: string): string {
  if (isUpper(name) || isNumeric(name)) {
    return name;
  }
  const lowered = isUpper(name.slice(0, 2))
    ? name
    : name.slice(0, 1).toLowerCase() + name.slice(1);
  return lowered.replace(AFTER_SEPARATORS, (run) =>
    run.slice(-1).toUpperCase(),
  );
}

function pascalAtSeparators(name: string): string {
  if (isUpper(name) || isNumeric(name)) {
    return name;
  }
  const camel = camelAtSeparators(
    name.replace(/[^\-_]+/g, (word) => upperFirst(word)),
  );
  return upperFirst(camel);
}

function kebabAtCapitals(name: string): string {
  if (isNumeric(name)) {
    return name;
  }
  const oneCase =
    name === camelAtSeparators(name) || name === pascalAtSeparators(name);
  return !isUpper(name) && oneCase
    ? wordsAtCapitals(name, "-")
    : name.replace(AFTER_SEPARATORS, (run) => `-${run.slice(-1)}`);
}

/** The words a name's capitals start, lower-cased and joined. A run of capitals counts as one word, so `APIResponse` is two. */
function wordsAtCapitals(name: string, separator: string): string {
  return name
    .replace(/([A-Z\d]+)(?=[A-Z\d]|$)/g, (run) => titled(run))
    .split(/([-_]*[A-Z][^A-Z]*[-_]*)/)
    .filter((word) => word !== "")
    .join(separator)
    .toLowerCase();
}

/** Python's `str.title`: a letter after another letter is lower, and any other letter is upper. */
function titled(text: string): string {
  let afterLetter = false;
  return [...text]
    .map((char) => {
      const written = afterLetter ? char.toLowerCase() : char.toUpperCase();
      afterLetter = isCased(char);
      return written;
    })
    .join("");
}

function isCased(char: string): boolean {
  return char.toLowerCase() !== char.toUpperCase();
}

/** Python's `str.isupper`: there is a letter, and none of them is lower. */
function isUpper(text: string): boolean {
  return text === text.toUpperCase() && text !== text.toLowerCase();
}

function isNumeric(text: string): boolean {
  return /^\d+$/.test(text);
}

function upperFirst(text: string): string {
  return text.slice(0, 1).toUpperCase() + text.slice(1);
}
