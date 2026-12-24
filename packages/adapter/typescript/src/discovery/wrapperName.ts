/**
 * wrapperName.ts: what a function that runs around routes goes by.
 *
 * However many routes or apps a middleware is registered on, it is
 * summarized once, and each of them refers to that summary by file and
 * name. So the name comes from the function and where it is written, and
 * two registrations of one function always give it the same one. A line
 * goes with a name that another function in the file may have too.
 */

import { type BinaryExpression, Node } from "ts-morph";

import { memberNameOf } from "../walk/propertyName.js";
import { peelSyntax } from "../walk/unwrap.js";
import { nameAssignedTo, writtenNameOf } from "../walk/writtenName.js";
import { functionNameOrAnon } from "./graphqlShared.js";
import { isFunctionRoot } from "./shared.js";

import type { FunctionRoot } from "../conditions.js";

export interface WrapperName {
  name: string;
  /** Whether the function has a name of its own, rather than one made up for a reader. */
  named: boolean;
  line?: number;
}

/**
 * `registration` is the call that registers the function. A function
 * written inside it belongs to that call alone, so the caller's
 * `inPlace` decides what it goes by.
 */
export function wrapperNameOf(
  target: FunctionRoot,
  registration: Node,
  inPlace: () => WrapperName,
): WrapperName {
  const line = target.getStartLineNumber();
  const ownName = functionNameOrAnon(target);
  if (ownName !== "<anon>") {
    // Two classes in one file can each have a method of this name.
    return Node.isMethodDeclaration(target)
      ? { name: ownName, named: true, line }
      : { name: ownName, named: true };
  }
  if (target.getAncestors().includes(registration)) {
    return inPlace();
  }
  const around = declarationAround(target);
  return {
    name: numberedOnLine(around?.name ?? "default", target, around?.node),
    named: false,
    line,
  };
}

/** The label with a number after it when other functions under `within` start on this one's line before it. */
export function numberedOnLine(
  label: string,
  target: FunctionRoot,
  within: Node | undefined,
): string {
  const line = target.getStartLineNumber();
  const before = (within?.getDescendants() ?? []).filter(
    (node) =>
      (Node.isArrowFunction(node) || Node.isFunctionExpression(node)) &&
      node.getEnd() <= target.getStart() &&
      node.getStartLineNumber() === line,
  );
  return before.length === 0 ? label : `${label}#${before.length + 1}`;
}

/**
 * The nearest declaration a function is written in: the factory that
 * returns it, or the variable, field or key it is set under.
 */
function declarationAround(
  func: FunctionRoot,
): { name: string; node: Node } | undefined {
  for (const node of func.getAncestors()) {
    const name = declaredName(node);
    if (name !== undefined) {
      return { name, node };
    }
  }
  return undefined;
}

function declaredName(node: Node): string | undefined {
  if (
    Node.isMethodDeclaration(node) ||
    Node.isPropertyAssignment(node) ||
    Node.isPropertyDeclaration(node)
  ) {
    return memberNameOf(node);
  }
  if (Node.isFunctionDeclaration(node) || Node.isVariableDeclaration(node)) {
    return node.getName();
  }
  return Node.isBinaryExpression(node) ? assignedName(node) : undefined;
}

/**
 * `requires` for `exports.requires = (role) => (req, res, next) => ...`. A
 * function that is the whole module goes by its own name first, as one after
 * `export default` does.
 */
function assignedName(assignment: BinaryExpression): string | undefined {
  const name = nameAssignedTo(assignment) ?? undefined;
  const value = peelSyntax(assignment.getRight());
  return name !== undefined && isFunctionRoot(value)
    ? writtenNameOf(value)
    : name;
}
