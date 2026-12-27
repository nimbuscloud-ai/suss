import { describe, expect, it } from "vitest";

import { withSecrets } from "@suss/behavioral-ir";

import { returnedBy } from "./returnedSecret.js";

import type { Output, TypeShape } from "@suss/behavioral-ir";

const text = (value: string): TypeShape => ({ type: "literal", value });
const returned = (value: TypeShape): Output => ({ type: "return", value });

const SECRET = "Example-Value-1";

describe("returnedBy", () => {
  it.each(["apiKey", "Settings.api_key", "getPassword", "issued_token"])(
    "says that the text %s returns is a secret",
    (name) => {
      expect(returnedBy(name, returned(text(SECRET)))).toEqual(
        returned(withSecrets(text(SECRET), [SECRET])),
      );
    },
  );

  it.each(["checkPassword", "verify_token", "isToken", "tokenType", "queue"])(
    "leaves what %s returns",
    (name) => {
      const output = returned(text("WRONG_LENGTH"));
      expect(returnedBy(name, output)).toEqual(output);
    },
  );

  it("looks at each text a function can return", () => {
    const either = (...variants: TypeShape[]): TypeShape => ({
      type: "union",
      variants,
    });
    expect(
      returnedBy("apiKey", returned(either(text(SECRET), { type: "null" }))),
    ).toEqual(
      returned(either(withSecrets(text(SECRET), [SECRET]), { type: "null" })),
    );
  });

  it("leaves an output that isn't a return", () => {
    const nothing: Output = { type: "void" };
    expect(returnedBy("apiKey", nothing)).toBe(nothing);
  });
});
