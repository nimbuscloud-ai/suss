/**
 * Reads the handlers around each call and `throw` in one function, the way
 * composition needs them.
 *
 * A `try` gives its `catch`, which catches anything, with the paths through
 * it that throw the error again, and a `finally` that leaves. `.catch(f)`,
 * the second argument of `.then` and `Promise.allSettled` see only what a
 * promise rejects with. Each handler records whether it sees an error the
 * code throws as it runs, and one a promise the call returns rejects with:
 * a call returned from a `try` without `await` rejects after the `try` is
 * over, and a call written in a callback may run once it is over.
 */

import {
  type Block,
  Node,
  SyntaxKind,
  type CatchClause as TsCatchClause,
} from "ts-morph";

import {
  handlersAround,
  leavesOnEveryPath,
  raisesAgainOf,
  UnmodeledFlow,
} from "@suss/extractor";

import { recordFileDependency } from "../depTracking.js";
import { lowerFunctionBody } from "../paths/lowering.js";
import { receiverIsPromiseTyped, thenLikeCall } from "../promiseThen.js";
import { classesListed } from "./exceptionClasses.js";
import { functionCalledAt } from "./functionBehind.js";

import type { CatchClause, CaughtBy } from "@suss/behavioral-ir";
import type { CaughtTest } from "@suss/extractor";
import type { ConditionNode } from "../conditions.js";

/** The handlers written in one function. */
export interface HandlersIn {
  /** The ones around a node, innermost first. */
  around: (node: Node) => CaughtBy[];
}

const NO_HANDLERS: HandlersIn = { around: () => [] };

/** The words a function with a handler has in it, so one without them is not walked. */
const HANDLER_WORDS = /\b(?:catch|finally|allSettled|then)\b/;

const read = new WeakMap<Node, HandlersIn>();

/** The handlers written in a function, read once per function. */
export function handlersIn(func: Node): HandlersIn {
  const known = read.get(func);
  if (known !== undefined) {
    return known;
  }
  const found = HANDLER_WORDS.test(func.getText())
    ? { around: handlersAt(func) }
    : NO_HANDLERS;
  read.set(func, found);
  return found;
}

/** One way a handler is written around a node, with the code that handles. */
type Handler =
  | { kind: "catch"; node: TsCatchClause }
  | { kind: "finally"; node: Block }
  | { kind: "callback"; node: Node }
  | { kind: "settled"; node: null };

function handlersAt(func: Node): (node: Node) => CaughtBy[] {
  const clauses = new Map<Node, CatchClause>();
  const clauseOf = (handler: Handler): CatchClause => {
    const known = handler.node === null ? undefined : clauses.get(handler.node);
    if (known !== undefined) {
      return known;
    }
    const made = READ_CLAUSE[handler.kind](handler.node as never, func);
    if (handler.node !== null) {
      clauses.set(handler.node, made);
    }
    return made;
  };
  return (node) =>
    handlersAround<Node, Handler>(node, {
      parentOf: (one) => one.getParent(),
      stopsAt: (one) => one === func,
      clausesOver,
    }).flatMap(({ at, clauses: written }) => {
      const arrivals = arrivalsAt(node, at, written[0]);
      // A `finally` runs after the `catch` of its `try`, whether or not it ran.
      const cleanup = written.filter((one) => one.kind === "finally");
      const first = written.filter((one) => one.kind !== "finally");
      return [first, cleanup]
        .filter((group) => group.length > 0)
        .map((group) => ({ clauses: group.map(clauseOf), ...arrivals }));
    });
}

/** The handlers of `parent` that see what `child`, one of its parts, throws or rejects with. */
function clausesOver(parent: Node, child: Node): Handler[] {
  if (Node.isTryStatement(parent)) {
    const caught = parent.getCatchClause();
    const cleanup = parent.getFinallyBlock();
    const leaving =
      cleanup !== undefined &&
      cleanup !== child &&
      exitsFrom(cleanup).length > 0
        ? [{ kind: "finally" as const, node: cleanup }]
        : [];
    const catching =
      caught !== undefined && parent.getTryBlock() === child
        ? [{ kind: "catch" as const, node: caught }]
        : [];
    return [...catching, ...leaving];
  }
  if (!Node.isCallExpression(parent)) {
    return [];
  }
  const chained = thenLikeCall(parent);
  if (
    chained !== null &&
    parent.getExpression() === child &&
    receiverIsPromiseTyped(chained.receiver)
  ) {
    const handler = parent.getArguments()[chained.method === "catch" ? 0 : 1];
    return handler === undefined ? [] : [{ kind: "callback", node: handler }];
  }
  const settles =
    parent.getExpression().getText() === "Promise.allSettled" &&
    parent.getArguments().includes(child);
  return settles ? [{ kind: "settled", node: null }] : [];
}

type Arrivals = Pick<CaughtBy, "thrown" | "rejected">;

/** What a `try` sees of a promise, by what happens to the promise before the `try` ends. */
const TRY_SEES: Record<PromiseFate, Arrivals> = {
  awaited: {},
  handed: {},
  dropped: { rejected: "no" },
  kept: { rejected: "may" },
};

/** What a promise handler sees: only a rejection it is handed. */
const PROMISE_HANDLER_SEES: Record<PromiseFate, Arrivals> = {
  awaited: { thrown: "no", rejected: "no" },
  handed: { thrown: "no" },
  dropped: { thrown: "no", rejected: "no" },
  kept: { thrown: "no", rejected: "may" },
};

/** Which errors the handlers at `at` see from `node`. */
function arrivalsAt(
  node: Node,
  at: Node,
  handler: Handler | undefined,
): Arrivals {
  if (inCallbackBetween(node, at)) {
    return { thrown: "may", rejected: "may" };
  }
  const seen =
    handler?.kind === "callback" || handler?.kind === "settled"
      ? PROMISE_HANDLER_SEES
      : TRY_SEES;
  return seen[promiseFate(node, at)];
}

function inCallbackBetween(node: Node, at: Node): boolean {
  let parent = node.getParent();
  while (parent !== undefined && parent !== at) {
    if (
      Node.isFunctionLikeDeclaration(parent) ||
      Node.isArrowFunction(parent)
    ) {
      return true;
    }
    parent = parent.getParent();
  }
  return false;
}

/** The calls whose promise rejects when one they are given does. */
const KEEPS_REJECTION = new Set([
  "Promise.all",
  "Promise.race",
  "Promise.any",
  "Promise.resolve",
]);

/**
 * What happens to the promise a call returns on its way up to `at`: it is
 * awaited, handed to `at` itself, returned or left unused (dropped), or
 * kept in some other way the run does not follow.
 */
type PromiseFate = "awaited" | "handed" | "dropped" | "kept";

function promiseFate(node: Node, at: Node): PromiseFate {
  let child = node;
  let parent = node.getParent();
  while (parent !== undefined && parent !== at) {
    if (Node.isAwaitExpression(parent)) {
      return "awaited";
    }
    if (!passesOn(parent, child)) {
      break;
    }
    child = parent;
    parent = parent.getParent();
  }
  if (parent === at) {
    return "handed";
  }
  const dropped =
    parent !== undefined &&
    (Node.isReturnStatement(parent) || Node.isExpressionStatement(parent));
  return dropped ? "dropped" : "kept";
}

/** Whether `parent` leaves the promise `child` gives the same promise, or one that rejects with what it rejects with. */
function passesOn(parent: Node, child: Node): boolean {
  if (
    Node.isParenthesizedExpression(parent) ||
    Node.isAsExpression(parent) ||
    Node.isNonNullExpression(parent) ||
    Node.isSatisfiesExpression(parent) ||
    Node.isArrayLiteralExpression(parent) ||
    Node.isSpreadElement(parent)
  ) {
    return true;
  }
  if (Node.isConditionalExpression(parent)) {
    return parent.getCondition() !== child;
  }
  if (Node.isPropertyAccessExpression(parent)) {
    return ["then", "finally", "catch"].includes(parent.getName());
  }
  if (Node.isCallExpression(parent)) {
    return (
      parent.getExpression() === child ||
      KEEPS_REJECTION.has(parent.getExpression().getText())
    );
  }
  return false;
}

const READ_CLAUSE: {
  [K in Handler["kind"]]: (
    node: Extract<Handler, { kind: K }>["node"],
    func: Node,
  ) => CatchClause;
} = {
  catch: (clause, func) => {
    const raisesAgain = raisedAgainIn(clause, func);
    return raisesAgain === undefined ? {} : { raisesAgain };
  },
  finally: finallyClause,
  callback: callbackClause,
  settled: () => ({}),
};

const MAYBE_AGAIN: CatchClause = {
  raisesAgain: [{ tests: [], conditional: true }],
};

/** A `finally` that leaves the function drops whatever was thrown, on the paths where it does. */
function finallyClause(block: Block, func: Node): CatchClause {
  try {
    const { statements } = lowerFunctionBody(block, exitsFrom(block), func);
    return leavesOnEveryPath(statements) ? {} : MAYBE_AGAIN;
  } catch (error) {
    if (error instanceof UnmodeledFlow) {
      return MAYBE_AGAIN;
    }
    throw error;
  }
}

/** `.catch((err) => { ... })`: the callback's body read as a `catch`. One the run cannot see into may throw again. */
function callbackClause(handler: Node, func: Node): CatchClause {
  if (!Node.isArrowFunction(handler) && !Node.isFunctionExpression(handler)) {
    return MAYBE_AGAIN;
  }
  const body = handler.getBody();
  const written = handler.getParameters()[0]?.getNameNode();
  const name =
    written !== undefined && Node.isIdentifier(written)
      ? written.getText()
      : null;
  if (!Node.isBlock(body)) {
    return expressionClause(body, name);
  }
  const raisesAgain = raisedAgainInBlock(body, name, func);
  return raisesAgain === undefined ? {} : { raisesAgain };
}

/** `.catch((err) => Promise.reject(err))` rejects again, and `.catch((err) => report(err))` may. */
function expressionClause(body: Node, name: string | null): CatchClause {
  if (rejectsWith(body, name)) {
    return { raisesAgain: true };
  }
  return handsOn(unwrapped(body), name) ? MAYBE_AGAIN : {};
}

function raisedAgainIn(
  clause: TsCatchClause,
  func: Node,
): CatchClause["raisesAgain"] {
  const name = clause.getVariableDeclaration()?.getNameNode();
  return raisedAgainInBlock(
    clause.getBlock(),
    name !== undefined && Node.isIdentifier(name) ? name.getText() : null,
    func,
  );
}

/**
 * The paths through a handler's body that throw the caught error again:
 * `throw err`, `return Promise.reject(err)`, or handing it to a function
 * the caller passed in, such as `next(err)`, or to one of the project's
 * own that throws.
 */
function raisedAgainInBlock(
  block: Block,
  caught: string | null,
  func: Node,
): CatchClause["raisesAgain"] {
  const rebound = caught !== null && assignsTo(block, caught, false);
  const derived = rebound && assignsTo(block, caught, true);
  const name = rebound ? null : caught;
  const raised = derived ? caught : name;
  const throws = throwsIn(block);
  const returns = ownDescendants(block, SyntaxKind.ReturnStatement);
  const thrownAgain = throws.filter((one) =>
    isName(one.getExpression(), raised),
  );
  const rejectedAgain = returns.filter((one) =>
    rejectsWith(one.getExpression(), raised),
  );
  const handedOn = ownDescendants(block, SyntaxKind.CallExpression).filter(
    (call) => handsOn(call, raised),
  );
  const again: Node[] = [...thrownAgain, ...rejectedAgain, ...handedOn];
  if (again.length === 0) {
    return undefined;
  }
  const otherEnds: Node[] = [
    ...throws.filter((one) => !thrownAgain.includes(one)),
    ...returns.filter((one) => !rejectedAgain.includes(one)),
  ];
  const unsure = new Set<Node>([...handedOn, ...(derived ? thrownAgain : [])]);
  try {
    return raisesAgainOf<ConditionNode, Node>({
      ...lowerFunctionBody(block, [...again, ...otherEnds], func),
      again,
      otherEnds,
      unsure: (end) => unsure.has(end) || caughtInside(end, block),
      testOf: (condition) => testOf(condition, name),
    });
  } catch (error) {
    if (error instanceof UnmodeledFlow) {
      return MAYBE_AGAIN.raisesAgain;
    }
    throw error;
  }
}

/** Whether a `try` inside the handler's body is around the end, and may catch what it throws. */
function caughtInside(end: Node, block: Block): boolean {
  let parent = end.getParent();
  while (parent !== undefined && parent !== block) {
    if (Node.isTryStatement(parent)) {
      return true;
    }
    parent = parent.getParent();
  }
  return false;
}

function isName(written: Node | undefined, name: string | null): boolean {
  const inner = written === undefined ? undefined : unwrapped(written);
  return (
    name !== null &&
    inner !== undefined &&
    Node.isIdentifier(inner) &&
    inner.getText() === name
  );
}

/** `Promise.reject(err)` */
function rejectsWith(written: Node | undefined, name: string | null): boolean {
  const inner = written === undefined ? undefined : unwrapped(written);
  return (
    inner !== undefined &&
    Node.isCallExpression(inner) &&
    inner.getExpression().getText() === "Promise.reject" &&
    isName(inner.getArguments()[0], name)
  );
}

/** A call that hands the caught error to code that may throw it: a function the caller passed, or a project function that throws. */
function handsOn(call: Node, name: string | null): boolean {
  if (
    !Node.isCallExpression(call) ||
    !call.getArguments().some((one) => isName(one, name))
  ) {
    return false;
  }
  const callee = call.getExpression();
  const declared = Node.isIdentifier(callee)
    ? (callee.getSymbol()?.getDeclarations() ?? [])
    : [];
  if (declared.some((one) => Node.isParameterDeclaration(one))) {
    return true;
  }
  const behind = functionCalledAt(call);
  if (behind === null) {
    return false;
  }
  recordFileDependency(behind.func.getSourceFile().getFilePath());
  return throwsIn(behind.func).length > 0;
}

/** What a condition tests about the caught error: `err instanceof NotFound`, and `!`, `&&` and `||` of such tests. */
function testOf(
  condition: ConditionNode,
  name: string | null,
): CaughtTest<ConditionNode> | null {
  if (name === null || !Node.isExpression(condition)) {
    return null;
  }
  const inner = unwrapped(condition);
  if (
    Node.isPrefixUnaryExpression(inner) &&
    inner.getOperatorToken() === SyntaxKind.ExclamationToken
  ) {
    return { kind: "not", operand: inner.getOperand() };
  }
  if (!Node.isBinaryExpression(inner)) {
    return null;
  }
  const operator = inner.getOperatorToken().getKind();
  if (operator === SyntaxKind.InstanceOfKeyword) {
    return isName(inner.getLeft(), name)
      ? { kind: "class", listed: classesListed(inner.getRight()) }
      : null;
  }
  const joins: Partial<Record<SyntaxKind, "and" | "or">> = {
    [SyntaxKind.AmpersandAmpersandToken]: "and",
    [SyntaxKind.BarBarToken]: "or",
  };
  const kind = joins[operator];
  return kind === undefined
    ? null
    : { kind, operands: [inner.getLeft(), inner.getRight()] };
}

function unwrapped<T extends Node>(written: T): Node {
  if (
    Node.isParenthesizedExpression(written) ||
    Node.isAsExpression(written) ||
    Node.isNonNullExpression(written)
  ) {
    return unwrapped(written.getExpression());
  }
  return written;
}

/** `err = wrap(err)`: with `fromItself`, only an assignment whose value uses the old one. */
function assignsTo(block: Node, name: string, fromItself: boolean): boolean {
  return ownDescendants(block, SyntaxKind.BinaryExpression).some((one) => {
    if (
      !Node.isBinaryExpression(one) ||
      one.getOperatorToken().getKind() !== SyntaxKind.EqualsToken ||
      !isName(one.getLeft(), name)
    ) {
      return false;
    }
    return !fromItself || mentions(one.getRight(), name);
  });
}

function mentions(written: Node, name: string): boolean {
  return (
    (Node.isIdentifier(written) && written.getText() === name) ||
    written
      .getDescendantsOfKind(SyntaxKind.Identifier)
      .some((used) => used.getText() === name)
  );
}

function throwsIn(root: Node) {
  return ownDescendants(root, SyntaxKind.ThrowStatement);
}

/** The places a `finally` leaves the function from, or the loop around it. */
function exitsFrom(block: Block): Node[] {
  return [
    ...ownDescendants(block, SyntaxKind.ReturnStatement),
    ...ownDescendants(block, SyntaxKind.ThrowStatement),
    ...[
      ...ownDescendants(block, SyntaxKind.BreakStatement),
      ...ownDescendants(block, SyntaxKind.ContinueStatement),
    ].filter((jump) => !insideLoopWithin(jump, block)),
  ];
}

function insideLoopWithin(jump: Node, block: Node): boolean {
  let parent = jump.getParent();
  while (parent !== undefined && parent !== block) {
    if (Node.isIterationStatement(parent) || Node.isSwitchStatement(parent)) {
      return true;
    }
    parent = parent.getParent();
  }
  return false;
}

/** The descendants of one kind, outside the functions written inside `root`. */
function ownDescendants<K extends SyntaxKind>(root: Node, kind: K) {
  return root
    .getDescendantsOfKind(kind)
    .filter((one) => !inCallbackBetween(one, root));
}
