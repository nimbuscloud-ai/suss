/**
 * What gets a value in Ruby: a local, a constant, a field, a global,
 * `row.total`, `rows[at]`, or a list of them that takes the value apart.
 */

import { at, readOf, written } from "@suss/resolution/body";

import { field } from "../ast.js";
import { type Making, partsOf } from "./making.js";
import { ownerOf, TARGET_LISTS } from "./scopes.js";

import type {
  Expression,
  Literal,
  Member,
  Place,
  Read,
  StepPlace,
  Target,
} from "@suss/resolution/body";
import type { RbNode } from "../parser.js";

/** `(name, kind)` in the parameters of a block. */
export const DESTRUCTURED = "destructured_parameter";

/** Writes a value to a target. The value is there before the parts of the target run. */
export function assign(
  target: RbNode,
  value: Expression,
  step: StepPlace,
  making: Making,
): void {
  if (TARGET_LISTS.has(target.type) || target.type === DESTRUCTURED) {
    takeApart(target, making.readable(value), making);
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

const TARGETS: Readonly<
  Record<string, (node: RbNode, making: Making) => Target>
> = {
  identifier: localWritten,
  // The key in `in { status: }`.
  hash_key_symbol: localWritten,
  constant: (node, { file, scope }) =>
    readOf(file.constant(node.text, scope), at(node)),
  global_variable: globalRead,
  instance_variable: fieldOf,
  class_variable: fieldOf,
  scope_resolution: constantIn,
  call: (node, making) => {
    const receiver = field(node, "receiver");
    return {
      kind: "member",
      ...at(node),
      object:
        receiver === null ? selfAt(node, making) : making.expression(receiver),
      name: field(node, "method")?.text ?? "",
    };
  },
  element_reference: (node, making) => {
    const [first, ...others] = partsOf(node);
    const [object, index] = making.eachInOrder([
      () => (first === undefined ? unknown(node) : making.expression(first)),
      () => indexOf(node, others, making),
    ]) as [Expression, Expression];
    return { kind: "element", ...at(node), object, index };
  },
};

/** Where a value is written, or taken away. */
export function targetOf(target: RbNode, making: Making): Target {
  const read = TARGETS[target.type];
  return read === undefined
    ? { kind: "nextPlace", ...at(target), of: unknown(target) }
    : read(target, making);
}

/** `rows[1, 2]` and `Hash[*pairs]` pass a list of values. */
function indexOf(
  node: RbNode,
  indexes: readonly RbNode[],
  making: Making,
): Expression {
  const [only] = indexes;
  return indexes.length === 1 && only !== undefined && !IN_A_LIST.has(only.type)
    ? making.expression(only)
    : making.list(node, indexes);
}

/** What only has a value as a part of a list. */
const IN_A_LIST: ReadonlySet<string> = new Set([
  "pair",
  "splat_argument",
  "hash_splat_argument",
]);

function localWritten(name: RbNode, making: Making): Read {
  const { file, scope } = making;
  const variable = file.local(name.text, scope, name.startIndex);
  if (variable === null) {
    throw new Error(`Nothing declares ${name.text} at ${name.startIndex}`);
  }
  return readOf(variable, at(name));
}

export function globalRead(node: RbNode, { file }: Making): Read {
  return readOf(file.fromOutside(node.text), at(node));
}

/** `self`, the one of the method around a block. */
export function selfAt(node: RbNode, { scope }: Making): Expression {
  const { self } = ownerOf(scope);
  return self === null ? unknown(node) : readOf(self, at(node));
}

/** `@user` */
export function fieldOf(node: RbNode, making: Making): Member {
  return {
    kind: "member",
    ...at(node),
    object: selfAt(node, making),
    name: node.text,
  };
}

/** `Billing::LIMIT`, and `::LIMIT`, which is a constant of the program. */
export function constantIn(node: RbNode, making: Making): Read | Member {
  const scope = field(node, "scope");
  const name = field(node, "name")?.text ?? "";
  return scope === null
    ? readOf(making.file.constant(name, making.file.file), at(node))
    : {
        kind: "member",
        ...at(node),
        object: making.expression(scope),
        name,
      };
}

export const unknown = (
  node: RbNode,
  parts: readonly Expression[] = [],
): Expression => ({ kind: "unknown", ...at(node), parts });

/** `*rest` in an assignment and in the parameters of a block. */
const STARS: ReadonlySet<string> = new Set([
  "rest_assignment",
  "splat_parameter",
]);

/** `a, *rest, z = rows` counts `z` from the end. */
export function takeApart(
  list: RbNode,
  value: () => Read,
  making: Making,
): void {
  const parts = partsOf(list);
  const starred = parts.findIndex(({ type }) => STARS.has(type));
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
  node: RbNode,
  object: Expression,
  index: number,
): Expression => ({
  kind: "element",
  ...at(node),
  object,
  index: numberAt(at(node), index),
});

export const restOf = (
  node: RbNode,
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
