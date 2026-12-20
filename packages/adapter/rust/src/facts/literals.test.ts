import { beforeAll, describe, expect, it } from "vitest";

import { parseRustSync, preloadRustGrammar } from "../parser.js";
import { literalValue, stringLiteralValue, unquoteRust } from "./literals.js";

import type { RustNode } from "../parser.js";

beforeAll(async () => {
  await preloadRustGrammar();
});

/** The literal written as the value of `const PARCEL: T = <literal>;`. */
function literal(text: string): RustNode {
  const root = parseRustSync(`const PARCEL: T = ${text};\n`).rootNode;
  const value = root.namedChildren[0]?.childForFieldName("value");
  if (value === null || value === undefined) {
    throw new Error(`no literal in ${text}`);
  }
  return value;
}

describe("literalValue", () => {
  it.each([
    ['"crate\\tbox\\n"', "crate\tbox\n"],
    ['"\\x41\\u{1F4E6}\\0"', "A\u{1F4E6}\0"],
    ['"ship\\\n      ment"', "shipment"],
    ['r#"a "quoted" \\n"#', 'a "quoted" \\n'],
    ['b"parcel"', "parcel"],
    ['c"label"', "label"],
    ['br#"raw\\n"#', "raw\\n"],
  ])("reads the string %s as rustc does", (text, expected) => {
    expect(literalValue(literal(text))).toBe(expected);
  });

  it("gives null for a byte string that isn't UTF-8", () => {
    expect(literalValue(literal('b"\\xff\\xfe"'))).toBeNull();
  });

  it.each([
    ["'q'", "q"],
    ["'\\n'", "\n"],
    ["b'a'", 97],
    ["1_000u32", 1000],
    ["0xff", 255],
    ["0o17", 15],
    ["0b1010_i8", 10],
    ["2.5e3", 2500],
    ["7.25f32", 7.25],
    ["true", true],
    ["false", false],
  ])("reads %s as its value", (text, expected) => {
    expect(literalValue(literal(text))).toBe(expected);
  });

  it("reads a byte past ASCII as its number", () => {
    expect(literalValue(literal("b'\\xff'"))).toBe(255);
  });

  it("gives null for an integer past what a number can be exactly", () => {
    expect(literalValue(literal("18446744073709551615u64"))).toBeNull();
  });

  it.each([
    ["'\\q'", "a char with an escape rustc doesn't have"],
    ['"\\q"', "a string with an escape rustc doesn't have"],
    ['"\\u{110000}"', "a code point past Unicode"],
    ['"\\u0041"', "a \\u escape without braces"],
    ["b'é'", "a byte literal that is more than one byte"],
    ["1e999", "a float past what a number can be"],
  ])("gives null for %s, %s", (text) => {
    expect(literalValue(literal(text))).toBeNull();
  });

  it("reads a string that ends with a line continuation", () => {
    expect(literalValue(literal('"parcel\\\n   "'))).toBe("parcel");
  });
});

describe("unquoteRust", () => {
  it("gives null for text that isn't a string literal, or has hashes without r", () => {
    expect(unquoteRust("tracking")).toBeNull();
    expect(unquoteRust('#"tracking"#')).toBeNull();
  });

  it("gives null for a \\x escape without two hex digits", () => {
    expect(unquoteRust('"\\xZZ"')).toBeNull();
    expect(unquoteRust('"\\x4"')).toBeNull();
  });

  it("reads only strings as strings", () => {
    expect(stringLiteralValue(literal('"tracking"'))).toBe("tracking");
    expect(stringLiteralValue(literal("'t'"))).toBeNull();
    expect(stringLiteralValue(literal("42"))).toBeNull();
  });
});
