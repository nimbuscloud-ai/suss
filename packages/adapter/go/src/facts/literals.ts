/**
 * The text a Go string literal writes, decoded the way `strconv.Unquote`
 * decodes it. A Go string is bytes, so a byte escape such as `\xff` adds
 * one byte, and the bytes are read back as UTF-8.
 */

import type { GoNode } from "../parser.js";

/** The node types of a string literal: `"..."` and a raw `` `...` ``. */
export const STRING_LITERAL_TYPES: ReadonlySet<string> = new Set([
  "interpreted_string_literal",
  "raw_string_literal",
]);

const SIMPLE_ESCAPES: Record<string, number> = {
  a: 0x07,
  b: 0x08,
  f: 0x0c,
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  v: 0x0b,
  "\\": 0x5c,
  "'": 0x27,
  '"': 0x22,
};

/** How many hex digits follow each escape that writes a byte or a code point. */
const HEX_ESCAPES: Record<string, number> = { x: 2, u: 4, U: 8 };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** One escape at `at`, which starts after the backslash, and where the text goes on after it. */
function readEscape(
  body: string,
  at: number,
): { bytes: number[]; next: number } | null {
  const letter = body[at] ?? "";
  const simple = SIMPLE_ESCAPES[letter];
  if (simple !== undefined) {
    return { bytes: [simple], next: at + 1 };
  }

  const digits = HEX_ESCAPES[letter];
  if (digits !== undefined) {
    const hex = body.slice(at + 1, at + 1 + digits);
    if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== digits) {
      return null;
    }
    const value = Number.parseInt(hex, 16);
    const bytes =
      letter === "x"
        ? [value]
        : [...encoder.encode(String.fromCodePoint(value))];
    return { bytes, next: at + 1 + digits };
  }
  const octal = body.slice(at, at + 3);
  return /^[0-7]{3}$/.test(octal)
    ? { bytes: [Number.parseInt(octal, 8)], next: at + 3 }
    : null;
}

/** The text between the quotes of an interpreted string, or null when an escape is not one Go accepts. */
function decodeInterpreted(body: string): string | null {
  const bytes: number[] = [];
  let at = 0;
  while (at < body.length) {
    const slash = body.indexOf("\\", at);
    const end = slash === -1 ? body.length : slash;
    bytes.push(...encoder.encode(body.slice(at, end)));
    if (slash === -1) {
      break;
    }

    const escaped = readEscape(body, slash + 1);
    if (escaped === null) {
      return null;
    }
    bytes.push(...escaped.bytes);
    at = escaped.next;
  }
  return decoder.decode(new Uint8Array(bytes));
}

/**
 * The value of a Go string literal written as `text`, quotes included,
 * or null when it is not one. A raw string drops its carriage returns,
 * as the compiler does.
 */
export function unquoteGo(text: string): string | null {
  if (text.length < 2) {
    return null;
  }
  const quote = text[0];
  if (quote !== text.at(-1)) {
    return null;
  }

  const body = text.slice(1, -1);
  if (quote === "`") {
    return body.replaceAll("\r", "");
  }
  return quote === '"' ? decodeInterpreted(body) : null;
}

/** The value a string literal node writes, or null for any other node. */
export function stringLiteralValue(node: GoNode): string | null {
  return STRING_LITERAL_TYPES.has(node.type) ? unquoteGo(node.text) : null;
}
