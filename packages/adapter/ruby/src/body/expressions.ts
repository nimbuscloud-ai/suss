/**
 * What each Ruby expression without a branch in it is in a body. An `if`,
 * a loop and the others that make steps of their own are statements here,
 * also when somebody uses their value.
 */

import { at, testValue } from "@suss/resolution/body";

import { allChildren, field } from "../ast.js";
import { callOf, superWithTheSame, yieldOf } from "./calls.js";
import { functionValue, nameRead } from "./functions.js";
import { type Making, nil, partsOf } from "./making.js";
import { listOf, recordOf } from "./records.js";
import {
  constantIn,
  fieldOf,
  globalRead,
  selfAt,
  targetOf,
  unknown,
} from "./targets.js";
import { testIn } from "./tests.js";
import { chained, character, heredoc, literal, textOf } from "./texts.js";

import type { Expression } from "@suss/resolution/body";
import type { RbNode } from "../parser.js";
import type { KINDS, UNREAD_KINDS } from "./kinds.js";

type Kind = (typeof KINDS)["expressions"][number] | keyof typeof UNREAD_KINDS;

type ReadsExpression = (node: RbNode, making: Making) => Expression;

/** Any other syntax makes steps, or is part of an expression, as a pair of a hash is. */
export const isExpression = ({ type }: RbNode): boolean => type in EXPRESSIONS;

export function expressionOf(node: RbNode, making: Making): Expression {
  const test = testIn(node, making);
  return test === null
    ? EXPRESSIONS[node.type as Kind](node, making)
    : testValue(test);
}

const unread: ReadsExpression = (node) => unknown(node);

const list: ReadsExpression = (node, making) =>
  listOf(node, partsOf(node), making);

const EXPRESSIONS: Readonly<Record<Kind, ReadsExpression>> = {
  identifier: nameRead,
  constant: nameRead,
  scope_resolution: constantIn,
  self: selfAt,
  instance_variable: fieldOf,
  class_variable: fieldOf,
  global_variable: globalRead,
  // What they are depends on where the file is and how Ruby was started.
  encoding: unread,
  file: unread,
  line: unread,

  element_reference: (node, making) =>
    field(node, "block") === null
      ? (targetOf(node, making) as Expression)
      : callOf(node, making),

  string: (node, making) => textOf(node, "text", making),
  chained_string: chained,
  heredoc_beginning: heredoc,
  character,
  simple_symbol: (node) => literal(node, "symbol", node.text.slice(1)),
  delimited_symbol: (node, making) => textOf(node, "symbol", making),
  regex: (node, making) => textOf(node, "pattern", making),
  subshell: (node, making) => unknown(node, [textOf(node, "text", making)]),
  integer: number,
  float: (node) =>
    literal(node, "number", String(Number(node.text.replaceAll("_", "")))),
  true: (node) => literal(node, "boolean", "true"),
  false: (node) => literal(node, "boolean", "false"),
  nil,

  array: list,
  right_assignment_list: list,
  string_array: (node, making) => words(node, "text", making),
  symbol_array: (node, making) => words(node, "symbol", making),
  hash: (node, making) => recordOf(node, partsOf(node), making),
  range,

  binary,
  unary,
  call: (node, making) => callOf(node, making),
  super: superWithTheSame,
  yield: yieldOf,
  lambda: (node, making) => functionValue(node, making),

  complex: unread,
  rational: unread,
  // Its statements see what the variables have at the end of the program.
  end_block: (node, making) => unknown(node, [functionValue(node, making)]),
};

/** `017` is 15, and `0d10` is 10. */
function number(node: RbNode): Expression {
  const digits = node.text.replaceAll("_", "").toLowerCase();
  const written = /^0\d/.test(digits)
    ? `0o${digits.slice(1)}`
    : digits.replace(/^0d/, "");
  return literal(node, "number", BigInt(written).toString());
}

/** `%w[paid open]` and `%i[paid open]` */
function words(
  node: RbNode,
  is: "text" | "symbol",
  making: Making,
): Expression {
  return {
    kind: "list",
    ...at(node),
    is: "list",
    items: making.eachInOrder(
      partsOf(node).map((word) => () => textOf(word, is, making)),
    ),
  };
}

/** `200...300`, where an end nobody wrote is `nil`. */
function range(node: RbNode, making: Making): Expression {
  const leavesOutTheEnd = allChildren(node).some(({ type }) => type === "...");
  return {
    kind: "operator",
    ...at(node),
    operator: leavesOutTheEnd ? "..." : "..",
    operands: making.eachInOrder(
      [field(node, "begin"), field(node, "end")].map(
        (end) => () => (end === null ? nil(node) : making.expression(end)),
      ),
    ),
  };
}

function binary(node: RbNode, making: Making): Expression {
  return {
    kind: "operator",
    ...at(node),
    operator: field(node, "operator")?.text ?? "",
    operands: making.inOrder(partsOf(node)),
  };
}

function unary(node: RbNode, making: Making): Expression {
  const written = field(node, "operator")?.text ?? "";
  // It doesn't run what it asks about.
  if (written === "defined?") {
    return unknown(node);
  }
  const [value] = making.inOrder(partsOf(node));
  if (value === undefined) {
    return unknown(node);
  }
  return written === "-" && value.kind === "literal" && value.is === "number"
    ? literal(node, "number", `-${value.text}`)
    : { kind: "operator", ...at(node), operator: written, operands: [value] };
}
