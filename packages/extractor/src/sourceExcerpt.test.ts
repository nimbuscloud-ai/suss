import { describe, expect, it } from "vitest";

import { sourceExcerpt } from "./sourceExcerpt.js";

describe("sourceExcerpt", () => {
  it("keeps a short expression and cuts a long one", () => {
    expect(sourceExcerpt("  { run: start }")).toBe("{ run: start }");
    expect(sourceExcerpt("{\n  run: start,\n}")).toBe("{");
    expect(sourceExcerpt(`[${"item, ".repeat(10)}]`)).toBe(
      "[item, item, item, item, item, item, ite...",
    );
  });

  it("hides a password that the cut would go through", () => {
    const source = `{ password: "Example-Value-${"1".repeat(40)}", run }`;
    expect(sourceExcerpt(source)).toBe('{ password: "<hidden>", run }');
  });
});
