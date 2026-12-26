/**
 * What Go's operators, its conversions and the standard library calls a
 * route path, a status or a URL is built from do to an abstract value. A
 * callee row matches on the import path, so a project function called
 * `Join` doesn't match the `path` row.
 *
 * `(results)` is how the lowering writes the several values a `return`
 * gives back. Go's several results are values and never an object two
 * names share, so the row makes a sequence outside the engine's heap and
 * a name reads its position off it.
 */

import {
  booleanRow,
  concat,
  constant,
  constantOf,
  deferred,
  equals,
  fallbackRow,
  force,
  hole,
  isPresent,
  joinAll,
  joined,
  literalOf,
  negationRow,
  operand,
  record,
  STRINGS_ONLY,
  takesLeftWhenFalse,
  text,
  unbounded,
} from "@suss/values";

import { joinedPath, joinedUrl, results, sprintf } from "./library.js";
import { BUILTIN } from "./origin.js";
import { goTruthiness } from "./truthiness.js";

import type {
  CallInput,
  CallOutput,
  Item,
  Origin,
  Row,
  Value,
} from "@suss/values";

/** The operator the lowering gives a `return` of several values, and an assignment that takes several. */
export const RESULTS = "(results)";

/**
 * The operator that picks one result out of several, for a variable that
 * takes one of them. It is an operator and not an element read, since a
 * sound reader takes every element read to be unknown, and several
 * results are values no other code can change.
 */
export const RESULT_AT = "(result at)";

/** The most results a Go function in the corpus returns is well under this. */
const MOST_RESULTS = 8;

function isNumber(value: Value): boolean {
  return typeof constantOf(value) === "number";
}

/**
 * `a + b`: a sum when either side is a number, since Go adds only
 * numbers to numbers, and the two strings one after the other
 * otherwise. Two holes read as strings, which is what a path built from
 * two names usually is.
 */
function goPlus(a: Value, b: Value): Value {
  const left = force(a);
  const right = force(b);
  if (isNumber(left) || isNumber(right)) {
    const lc = constantOf(left);
    const rc = constantOf(right);
    return typeof lc === "number" && typeof rc === "number"
      ? constant(lc + rc)
      : hole("value");
  }

  if (left.kind === "constant" || right.kind === "constant") {
    return hole("value");
  }
  return concat([left, right], STRINGS_ONLY);
}

/** `a + b` for a sound reader: strings only when one side is known to be one. */
function soundPlus(a: Value, b: Value): Value {
  const left = force(a);
  const right = force(b);
  if (left.kind === "string" || right.kind === "string") {
    return concat([left, right], STRINGS_ONLY);
  }
  const lc = constantOf(left);
  const rc = constantOf(right);
  return typeof lc === "number" && typeof rc === "number"
    ? constant(lc + rc)
    : hole("value");
}

/** `a == b`, where `nil` is never equal to a value known to be present. */
export function goEquals(a: Value, b: Value): Value {
  const left = force(a);
  const right = force(b);
  const leftNil = constantOf(left) === null;
  const rightNil = constantOf(right) === null;
  if (leftNil && rightNil) {
    return constant(true);
  }

  if (
    (leftNil && isPresent(right) === true) ||
    (rightNil && isPresent(left) === true)
  ) {
    return constant(false);
  }
  return equals(left, right);
}

function negatedValue(value: Value): Value {
  const settled = constantOf(value);
  return typeof settled === "boolean" ? constant(!settled) : hole("value");
}

/** The order of two numbers or two strings, by one of Go's comparisons. */
const ORDERS: Record<string, (order: number) => boolean> = {
  "<": (order) => order < 0,
  "<=": (order) => order <= 0,
  ">": (order) => order > 0,
  ">=": (order) => order >= 0,
};

function orderOf(a: Value, b: Value): number | null {
  const lc = constantOf(a);
  const rc = constantOf(b);
  if (typeof lc === "number" && typeof rc === "number") {
    return lc - rc;
  }
  const ls = literalOf(a);
  const rs = literalOf(b);
  if (ls === null || rs === null || ls === rs) {
    return ls === null || rs === null ? null : 0;
  }
  return ls < rs ? -1 : 1;
}

function comparisonRows(): Row[] {
  const ordered: Row[] = Object.entries(ORDERS).map(([operator, holds]) => ({
    kind: "operator",
    operator,
    arity: 2,
    apply: ([a, b], contentOf) => {
      const order = orderOf(contentOf(operand(a)), contentOf(operand(b)));
      return order === null ? hole("value") : constant(holds(order));
    },
  }));
  return [
    {
      kind: "operator",
      operator: "==",
      arity: 2,
      apply: ([a, b], contentOf) =>
        goEquals(contentOf(operand(a)), contentOf(operand(b))),
    },
    {
      kind: "operator",
      operator: "!=",
      arity: 2,
      apply: ([a, b], contentOf) =>
        negatedValue(goEquals(contentOf(operand(a)), contentOf(operand(b)))),
    },
    ...ordered,
  ];
}

/** The result at a position, or a hole when the value isn't several results. */
function resultAt(content: Value, position: Value): Value {
  const at = constantOf(force(position));
  if (content.kind !== "sequence" || typeof at !== "number") {
    return hole("value");
  }
  return content.items[at]?.value ?? hole("value");
}

function resultRows(): Row[] {
  const building = Array.from(
    { length: MOST_RESULTS - 1 },
    (_unused, index): Row => ({
      kind: "operator",
      operator: RESULTS,
      arity: index + 2,
      apply: (operands) => results(...operands.map(operand)),
    }),
  );
  const reading: Row = {
    kind: "operator",
    operator: RESULT_AT,
    arity: 2,
    // A call nothing has forced yet stays unforced until a reader needs the result.
    apply: ([several, position], contentOf) => {
      const value = operand(several);
      return value.kind === "deferred"
        ? deferred(() => resultAt(contentOf(value), operand(position)))
        : resultAt(contentOf(value), operand(position));
    },
  };
  return [...building, reading];
}

function logicRows(isSound: boolean): Row[] {
  return [
    negationRow("!", goTruthiness),
    ...(isSound ? SOUND_LOGIC : PLAIN_LOGIC),
  ];
}

/** To a plain reader, `*license.Cloud` is false when the only write it sees is. That can't settle `known && *license.Cloud`. */
const PLAIN_LOGIC: readonly Row[] = [
  fallbackRow("&&", takesLeftWhenFalse(goTruthiness)),
  fallbackRow("||", goTruthiness),
];

/** A false from the sound reader is false in every run, so `open && false` is too, whatever `open` is. */
const SOUND_LOGIC: readonly Row[] = [
  booleanRow("&&", goTruthiness, false),
  booleanRow("||", goTruthiness, true),
];

function numberOf(value: Value): number | null {
  const settled = constantOf(force(value));
  return typeof settled === "number" ? settled : null;
}

/** `a - b` and `-a` over numbers the reader knows, which `x--` needs too. */
function minusRows(): Row[] {
  return [
    {
      kind: "operator",
      operator: "-",
      arity: 2,
      apply: ([a, b]) => {
        const left = numberOf(operand(a));
        const right = numberOf(operand(b));
        return left === null || right === null
          ? hole("value")
          : constant(left - right);
      },
    },
    {
      kind: "operator",
      operator: "-",
      arity: 1,
      apply: ([a]) => {
        const value = numberOf(operand(a));
        return value === null ? hole("value") : constant(-value);
      },
    },
  ];
}

function plusRow(add: (a: Value, b: Value) => Value): Row {
  return {
    kind: "operator",
    operator: "+",
    arity: 2,
    apply: ([a, b]) => add(operand(a), operand(b)),
  };
}

function callee(
  module: string,
  name: string,
  apply: (input: CallInput) => Value,
): Row {
  return {
    kind: "callee",
    origin: { module, name },
    apply: (input): CallOutput => ({ result: apply(input) }),
  };
}

/** An error made by the standard library's constructors, which is never `nil`. */
function newError(): Value {
  return record([], true);
}

/** `strconv.Itoa(n)` and `strconv.FormatInt(n, base)`: the digits of a number the reader knows, else a hole named after it. */
function digits(number: Value, base: Value | undefined): Value {
  const forced = force(number);
  const n = constantOf(forced);
  const radix = base === undefined ? 10 : constantOf(force(base));
  if (
    typeof n === "number" &&
    Number.isInteger(n) &&
    typeof radix === "number" &&
    radix >= 2 &&
    radix <= 36
  ) {
    return text(n.toString(radix));
  }
  return hole(forced.kind === "hole" ? forced.name : "value");
}

/** A conversion to a numeric type keeps a number, an integer type dropping the fraction. */
function numberConversion(integer: boolean): (input: CallInput) => Value {
  return ({ args }) => {
    const n = constantOf(force(operand(args[0])));
    if (typeof n !== "number") {
      return hole("value");
    }
    return constant(integer ? Math.trunc(n) : n);
  };
}

const INTEGER_TYPES = [
  "int",
  "int8",
  "int16",
  "int32",
  "int64",
  "uint",
  "uint8",
  "uint16",
  "uint32",
  "uint64",
  "uintptr",
  "byte",
  "rune",
];

/** `string(x)` keeps a string; a number would be a rune, which the reader leaves alone. */
function stringConversion({ args }: CallInput): Value {
  const value = force(operand(args[0]));
  return value.kind === "string" ? value : hole("value");
}

/**
 * `len(x)`: a string's bytes, or a slice's items when the reader knows
 * every one. A map literal stays an open record, since a key it doesn't
 * list reads as a zero value, so its length is never known.
 */
function lengthOf({ args, contentOf }: CallInput): Value {
  const value = contentOf(operand(args[0]));
  const literal = literalOf(value);
  if (literal !== null) {
    return constant(new TextEncoder().encode(literal).length);
  }
  if (constantOf(value) === null) {
    return constant(0);
  }
  if (
    value.kind !== "sequence" ||
    value.items.some((item) => item.presence !== "one")
  ) {
    return hole("value");
  }
  return constant(value.items.length);
}

/** A slice with more items after the old ones, or a list of unknown length when the old one is. */
function extendedBy(base: Value, items: readonly Item[]): Value {
  if (constantOf(base) === null) {
    return { kind: "sequence", items };
  }
  if (base.kind === "sequence") {
    return { kind: "sequence", items: [...base.items, ...items] };
  }
  return base.kind === "unbounded"
    ? unbounded(joinAll([base.element, ...items.map((item) => item.value)]))
    : hole("value");
}

/** `append(s, a, b)`: a new slice, since a name it isn't assigned back to keeps its old length. */
function appended({ args, contentOf }: CallInput): Value {
  const [base, ...items] = args;
  return extendedBy(
    contentOf(operand(base)),
    items.map((value) => ({ value, presence: "one" })),
  );
}

/** `append(s, t...)`, which the lowering writes as its own operator so a row knows the last argument is spread. */
export const APPEND_ALL = "(append all)";

function appendAllRow(): Row {
  return {
    kind: "operator",
    operator: APPEND_ALL,
    arity: 2,
    apply: ([base, more], contentOf) => {
      const added = contentOf(operand(more));
      return added.kind === "sequence"
        ? extendedBy(contentOf(operand(base)), added.items)
        : hole("value");
    },
  };
}

function builtinRows(): Row[] {
  return [
    callee(BUILTIN, "len", lengthOf),
    callee(BUILTIN, "append", appended),
    appendAllRow(),
  ];
}

function conversionRows(): Row[] {
  return [
    callee(BUILTIN, "string", stringConversion),
    ...INTEGER_TYPES.map((name) =>
      callee(BUILTIN, name, numberConversion(true)),
    ),
    callee(BUILTIN, "float32", numberConversion(false)),
    callee(BUILTIN, "float64", numberConversion(false)),
  ];
}

/** The library rows, with the joins exact over literals only for a sound reader. */
function libraryRows(sound: boolean): Row[] {
  return [
    callee("fmt", "Sprintf", ({ args }) =>
      sprintf(operand(args[0]), args.slice(1)),
    ),
    callee("fmt", "Errorf", newError),
    callee("errors", "New", newError),
    callee("strings", "Join", ({ args, contentOf }) =>
      joined(contentOf(operand(args[0])), operand(args[1]), STRINGS_ONLY),
    ),
    callee("path", "Join", ({ args }) => joinedPath(args, sound)),
    callee("path/filepath", "Join", ({ args }) => joinedPath(args, sound)),
    callee("net/url", "JoinPath", ({ args }) => joinedUrl(args, sound)),
    callee("strconv", "Itoa", ({ args }) =>
      digits(operand(args[0]), undefined),
    ),
    callee("strconv", "FormatInt", ({ args }) =>
      digits(operand(args[0]), operand(args[1])),
    ),
    ...conversionRows(),
    ...builtinRows(),
  ];
}

/** The library calls the rows read, none of which changes what its arguments refer to. */
const LIBRARY_CALLS = new Set(
  libraryRows(false).flatMap((row) =>
    row.kind === "callee" ? [`${row.origin.module}.${row.origin.name}`] : [],
  ),
);

/** Whether a call into a library is one the rows read, which leaves its arguments as they were. */
export function leavesArgumentsAlone(origin: Origin): boolean {
  return LIBRARY_CALLS.has(`${origin.module}.${origin.name}`);
}

export const goRows: readonly Row[] = [
  plusRow(goPlus),
  ...minusRows(),
  ...comparisonRows(),
  ...logicRows(false),
  ...resultRows(),
  ...libraryRows(false),
];

/**
 * The rows a sound evaluator uses. `+` reads two strings one after the
 * other only when one side is known to be a string, and a join with a
 * hole in it is a hole, since Go's rules for slashes could change the
 * text around the hole.
 */
export const goSoundRows: readonly Row[] = [
  plusRow(soundPlus),
  ...minusRows(),
  ...comparisonRows(),
  ...logicRows(true),
  ...resultRows(),
  ...libraryRows(true),
];
