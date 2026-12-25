/**
 * The patterns after `in` and `=>`: what one tests, and where each of its
 * names gets its value from.
 */

import { added, at, isTrue, not, written } from "@suss/resolution/body";

import { field } from "../ast.js";
import { type Making, partsOf } from "./making.js";
import { assign, elementAt, restOf, unknown } from "./targets.js";
import { isEqual } from "./tests.js";

import type { Expression, Literal, Step, Test } from "@suss/resolution/body";
import type { RbNode } from "../parser.js";

/** What a pattern says about a value. It fits when every test comes out true. */
export interface Fit {
  readonly tests: readonly Test[];
  /** The writes to its names. */
  readonly takes: readonly Step[];
}

/** Gives an expression for the same value each time somebody asks. */
type Value = () => Expression;

type FitsFor = (pattern: RbNode, value: Value, making: Making) => Fit;

const ANYTHING: Fit = { tests: [], takes: [] };

export function fitOf(pattern: RbNode, value: Value, making: Making): Fit {
  const read = FITS[pattern.type];
  return read === undefined
    ? { tests: [unclear(pattern, value)], takes: [] }
    : read(pattern, value, making);
}

/** One test for all of them, or null when there's nothing to test. */
export function allOf(node: RbNode, tests: readonly Test[]): Test | null {
  const [only] = tests;
  return tests.length > 1
    ? { kind: "every", ...at(node), tests }
    : (only ?? null);
}

/** A test that suss doesn't know the result of, such as how long a list is. */
const unclear = (pattern: RbNode, value: Value): Test =>
  isTrue(at(pattern), unknown(pattern, [value()]));

type Compares = (node: RbNode, of: Expression, pattern: Expression) => Test;

const isTheSame: Compares = (node, of, pattern) =>
  isEqual(at(node), of, pattern);

/** Whether the pattern says yes with `===`, as a class, a range and a regular expression do. */
const saysYes: Compares = (node, of, pattern) => ({
  kind: "fits",
  ...at(node),
  of,
  pattern,
});

const comparing =
  (compares: Compares): FitsFor =>
  (pattern, value, making) => ({
    tests: [compares(pattern, value(), making.withoutSteps(pattern))],
    takes: [],
  });

const equals = comparing(isTheSame);
const fits = comparing(saysYes);

const inBrackets: FitsFor = (pattern, value, making) => {
  const [inside] = partsOf(pattern);
  return inside === undefined ? ANYTHING : fitOf(inside, value, making);
};

/** `^status` compares with a value that's there already. */
const comparesWith: FitsFor = (pattern, value, making) => {
  const [inside] = partsOf(pattern);
  return inside === undefined ? ANYTHING : fits(inside, value, making);
};

const FITS: Readonly<Record<string, FitsFor>> = {
  identifier: (pattern, value, making) => take(pattern, value, making),
  as_pattern: (pattern, value, making) => {
    const [inside, name] = [field(pattern, "value"), field(pattern, "name")];
    return together([
      inside === null ? ANYTHING : fitOf(inside, value, making),
      name === null ? ANYTHING : take(name, value, making),
    ]);
  },
  alternative_pattern: anyOf,
  parenthesized_pattern: inBrackets,
  array_pattern: sequence,
  find_pattern: findIn,
  hash_pattern: mapping,
  variable_reference_pattern: comparesWith,
  expression_reference_pattern: comparesWith,

  constant: fits,
  scope_resolution: fits,
  range: fits,
  regex: fits,
  lambda: fits,

  character: equals,
  delimited_symbol: equals,
  false: equals,
  float: equals,
  integer: equals,
  nil: equals,
  simple_symbol: equals,
  string: equals,
  true: equals,
  unary: equals,
};

/**
 * The test of a `when`, which can have any expression after it. Ruby has one
 * meaning for `===`, and for a value written out it's the same as `==`.
 */
export function testOfWhen(
  pattern: RbNode,
  value: Value,
  making: Making,
): Test {
  const compares = FITS[pattern.type] === equals ? isTheSame : saysYes;
  return compares(pattern, value(), making.expression(pattern));
}

/** The name gets the value. */
function take(name: RbNode, value: Value, making: Making): Fit {
  return {
    tests: [],
    takes: making.steps(() => assign(name, value(), written(name), making)),
  };
}

const together = (all: readonly Fit[]): Fit => ({
  tests: all.flatMap(({ tests }) => tests),
  takes: all.flatMap(({ takes }) => takes),
});

/** `Paid | Refunded`. Only names that start with `_` can be in one of these, and nobody reads them. */
function anyOf(pattern: RbNode, value: Value, making: Making): Fit {
  const parts = partsOf(pattern);
  const all = parts.map((part) => fitOf(part, value, making));
  const takes = all.flatMap((one) => one.takes);
  if (all.some(({ tests }) => tests.length === 0)) {
    return { tests: [], takes };
  }
  return {
    tests: [
      {
        kind: "some",
        ...at(pattern),
        tests: all.map(
          ({ tests }, index) => allOf(parts[index] as RbNode, tests) as Test,
        ),
      },
    ],
    takes:
      takes.length === 0
        ? []
        : [{ kind: "unknown", ...added(pattern), steps: takes }],
  };
}

/** `Refund` in `Refund(amount:)`. */
function classIn(pattern: RbNode, value: Value, making: Making): Fit {
  const name = field(pattern, "class");
  return name === null ? ANYTHING : fits(name, value, making);
}

const partsAfterClass = (pattern: RbNode): RbNode[] => {
  const name = field(pattern, "class");
  return partsOf(pattern).filter(({ id }) => id !== name?.id);
};

/** `[first, *rest, last]` */
function sequence(pattern: RbNode, value: Value, making: Making): Fit {
  const parts = partsAfterClass(pattern);
  const starred = parts.findIndex(({ type }) => type === "splat_parameter");
  return together([
    classIn(pattern, value, making),
    { tests: [unclear(pattern, value)], takes: [] },
    ...parts.map((part, index) => {
      if (index === starred) {
        const name = field(part, "name");
        const rest = (): Expression =>
          restOf(part, value(), index, parts.length - index - 1);
        return name === null ? ANYTHING : take(name, rest, making);
      }
      const place =
        starred === -1 || index < starred ? index : index - parts.length;
      return fitOf(part, () => elementAt(part, value(), place), making);
    }),
  ]);
}

/** `[*, { id: 3 } => row, *]`. Nothing in the source says which element it is. */
function findIn(pattern: RbNode, value: Value, making: Making): Fit {
  const inside = partsAfterClass(pattern).map((part) => {
    const one = part.type === "splat_parameter" ? field(part, "name") : part;
    return one === null
      ? ANYTHING
      : fitOf(one, () => unknown(part, [value()]), making);
  });
  return together([
    classIn(pattern, value, making),
    { tests: [unclear(pattern, value)], takes: [] },
    ...inside,
  ]);
}

/** `{ status: 400.. => code, **rest }` */
function mapping(pattern: RbNode, value: Value, making: Making): Fit {
  const parts = partsAfterClass(pattern);
  const pairs = parts.filter(({ type }) => type === "keyword_pattern");
  const entries = pairs.map((pair): Fit => {
    const key = field(pair, "key") ?? pair;
    const inside = field(pair, "value");
    const element = (): Expression => ({
      kind: "element",
      ...at(key),
      object: value(),
      index: keyIn(key, making),
    });
    const hasKey: Test = {
      kind: "hasKey",
      ...at(key),
      of: value(),
      key: keyIn(key, making),
    };
    return together([
      { tests: [hasKey], takes: [] },
      inside === null
        ? take(key, element, making)
        : fitOf(inside, element, making),
    ]);
  });
  const splat = parts.find(({ type }) => type === "hash_splat_parameter");
  const rest = splat === undefined ? null : field(splat, "name");
  const others = (): Expression => ({
    kind: "rest",
    ...at(splat ?? pattern),
    of: value(),
    without: {
      keys: pairs.map((pair) => keyIn(field(pair, "key") ?? pair, making)),
    },
  });
  const hasNoOthers = parts.some(({ type }) => type === "hash_splat_nil");
  return together([
    classIn(pattern, value, making),
    ...entries,
    hasNoOthers
      ? { tests: [not(at(pattern), unclear(pattern, value))], takes: [] }
      : ANYTHING,
    rest === null ? ANYTHING : take(rest, others, making),
  ]);
}

/** `id:` and `"id":` are both a symbol. */
export function keyIn(key: RbNode, making: Making): Expression {
  if (key.type === "hash_key_symbol") {
    return symbol(key, key.text);
  }
  const value = making.withoutSteps(key);
  return value.kind === "literal" || value.kind === "template"
    ? { ...value, is: "symbol" }
    : value;
}

export const symbol = (node: RbNode, text: string): Literal => ({
  kind: "literal",
  ...at(node),
  is: "symbol",
  text,
});
