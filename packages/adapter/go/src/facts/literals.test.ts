import { describe, expect, it } from "vitest";

import { unquoteGo } from "./literals.js";

describe("unquoteGo", () => {
  it("decodes the escapes an interpreted string can write", () => {
    expect(unquoteGo(String.raw`"a\tb\n\"q\"\\"`)).toBe('a\tb\n"q"\\');
    expect(unquoteGo(String.raw`"\u00e9\U0001F600"`)).toBe("é😀");
    expect(unquoteGo(String.raw`"\xc3\xa9\303\251"`)).toBe("éé");
  });

  it("keeps a raw string as written, less its carriage returns", () => {
    expect(unquoteGo('`json:"id,omitempty"`')).toBe('json:"id,omitempty"');
    expect(unquoteGo("`a\r\nb`")).toBe("a\nb");
  });

  it("is null for text that is not a Go string literal", () => {
    expect(unquoteGo(String.raw`"\q"`)).toBeNull();
    expect(unquoteGo(String.raw`"\xg1"`)).toBeNull();
    expect(unquoteGo("'a'")).toBeNull();
    expect(unquoteGo('"open')).toBeNull();
    expect(unquoteGo('"')).toBeNull();
  });
});
