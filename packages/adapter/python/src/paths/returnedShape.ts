/**
 * The shape of the value a return statement writes. A route's declared
 * annotation gives every branch the same body, so a branch reads its own
 * returned expression instead when it can.
 *
 * A return is read through the sound evaluator, so a local set to a dict, a
 * name written more than once, or a project function's result reads the
 * same as a value written in place. A part the evaluator can't settle is
 * `unknown`. `writtenShapeOf` reads only what is written at a node, for
 * a pack that asks the shape of an argument as written, and gives
 * `unknown` for a name.
 */

import { shapeOfValue } from "@suss/values";

import {
  children,
  field,
  isStringLiteral,
  numberLiteralValue,
  stringLiteralValue,
} from "../ast.js";
import { soundValueOf } from "../values/evaluator.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { PyNode } from "../parser.js";

/** How deep into a written-out value the reading goes before it gives up. */
const MAX_DEPTH = 6;

const SCALARS: Record<string, TypeShape> = {
  none: { type: "null" },
  true: { type: "boolean" },
  false: { type: "boolean" },
};

/** A dict written with string keys is a record; anything else about it is a dictionary. */
function recordShape(node: PyNode, depth: number): TypeShape {
  const properties: Record<string, TypeShape> = {};
  let everyKeyWritten = true;
  for (const pair of children(node)) {
    if (pair.type !== "pair") {
      everyKeyWritten = false;
      continue;
    }
    const key = field(pair, "key");
    const name = key === null ? null : stringLiteralValue(key);
    const value = field(pair, "value");
    if (name === null || value === null) {
      everyKeyWritten = false;
      continue;
    }
    properties[name] = writtenShapeOf(value, depth + 1);
  }

  return everyKeyWritten && Object.keys(properties).length > 0
    ? { type: "record", properties }
    : { type: "dictionary", values: { type: "unknown" } };
}

/** What one written-out value says about its own shape, without following any name it uses. */
export function writtenShapeOf(node: PyNode, depth = 0): TypeShape {
  if (depth > MAX_DEPTH) {
    return { type: "unknown" };
  }

  const scalar = SCALARS[node.type];
  if (scalar !== undefined) {
    return scalar;
  }

  // An f-string that interpolates a value has no one value to write
  // down, so it reads as text, the same as a template in TypeScript.
  if (isStringLiteral(node)) {
    const value = stringLiteralValue(node);
    return value === null ? { type: "text" } : { type: "literal", value };
  }
  if (node.type === "integer") {
    const value = numberLiteralValue(node);
    return value === null ? { type: "integer" } : { type: "literal", value };
  }
  if (node.type === "float") {
    return { type: "number" };
  }
  if (node.type === "dictionary") {
    return recordShape(node, depth);
  }
  if (node.type === "list" || node.type === "tuple" || node.type === "set") {
    const first = children(node)[0];
    return {
      type: "array",
      items:
        first === undefined
          ? { type: "unknown" }
          : writtenShapeOf(first, depth + 1),
    };
  }

  return { type: "unknown" };
}

/**
 * The expression a return sends. From a returned tuple it takes the
 * first element, because Flask reads the status from the second.
 */
function returnedValue(
  statement: PyNode,
  statusFromTuple: boolean,
): PyNode | null {
  const returned = statement.namedChild(0);
  if (returned == null) {
    return null;
  }
  return returned.type === "expression_list" ||
    (statusFromTuple && returned.type === "tuple")
    ? (children(returned)[0] ?? null)
    : returned;
}

/**
 * The shape `node` comes to through the sound evaluator, or null when it
 * settles nothing about it. A body may never claim a value the program
 * can't send, so a change the plain run would miss, such as `update` on
 * a dict, leaves the value open.
 */
export function evaluatedBodyShape(
  node: PyNode,
  facts: Database | undefined,
): TypeShape | null {
  const shape = shapeOfValue(soundValueOf(node, facts));
  return shape.type === "unknown" ? null : shape;
}

/**
 * The body a return writes, or null when the return writes nothing with a
 * readable shape. `statusFromTuple` is set for a library that sends a
 * tuple's first item as the body, parentheses or not.
 */
export function returnedBodyShape(
  statement: PyNode,
  facts: Database | undefined,
  { statusFromTuple = false }: { statusFromTuple?: boolean } = {},
): TypeShape | null {
  const value = returnedValue(statement, statusFromTuple);
  return value === null ? null : evaluatedBodyShape(value, facts);
}
