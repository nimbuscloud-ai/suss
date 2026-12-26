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
  raisesOnceKept,
  UnmodeledFlow,
} from "@suss/extractor";

import { recordFileDependency } from "../depTracking.js";
import { isNotYetPlaceholder, writesToVariable } from "../facts/assignments.js";
import {
  type StatementsIn,
  statementsOfClause,
  statementsOfFunction,
} from "../paths/statementsIn.js";
import { receiverIsPromiseTyped, thenLikeCall } from "../promiseThen.js";
import { readOnce } from "../readOnce.js";
import { decidesPresence } from "../walk/defaulted.js";
import { passesValueThrough, peelSyntax } from "../walk/unwrap.js";
import { classesListed } from "./exceptionClasses.js";
import { functionCalledAt, symbolBehind } from "./functionBehind.js";
import { isParameter } from "./readName.js";

import type { CatchClause, CaughtBy } from "@suss/behavioral-ir";
import type { CaughtTest } from "@suss/extractor";
import type {
  BreakStatement,
  CallExpression,
  ContinueStatement,
  Identifier,
  NewExpression,
  Symbol as TsSymbol,
} from "ts-morph";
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
  const clauses = new Map<Node | null, () => CatchClause>();
  const clauseOf = (handler: Handler): CatchClause => {
    const clause =
      clauses.get(handler.node) ??
      readOnce(() => READ_CLAUSE[handler.kind](handler.node as never, func));
    clauses.set(handler.node, clause);
    return clause();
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
    passesValueThrough(parent) ||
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
    return {
      ...(raisesAgain === undefined ? {} : { raisesAgain }),
      ...(raisesAgain !== undefined && handsOnOnly(clause)
        ? { handsOn: true as const }
        : {}),
    };
  },
  finally: finallyClause,
  callback: callbackClause,
  settled: () => ({}),
};

const MAYBE_AGAIN: CatchClause = {
  raisesAgain: [{ tests: [], conditional: true }],
};

/** A `finally` that leaves the function drops whatever was thrown, on the paths where it does. */
function finallyClause(block: Block): CatchClause {
  try {
    const { statements } = statementsOfClause(block, []);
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
  const caught =
    written !== undefined && Node.isIdentifier(written) ? written : undefined;
  if (!Node.isBlock(body)) {
    return expressionClause(body, caught?.getText() ?? null);
  }
  // The callback may run after the code that follows it, so nothing after it can raise what it kept.
  const raisesAgain = raisedAgainInBlock(body, caught, null, func);
  return raisesAgain === undefined ? {} : { raisesAgain };
}

/** `.catch((err) => Promise.reject(err))` rejects again, and `.catch((err) => report(err))` may. */
function expressionClause(body: Node, name: string | null): CatchClause {
  if (rejectsWith(body, name)) {
    return { raisesAgain: true };
  }
  return handsOn(peelSyntax(body), name) ? MAYBE_AGAIN : {};
}

function raisedAgainIn(
  clause: TsCatchClause,
  func: Node,
): CatchClause["raisesAgain"] {
  const name = clause.getVariableDeclaration()?.getNameNode();
  return raisedAgainInBlock(
    clause.getBlock(),
    name !== undefined && Node.isIdentifier(name) ? name : undefined,
    clause.getParent(),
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
  caughtName: Identifier | undefined,
  keptAfter: Node | null,
  func: Node,
): CatchClause["raisesAgain"] {
  const caught = caughtName?.getText() ?? null;
  const rebound = caught !== null && assignsTo(block, caught, false);
  const derived = rebound && assignsTo(block, caught, true);
  const name = rebound ? null : caught;
  const raised = derived ? caught : name;
  const throws = throwsIn(block);
  const returns = ownDescendants(block, SyntaxKind.ReturnStatement);
  const symbol =
    caughtName === undefined ? undefined : symbolBehind(caughtName);
  const held = (one: Node): Held => {
    const thrown = Node.isThrowStatement(one) ? one.getExpression() : undefined;
    if (symbol === undefined) {
      return isName(thrown, caught) ? "surely" : "never";
    }
    return heldIn(thrown, symbol);
  };
  const thrownAgain = throws.filter((one) => held(one) !== "never");
  const rejectedAgain = returns.filter((one) =>
    rejectsWith(one.getExpression(), raised),
  );
  const handedOn = ownDescendants(block, SyntaxKind.CallExpression).filter(
    (call) => handsOn(call, raised),
  );
  const again: Node[] = [...thrownAgain, ...rejectedAgain, ...handedOn];
  const kept =
    keptAfter === null || symbol === undefined
      ? undefined
      : keptFor(block, keptAfter, symbol, func);
  if (again.length === 0 && kept === undefined) {
    return undefined;
  }
  const otherEnds = exitsFrom(block).filter((one) => !again.includes(one));
  const unsure = new Set<Node>([
    ...handedOn,
    ...thrownAgain.filter((one) => held(one) === "sometimes"),
  ]);
  try {
    return raisesAgainOf<ConditionNode, Node>({
      ...statementsOfHandler(block, [...again, ...otherEnds]),
      again,
      otherEnds,
      goesOn: (end) =>
        Node.isBreakStatement(end) || Node.isContinueStatement(end),
      unsure: (end) => unsure.has(end) || caughtInside(end, block),
      testOf: (condition) => caughtTestOf(condition, name),
      kept,
    });
  } catch (error) {
    if (error instanceof UnmodeledFlow) {
      return MAYBE_AGAIN.raisesAgain;
    }
    throw error;
  }
}

/** `block` belongs to a `catch`, or to a function that `.catch` or `.then` gets. */
function statementsOfHandler(
  block: Block,
  terminals: readonly Node[],
): StatementsIn {
  const handler = block.getParentOrThrow();
  return Node.isCatchClause(handler)
    ? statementsOfClause(handler, terminals)
    : statementsOfFunction(handler, terminals);
}

/** Whether an expression's value is what a clause caught: surely, sometimes among other values, or never. */
type Held = "surely" | "sometimes" | "never";

/** Reads a name through the values written to it, so `err = e` then `throw err` throws what `e` caught. */
function heldIn(
  expression: Node | undefined,
  caught: TsSymbol | undefined,
): Held {
  if (expression === undefined || caught === undefined) {
    return "never";
  }
  if (isCaught(expression, caught)) {
    return caughtAt(expression, caught);
  }
  // The placeholder a local starts as doesn't count against what it is set to later.
  const values = valuesWrittenTo(expression).filter(
    (value) => isCaught(value, caught) || !isNotYetPlaceholder(value),
  );
  return values.length === 0
    ? "never"
    : heldAcross(
        values.map((value) =>
          isCaught(value, caught) ? caughtAt(value, caught) : "never",
        ),
      );
}

/**
 * What a read of the catch variable itself gives, once the clause may
 * have written it again. The last write by one of the clause's own
 * statements before the read decides it, along with any written under a
 * test after that. `e = new Error()` replaces what was caught, and
 * `e = wrap(e)` may hand it back.
 */
function caughtAt(read: Node, caught: TsSymbol): Held {
  const block = catchBlockOf(read, caught);
  const writes = block === undefined ? [] : writesBefore(block, caught, read);
  if (block === undefined || writes.length === 0) {
    return "surely";
  }
  const own = new Set<Node>(block.getStatements());
  const lastOwn = writes.reduce(
    (last, write, at) => (own.has(write.getParentOrThrow()) ? at : last),
    -1,
  );
  const reaching = lastOwn === -1 ? writes : writes.slice(lastOwn);
  return heldAcross([
    ...(lastOwn === -1 ? ["surely" as const] : []),
    ...reaching
      .flatMap((write) => eitherSideOf(write.getRight()))
      .map((side) => writtenFrom(side, caught)),
  ]);
}

function writtenFrom(value: Node, caught: TsSymbol): Held {
  if (isCaught(value, caught)) {
    return "surely";
  }
  const madeFrom = value
    .getDescendantsOfKind(SyntaxKind.Identifier)
    .some((used) => symbolBehind(used) === caught);
  return madeFrom ? "sometimes" : "never";
}

/** What a read gives when it may be any of these values. */
function heldAcross(values: readonly Held[]): Held {
  if (values.every((one) => one === "surely")) {
    return "surely";
  }
  return values.every((one) => one === "never") ? "never" : "sometimes";
}

/** The block of the catch whose variable this read reads, which scoping puts around the read. */
function catchBlockOf(read: Node, caught: TsSymbol): Block | undefined {
  const clause = read.getFirstAncestor((one) => caughtSymbolOf(one) === caught);
  return Node.isCatchClause(clause) ? clause.getBlock() : undefined;
}

function caughtSymbolOf(clause: Node): TsSymbol | undefined {
  const name = Node.isCatchClause(clause)
    ? clause.getVariableDeclaration()?.getNameNode()
    : undefined;
  return Node.isIdentifier(name) ? symbolBehind(name) : undefined;
}

/** The assignments to the catch variable written in its block before the read. */
function writesBefore(block: Block, caught: TsSymbol, read: Node) {
  return ownDescendants(block, SyntaxKind.BinaryExpression).filter((one) => {
    const target = peelSyntax(one.getLeft());
    return (
      one.getOperatorToken().getKind() === SyntaxKind.EqualsToken &&
      Node.isIdentifier(target) &&
      symbolBehind(target) === caught &&
      one.getEnd() <= read.getStart()
    );
  });
}

/** The values a local takes, when this is a read of a `let` or `var` the run can read every write to. */
function valuesWrittenTo(read: Node): Node[] {
  const inner = peelSyntax(read);
  const local = Node.isIdentifier(inner) ? symbolBehind(inner) : undefined;
  const writes = local === undefined ? undefined : writesToVariable(local);
  if (local === undefined || writes === undefined) {
    return [];
  }
  // `err = err ?? e` keeps what `err` had, which its other writes already say.
  return writes.values
    .flatMap(eitherSideOf)
    .filter((value) => !isCaught(value, local));
}

/** `a ?? b` and `a || b` come out as one side or the other. */
function eitherSideOf(value: Node): Node[] {
  const inner = peelSyntax(value);
  return Node.isBinaryExpression(inner) &&
    EITHER_SIDE.has(inner.getOperatorToken().getKind())
    ? [...eitherSideOf(inner.getLeft()), ...eitherSideOf(inner.getRight())]
    : [inner];
}

function isCaught(value: Node, caught: TsSymbol): boolean {
  const inner = peelSyntax(value);
  return Node.isIdentifier(inner) && symbolBehind(inner) === caught;
}

/**
 * Whether a clause keeps what it caught for a throw after its `try`,
 * `failure = e` then `if (failure) throw failure`. Sure when one of the
 * body's own statements keeps it and only tests of whether it was kept come before the throw.
 */
function keptFor(
  block: Block,
  tried: Node,
  caught: TsSymbol,
  func: Node,
): { unsure: boolean } | undefined {
  const body = bodyBlockOf(func);
  const throws = body === undefined ? [] : throwsIn(body);
  const later = throws.filter(
    (one) =>
      one.getStart() >= tried.getEnd() &&
      heldIn(one.getExpression(), caught) !== "never",
  );
  if (body === undefined || later.length === 0) {
    return undefined;
  }
  const sure =
    keepsAtTopLevel(block, caught) &&
    later.some(
      (one) =>
        heldIn(one.getExpression(), caught) === "surely" &&
        raisesOnceKeptIn(one, throws, body, { tried, caught, func }),
    );
  return { unsure: !sure };
}

function bodyBlockOf(func: Node): Block | undefined {
  const body =
    Node.isBodied(func) || Node.isBodyable(func) ? func.getBody() : undefined;
  return body !== undefined && Node.isBlock(body) ? body : undefined;
}

/** Whether one of the block's own statements writes what the clause caught, so every path leaving by the block's end has kept it. */
function keepsAtTopLevel(block: Block, caught: TsSymbol): boolean {
  return block.getStatements().some((statement) => {
    const written = Node.isExpressionStatement(statement)
      ? peelSyntax(statement.getExpression())
      : undefined;
    return (
      written !== undefined &&
      Node.isBinaryExpression(written) &&
      written.getOperatorToken().getKind() === SyntaxKind.EqualsToken &&
      keepsCaught(written.getRight(), caught)
    );
  });
}

/** `failure = e`, or `failure = failure ?? e`, which is set afterwards because the right side is. */
function keepsCaught(value: Node, caught: TsSymbol): boolean {
  return eitherSideOf(value).some((side) => heldIn(side, caught) !== "never");
}

const EITHER_SIDE = new Set([
  SyntaxKind.BarBarToken,
  SyntaxKind.QuestionQuestionToken,
]);

/** Whether the throw surely runs once the clause has kept what it caught. Code that the paths can't follow may skip it. */
function raisesOnceKeptIn(
  raise: Node,
  throws: readonly Node[],
  body: Block,
  { tried, caught, func }: { tried: Node; caught: TsSymbol; func: Node },
): boolean {
  const otherEnds = [
    ...throws.filter((one) => one !== raise),
    ...ownDescendants(body, SyntaxKind.ReturnStatement),
  ];
  const over = tried.getEnd();
  try {
    return raisesOnceKept<ConditionNode, Node>({
      ...statementsOfFunction(func, [raise, ...otherEnds]),
      raise,
      otherEnds,
      afterHandler: (condition) => condition.getStart() >= over,
      keptPasses: (condition, positive) =>
        decidesPresence(
          condition,
          positive,
          (expression) => heldIn(expression, caught) !== "never",
        ),
    });
  } catch (error) {
    if (error instanceof UnmodeledFlow) {
      return false;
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
  const inner = written === undefined ? undefined : peelSyntax(written);
  return (
    name !== null &&
    inner !== undefined &&
    Node.isIdentifier(inner) &&
    inner.getText() === name
  );
}

/** `Promise.reject(err)` */
function rejectsWith(written: Node | undefined, name: string | null): boolean {
  const inner = written === undefined ? undefined : peelSyntax(written);
  return (
    inner !== undefined &&
    Node.isCallExpression(inner) &&
    inner.getExpression().getText() === "Promise.reject" &&
    isName(inner.getArguments()[0], name)
  );
}

/** A call that hands the caught error to code that may throw it: a function the caller passed, or a project function that throws. */
/** Whether a `catch` passes what it caught on only by calling a parameter with it, `next(err)`, and never throws. */
function handsOnOnly(clause: TsCatchClause): boolean {
  const name = clause.getVariableDeclaration()?.getNameNode();
  const caught = name !== undefined && Node.isIdentifier(name) ? name : null;
  const block = clause.getBlock();
  return (
    caught !== null &&
    throwsIn(block).length === 0 &&
    ownDescendants(block, SyntaxKind.CallExpression).some((call) => {
      const callee = call.getExpression();
      return (
        Node.isIdentifier(callee) &&
        isParameter(callee) &&
        call.getArguments().some((one) => isName(one, caught.getText()))
      );
    })
  );
}

function handsOn(call: Node, name: string | null): boolean {
  if (
    !Node.isCallExpression(call) ||
    !call.getArguments().some((one) => isName(one, name))
  ) {
    return false;
  }
  const callee = call.getExpression();
  if (Node.isIdentifier(callee) && isParameter(callee)) {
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
export function caughtTestOf(
  condition: ConditionNode,
  name: string | null,
): CaughtTest<ConditionNode> | null {
  if (name === null || !Node.isExpression(condition)) {
    return null;
  }
  const inner = peelSyntax(condition);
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

/**
 * Whether a throw throws what the catch it is written in caught, where
 * every call in that catch's `try` runs a function the run reads. What
 * those calls raise is passed on at each call, so the throw adds nothing.
 */
export function rethrowsWhatCallsRaise(node: Node, func: Node): boolean {
  if (!Node.isThrowStatement(node)) {
    return false;
  }
  const clause = node
    .getParentWhile((parent) => !Node.isCatchClause(parent) && parent !== func)
    ?.getParent();
  const caught = Node.isCatchClause(clause)
    ? clause.getVariableDeclaration()?.getNameNode()
    : undefined;
  if (
    !Node.isCatchClause(clause) ||
    caught === undefined ||
    !Node.isIdentifier(caught) ||
    inCallbackBetween(node, clause) ||
    !isName(node.getExpression(), caught.getText()) ||
    assignsTo(clause.getBlock(), caught.getText(), false)
  ) {
    return false;
  }
  const tried = clause.getParentIfKind(SyntaxKind.TryStatement)?.getTryBlock();
  const calls = [
    ...(tried?.getDescendantsOfKind(SyntaxKind.CallExpression) ?? []),
    ...(tried?.getDescendantsOfKind(SyntaxKind.NewExpression) ?? []),
  ];
  return calls.length > 0 && calls.every(runsReadCode);
}

/** The `try` whose catch caught what this throw throws, when it surely throws that. */
export function rethrownTry(node: Node, func: Node): Node | undefined {
  if (!Node.isThrowStatement(node)) {
    return undefined;
  }
  for (const clause of node.getAncestors()) {
    if (
      clause === func ||
      Node.isFunctionLikeDeclaration(clause) ||
      Node.isArrowFunction(clause)
    ) {
      return undefined;
    }
    if (heldIn(node.getExpression(), caughtSymbolOf(clause)) === "surely") {
      return clause.getParent();
    }
  }
  return undefined;
}

function runsReadCode(call: CallExpression | NewExpression): boolean {
  const behind = functionCalledAt(call);
  if (behind === null) {
    return false;
  }
  recordFileDependency(behind.func.getSourceFile().getFilePath());
  return true;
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

/** The places a `catch` or a `finally` leaves the function from, or the loop around it. */
function exitsFrom(block: Block): Node[] {
  return [
    ...ownDescendants(block, SyntaxKind.ReturnStatement),
    ...ownDescendants(block, SyntaxKind.ThrowStatement),
    ...[
      ...ownDescendants(block, SyntaxKind.BreakStatement),
      ...ownDescendants(block, SyntaxKind.ContinueStatement),
    ].filter((jump) => !staysWithin(jump, block)),
  ];
}

/** Whether what the jump goes to the end of is written in the block. */
function staysWithin(
  jump: BreakStatement | ContinueStatement,
  block: Node,
): boolean {
  let parent: Node | undefined = jump.getParent();
  while (parent !== undefined && parent !== block) {
    if (isLeftBy(jump, parent)) {
      return true;
    }
    parent = parent.getParent();
  }
  return false;
}

function isLeftBy(
  jump: BreakStatement | ContinueStatement,
  around: Node,
): boolean {
  const label = jump.getLabel()?.getText();
  if (label !== undefined) {
    return (
      Node.isLabeledStatement(around) && around.getLabel().getText() === label
    );
  }
  return (
    Node.isIterationStatement(around) ||
    (Node.isBreakStatement(jump) && Node.isSwitchStatement(around))
  );
}

/** The descendants of one kind, outside the functions written inside `root`. */
function ownDescendants<K extends SyntaxKind>(root: Node, kind: K) {
  return root
    .getDescendantsOfKind(kind)
    .filter((one) => !inCallbackBetween(one, root));
}
