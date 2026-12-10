/**
 * What a `throw` throws, seen through the ways code builds an error
 * before it throws it:
 *
 *   throw new NotFound();
 *   throw { status: 404, message: "gone" };
 *   throw Object.assign(new Error("gone"), { status: 410 });
 *   const error = new NotFound(); throw error;
 *
 * The class of the error and the statuses it sets are both read off the
 * expression that made the value, and the objects copied over it after.
 */

import {
  type CallExpression,
  type NewExpression,
  Node,
  type ObjectLiteralExpression,
} from "ts-morph";

import {
  onlyValueOfVariable,
  writesPropertyOfVariable,
} from "../facts/assignments.js";
import { globalNameOf } from "../facts/extract.js";
import { OBJECT_ASSIGN } from "../facts/languageWords.js";
import { peelSyntax } from "../walk/unwrap.js";
import { symbolBehind } from "./functionBehind.js";

export interface ThrownValue {
  made: NewExpression | ObjectLiteralExpression;
  /** What `Object.assign` copies over it, in order. */
  assigned: Node[];
  /** False when the code writes a field of the value between making it and throwing it. */
  fieldsKept: boolean;
}

/** How many variables a thrown value is followed through. */
const MAX_HOPS = 4;

/** The value a `throw` throws, or null when it is not one of the forms above. */
export function thrownValueOf(thrown: Node): ThrownValue | null {
  return valueWithin(thrown, 0);
}

function valueWithin(written: Node, hops: number): ThrownValue | null {
  const node = peelSyntax(written);
  if (Node.isNewExpression(node) || Node.isObjectLiteralExpression(node)) {
    return { made: node, assigned: [], fieldsKept: true };
  }

  if (isObjectAssign(node)) {
    const args = node.getArguments();
    const target = args[OBJECT_ASSIGN.argument];
    const base = target === undefined ? null : valueWithin(target, hops);
    return base === null
      ? null
      : {
          ...base,
          assigned: [
            ...base.assigned,
            ...args.slice(OBJECT_ASSIGN.argument + 1),
          ],
        };
  }

  if (!Node.isIdentifier(node) || hops >= MAX_HOPS) {
    return null;
  }
  const symbol = symbolBehind(node);
  const initializer =
    symbol === undefined ? undefined : onlyValueOfVariable(symbol);
  const base =
    initializer === undefined ? null : valueWithin(initializer, hops + 1);
  return symbol === undefined || base === null
    ? null
    : {
        ...base,
        fieldsKept: base.fieldsKept && !writesPropertyOfVariable(symbol),
      };
}

function isObjectAssign(node: Node): node is CallExpression {
  return (
    Node.isCallExpression(node) &&
    globalNameOf(peelSyntax(node.getExpression())) === OBJECT_ASSIGN.name
  );
}
