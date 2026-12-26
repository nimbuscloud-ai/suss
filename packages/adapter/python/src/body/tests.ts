/**
 * What decides a branch in Python, as the few tests a body can have.
 * Whatever isn't one of them is a test for a true value.
 */

import { at, isTrue, not } from "@suss/resolution/body";

import { field, fields } from "../ast.js";
import { type Making, partsOf } from "./making.js";
import { anyPartOf } from "./targets.js";

import type { Expression, Place, Test } from "@suss/resolution/body";
import type { PyNode } from "../parser.js";

export function testOf(node: PyNode, making: Making): Test {
  return (
    TESTS[node.type]?.(node, making) ??
    isTrue(at(node), making.expression(node))
  );
}

/** Null when the syntax is no test after all, as a call of something other than `isinstance` is none. */
const TESTS: Readonly<
  Record<string, (node: PyNode, making: Making) => Test | null>
> = {
  parenthesized_expression: (node, making) => {
    const [inside] = partsOf(node);
    return inside === undefined ? null : making.test(inside);
  },
  not_operator: (node, making) => {
    const argument = field(node, "argument");
    return argument === null
      ? unclear(node, making)
      : not(at(node), making.test(argument));
  },
  boolean_operator: (node, making) => {
    const left = field(node, "left");
    const right = field(node, "right");
    return left === null || right === null
      ? unclear(node, making)
      : making.bothTests(
          field(node, "operator")?.text === "and" ? "every" : "some",
          at(node),
          making.test(left),
          () => making.test(right),
        );
  },
  comparison_operator: comparison,
  call: isInstance,
};

/** A test with a part missing. */
const unclear = (node: PyNode, making: Making): Test =>
  isTrue(at(node), anyPartOf(node, making));

// ---------------------------------------------------------------------------
// Comparisons
// ---------------------------------------------------------------------------

function comparison(node: PyNode, making: Making): Test {
  const operators = fields(node, "operators").map(({ type }) => type);
  const [first, second, ...others] = partsOf(node);
  const [operator, ...later] = operators;
  if (
    first === undefined ||
    second === undefined ||
    operator === undefined ||
    later.length !== others.length
  ) {
    return unclear(node, making);
  }
  return others.length === 0
    ? compared(node, operator, first, second, making)
    : comparedInTurn(node, operators, [first, second, ...others], making);
}

/** `a < b < c` reads `b` once, and `c` only when `a < b`. */
function comparedInTurn(
  node: PyNode,
  operators: readonly string[],
  operands: readonly PyNode[],
  making: Making,
): Test {
  /** The test of the operator at `index`, with those after it. */
  const from = (index: number, left: Expression): Test => {
    const isLast = index === operators.length - 1;
    const value = making.expression(operands[index + 1] as PyNode);
    const right = isLast ? () => value : making.readable(value);
    const test = compareValues(node, operators[index] as string, left, right());
    return isLast
      ? test
      : making.bothTests("every", at(node), test, () =>
          from(index + 1, right()),
        );
  };
  return from(0, making.kept(making.expression(operands[0] as PyNode)));
}

/** `status in (200, 201)` is a test against the values that are written there. */
function compared(
  node: PyNode,
  operator: string,
  left: PyNode,
  right: PyNode,
  making: Making,
): Test {
  const isIn = operator === "in" || operator === "not in";
  if (isIn && isWrittenOut(right)) {
    const [of, ...values] = making.inOrder([left, ...partsOf(right)]);
    const isOneOf: Test = {
      kind: "isOneOf",
      ...at(node),
      of: of as Expression,
      values,
    };
    return operator === "in" ? isOneOf : not(at(node), isOneOf);
  }
  const [of, to] = making.inOrder([left, right]);
  return compareValues(node, operator, of as Expression, to as Expression);
}

const LISTS: ReadonlySet<string> = new Set(["tuple", "list", "set"]);

/** Whether a list has all its elements in the source, with no `*more` among them. */
const isWrittenOut = (list: PyNode): boolean =>
  LISTS.has(list.type) &&
  partsOf(list).every(({ type }) => type !== "list_splat");

type Compared = (place: Place, of: Expression, to: Expression) => Test;

const COMPARISONS: Readonly<Record<string, Compared>> = {
  "==": isEqual,
  is: isSame,
  in: (place, of, collection) => ({ kind: "isIn", ...place, of, collection }),
  "<": ordered("<"),
  "<=": ordered("<="),
  ">": ordered(">"),
  ">=": ordered(">="),
};

/** The operators that are another one turned round. */
const TURNED_ROUND: Readonly<Record<string, string>> = {
  "!=": "==",
  "<>": "==",
  "is not": "is",
  "not in": "in",
};

function compareValues(
  node: PyNode,
  operator: string,
  of: Expression,
  to: Expression,
): Test {
  const turned = TURNED_ROUND[operator];
  const compare = COMPARISONS[turned ?? operator] ?? operatorTest(operator);
  const test = compare(at(node), of, to);
  return turned === undefined ? test : not(at(node), test);
}

function ordered(operator: "<" | "<=" | ">" | ">="): Compared {
  return (place, of, to) => ({ kind: "compare", ...place, operator, of, to });
}

export function isEqual(place: Place, of: Expression, to: Expression): Test {
  return isNothingWritten(to)
    ? { kind: "isNothing", ...place, of }
    : { kind: "isEqual", ...place, of, to };
}

/** `x is y` asks for the same object, which only has a test of its own for `None`. */
export function isSame(place: Place, of: Expression, to: Expression): Test {
  return isNothingWritten(to)
    ? { kind: "isNothing", ...place, of }
    : operatorTest("is")(place, of, to);
}

function operatorTest(operator: string): Compared {
  return (place, of, to) => ({
    kind: "isTrue",
    ...place,
    of: { kind: "operator", ...place, operator, operands: [of, to] },
  });
}

const isNothingWritten = (value: Expression): boolean =>
  value.kind === "literal" && value.is === "nothing";

// ---------------------------------------------------------------------------
// Classes
// ---------------------------------------------------------------------------

function isInstance(node: PyNode, making: Making): Test | null {
  const [value, classes, ...more] = partsOf(field(node, "arguments"));
  if (
    !isBuiltin(field(node, "function"), "isinstance", making) ||
    value === undefined ||
    classes === undefined ||
    more.length > 0
  ) {
    return null;
  }
  const [of, ...listed] = making.inOrder([
    value,
    ...(isWrittenOut(classes) ? partsOf(classes) : [classes]),
  ]);
  return { kind: "isA", ...at(node), of: of as Expression, classes: listed };
}

/** Whether a node reads the builtin of this name, which nothing in the file declares again. */
export function isBuiltin(
  node: PyNode | null,
  name: string,
  { file, scope }: Making,
): boolean {
  return (
    node?.type === "identifier" &&
    node.text === name &&
    file.variableOf(name, scope).declaredBy === "outside"
  );
}
