/** Small expressions that several parts of a body make, each at the place of its syntax. */

import { ts } from "ts-morph";

import type {
  Element,
  Expression,
  Literal,
  Member,
  Spread,
  UnknownExpression,
} from "@suss/resolution/body";
import type { Making } from "./making.js";

export const literal = (
  node: ts.Node,
  making: Making,
  is: Literal["is"],
  text: string,
): Literal => ({ kind: "literal", ...making.at(node), is, text });

export const undefinedAt = (node: ts.Node, making: Making): Literal =>
  literal(node, making, "undefined", "undefined");

export const unknown = (
  node: ts.Node,
  making: Making,
  parts: readonly Expression[] = [],
): UnknownExpression => ({ kind: "unknown", ...making.at(node), parts });

/** `row.total` */
export const accessOf = (
  node: ts.PropertyAccessExpression,
  object: Expression,
  making: Making,
): Member => ({
  kind: "member",
  ...making.at(node),
  object,
  name: node.name.text,
});

/** `rows[at]` */
export const elementAt = (
  node: ts.Node,
  object: Expression,
  index: Expression,
  making: Making,
): Element => ({ kind: "element", ...making.at(node), object, index });

export const operator = (
  node: ts.Node,
  name: string,
  operands: readonly Expression[],
  making: Making,
): Expression => ({
  kind: "operator",
  ...making.at(node),
  operator: name,
  operands,
});

export const spreadOf = (
  node: ts.Node,
  value: Expression,
  making: Making,
): Spread => ({ kind: "spread", ...making.at(node), value });

export const withoutSpread = (node: ts.Expression): ts.Expression =>
  ts.isSpreadElement(node) ? node.expression : node;
