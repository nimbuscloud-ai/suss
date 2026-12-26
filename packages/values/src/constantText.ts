/**
 * How a language writes a number, a boolean or a missing value into a
 * string. Languages disagree: a missing value is `None` in Python, empty
 * in Ruby and `null` in JavaScript. So the engine and the shared rows
 * never decide it. Each lowering has its language's table, and the
 * engine reads a template with it.
 */

import type { Constant, Value } from "./value.js";

type ConstantValue = Extract<Value, { kind: "constant" }>;

/** The text of each constant, or null for one the language refuses to write or suss can't write as it would. */
export interface ConstantText {
  readonly null: string | null;
  /** What a function that returns nothing gives, too. */
  readonly undefined: string | null;
  readonly true: string | null;
  readonly false: string | null;
  readonly number: (
    value: number,
    floats: ConstantValue["floats"],
  ) => string | null;
}

/** For a place that takes strings alone, as `+` after a string does in Python and Ruby. */
export const STRINGS_ONLY: ConstantText = {
  null: null,
  undefined: null,
  true: null,
  false: null,
  number: () => null,
};

/** For `%d`, which drops what comes after the point. */
export const WHOLE_NUMBERS: ConstantText = {
  ...STRINGS_ONLY,
  number: (value) => integerText(Math.trunc(value)),
};

/** For `%05d`: an integer with zeros in front of it, up to `width` characters with its sign. */
export function withZeros(width: number): ConstantText {
  return {
    ...STRINGS_ONLY,
    number: (value, floats) => {
      const digits = floats === undefined ? integerText(Math.abs(value)) : null;
      const sign = value < 0 ? "-" : "";
      return digits === null
        ? null
        : `${sign}${digits.padStart(width - sign.length, "0")}`;
    },
  };
}

/** Outside these two, Python or Ruby writes a float with an exponent, `1e-05`. */
const SMALLEST_FLOAT = 1e-4;
const LARGEST_FLOAT = 1e15;

/**
 * A number as Python and Ruby write it: a float keeps its point, so
 * `1.0` is never `1`. Null for a number that is an integer on one path
 * and a float on another, and for one they'd write with an exponent.
 */
export function numberWithPoint(
  value: number,
  floats: ConstantValue["floats"],
): string | null {
  const whole = Number.isInteger(value);
  if (whole && floats !== "all") {
    return floats === "some" ? null : integerText(value);
  }
  const size = Math.abs(value);
  if (value !== 0 && (size < SMALLEST_FLOAT || size >= LARGEST_FLOAT)) {
    return null;
  }
  return whole ? `${value}.0` : String(value);
}

/** Null for an integer the parser rounded, since the source has other digits. */
function integerText(value: number): string | null {
  return Number.isSafeInteger(value) ? String(value) : null;
}

/** The text of each value a constant can be, or null when one of them has none. */
export function textsOfConstant(
  { options, floats }: ConstantValue,
  written: ConstantText,
): readonly string[] | null {
  const texts = options.map((option) => textOf(option, floats, written));
  return texts.every((text) => text !== null) ? texts : null;
}

function textOf(
  option: Constant,
  floats: ConstantValue["floats"],
  written: ConstantText,
): string | null {
  return typeof option === "number"
    ? written.number(option, floats)
    : written[`${option}` as const];
}
