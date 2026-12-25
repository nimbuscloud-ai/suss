/**
 * Methods, blocks, lambdas and classes as values, in the body they're
 * written in. What runs inside of them is made when somebody reads their
 * own body.
 */

import { at, readOf } from "@suss/resolution/body";

import { field } from "../ast.js";
import { partsOf } from "./making.js";
import { isConstantName } from "./scopes.js";
import { selfAt } from "./targets.js";

import type {
  Argument,
  Call,
  ClassValue,
  Expression,
  FunctionValue,
  Opens,
  Variable,
} from "@suss/resolution/body";
import type { RbNode } from "../parser.js";
import type { Making } from "./making.js";

export const callFunction = (
  node: RbNode,
  callee: Expression,
  args: readonly Argument[],
  constructs = false,
): Call => ({
  kind: "call",
  ...at(node),
  callee,
  args,
  constructs,
  runs: "now",
  writtenAs: "call",
});

export const passed = (
  node: RbNode,
  value: Expression,
  kind: Exclude<Argument["kind"], "name"> = "position",
): Argument => ({ kind, ...at(node), name: null, value });

/**
 * A `def`, a block or a lambda. A block with a `break` also writes what the
 * call around it gives back.
 */
export function functionValue(
  node: RbNode,
  { file }: Making,
  alsoWrites: readonly Variable[] = [],
): FunctionValue {
  const { body } = file.of(node);
  const { reads, writes } = file.capturesOf(body);
  return {
    kind: "function",
    ...at(node),
    body,
    runsOn: "call",
    reads,
    writes: [...writes, ...alsoWrites],
  };
}

/** A class or a module. Ruby adds to one that's there already, and makes it otherwise. */
export function classValue(node: RbNode, making: Making): ClassValue {
  const { body } = making.file.of(node);
  return {
    kind: "class",
    ...at(node),
    bases: making.inOrder(partsOf(field(node, "superclass"))),
    opens: opensIn(node, making),
    body,
    ...making.file.capturesOf(body),
  };
}

/** `class Order` opens `Order`, and `class << self` opens the own class of `self`. */
function opensIn(node: RbNode, making: Making): Opens {
  const object = field(node, "value");
  if (object !== null) {
    return { value: making.withoutSteps(object), ownClass: true };
  }
  const value = making.withoutSteps(field(node, "name") ?? node);
  return { value, ownClass: false };
}

export const methodOfSelf = (
  node: RbNode,
  name: string,
  making: Making,
): Expression => ({
  kind: "member",
  ...at(node),
  object: selfAt(node, making),
  name,
});

/** A local, a constant, or else a call of a method on `self`. */
export function nameRead(node: RbNode, making: Making): Expression {
  const { file, scope } = making;
  const { text, startIndex } = node;
  if (isConstantName(text)) {
    return readOf(file.constant(text, scope), at(node));
  }
  const local = file.local(text, scope, startIndex);
  return local === null
    ? callFunction(node, methodOfSelf(node, text, making), [])
    : readOf(local, at(node));
}
