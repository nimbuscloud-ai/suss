import { describe, expect, it } from "vitest";

import {
  formatCondition,
  formatConditions,
  formatRef,
} from "./conditionText.js";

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

  it("writes a type check, and an operator the way JavaScript has it", () => {
    expect(
      formatCondition({
        type: "typeCheck",
        subject: id,
        expectedType: "string",
      }),
    ).toBe('typeof request.params.id === "string"');

    const comparedWith = (op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte") =>
      formatCondition({
        type: "comparison",
        left: id,
        op,
        right: { type: "literal", value: 3 },
      });
    expect([
      comparedWith("neq"),
      comparedWith("gt"),
      comparedWith("gte"),
      comparedWith("lt"),
      comparedWith("lte"),
    ]).toEqual([
      "request.params.id !== 3",
      "request.params.id > 3",
      "request.params.id >= 3",
      "request.params.id < 3",
      "request.params.id <= 3",
    ]);
  });
});

describe("formatRef", () => {
  const order: ValueRef = {
    type: "dependency",
    name: "orders\n  .find",
    accessChain: [],
  };
  const VALUES: ReadonlyArray<
    readonly [name: string, value: ValueRef, text: string]
  > = [
    [
      "a field of an input",
      { type: "input", inputRef: "request", path: ["body", "id"] },
      "request.body.id",
    ],
    ["a call over several lines", order, "orders .find()"],
    [
      "a field of what a call returns",
      { ...order, name: "find", accessChain: ["owner", "id"] },
      "find().owner.id",
    ],
    [
      "a property read later",
      {
        type: "derived",
        from: id,
        derivation: { type: "propertyAccess", property: "length" },
      },
      "request.params.id.length",
    ],
    [
      "a field taken apart",
      {
        type: "derived",
        from: id,
        derivation: { type: "destructured", field: "kind" },
      },
      "request.params.id.kind",
    ],
    [
      "one item of a list",
      {
        type: "derived",
        from: id,
        derivation: { type: "indexAccess", index: 0 },
      },
      "request.params.id[0]",
    ],
    [
      "a method called on it",
      {
        type: "derived",
        from: id,
        derivation: { type: "methodCall", method: "trim", args: [] },
      },
      "request.params.id.trim()",
    ],
    [
      "a value that is waited for",
      { type: "derived", from: id, derivation: { type: "awaited" } },
      "request.params.id.await",
    ],
    ["a piece of state", { type: "state", name: "open" }, "state.open"],
    [
      "source that wasn't read",
      { type: "unresolved", sourceText: "a\n  ?? b" },
      "a ?? b",
    ],
  ];

  for (const [name, value, text] of VALUES) {
    it(`writes ${name}`, () => {
      expect(formatRef(value)).toBe(text);
    });
  }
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
