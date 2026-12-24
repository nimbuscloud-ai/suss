import { describe, expect, it } from "vitest";

import { excludeEachOther, leftToTest } from "./conditionLogic.js";

import type { ComparisonOp, Predicate, ValueRef } from "./index.js";

const test = (sourceText: string): Predicate => ({
  type: "opaque",
  sourceText,
  reason: "complexExpression",
});

const not = (operand: Predicate): Predicate => ({ type: "negation", operand });

const joined = (op: "and" | "or", ...operands: Predicate[]): Predicate => ({
  type: "compound",
  op,
  operands,
});

const compares = (
  op: ComparisonOp,
  left: string,
  right: string | number,
): Predicate => ({
  type: "comparison",
  left: { type: "unresolved", sourceText: left },
  op,
  right: { type: "literal", value: right },
});

const isTruthy = (name: string, negated = false): Predicate => ({
  type: "truthinessCheck",
  subject: { type: "unresolved", sourceText: name },
  negated,
});

describe("excludeEachOther", () => {
  it("finds a test beside its opposite, however the negation is written", () => {
    expect(excludeEachOther([test("a?"), not(test("a?"))])).toBe(true);
    expect(excludeEachOther([isTruthy("a"), isTruthy("a", true)])).toBe(true);
    expect(excludeEachOther([isTruthy("a", true), not(isTruthy("a"))])).toBe(
      false,
    );
    expect(excludeEachOther([test("a?"), not(not(test("a?")))])).toBe(false);
  });

  it("finds a comparison beside the one that says the opposite", () => {
    expect(
      excludeEachOther([compares("eq", "x", 1), compares("neq", "x", 1)]),
    ).toBe(true);
    expect(
      excludeEachOther([compares("gte", "x", 1), compares("lt", "x", 1)]),
    ).toBe(true);
    expect(
      excludeEachOther([compares("gt", "x", 1), compares("lt", "x", 1)]),
    ).toBe(false);
  });

  it("looks inside an `and`, and inside an `or` that has to be false", () => {
    const both = joined("and", test("a?"), test("b?"));
    const either = joined("or", test("a?"), test("b?"));

    expect(excludeEachOther([both, not(test("b?"))])).toBe(true);
    expect(excludeEachOther([not(either), test("b?")])).toBe(true);
    expect(excludeEachOther([either, not(test("b?"))])).toBe(false);
    expect(excludeEachOther([not(both), test("b?")])).toBe(false);
  });

  it("compares one list with another, and leaves the other list's own tests alone", () => {
    const impossible = [test("b?"), not(test("b?"))];

    expect(excludeEachOther([test("a?")], [not(test("a?"))])).toBe(true);
    expect(excludeEachOther([test("a?")], impossible)).toBe(false);
  });

  it("takes two tests it can't compare to be possible together", () => {
    expect(
      excludeEachOther([
        compares("eq", "action", "show"),
        compares("eq", "action", "index"),
      ]),
    ).toBe(false);
  });
});

describe("leftToTest", () => {
  const isShow = compares("eq", "action", "show");
  const on =
    (action: string) =>
    (value: ValueRef): ValueRef =>
      value.type === "unresolved" && value.sourceText === "action"
        ? { type: "literal", value: action }
        : value;

  it("settles a test on values that are known", () => {
    expect(leftToTest(isShow, on("show"))).toBe(true);
    expect(leftToTest(isShow, on("index"))).toBe(false);
    expect(leftToTest(not(isShow), on("show"))).toBe(false);
  });

  it("keeps the part of an `and` or an `or` that isn't settled", () => {
    const signedIn = test("signed_in?");
    const both = joined("and", isShow, signedIn);
    const either = joined("or", isShow, signedIn);

    expect(leftToTest(both, on("show"))).toEqual(signedIn);
    expect(leftToTest(both, on("index"))).toBe(false);
    expect(leftToTest(either, on("index"))).toEqual(signedIn);
    expect(leftToTest(either, on("show"))).toBe(true);
    expect(
      leftToTest(not(joined("and", isShow, signedIn, test("ok?"))), on("show")),
    ).toEqual(not(joined("and", signedIn, test("ok?"))));
  });

  it("gives what it can't settle back as the source writes it", () => {
    const comparesTwo: Predicate = {
      type: "comparison",
      left: { type: "unresolved", sourceText: "action" },
      op: "eq",
      right: { type: "unresolved", sourceText: "other" },
    };

    expect(leftToTest(comparesTwo, on("show"))).toEqual(comparesTwo);
    expect(leftToTest(test("signed_in?"))).toEqual(test("signed_in?"));
  });
});
