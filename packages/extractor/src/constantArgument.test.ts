import { describe, expect, it } from "vitest";

import { readFromConstant } from "./constantArgument.js";

const text = { kind: "string" as const, value: "Example-Value-1" };

describe("readFromConstant", () => {
  it.each([
    ["DB_PASSWORD", "DB_PASSWORD"],
    ["settings.API_KEY", "API_KEY"],
    ["Settings::API_KEY", "API_KEY"],
    ["@api_token", "api_token"],
  ])("leaves the constant's name on the value of %s", (source, constant) => {
    expect(readFromConstant(text, source)).toEqual({ ...text, constant });
  });

  it.each([
    '"password"',
    ":password",
    "BASE_URL",
    "TOKENS_TABLE",
    "password + salt",
  ])("leaves the value of %s as it is", (source) => {
    expect(readFromConstant(text, source)).toBe(text);
  });

  it("leaves every other argument as it is", () => {
    const timeout = { kind: "number" as const, value: 30 };
    expect(readFromConstant(timeout, "TOKEN")).toBe(timeout);
    expect(readFromConstant(null, "TOKEN")).toBeNull();
  });
});
