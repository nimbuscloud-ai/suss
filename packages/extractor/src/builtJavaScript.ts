/**
 * Whether a build tool wrote a JavaScript file, told from its text. The
 * name often doesn't say: Vite writes `static/assets/main-BorGl0DA.js`, and
 * many server apps commit such a folder. One of these files can take
 * longer to read than the rest of the app, and its functions are called
 * `a` and `n`.
 *
 * Skipping a file somebody wrote loses what it does, so a minified file
 * has to have nearly all of its code on very long lines. A picture in
 * base64, a table of data, an SVG path or a generated client doesn't. A
 * bundle nobody minified is read like any other file, unless webpack or
 * browserify wrote it.
 */

import fs from "node:fs";

const JAVASCRIPT = /\.[cm]?js$/;

/** What webpack and browserify start a bundle with, minified or not. */
const BUNDLE_STARTS: readonly RegExp[] = [
  /^\/\*{6}\/.*\/\/ webpackBootstrap/m,
  /^(?:"use strict";)?\((?:self|window|global|globalThis|this)\W{1,2}webpack(?:Chunk|Jsonp)/m,
  /function \w\(\w,\w,\w\) ?\{function \w\(\w,\w\) ?\{if ?\(!\w\[\w\]\) ?\{/,
];

/** A banner with a license can come before the start of a bundle. */
const START_LENGTH = 5000;

const LONG_LINE = 500;

/** Minified code has more than this for each character. The icons of an app, written as SVG paths, come closest to it from below. */
const CODE_PER_CHARACTER = 3 / 1000;

/** How much of the code can be on short lines, for the comments and templates a minifier leaves alone. */
const CODE_ON_SHORT_LINES = 1 / 50;

const STRING =
  /"[^"\\\n]*(?:\\.[^"\\\n]*)*"|'[^'\\\n]*(?:\\.[^'\\\n]*)*'|`[^`\\]*(?:\\[\s\S][^`\\]*)*`/g;

/** The start of a statement, an arrow function, or a call. */
const CODE =
  /\breturn\b|=>|\b(?:var|let|const|import|export|await|new|throw|class)\b|[\w$]\(/g;

/** False too for a file that can't be opened. */
export function isBuiltFile(file: string): boolean {
  if (!JAVASCRIPT.test(file)) {
    return false;
  }

  try {
    return isBuiltText(fs.readFileSync(file, "utf8"));
  } catch {
    return false;
  }
}

export function isBuiltText(text: string): boolean {
  const start = text.slice(0, START_LENGTH);
  return BUNDLE_STARTS.some((one) => one.test(start)) || isMinified(text);
}

function isMinified(text: string): boolean {
  const onLongLines = lengthOfLongLines(text);
  if (onLongLines === 0 || onLongLines < text.length / 2) {
    return false;
  }

  const lines = text.split("\n");
  const code = codeIn(lines.filter((line) => line.length > LONG_LINE));
  const rest = codeIn(lines.filter((line) => line.length <= LONG_LINE));
  return (
    code >= onLongLines * CODE_PER_CHARACTER &&
    rest <= code * CODE_ON_SHORT_LINES
  );
}

/** Every JavaScript file a run reads goes through here, so it only looks for line breaks. */
function lengthOfLongLines(text: string): number {
  let total = 0;
  let start = 0;
  while (start < text.length) {
    const found = text.indexOf("\n", start);
    const end = found === -1 ? text.length : found;
    if (end - start > LONG_LINE) {
      total += end - start;
    }
    start = end + 1;
  }
  return total;
}

/** Code inside a string doesn't count, such as a script in an e-mail's HTML. */
function codeIn(lines: readonly string[]): number {
  return lines.join("\n").replace(STRING, '""').match(CODE)?.length ?? 0;
}
