import { describe, expect, it } from "vitest";

import { isSecretName, looksLikeSecret } from "./hiddenValues.js";
import { namesSecret, returnsSecret, secretsUnder } from "./secretsRead.js";

const MADE_UP = "Example-Value-1";

/** As long as a name can be, and one letter longer than that. */
const LONGEST = `password${"A".repeat(192)}`;
const TOO_LONG = `${LONGEST}A`;

const NAMES = [
  "password",
  "API_KEY",
  "x-admin-token",
  "config.pepper",
  "licenseKey",
  "API_KEY_HEADER",
  "TOKENS_TABLE",
  "orders",
  `${"nested.".repeat(27)}password`,
  `${"nested.".repeat(28)}password`,
  LONGEST,
  TOO_LONG,
];

describe("a text read under a name", () => {
  it.each(NAMES)("is on the list when suss hides it beside %s", (name) => {
    expect(namesSecret(name)).toBe(isSecretName(name));
    for (const text of [MADE_UP, "short", "Password is required", name]) {
      const listed = secretsUnder(name, [text]);
      expect(listed.length === 1, text).toBe(
        isSecretName(name) && looksLikeSecret(text, name),
      );
    }
  });

  it("isn't on it when it's empty or blank", () => {
    expect(secretsUnder("API_TOKEN", ["", "  ", MADE_UP])).toEqual([MADE_UP]);
  });

  it("isn't on it under a name that's too long to be one", () => {
    expect(LONGEST).toHaveLength(200);
    expect(namesSecret(`${"nested.".repeat(27)}password`)).toBe(true);
    expect(namesSecret(TOO_LONG)).toBe(false);
    expect(returnsSecret(TOO_LONG)).toBe(false);
    expect(secretsUnder(TOO_LONG, [MADE_UP])).toEqual([]);
  });
});

describe("returnsSecret", () => {
  it.each(["apiKey", "getPassword", "current_token"])("is so for %s", (name) =>
    expect(returnsSecret(name)).toBe(true),
  );

  it.each(["checkPassword", "reset_token", "orders"])("isn't for %s", (name) =>
    expect(returnsSecret(name)).toBe(false),
  );
});
