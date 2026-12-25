/**
 * What decides a branch in Ruby, as the few tests a body can have.
 * Whatever isn't one of them is a test for a true value.
 */

import { at, isTrue, not } from "@suss/resolution/body";

import { field } from "../ast.js";
import { type Making, partsOf } from "./making.js";
import { BLOCK_GIVEN, ownerOf } from "./scopes.js";

import type { Expression, Place, Test } from "@suss/resolution/body";
import type { RbNode } from "../parser.js";

type ReadsTest = (node: RbNode, making: Making) => Test | null;

export function testOf(node: RbNode, making: Making): Test {
  return testIn(node, making) ?? isTrue(at(node), making.expression(node));
}

/** The test some syntax is, or null when it's any other expression. */
export const testIn = (node: RbNode, making: Making): Test | null =>
  TESTS[node.type]?.(node, making) ?? null;

const TESTS: Readonly<Record<string, ReadsTest>> = {
  parenthesized_statements: (node, making) => {
    const [only, ...others] = partsOf(node);
    return only === undefined || others.length > 0
      ? null
      : testIn(only, making);
  },
  unary: (node, making) => {
    const operand = field(node, "operand");
    const isNegated = NEGATES.has(field(node, "operator")?.text ?? "");
    return isNegated && operand !== null
      ? not(at(node), making.test(operand))
      : null;
  },
  binary: (node, making) => {
    const operator = field(node, "operator")?.text ?? "";
    const [left, right] = [field(node, "left"), field(node, "right")];
    if (left === null || right === null) {
      return null;
    }
    const joins = JOINS[operator];
    if (joins !== undefined) {
      return making.bothTests(joins, at(node), making.test(left), () =>
        making.test(right),
      );
    }
    const compare = COMPARISONS[operator];
    if (compare === undefined) {
      return null;
    }
    const [of, to] = making.inOrder([left, right]);
    return compare(at(node), of as Expression, to as Expression);
  },
  call: askedOf,
};

const NEGATES: ReadonlySet<string> = new Set(["!", "not"]);

export const JOINS: Readonly<Record<string, "every" | "some">> = {
  "&&": "every",
  and: "every",
  "||": "some",
  or: "some",
};

// ---------------------------------------------------------------------------
// Comparisons
// ---------------------------------------------------------------------------

type Compared = (place: Place, of: Expression, to: Expression) => Test;

const ordered =
  (operator: "<" | "<=" | ">" | ">="): Compared =>
  (place, of, to) => ({ kind: "compare", ...place, operator, of, to });

const COMPARISONS: Readonly<Record<string, Compared>> = {
  "==": isEqual,
  "!=": (place, of, to) => not(place, isEqual(place, of, to)),
  // The pattern is on the left, as in `(200..299) === status`.
  "===": (place, pattern, of) => ({ kind: "fits", ...place, of, pattern }),
  "<": ordered("<"),
  "<=": ordered("<="),
  ">": ordered(">"),
  ">=": ordered(">="),
};

export function isEqual(place: Place, of: Expression, to: Expression): Test {
  return to.kind === "literal" && to.is === "nothing"
    ? { kind: "isNothing", ...place, of }
    : { kind: "isEqual", ...place, of, to };
}

// ---------------------------------------------------------------------------
// Methods that every object has
// ---------------------------------------------------------------------------

/** The tests that are a method in Ruby, by its name and how many arguments it takes. */
const ASKS: Readonly<
  Record<
    string,
    {
      readonly takes: number;
      readonly test: (
        place: Place,
        of: Expression,
        args: readonly Expression[],
      ) => Test;
    }
  >
> = {
  "nil?": {
    takes: 0,
    test: (place, of) => ({ kind: "isNothing", ...place, of }),
  },
  "empty?": {
    takes: 0,
    test: (place, of) => ({ kind: "isEmpty", ...place, of }),
  },
  "is_a?": { takes: 1, test: isA },
  "kind_of?": { takes: 1, test: isA },
  "key?": { takes: 1, test: hasKey },
  "has_key?": { takes: 1, test: hasKey },
};

function isA(
  place: Place,
  of: Expression,
  classes: readonly Expression[],
): Test {
  return { kind: "isA", ...place, of, classes };
}

function hasKey(
  place: Place,
  of: Expression,
  [key]: readonly Expression[],
): Test {
  return { kind: "hasKey", ...place, of, key: key as Expression };
}

/** `user.nil?` and the like. `user&.nil?` gives `nil` for `nil`, so it isn't one. */
function askedOf(node: RbNode, making: Making): Test | null {
  const receiver = field(node, "receiver");
  const method = field(node, "method")?.text ?? "";
  if (receiver === null) {
    return method === BLOCK_GIVEN ? isBlockGiven(node, making) : null;
  }

  if (field(node, "block") !== null || isSafe(node)) {
    return null;
  }
  const args = partsOf(field(node, "arguments"));
  if (args.some(({ type }) => NOT_ONE_VALUE.has(type))) {
    return null;
  }
  if (method === "include?" && args.length === 1) {
    return isOneOf(node, receiver, args[0] as RbNode, making);
  }
  const asks = Object.hasOwn(ASKS, method) ? ASKS[method] : undefined;
  if (asks === undefined || asks.takes !== args.length) {
    return null;
  }
  const [of, ...values] = making.inOrder([receiver, ...args]);
  return asks.test(at(node), of as Expression, values);
}

/** `[200, 201].include?(status)`, when the values are written out. */
function isOneOf(
  node: RbNode,
  list: RbNode,
  asked: RbNode,
  making: Making,
): Test | null {
  const listed = partsOf(list);
  if (
    list.type !== "array" ||
    listed.some(({ type }) => NOT_ONE_VALUE.has(type))
  ) {
    return null;
  }
  const values = making.inOrder([...listed, asked]);
  const of = values.pop() as Expression;
  return { kind: "isOneOf", ...at(node), of, values };
}

/** What can be in a list of arguments or elements besides one value. */
const NOT_ONE_VALUE: ReadonlySet<string> = new Set([
  "pair",
  "splat_argument",
  "hash_splat_argument",
  "block_argument",
  "forward_argument",
]);

/** `user&.name` */
export const isSafe = (call: RbNode): boolean =>
  field(call, "operator")?.text === "&.";

/** Outside of a method nobody passes a block. */
function isBlockGiven(node: RbNode, { scope }: Making): Test | null {
  const { blockPassed } = ownerOf(scope);
  return blockPassed === null
    ? null
    : not(at(node), { kind: "isLeftOut", ...at(node), of: blockPassed });
}
