import { describe, expect, it } from "vitest";

import {
  numberWithPoint,
  STRINGS_ONLY,
  textsOfConstant,
  WHOLE_NUMBERS,
  withZeros,
} from "./constantText.js";
import { testConstantText } from "./testLowering.js";

import type { Constant, Value } from "./value.js";

type ConstantValue = Extract<Value, { kind: "constant" }>;

const oneOf = (...options: Constant[]): ConstantValue => ({
  kind: "constant",
  options,
});

describe("numberWithPoint", () => {
  it("keeps the point of a float and gives an integer none", () => {
    expect(numberWithPoint(1, "all")).toBe("1.0");
    expect(numberWithPoint(1, undefined)).toBe("1");
    expect(numberWithPoint(1.5, "all")).toBe("1.5");
    expect(numberWithPoint(1.5, "some")).toBe("1.5");
    expect(numberWithPoint(0, "all")).toBe("0.0");
  });

  it("gives none for a number that is a float on one path alone", () => {
    expect(numberWithPoint(1, "some")).toBeNull();
  });

  it("gives none for a number written with an exponent, or with digits the parser rounded", () => {
    expect(numberWithPoint(0.0001, "all")).toBe("0.0001");
    expect(numberWithPoint(0.00001, "all")).toBeNull();
    expect(numberWithPoint(2 ** 60, undefined)).toBeNull();
    expect(numberWithPoint(1e15, "all")).toBeNull();
    expect(numberWithPoint(1e15, undefined)).toBe("1000000000000000");
  });
});

describe("textsOfConstant", () => {
  it("gives the text of each value the constant can be", () => {
    expect(textsOfConstant(oneOf(1, true, null), testConstantText)).toEqual([
      "1",
      "true",
      "none",
    ]);
    expect(textsOfConstant(oneOf(false, undefined), testConstantText)).toEqual([
      "false",
      "none",
    ]);
  });

  it("gives none when one of the values has none", () => {
    const refusesMissing = { ...testConstantText, null: null };
    expect(textsOfConstant(oneOf(1, null), refusesMissing)).toBeNull();
    expect(textsOfConstant(oneOf(1), STRINGS_ONLY)).toBeNull();
  });

  it("drops what comes after the point for %d", () => {
    expect(textsOfConstant(oneOf(1.9, -1.9), WHOLE_NUMBERS)).toEqual([
      "1",
      "-1",
    ]);
    expect(textsOfConstant(oneOf(true), WHOLE_NUMBERS)).toBeNull();
  });
});

describe("withZeros", () => {
  it("counts the sign in the width, and leaves a longer number as it is", () => {
    expect(textsOfConstant(oneOf(5, -5, 12345), withZeros(4))).toEqual([
      "0005",
      "-005",
      "12345",
    ]);
  });

  it("gives none for a number that isn't an integer", () => {
    expect(textsOfConstant(oneOf(1.5), withZeros(4))).toBeNull();
    expect(
      textsOfConstant({ ...oneOf(1), floats: "all" }, withZeros(4)),
    ).toBeNull();
    expect(textsOfConstant(oneOf(true), withZeros(4))).toBeNull();
  });
});
