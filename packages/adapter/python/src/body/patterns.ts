/**
 * The patterns of a `case`: which names one gives a value, what it tests,
 * and where each name gets its value from.
 */

import { added, at, isTrue, written } from "@suss/resolution/body";

import { allChildren, fields } from "../ast.js";
import { hasWord, type Making, partsOf } from "./making.js";
import { assign, elementAt, restOf, unknown } from "./targets.js";
import { isEqual, isSame } from "./tests.js";

import type { Expression, Step, Test } from "@suss/resolution/body";
import type { PyNode } from "../parser.js";

// ---------------------------------------------------------------------------
// The names a pattern gives a value
// ---------------------------------------------------------------------------

/** The names a `case` pattern gives a value. `Color.RED` and the class in `Point(x=x)` are read. */
export function namesBoundBy(pattern: PyNode): PyNode[] {
  if (pattern.type === "identifier") {
    return [pattern];
  }
  if (pattern.type === "dotted_name") {
    return isCapture(pattern) ? partsOf(pattern) : [];
  }
  const parts = partsOf(pattern);
  return (
    STARTS_WITH_A_READ.has(pattern.type) ? parts.slice(1) : parts
  ).flatMap((part) =>
    part.type === "identifier" && !BINDS_ITS_NAME.has(pattern.type)
      ? []
      : namesBoundBy(part),
  );
}

const isCapture = (pattern: PyNode): boolean =>
  pattern.type === "dotted_name" && partsOf(pattern).length === 1;

/** Patterns whose first part is a class or a field, `Point(...)` and `x=...`. */
const STARTS_WITH_A_READ: ReadonlySet<string> = new Set([
  "class_pattern",
  "keyword_pattern",
]);

/** Patterns that write a bare name: `*rest`, `**rest`, `... as found` and `x=found`. */
const BINDS_ITS_NAME: ReadonlySet<string> = new Set([
  "splat_pattern",
  "as_pattern",
  "keyword_pattern",
]);

// ---------------------------------------------------------------------------
// What a pattern tests and takes
// ---------------------------------------------------------------------------

/** What a pattern says about a value. It fits when every test comes out true. */
export interface Fit {
  readonly tests: readonly Test[];
  /** The writes to its names. */
  readonly takes: readonly Step[];
}

/** Gives an expression for the same value each time somebody asks. */
type Value = () => Expression;

type FitsFor = (pattern: PyNode, value: Value, making: Making) => Fit;

const ANYTHING: Fit = { tests: [], takes: [] };

export function fitOf(pattern: PyNode, value: Value, making: Making): Fit {
  const read = FITS[pattern.type];
  return read === undefined
    ? { tests: [isTrue(at(pattern), unknown(pattern, [value()]))], takes: [] }
    : read(pattern, value, making);
}

/** One test for all of them, or null when there's nothing to test. */
export function allOf(node: PyNode, tests: readonly Test[]): Test | null {
  const [only] = tests;
  return tests.length > 1
    ? { kind: "every", ...at(node), tests }
    : (only ?? null);
}

const equals: FitsFor = (pattern, value, making) => ({
  tests: [isEqual(at(pattern), value(), making.expression(pattern))],
  takes: [],
});

const isTheSame: FitsFor = (pattern, value, making) => ({
  tests: [isSame(at(pattern), value(), making.expression(pattern))],
  takes: [],
});

const FITS: Readonly<Record<string, FitsFor>> = {
  // `_` has no parts.
  case_pattern: (pattern, value, making) => {
    const [inside] = partsOf(pattern);
    return inside === undefined ? ANYTHING : fitOf(inside, value, making);
  },

  // `found`, or `Color.RED`.
  dotted_name: (pattern, value, making) =>
    isCapture(pattern)
      ? take(pattern, partsOf(pattern)[0], value, making)
      : {
          tests: [isEqual(at(pattern), value(), dotted(pattern, making))],
          takes: [],
        },

  as_pattern: (pattern, value, making) => {
    const [inside, name] = partsOf(pattern);
    const fit = inside === undefined ? ANYTHING : fitOf(inside, value, making);
    return together([fit, take(pattern, name, value, making)]);
  },

  union_pattern: anyOf,
  list_pattern: sequence,
  tuple_pattern: (pattern, value, making) => {
    const [only, ...others] = partsOf(pattern);
    const isInBrackets =
      only !== undefined && others.length === 0 && !pattern.text.includes(",");
    return isInBrackets
      ? fitOf(only, value, making)
      : sequence(pattern, value, making);
  },
  dict_pattern: mapping,
  class_pattern: classWith,

  string: equals,
  concatenated_string: equals,
  integer: equalsNumber,
  float: equalsNumber,
  none: isTheSame,
  true: isTheSame,
  false: isTheSame,
};

/** The name gets the value. */
function take(
  pattern: PyNode,
  name: PyNode | undefined,
  value: Value,
  making: Making,
): Fit {
  return name === undefined
    ? ANYTHING
    : {
        tests: [],
        takes: making.steps(() =>
          assign(name, value(), written(pattern), making),
        ),
      };
}

const together = (fits: readonly Fit[]): Fit => ({
  tests: fits.flatMap(({ tests }) => tests),
  takes: fits.flatMap(({ takes }) => takes),
});

/** `Refund(amount=a) | Chargeback(amount=a)`. Which one fits decides where `a` is from. */
function anyOf(pattern: PyNode, value: Value, making: Making): Fit {
  // The `_` of `Refund() | _` has no node of its own that partsOf gives.
  if (hasWord(pattern, "_")) {
    return ANYTHING;
  }
  const parts = partsOf(pattern);
  const fits = parts.map((part) => fitOf(part, value, making));
  if (fits.some(({ tests }) => tests.length === 0)) {
    return together(fits.filter(({ tests }) => tests.length === 0));
  }
  const tests = parts.map((part) => testAgain(part, value, making));
  const takes = fits.reduceRight<readonly Step[]>(
    (otherwise, { takes }, index) =>
      takes.length + otherwise.length === 0
        ? []
        : [
            {
              kind: "if",
              ...added(pattern),
              test: tests[index] as Test,
              steps: takes,
              otherwise,
            },
          ],
    [],
  );
  return {
    tests: [
      {
        kind: "some",
        ...at(pattern),
        tests: fits.map(
          (fit, index) => allOf(parts[index] as PyNode, fit.tests) as Test,
        ),
      },
    ],
    takes,
  };
}

/** The test of a pattern as objects of its own, since a body can't have one object in two places. */
const testAgain = (part: PyNode, value: Value, making: Making): Test | null =>
  allOf(part, fitOf(part, value, making).tests);

/** `[first, *rest, last]` */
function sequence(pattern: PyNode, value: Value, making: Making): Fit {
  return fitOfSequence(pattern, partsOf(pattern), value, making);
}

/** Nothing in a body asks for the length of a value, so that part of the test is unknown. */
export function fitOfSequence(
  pattern: PyNode,
  parts: readonly PyNode[],
  value: Value,
  making: Making,
): Fit {
  const starred = parts.findIndex((part) => splatIn(part) !== null);
  const isSequence: Fit = {
    tests: [isTrue(at(pattern), unknown(pattern, [value()]))],
    takes: [],
  };
  const elements = parts.map((part, index) => {
    const [name] = partsOf(splatIn(part));
    if (index === starred) {
      const rest = (): Expression =>
        restOf(part, value(), index, parts.length - index - 1);
      return take(part, name, rest, making);
    }
    const place =
      starred === -1 || index < starred ? index : index - parts.length;
    return fitOf(part, () => elementAt(part, value(), place), making);
  });
  return together([isSequence, ...elements]);
}

/** `*rest`, with or without a `case_pattern` around it. */
function splatIn(part: PyNode): PyNode | null {
  if (part.type === "splat_pattern") {
    return part;
  }
  const [inside] = part.type === "case_pattern" ? partsOf(part) : [];
  return inside?.type === "splat_pattern" ? inside : null;
}

/** `{"type": "paid", **rest}` */
function mapping(pattern: PyNode, value: Value, making: Making): Fit {
  const keys = fields(pattern, "key");
  const values = fields(pattern, "value");
  const isMapping: Fit = {
    tests: [isTrue(at(pattern), unknown(pattern, [value()]))],
    takes: [],
  };
  const entries = keys.map((key, index): Fit => {
    const place = at(key);
    const hasKey: Test = {
      kind: "hasKey",
      ...place,
      of: value(),
      key: keyIn(key, making),
    };
    const element = (): Expression => ({
      kind: "element",
      ...at(key),
      object: value(),
      index: keyIn(key, making),
    });
    const inside = values[index];
    const fit =
      inside === undefined ? ANYTHING : fitOf(inside, element, making);
    return together([{ tests: [hasKey], takes: [] }, fit]);
  });
  const splat = partsOf(pattern).find(({ type }) => type === "splat_pattern");
  const rest = (): Expression => ({
    kind: "rest",
    ...at(pattern),
    of: value(),
    without: { keys: keys.map((key) => keyIn(key, making)) },
  });
  return together([
    isMapping,
    ...entries,
    ...(splat === undefined
      ? []
      : [take(splat, partsOf(splat)[0], rest, making)]),
  ]);
}

const keyIn = (key: PyNode, making: Making): Expression =>
  key.type === "dotted_name" ? dotted(key, making) : making.expression(key);

/** The builtin classes for which `str(name)` gives the value itself. */
const GIVES_ITSELF: ReadonlySet<string> = new Set([
  "bool",
  "bytearray",
  "bytes",
  "dict",
  "float",
  "frozenset",
  "int",
  "list",
  "set",
  "str",
  "tuple",
]);

/** `Point(0, y=found)`. The class says in `__match_args__` which field a place is. */
function classWith(pattern: PyNode, value: Value, making: Making): Fit {
  const [name, ...parts] = partsOf(pattern);
  if (name === undefined) {
    return ANYTHING;
  }
  const isA: Test = {
    kind: "isA",
    ...at(pattern),
    of: value(),
    classes: [dotted(name, making)],
  };
  const inside = parts.map((part): Fit => {
    const [keyword] = part.type === "case_pattern" ? partsOf(part) : [part];
    if (keyword?.type !== "keyword_pattern") {
      const itself = GIVES_ITSELF.has(name.text);
      return fitOf(
        part,
        () => (itself ? value() : unknown(part, [value()])),
        making,
      );
    }
    const [member, fits] = partsOf(keyword);
    if (member === undefined || fits === undefined) {
      return ANYTHING;
    }
    const read = (): Expression => ({
      kind: "member",
      ...at(member),
      object: value(),
      name: member.text,
    });
    return fits.type === "identifier"
      ? take(keyword, fits, read, making)
      : fitOf(fits, read, making);
  });
  return together([{ tests: [isA], takes: [] }, ...inside]);
}

/** `http.HTTPStatus.OK` */
function dotted(name: PyNode, making: Making): Expression {
  const [first, ...members] = partsOf(name);
  return members.reduce<Expression>(
    (object, member) => ({
      kind: "member",
      ...at(member),
      object,
      name: member.text,
    }),
    first === undefined ? unknown(name) : making.expression(first),
  );
}

/** `-1`, whose minus is a word beside the number in the grammar. */
function equalsNumber(pattern: PyNode, value: Value, making: Making): Fit {
  const number = making.expression(pattern);
  const beside = pattern.parent === null ? [] : allChildren(pattern.parent);
  const before = beside[beside.findIndex(({ id }) => id === pattern.id) - 1];
  const isNegative = before?.type === "-" && number.kind === "literal";
  const to = isNegative ? { ...number, text: `-${number.text}` } : number;
  return { tests: [isEqual(at(pattern), value(), to)], takes: [] };
}
