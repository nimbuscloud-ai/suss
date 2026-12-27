/**
 * Calls of project functions that always throw. A path that gets to one
 * ends there, as it does at a `throw` statement.
 *
 *   if (!team) {
 *     refuse(TEAM_NOT_FOUND);
 *   }
 *
 * What the call throws is on the summary of the function it runs, so a
 * terminal here says only that the path ends.
 */

import { type CallExpression, Node, SyntaxKind } from "ts-morph";

import { AlwaysThrows } from "@suss/extractor";

import { recordFileDependency } from "../depTracking.js";
import { endLineOf, startLineOf } from "../lines.js";
import { statementsOfFunction } from "../paths/statementsIn.js";
import { readOnce } from "../readOnce.js";
import { functionCalledAt } from "../resolve/functionBehind.js";
import { crossesNestedFunctionScope, NO_BARRIERS } from "../walk/descent.js";
import { offsetKeyOf } from "../walk/nodeKeys.js";
import { keyNameOf } from "../walk/propertyName.js";
import { forEachDescendantOfKinds } from "../walk/rawDescent.js";
import { climbSyntax, peelValue } from "../walk/unwrap.js";

import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";
import type { FoundTerminal } from "./shared.js";

/** Says of a function whether each of its paths ends in an error. */
type Throws = (fn: FunctionRoot) => boolean;

const throwersByStore = new WeakMap<
  ResolutionStore,
  AlwaysThrows<FunctionRoot>
>();

function throwersIn(store: ResolutionStore): AlwaysThrows<FunctionRoot> {
  const known = throwersByStore.get(store);
  if (known !== undefined) {
    return known;
  }
  const throwers = new AlwaysThrows<FunctionRoot>({
    keyOf: offsetKeyOf,
    statementsOf: (fn, throws) => {
      const ends = (call: CallExpression) => endsInThrower(call, store, throws);
      return runsItsStatements(fn) && mayEndInThrow(fn, ends)
        ? statementsOfFunction(fn, [], {
            barriers: NO_BARRIERS,
            endings: new Map(
              callsIn(fn)
                .filter(ends)
                .map((call) => [call, "throw"] as const),
            ),
          }).statements
        : null;
    },
    keep: readOnce,
  });
  throwersByStore.set(store, throwers);
  return throwers;
}

/** The terminal of a path that ends at this call, or null for a call that may come back. */
export function tryMatchCallThatThrows(
  node: Node,
  store: ResolutionStore | undefined,
): FoundTerminal | null {
  if (!Node.isCallExpression(node) || store === undefined) {
    return null;
  }
  const throwers = throwersIn(store);
  return endsInThrower(node, store, (fn) => throwers.has(fn))
    ? {
        node,
        terminal: {
          kind: "throw",
          statusCode: null,
          body: null,
          exceptionType: null,
          message: null,
          component: null,
          delegateTarget: null,
          emitEvent: null,
          renderTree: null,
          location: { start: startLineOf(node), end: endLineOf(node) },
        },
        raisedAtCalls: true,
      }
    : null;
}

/** Whether the call surely runs one function, and that function always throws. An `async` one gives back a promise, and only an `await` throws what's in it. */
function endsInThrower(
  call: CallExpression,
  store: ResolutionStore,
  throws: Throws,
): boolean {
  const fn = functionCalledAt(call)?.func;
  if (fn === undefined) {
    return false;
  }
  recordFileDependency(fn.getSourceFile().getFilePath());
  const isWaitedFor =
    !isAsync(fn) || Node.isAwaitExpression(climbSyntax(call).getParent());
  return isWaitedFor && throws(fn) && !mayRunAnother(call, fn, store);
}

/** A subclass may declare a member of a class again, and any file may write another function into a member. */
function mayRunAnother(
  call: CallExpression,
  fn: FunctionRoot,
  store: ResolutionStore,
): boolean {
  const written = Node.isMethodDeclaration(fn)
    ? fn
    : climbSyntax(fn).getParent();
  const isMember =
    Node.isMethodDeclaration(written) ||
    Node.isPropertyAssignment(written) ||
    Node.isPropertyDeclaration(written);
  if (!isMember) {
    return false;
  }

  const name = keyNameOf(written.getNameNode());
  // Nobody can look for a write to a member whose key is worked out.
  if (name === null) {
    return true;
  }

  const member = { fn, name };
  const isInClass = !Node.isObjectLiteralExpression(written.getParent());
  return (
    (isInClass && store.isOverridden(member)) || store.isReplaced(member, call)
  );
}

const isAsync = (fn: FunctionRoot): boolean =>
  !Node.isConstructorDeclaration(fn) && fn.isAsync();

/** A generator runs nothing until somebody asks it for a value, and a decorator can put another function in the method's place. */
function runsItsStatements(fn: FunctionRoot): boolean {
  if (Node.isConstructorDeclaration(fn)) {
    return false;
  }
  const isGenerator = !Node.isArrowFunction(fn) && fn.isGenerator();
  const isDecorated =
    Node.isMethodDeclaration(fn) && fn.getDecorators().length > 0;
  return !isGenerator && !isDecorated && fn.getBody() !== undefined;
}

const CALLS: ReadonlySet<SyntaxKind> = new Set([SyntaxKind.CallExpression]);

function callsIn(fn: FunctionRoot): CallExpression[] {
  const found: CallExpression[] = [];
  forEachDescendantOfKinds(fn, CALLS, (node) => {
    if (Node.isCallExpression(node) && !crossesNestedFunctionScope(node, fn)) {
      found.push(node);
    }
    return false;
  });
  return found;
}

// ---------------------------------------------------------------------------
// The last statement
// ---------------------------------------------------------------------------

type Ends = (call: CallExpression) => boolean;

/**
 * Whether the function's last statement leaves it possible that every path
 * throws. Most functions end in a `return` or in a step that comes back, and
 * nobody has to work out the paths of those.
 */
function mayEndInThrow(fn: FunctionRoot, ends: Ends): boolean {
  const body = fn.getBody();
  return Node.isExpression(body)
    ? isEndingCall(body, ends)
    : lastMayThrow(body, ends);
}

function lastMayThrow(node: Node | undefined, ends: Ends): boolean {
  if (Node.isBlock(node)) {
    return lastMayThrow(node.getStatements().at(-1), ends);
  }

  if (Node.isIfStatement(node)) {
    return (
      lastMayThrow(node.getElseStatement(), ends) &&
      lastMayThrow(node.getThenStatement(), ends)
    );
  }

  if (Node.isTryStatement(node)) {
    const caught = node.getCatchClause()?.getBlock();
    return (
      lastMayThrow(node.getFinallyBlock(), ends) ||
      (lastMayThrow(node.getTryBlock(), ends) &&
        (caught === undefined || lastMayThrow(caught, ends)))
    );
  }

  if (Node.isExpressionStatement(node) || Node.isReturnStatement(node)) {
    return isEndingCall(node.getExpression(), ends);
  }
  return Node.isThrowStatement(node) || Node.isSwitchStatement(node);
}

function isEndingCall(value: Node | undefined, ends: Ends): boolean {
  const written = value === undefined ? undefined : peelValue(value);
  return Node.isCallExpression(written) && ends(written);
}
