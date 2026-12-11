/**
 * The statements a pack's `unreadSends` match: each says the response
 * goes out through code the pack doesn't describe, without sending it.
 *
 *   return reply;   await reply;   reply.hijack();   reply.sent = true;
 *
 * A return found here is read as a return that sends nothing suss read,
 * never as a value the framework sends. The others are marks on the
 * path, the way a call handing the response to a library is. Only the
 * handler's own body is searched, since a return in a callback is the
 * callback's.
 */

import { Node, SyntaxKind } from "ts-morph";

import { dispatchByType } from "@suss/behavioral-ir";

import { runsInline } from "../walk/descent.js";
import { forEachDescendantOfKinds } from "../walk/rawDescent.js";
import { peelValue } from "../walk/unwrap.js";
import { isAddressed } from "./shared.js";
import { callsResponseMethod, valueAssigned } from "./statusWrites.js";

import type { UnreadSendMatch, UnreadSendPattern } from "@suss/extractor";
import type { FunctionRoot } from "../conditions.js";

export interface UnreadSendSites {
  /** Each return of the response object itself. */
  returns: ReadonlySet<Node>;
  /** Each statement on a path past which the response goes out elsewhere. */
  marks: Node[];
}

const SITE_KINDS = new Set([
  SyntaxKind.ReturnStatement,
  SyntaxKind.AwaitExpression,
  SyntaxKind.CallExpression,
  SyntaxKind.BinaryExpression,
  SyntaxKind.ArrowFunction,
  SyntaxKind.FunctionExpression,
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.MethodDeclaration,
]);

export function findUnreadSendSites(
  func: FunctionRoot,
  patterns: readonly UnreadSendPattern[],
): UnreadSendSites {
  const returns = new Set<Node>();
  const marks: Node[] = [];
  if (patterns.length === 0) {
    return { returns, marks };
  }
  forEachDescendantOfKinds(func, SITE_KINDS, (node) => {
    if (runsInline(node) || isNamedFunction(node)) {
      return true;
    }
    const pattern = patterns.find(({ match }) => matches(node, match, func));
    if (pattern?.match.type === "parameterReturn") {
      returns.add(node);
    } else if (pattern !== undefined) {
      marks.push(node);
    }
    return false;
  });
  return { returns, marks };
}

function isNamedFunction(node: Node): boolean {
  return Node.isFunctionDeclaration(node) || Node.isMethodDeclaration(node);
}

function matches(
  node: Node,
  match: UnreadSendMatch,
  func: FunctionRoot,
): boolean {
  return dispatchByType<UnreadSendMatch, boolean>(
    {
      parameterReturn: (address) => {
        const value = Node.isReturnStatement(node)
          ? node.getExpression()
          : undefined;
        return (
          value !== undefined && isAddressed(peelValue(value), func, address)
        );
      },
      parameterAwait: (address) =>
        Node.isAwaitExpression(node) &&
        Node.isExpressionStatement(node.getParent()) &&
        isAddressed(peelValue(node.getExpression()), func, address),
      parameterMethodCall: (call) =>
        Node.isCallExpression(node) && callsResponseMethod(node, call, func),
      parameterPropertyWrite: (write) =>
        valueAssigned(node, write, func) !== null,
    },
    match,
  );
}
