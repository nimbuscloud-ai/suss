/**
 * Functions and classes as values, in the body they're written in. What
 * runs inside of them is made when somebody reads their own body.
 */

import { ts } from "ts-morph";

import { callWith, passed } from "./calls.js";
import { baseOf, decoratorsOf } from "./syntax.js";
import { declare } from "./targets.js";

import type {
  ClassValue,
  Expression,
  FunctionValue,
} from "@suss/resolution/body";
import type { Making } from "./making.js";
import type { Scope } from "./scopes.js";

export function functionValue(
  node: ts.FunctionLikeDeclaration,
  making: Making,
): FunctionValue {
  return functionIn(node, making.file.of(node), making);
}

/** A function whose scope belongs to another node, as for a constructor nobody wrote. */
export function functionIn(
  node: ts.Node,
  { body }: Scope,
  making: Making,
): FunctionValue {
  return {
    kind: "function",
    ...making.at(node),
    body,
    runsOn: RUNS_ON.get(node.kind) ?? "call",
    ...making.file.capturesOf(body),
  };
}

const RUNS_ON: ReadonlyMap<ts.SyntaxKind, FunctionValue["runsOn"]> = new Map([
  [ts.SyntaxKind.GetAccessor, "read"],
  [ts.SyntaxKind.SetAccessor, "write"],
]);

export function classValue(
  node: ts.ClassLikeDeclaration,
  making: Making,
): ClassValue {
  const base = baseOf(node);
  const { body } = making.file.ofClass(node).ofClass;
  return {
    kind: "class",
    ...making.at(node),
    bases: base === null ? [] : [making.expression(base.expression)],
    opens: null,
    body,
    ...making.file.capturesOf(body),
  };
}

/** `const f = function g() {}`, where only the function itself can use `g`. */
export function namedValue(
  node: ts.FunctionExpression | ts.ClassExpression,
  value: () => Expression,
  making: Making,
): Expression {
  const { name } = node;
  const variable = name === undefined ? null : making.file.declaredAt(name);
  if (
    name === undefined ||
    variable === null ||
    !making.file.isRead(variable)
  ) {
    return value();
  }
  declare(name, true, making);
  making.push({
    kind: "write",
    ...making.added(name),
    to: making.readAt(variable, name),
    value: value(),
    changesValue: false,
  });
  return making.readAt(variable, node);
}

/** `@Injectable() class Orders {}` calls the decorator with the class, and what it gives back gets the name. */
export function decorated(
  node: ts.Node,
  value: () => Expression,
  making: Making,
): Expression {
  const decorators = decoratorsOf(node);
  const made = making.eachInOrder([
    ...decorators.map(
      ({ expression }) =>
        () =>
          making.expression(expression),
    ),
    value,
  ]);
  const inner = made.pop() as Expression;
  return made.reduceRight(
    (given, decorator, index) =>
      callWith(
        decorators[index] as ts.Decorator,
        decorator,
        [passed(node, given, making)],
        making,
        "decorator",
      ),
    inner,
  );
}
