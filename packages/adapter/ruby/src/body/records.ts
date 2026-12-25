/** Ruby's arrays and hashes, and the lists that `return 1, 2` and `x = 1, 2` make. */

import { at } from "@suss/resolution/body";

import { allChildren, field } from "../ast.js";
import { nameRead } from "./functions.js";
import { type Making, nil, partsOf } from "./making.js";
import { keyIn } from "./patterns.js";
import { UNNAMED } from "./scopes.js";
import { unknown } from "./targets.js";

import type { Expression, Field, Spread } from "@suss/resolution/body";
import type { RbNode } from "../parser.js";

/** What's written with a key, or spread out from a hash. */
const NAMED: ReadonlySet<string> = new Set(["pair", "hash_splat_argument"]);

/** `[first, *rest, id: 1]`, whose last element is a hash. */
export function listOf(
  node: RbNode,
  parts: readonly RbNode[],
  making: Making,
): Expression {
  const items = parts.filter(({ type }) => !NAMED.has(type));
  const named = parts.filter(({ type }) => NAMED.has(type));
  const values = making.eachInOrder([
    ...items.map((item) => () => insideOf(item, UNNAMED.list, making)),
    ...(named.length === 0 ? [] : [() => recordOf(node, named, making)]),
  ]);
  return {
    kind: "list",
    ...at(node),
    is: "list",
    items: values.map((value, index) => {
      const item = items[index];
      return item?.type === "splat_argument" ? spreadOf(item, value) : value;
    }),
  };
}

/** `{ id: 1, "name" => name, **others }` */
export function recordOf(
  node: RbNode,
  parts: readonly RbNode[],
  making: Making,
): Expression {
  const values = making.eachInOrder(
    parts.flatMap((part) =>
      part.type === "pair"
        ? [() => keyOf(part, making), () => valueOfPair(part, making)]
        : [() => insideOf(part, UNNAMED.names, making)],
    ),
  );
  const next = (): Expression => values.shift() as Expression;
  return {
    kind: "record",
    ...at(node),
    fields: parts.map((part): Field | Spread => {
      if (part.type !== "pair") {
        return spreadOf(part, next());
      }
      const key = next();
      return {
        kind: "field",
        ...at(part),
        key: key.kind === "literal" && key.is === "text" ? key.text : key,
        value: next(),
      };
    }),
  };
}

/** `"id": 1` has a symbol as its key, and `"id" => 1` has a text. */
export function keyOf(pair: RbNode, making: Making): Expression {
  const key = field(pair, "key");
  if (key === null) {
    return unknown(pair);
  }
  const hasColon = allChildren(pair).some(({ type }) => type === ":");
  return hasColon ? keyIn(key, making) : making.expression(key);
}

/** `{ status: }` has the value of the local or the method with that name. */
export function valueOfPair(pair: RbNode, making: Making): Expression {
  const value = field(pair, "value");
  if (value !== null) {
    return making.expression(value);
  }
  const key = field(pair, "key");
  return key === null ? unknown(pair) : nameRead(key, making);
}

/** The value behind a `*`, a `**` or a `&`, or the one a method takes without a name for it. */
export function insideOf(
  part: RbNode,
  unnamed: string,
  making: Making,
): Expression {
  if (!SPREADS.has(part.type)) {
    return making.expression(part);
  }
  const [value] = partsOf(part);
  return value === undefined
    ? passedOn(part, unnamed, making)
    : making.expression(value);
}

const SPREADS: ReadonlySet<string> = new Set([
  "splat_argument",
  "hash_splat_argument",
  "block_argument",
]);

/** What `find(*)` or `find(...)` passes on. */
export function passedOn(
  node: RbNode,
  unnamed: string,
  { file, scope }: Making,
): Expression {
  const variable = file.local(unnamed, scope, node.startIndex);
  return variable === null
    ? unknown(node)
    : { kind: "read", ...at(node), variable };
}

const spreadOf = (node: RbNode, value: Expression): Spread => ({
  kind: "spread",
  ...at(node),
  value,
});

/** What `return`, `break` and `next` give back. Several values are a list. */
export function valueGiven(node: RbNode, making: Making): Expression {
  const [list] = partsOf(node);
  const parts = list?.type === "argument_list" ? partsOf(list) : partsOf(node);
  const [only, ...others] = parts;
  if (only === undefined) {
    return nil(node);
  }
  if (others.length > 0 || only.type === "splat_argument") {
    return parts.every(({ type }) => NAMED.has(type))
      ? recordOf(node, parts, making)
      : listOf(node, parts, making);
  }
  return NAMED.has(only.type)
    ? recordOf(node, parts, making)
    : making.expression(only);
}
