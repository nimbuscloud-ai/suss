/**
 * Whether a list written in the source still has the entries it was
 * written with when a mount that reads it runs. That's sure only for a
 * list written where it is read, or for a variable of the same file that
 * isn't exported and that the file only reads, loops over or spreads. Any
 * other use may change it, and nothing here follows the list to find out.
 */

import { Node } from "ts-morph";

import { writeNodesOf, writesThroughLocal } from "../facts/assignments.js";
import { globalNameOf } from "../facts/extract.js";
import {
  ARRAY_RECEIVER_WRITES,
  BUILT_IN_METHODS_LEAVING_VALUES_ALONE,
} from "../facts/languageWords.js";
import { localOf, referencesTo } from "../facts/localReads.js";
import { pathFromRun } from "../summaryIdentity.js";
import { isAssignedTo } from "../walk/nameWrites.js";
import { climbSyntax, climbValue, peelSyntax } from "../walk/unwrap.js";

import type { CallExpression } from "ts-morph";
import type { LocalDeclaration } from "../facts/assignments.js";

/** What may change a list, or the export through which another file may. */
export interface ListChange {
  at: Node;
  exported: boolean;
}

/** A change as a mount records it, for the reason its routes give. */
export interface ChangePlace {
  file: string;
  line: number;
  exported: boolean;
}

export function placeOf({ at, exported }: ListChange): ChangePlace {
  return {
    file: at.getSourceFile().getFilePath(),
    line: at.getStartLineNumber(),
    exported,
  };
}

/** A place in the source as a reason writes it, `src/server.ts:234`. */
export function placeFrom(
  root: string | undefined,
  { file, line }: { file: string; line: number },
): string {
  const shown = root === undefined ? file : pathFromRun(file, root);
  return `${shown}:${line}`;
}

/** A list and what may change it, as a reason writes them. */
export function mayChange(
  change: ChangePlace,
  root: string | undefined,
): string {
  const place = placeFrom(root, change);
  return change.exported
    ? `a list exported at ${place}, so another file may change it`
    : `a list that may change at ${place}`;
}

/**
 * Whether the file itself may change a list. A list of middleware goes
 * unread only then, since a path could be what is added. Nearly every
 * shared list of middleware is exported, so an export isn't enough.
 */
export function changesInItsFile(
  change: ListChange | null | undefined,
): boolean {
  return change?.exported === false;
}

const LISTINGS = new Set(["Object.entries", "Object.values"]);
const REORDERS = new Set(["sort", "reverse"]);
const ARRAY_READS = BUILT_IN_METHODS_LEAVING_VALUES_ALONE.get("Array");
const COMMONJS_EXPORT = /^(?:module\.)?exports\b/;

/** What may change a list `readAs` came to, or null when nothing does. */
export function changeToList(literal: Node, readAs: Node): ListChange | null {
  if (literal === readAs || literal.getAncestors().includes(readAs)) {
    return null;
  }
  const value = climbValue(literal);
  const parent = value.getParent();
  if (Node.isVariableDeclaration(parent)) {
    return changeToLocal(parent, readAs);
  }
  const assigned =
    Node.isBinaryExpression(parent) && parent.getRight() === value
      ? localOf(peelSyntax(parent.getLeft()))
      : null;
  return assigned === null
    ? { at: value, exported: exportsValue(value) }
    : changeToLocal(assigned, readAs);
}

/** The same for the variable a list is in. */
export function changeToLocal(
  local: LocalDeclaration,
  readAs: Node,
): ListChange | null {
  if (
    Node.isVariableDeclaration(local) &&
    local.getVariableStatement()?.hasExportKeyword() === true
  ) {
    return { at: local, exported: true };
  }
  for (const reference of referencesTo(local)) {
    const value = climbValue(reference);
    const at = isFirstWrite(value, local) ? null : changeAt(value, readAs);
    if (at !== null) {
      return { at, exported: exportsValue(value) };
    }
  }
  return null;
}

function exportsValue(value: Node): boolean {
  const parent = value.getParent();
  return (
    Node.isExportAssignment(parent) ||
    Node.isExportSpecifier(parent) ||
    (Node.isBinaryExpression(parent) &&
      COMMONJS_EXPORT.test(parent.getLeft().getText()))
  );
}

/** Whether this is the one write of a name declared without a value. */
function isFirstWrite(value: Node, local: LocalDeclaration): boolean {
  const parent = value.getParent();
  return (
    Node.isBinaryExpression(parent) &&
    parent.getLeft() === value &&
    Node.isVariableDeclaration(local) &&
    local.getInitializer() === undefined &&
    writeNodesOf(local).length === 1
  );
}

/** Where one use of a list may change it, or null when it leaves the list alone. */
function changeAt(value: Node, readAs: Node): Node | null {
  const parent = value.getParent();
  if (Node.isForOfStatement(parent) && parent.getExpression() === value) {
    const head = parent.getInitializer();
    return Node.isVariableDeclarationList(head)
      ? (head.getDeclarations().flatMap(writesThroughLocal)[0] ?? null)
      : head;
  }
  if (
    (Node.isPropertyAccessExpression(parent) ||
      Node.isElementAccessExpression(parent)) &&
    parent.getExpression() === value
  ) {
    return changeThroughMember(parent);
  }

  const leavesItAlone =
    value === climbValue(readAs) ||
    Node.isSpreadElement(parent) ||
    Node.isTypeQuery(parent) ||
    (Node.isCallExpression(parent) &&
      LISTINGS.has(globalNameOf(peelSyntax(parent.getExpression())) ?? ""));
  return leavesItAlone ? null : value;
}

/** The change made through a member of a list, `routes[0].path = "/x"` or `routes.push(entry)`. */
function changeThroughMember(access: Node): Node | null {
  const first = climbSyntax(access);
  let member = first;
  for (;;) {
    const parent = member.getParent();
    if (isAssignedTo(member) || Node.isDeleteExpression(parent)) {
      return member;
    }
    const goesOn =
      (Node.isCallExpression(parent) ||
        Node.isPropertyAccessExpression(parent) ||
        Node.isElementAccessExpression(parent)) &&
      parent.getExpression() === member;
    if (!goesOn) {
      return null;
    }
    const change = Node.isCallExpression(parent)
      ? changeByCall(parent, member === first)
      : null;
    if (change !== null) {
      return change;
    }
    member = climbSyntax(parent);
  }
}

/** The change a method call makes. `onList` is false for one on something read out of the list. */
function changeByCall(call: CallExpression, onList: boolean): Node | null {
  const callee = peelSyntax(call.getExpression());
  const name = Node.isPropertyAccessExpression(callee) ? callee.getName() : "";
  const leavesItAlone =
    REORDERS.has(name) ||
    (onList ? ARRAY_READS?.has(name) : !ARRAY_RECEIVER_WRITES.has(name));
  if (!leavesItAlone) {
    return call;
  }
  for (const argument of call.getArguments()) {
    const run = peelSyntax(argument);
    if (Node.isArrowFunction(run) || Node.isFunctionExpression(run)) {
      const [write] = run.getParameters().flatMap(writesThroughLocal);
      if (write !== undefined) {
        return write;
      }
    } else if (run.getType().getCallSignatures().length > 0) {
      return run;
    }
  }
  return null;
}
