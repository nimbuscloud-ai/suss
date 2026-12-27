/** Which arguments the entries of `...args` and `arguments` are, when the function reads them or passes them on. */

import { Node, ts } from "ts-morph";

import { ARGUMENTS } from "../body/syntax.js";
import { findEnclosingFunction } from "../discovery/shared.js";
import { createPerFileCache } from "../perFileCache.js";
import { isAssignedTo } from "../walk/nameWrites.js";
import { forEachDescendantWhere } from "../walk/rawDescent.js";
import { climbSyntax, peelValue } from "../walk/unwrap.js";
import { keepsWhatCallersPass } from "./assignments.js";
import { ARRAY_RECEIVER_WRITES } from "./languageWords.js";

import type { ParameterDeclaration } from "ts-morph";

/** The rest parameter a name refers to, when its entries are what the function was passed. */
export function restParameterBehind(
  value: Node | undefined,
): ParameterDeclaration | null {
  const name = value === undefined ? undefined : peelValue(value);
  if (!Node.isIdentifier(name) || !isDeclaredAsRest(name.compilerNode)) {
    return null;
  }

  const parameter = name
    .getSymbol()
    ?.getDeclarations()
    .find(Node.isParameterDeclaration);
  return parameter?.isRestParameter() === true && keepsItsEntries(parameter)
    ? parameter
    : null;
}

/** The parameter that `arguments[position]` reads, when the function declares one there and keeps what callers pass. */
export function parameterReadByPosition(
  list: Node,
  position: number,
): ParameterDeclaration | null {
  const name = peelValue(list);
  if (!Node.isIdentifier(name) || name.getText() !== ARGUMENTS) {
    return null;
  }

  // An arrow function has no `arguments` of its own.
  let func = findEnclosingFunction(name);
  while (func !== null && Node.isArrowFunction(func)) {
    func = findEnclosingFunction(func);
  }
  const parameter = func?.getParameters()[position];
  return parameter !== undefined &&
    !parameter.isRestParameter() &&
    keepsWhatCallersPass(parameter)
    ? parameter
    : null;
}

/** Whether a function around the name has a rest parameter called that. Few do, and asking the checker about every list would be slow. */
function isDeclaredAsRest(name: ts.Identifier): boolean {
  for (let node: ts.Node = name; node !== undefined; node = node.parent) {
    const last = ts.isFunctionLike(node) ? node.parameters.at(-1) : undefined;
    if (
      last?.dotDotDotToken !== undefined &&
      ts.isIdentifier(last.name) &&
      last.name.text === name.text
    ) {
      return true;
    }
  }
  return false;
}

const keptInFile = createPerFileCache<Map<ts.Node, boolean>>();

/**
 * Whether nothing in the function changes the list, as `args.shift()`
 * and `args[0] = url` do. It goes by the name alone, so a local of the
 * same name in a nested function counts too, and then suss leaves the
 * entries unread. Every mention of the list asks this, and each answer
 * takes a walk over the function, so the first one is remembered.
 */
export function keepsItsEntries(parameter: ParameterDeclaration): boolean {
  const file = parameter.getSourceFile();
  const kept = keptInFile.get(file) ?? new Map<ts.Node, boolean>();
  keptInFile.set(file, kept);
  const known = kept.get(parameter.compilerNode);
  if (known !== undefined) {
    return known;
  }
  const keeps = !isChangedInside(parameter);
  kept.set(parameter.compilerNode, keeps);
  return keeps;
}

function isChangedInside(parameter: ParameterDeclaration): boolean {
  if (!keepsWhatCallersPass(parameter)) {
    return true;
  }

  const name = parameter.getName();
  let isChanged = false;
  forEachDescendantWhere(
    parameter.getParentOrThrow(),
    (raw) => ts.isIdentifier(raw) && raw.text === name,
    (mention) => {
      isChanged ||= changesTheList(mention);
      return undefined;
    },
  );
  return isChanged;
}

function changesTheList(mention: Node): boolean {
  const access = climbSyntax(mention).getParent();
  if (Node.isPropertyAccessExpression(access)) {
    return ARRAY_RECEIVER_WRITES.has(access.getName()) || isAssignedTo(access);
  }
  return Node.isElementAccessExpression(access) && isAssignedTo(access);
}
