import { describe, expect, it } from "vitest";

import { formatCondition, formatConditions } from "./conditionText.js";

import type { Predicate, ValueRef } from "./index.js";

const id: ValueRef = {
  type: "input",
  inputRef: "request.params.id",
  path: [],
};

describe("formatCondition", () => {
  it("takes a double negation back off", () => {
    expect(
      formatCondition({
        type: "negation",
        operand: {
          type: "negation",
          operand: { type: "truthinessCheck", subject: id, negated: false },
        },
      }),
    ).toBe("request.params.id");
  });

  it("flips a truthiness or null check rather than wrapping it", () => {
    expect(
      formatCondition({
        type: "negation",
        operand: { type: "truthinessCheck", subject: id, negated: false },
      }),
    ).toBe("!request.params.id");
    expect(
      formatCondition({
        type: "negation",
        operand: { type: "nullCheck", subject: id, negated: false },
      }),
    ).toBe("request.params.id != null");
    expect(
      formatCondition({
        type: "negation",
        operand: {
          type: "nullCheck",
          subject: id,
          negated: false,
          strictly: "undefined",
        },
      }),
    ).toBe("request.params.id !== undefined");
  });

  it("wraps anything else it cannot flip", () => {
    expect(
      formatCondition({
        type: "negation",
        operand: {
          type: "comparison",
          left: id,
          op: "eq",
          right: { type: "literal", value: "x" },
        },
      }),
    ).toBe('!(request.params.id === "x")');
  });

  it("writes a call, a property check and a compound as the code has them", () => {
    expect(
      formatCondition({ type: "call", callee: "isAdmin", args: [id] }),
    ).toBe("isAdmin(request.params.id)");
    expect(
      formatCondition({
        type: "propertyExists",
        subject: id,
        property: "role",
        negated: true,
      }),
    ).toBe('!request.params.id.has("role")');
    expect(
      formatCondition({
        type: "compound",
        op: "or",
        operands: [
          { type: "truthinessCheck", subject: id, negated: false },
          { type: "truthinessCheck", subject: id, negated: true },
        ],
      }),
    ).toBe("request.params.id || !request.params.id");
  });
});

describe("formatConditions", () => {
  const test = (sourceText: string): Predicate => ({
    type: "opaque",
    sourceText,
    reason: "complexExpression",
  });

  it("joins conditions that all have to be true, with an or among them in parentheses", () => {
    const either: Predicate = {
      type: "compound",
      op: "or",
      operands: [test("admin?"), test("owner?")],
    };

    expect(formatConditions([test("signed_in?"), either])).toBe(
      "signed_in? && (admin? || owner?)",
    );
    expect(formatConditions([either])).toBe("admin? || owner?");
  });
});
