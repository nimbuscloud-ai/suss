import { describe, expect, it } from "vitest";

import { languageLabel } from "./languages.js";

describe("languageLabel", () => {
  it("gives the name a report prints", () => {
    expect(languageLabel("typescript")).toBe("TypeScript");
    expect(languageLabel("go")).toBe("Go");
  });

  it("gives a language this suss does not know as it is spelled", () => {
    expect(languageLabel("elixir")).toBe("elixir");
  });
});
