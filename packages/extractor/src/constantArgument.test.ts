import { describe, expect, it } from "vitest";

import { readFromConstant } from "./constantArgument.js";

const text = { kind: "string" as const, value: "Example-Value-1" };

describe("readFromConstant", () => {
  it.each([
    "DB_PASSWORD",
    "settings.API_KEY",
    "Settings::API_KEY",
    "@api_token",
  ])("says that the value of %s is a secret", (source) => {
    expect(readFromConstant(text, source)).toEqual({
      ...text,
      secrets: [text.value],
    });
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

  it("leaves a text that suss wouldn't hide beside the name", () => {
    const message = { kind: "string" as const, value: "Password is required" };
    expect(readFromConstant(message, "PASSWORD")).toBe(message);
  });

  it("leaves every other argument as it is", () => {
    const timeout = { kind: "number" as const, value: 30 };
    expect(readFromConstant(timeout, "TOKEN")).toBe(timeout);
    expect(readFromConstant(null, "TOKEN")).toBeNull();
  });
});
