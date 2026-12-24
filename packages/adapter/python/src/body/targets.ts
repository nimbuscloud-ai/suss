/**
 * What gets a value in Python: a name, `row.total`, `rows[at]`, or a
 * pattern that takes the value apart.
 */

import { at, readOf, written } from "@suss/resolution/body";

import { field, fields } from "../ast.js";
import { hasWord, type Making, partsOf } from "./making.js";

import type {
  Element,
  Expression,
  Literal,
  Member,
  Place,
  Read,
  StepPlace,
  Target,
} from "@suss/resolution/body";
import type { PyNode } from "../parser.js";

/** Writes a value to a target. The value is there before the parts of the target run. */
export function assign(
  target: PyNode,
  value: Expression,
  step: StepPlace,
  making: Making,
): void {
  if (takesApart(target)) {
    takeApart(target, making.readable(value), making);
    return;
  }
  if (PATTERNS.has(target.type)) {
    const [inside] = partsOf(target);
    if (inside !== undefined) {
      assign(inside, value, step, making);
    }
    return;
  }
  const { steps, value: to } = making.apart(() => targetOf(target, making));
  const kept = steps.length === 0 ? value : making.kept(value);
  making.push(...steps, {
    kind: "write",
    ...step,
    to,
    value: kept,
    changesValue: false,
  });
}

/** A name, a member or an element that gets a value or loses it. */
export function targetOf(target: PyNode, making: Making): Target {
  if (target.type === "identifier") {
    return readOf(
      making.file.variableOf(target.text, making.scope),
      at(target),
    );
  }
  return target.type === "attribute"
    ? memberOf(target, making)
    : elementOf(target, making);
}

/** `row.total` */
export function memberOf(node: PyNode, making: Making): Member {
  const object = field(node, "object");
  return {
    kind: "member",
    ...at(node),
    object: object === null ? unknown(node) : making.expression(object),
    name: field(node, "attribute")?.text ?? "",
  };
}

/** `rows[at]` */
export function elementOf(node: PyNode, making: Making): Element {
  const value = field(node, "value");
  const [object, index] = making.eachInOrder([
    () => (value === null ? unknown(node) : making.expression(value)),
    () => indexOf(node, making),
  ]);
  return {
    kind: "element",
    ...at(node),
    object: object as Expression,
    index: index as Expression,
  };
}

/** What's in the brackets. `grid[x, y]` passes a tuple. */
function indexOf(subscript: PyNode, making: Making): Expression {
  const items = making.inOrder(fields(subscript, "subscript"));
  const [only] = items;
  return items.length === 1 && only !== undefined && !hasWord(subscript, ",")
    ? only
    : { kind: "list", ...at(subscript), is: "tuple", items };
}

export const unknown = (
  node: PyNode,
  parts: readonly Expression[] = [],
): Expression => ({ kind: "unknown", ...at(node), parts });

/** Syntax that isn't what the grammar promised. Each value in it may be read or not. */
export const anyPartOf = (node: PyNode, making: Making): Expression =>
  unknown(
    node,
    partsOf(node).map((part) => making.withoutSteps(part)),
  );

const PATTERNS: ReadonlySet<string> = new Set([
  "pattern_list",
  "tuple_pattern",
  "list_pattern",
  "expression_list",
  "as_pattern_target",
  "parenthesized_expression",
  "tuple",
  "list",
]);

/** Whether a pattern takes a value apart. `(a) = 1` has brackets and gives `a` the whole value. */
function takesApart(target: PyNode): boolean {
  return (
    PATTERNS.has(target.type) &&
    target.type !== "as_pattern_target" &&
    (target.type === "list_pattern" ||
      target.type === "list" ||
      hasWord(target, ","))
  );
}

/** `a, *rest, z = rows` counts `z` from the end. */
function takeApart(pattern: PyNode, value: () => Read, making: Making): void {
  const parts = partsOf(pattern);
  const starred = parts.findIndex(({ type }) => type === "list_splat_pattern");
  parts.forEach((part, index) => {
    if (index !== starred) {
      const place =
        starred === -1 || index < starred ? index : index - parts.length;
      assign(part, elementAt(part, value(), place), written(part), making);
      return;
    }
    const [name] = partsOf(part);
    if (name !== undefined) {
      const rest = restOf(part, value(), index, parts.length - index - 1);
      assign(name, rest, written(part), making);
    }
  });
}

/** The element at a place, which counts from the end when it's below zero. */
export const elementAt = (
  node: PyNode,
  object: Expression,
  index: number,
): Expression => ({
  kind: "element",
  ...at(node),
  object,
  index: numberAt(at(node), index),
});

export const restOf = (
  node: PyNode,
  of: Expression,
  atTheStart: number,
  atTheEnd: number,
): Expression => ({
  kind: "rest",
  ...at(node),
  of,
  without: { atTheStart, atTheEnd },
});

const numberAt = (place: Place, value: number): Literal => ({
  kind: "literal",
  ...place,
  is: "number",
  text: String(value),
});
