/**
 * Whether a Go file's build constraint leaves it out of every build that
 * isn't a test's. `//go:build test` does, and so does
 * `//go:build integration && linux`.
 *
 * Go has no list of tags for tests, so these are the names people give
 * them. A tag suss doesn't know, such as `enterprise`, may be set for any
 * build, and a constraint it can't parse counts as none.
 */

import { headerComments } from "./mocks.js";

import type { GoNode } from "./parser.js";

const TEST_TAG =
  /^(acceptance|functional|integration|smoke|unit)$|(^|[._])(e2e|testing|(unit)?tests?)([._]|$)/i;

export function builtOnlyForTests(root: GoNode): boolean {
  const constraint = constraintOf(root);
  return constraint !== null && outcomesOf(constraint)?.built === false;
}

const GO_BUILD = /^\/\/go:build\s+(.*)$/;
const PLUS_BUILD = /^\/\/\s*\+build\s+(.*)$/;

/** The expression above the package clause. Go reads the older `// +build` lines only when there is no `//go:build` line. */
function constraintOf(root: GoNode): string | null {
  const above = headerComments(root).map((line) => line.trim());
  const [written] = above.flatMap((line) => GO_BUILD.exec(line)?.[1] ?? []);
  if (written !== undefined) {
    return written;
  }
  const older = above.flatMap((line) => PLUS_BUILD.exec(line)?.[1] ?? []);
  return older.length === 0 ? null : older.map(fromPlusBuild).join(" && ");
}

/** A `// +build a,!b c` line as an expression, `(a && !b || c)`. */
function fromPlusBuild(line: string): string {
  const options = line.trim().split(/\s+/);
  return `(${options.map((option) => option.split(",").join(" && ")).join(" || ")})`;
}

/** What a constraint can come to in a build that isn't a test's, whichever other tags are set. */
interface Outcomes {
  readonly built: boolean;
  readonly leftOut: boolean;
}

const TOKEN = /\s*(\|\||&&|[!()]|[\w.]+)/y;

function tokensOf(constraint: string): string[] | null {
  const tokens: string[] = [];
  let at = 0;
  while (at < constraint.trimEnd().length) {
    TOKEN.lastIndex = at;
    const token = TOKEN.exec(constraint)?.[1];
    if (token === undefined) {
      return null;
    }
    tokens.push(token);
    at = TOKEN.lastIndex;
  }
  return tokens;
}

function outcomesOf(constraint: string): Outcomes | null {
  const tokens = tokensOf(constraint);
  if (tokens === null) {
    return null;
  }
  const read = eitherOf(tokens);
  return tokens.length === 0 ? read : null;
}

/** Reads terms joined by `||` off the front of `tokens`. */
function eitherOf(tokens: string[]): Outcomes | null {
  return joinedBy("||", tokens, bothOf, (one, other) => ({
    built: one.built || other.built,
    leftOut: one.leftOut && other.leftOut,
  }));
}

function bothOf(tokens: string[]): Outcomes | null {
  return joinedBy("&&", tokens, termOf, (one, other) => ({
    built: one.built && other.built,
    leftOut: one.leftOut || other.leftOut,
  }));
}

function joinedBy(
  operator: string,
  tokens: string[],
  read: (tokens: string[]) => Outcomes | null,
  join: (one: Outcomes, other: Outcomes) => Outcomes,
): Outcomes | null {
  let whole = read(tokens);
  while (whole !== null && tokens[0] === operator) {
    tokens.shift();
    const next = read(tokens);
    whole = next === null ? null : join(whole, next);
  }
  return whole;
}

function termOf(tokens: string[]): Outcomes | null {
  const token = tokens.shift();
  if (token === "!") {
    const not = termOf(tokens);
    return not === null ? null : { built: not.leftOut, leftOut: not.built };
  }

  if (token === "(") {
    const inside = eitherOf(tokens);
    return tokens.shift() === ")" ? inside : null;
  }
  return token === undefined || !/^[\w.]+$/.test(token)
    ? null
    : { built: !TEST_TAG.test(token), leftOut: true };
}
