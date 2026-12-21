/**
 * The value a Rust literal writes, decoded the way rustc decodes it.
 *
 * A string's escapes are read back, and a `\` at the end of a line skips
 * the line break and the whitespace after it. A raw string keeps its text
 * as written. A byte string or a C string is bytes, so its value is the
 * text those bytes spell when they are UTF-8, and null when they are not.
 * A number drops its `_` separators and its type suffix, and `b'a'` is the
 * byte's number. rustc reads a CRLF line break in the source as LF.
 */

import type { RustNode } from "../parser.js";

/** The node types of a literal written as text. */
export const STRING_LITERAL_TYPES: ReadonlySet<string> = new Set([
  "string_literal",
  "raw_string_literal",
]);

/** The node types of every literal. */
export const LITERAL_TYPES: ReadonlySet<string> = new Set([
  ...STRING_LITERAL_TYPES,
  "char_literal",
  "integer_literal",
  "float_literal",
  "boolean_literal",
]);

const SIMPLE_ESCAPES: Record<string, number> = {
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  "\\": 0x5c,
  "0": 0x00,
  "'": 0x27,
  '"': 0x22,
};

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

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

  if (letter === "x") {
    const hex = body.slice(at + 1, at + 3);
    return /^[0-9a-fA-F]{2}$/.test(hex)
      ? { bytes: [Number.parseInt(hex, 16)], next: at + 3 }
      : null;
  }

  if (letter === "u") {
    const unicode = /^\{([0-9a-fA-F_]{1,8})\}/.exec(body.slice(at + 1));
    const point = Number.parseInt(unicode?.[1]?.replaceAll("_", "") ?? "", 16);
    if (unicode === null || !Number.isInteger(point) || point > 0x10ffff) {
      return null;
    }
    return {
      bytes: [...encoder.encode(String.fromCodePoint(point))],
      next: at + 1 + unicode[0].length,
    };
  }
  return letter === "\n" ? { bytes: [], next: skipWhitespace(body, at) } : null;
}

function skipWhitespace(body: string, at: number): number {
  let next = at;
  while (/\s/.test(body[next] ?? "")) {
    next += 1;
  }
  return next;
}

/** The bytes between the quotes of a string with escapes, or null when an escape is not one rustc accepts. */
function decodeEscaped(body: string): number[] | null {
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
  return bytes;
}

function utf8(bytes: readonly number[]): string | null {
  try {
    return decoder.decode(new Uint8Array(bytes));
  } catch {
    return null;
  }
}

/** A string literal's prefix (`b`, `c`, `r`, `br`, `cr`), its hashes, and its body. */
const STRING_TEXT = /^([bc]?)(r?)(#*)"([\s\S]*)"\3$/;

/**
 * The value of a string literal written as `text`, prefix and quotes
 * included, or null when it is not one.
 */
export function unquoteRust(text: string): string | null {
  const parts = STRING_TEXT.exec(text.replaceAll("\r\n", "\n"));
  if (parts === null) {
    return null;
  }
  const [, , raw, hashes, body = ""] = parts;
  if (raw === "" && hashes !== "") {
    return null;
  }
  if (raw === "r") {
    return body;
  }
  const bytes = decodeEscaped(body);
  return bytes === null ? null : utf8(bytes);
}

/** The value of `'a'` or `'\n'`, and of `b'a'` or `b'\xff'`, which is one byte's number. */
function charValue(text: string): string | number | null {
  const [, prefix, body = ""] = /^(b?)'([\s\S]+)'$/.exec(text) ?? [];
  const bytes = decodeEscaped(body);
  if (bytes === null) {
    return null;
  }

  if (prefix === "b") {
    return bytes.length === 1 ? (bytes[0] ?? null) : null;
  }
  const value = utf8(bytes);
  return value !== null && [...value].length === 1 ? value : null;
}

const RADIXES: Record<string, number> = { "0x": 16, "0o": 8, "0b": 2 };

/** `1_000`, `0xFF`, `1u8`, as a number, or null past the integers a double keeps exactly. */
function integerValue(text: string): number | null {
  const digits = text.replaceAll("_", "");
  const radix = RADIXES[digits.slice(0, 2)];
  const body = (radix === undefined ? digits : digits.slice(2)).replace(
    /[iu](8|16|32|64|128|size)$/,
    "",
  );
  const value = Number.parseInt(body, radix ?? 10);
  return Number.isSafeInteger(value) ? value : null;
}

function floatValue(text: string): number | null {
  const value = Number(text.replaceAll("_", "").replace(/f(32|64)$/, ""));
  return Number.isFinite(value) ? value : null;
}

const LITERAL_READERS: Record<
  string,
  (text: string) => string | number | boolean | null
> = {
  string_literal: unquoteRust,
  raw_string_literal: unquoteRust,
  char_literal: charValue,
  integer_literal: integerValue,
  float_literal: floatValue,
  boolean_literal: (text) => text === "true",
};

/** The value a literal node writes, or null for any other node and for one it cannot decode. */
export function literalValue(node: RustNode): string | number | boolean | null {
  return LITERAL_READERS[node.type]?.(node.text) ?? null;
}

/** The text a string literal node writes, or null for any other node. */
export function stringLiteralValue(node: RustNode): string | null {
  return STRING_LITERAL_TYPES.has(node.type) ? unquoteRust(node.text) : null;
}
