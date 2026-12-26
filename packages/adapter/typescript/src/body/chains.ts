/**
 * `order?.customer.name` and `row.save?.(id)`. When the object before a
 * `?.` isn't there, nothing after it in the chain runs.
 */

import { ts } from "ts-morph";

import { callOf } from "./calls.js";
import { accessOf, elementAt } from "./members.js";
import { withoutTypes } from "./syntax.js";
import { copyOf, isPath, isThere } from "./targets.js";

import type { Expression, Test } from "@suss/resolution/body";
import type { Making } from "./making.js";

type Link =
  | ts.CallExpression
  | ts.PropertyAccessExpression
  | ts.ElementAccessExpression;

/** Whether a node is part of a chain with a `?.` before it or in it. */
export const isChain = (node: ts.Expression): node is Link =>
  ts.isOptionalChain(node) && !ts.isNonNullExpression(node);

/**
 * Goes through a chain from its start. `last` gets the value at the end of
 * it, and `ifThere` decides what becomes of the rest after each `?.`.
 */
export function throughChain<Made>(
  node: ts.Expression,
  making: Making,
  last: (value: Expression) => Made,
  ifThere: (test: Test, rest: () => Made) => Made,
): Made {
  const from = (at: ts.Expression, then: (value: Expression) => Made): Made => {
    const link = ts.isNonNullExpression(at) ? withoutTypes(at) : at;
    if (!isChain(link)) {
      return then(making.expression(link));
    }
    return from(link.expression, (object) => {
      if (link.questionDotToken === undefined) {
        return then(linkOn(object, link, making));
      }
      const again = readTwice(object, making);
      return ifThere(isThere(link.expression, again(), making), () =>
        then(linkOn(again(), link, making)),
      );
    });
  };
  return from(node, last);
}

/** One link of a chain, on the object before it. */
function linkOn(object: Expression, link: Link, making: Making): Expression {
  if (ts.isCallExpression(link)) {
    return callOf(link, object, link.arguments, making);
  }
  if (ts.isPropertyAccessExpression(link)) {
    return accessOf(link, object, making);
  }
  const [before, index] = making.eachInOrder([
    () => object,
    () => making.expression(link.argumentExpression),
  ]);
  return elementAt(link, before as Expression, index as Expression, making);
}

/** `row.save` stays a member of `row`, so that the call after it still has its receiver. */
function readTwice(value: Expression, making: Making): () => Expression {
  if (isPath(value)) {
    return () => copyOf(value);
  }
  if (value.kind === "member") {
    const object = readTwice(value.object, making);
    return () => ({ ...value, object: object() });
  }
  return making.readable(value);
}
