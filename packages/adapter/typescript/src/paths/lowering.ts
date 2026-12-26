// lowering.ts: ts-morph statement nodes to StructuredStatement<ConditionNode>.
//
// The only place in the TS adapter that still walks a raw ts-morph
// statement tree for control-flow shape. Everything downstream
// (enumeratePaths.ts, in @suss/extractor) operates on the lowered tree
// alone, never touching a ts-morph Node.

import {
  type Block,
  type Expression,
  Node,
  type Statement,
  type SwitchStatement,
  SyntaxKind,
  ts,
} from "ts-morph";

import {
  type CaseGroup,
  type CaughtIn,
  type ConditionHandle,
  type ExitKind,
  type StatementBlock,
  type StructuredStatement,
  UnmodeledFlow,
} from "@suss/extractor";

import { lineRangeOf } from "../lines.js";
import {
  type DescentBarriers,
  isDescentStop,
  isInlineCallback,
  NO_BARRIERS,
  OWN_SCOPE_KINDS,
  startsItsOwnScope,
} from "../walk/descent.js";
import {
  forEachDescendantOfKinds,
  runsNothing,
  wrapperOf,
} from "../walk/rawDescent.js";
import { peelValue } from "../walk/unwrap.js";
import { caseArmOf, caseArmText } from "./caseArms.js";
import { jumpedOverIn } from "./skippedLines.js";

import type { ConditionNode } from "../conditions.js";

/** The calls a path goes no further than, and whether each one leaves as a return does, as a throw, or by ending the process. */
export type Endings = ReadonlyMap<Node, "return" | "throw" | "exit">;

/** A body with no call that ends a path. */
export const NO_ENDINGS: Endings = new Map();

/**
 * What the walk needs at every node: the pack's sub-unit barriers, the
 * unit root they are relative to, and the map back from a raw statement
 * to what it lowered into.
 */
interface LowerContext {
  readonly func: Node;
  readonly barriers: DescentBarriers;
  readonly rawToStructured: Map<Node, StructuredStatement<ConditionNode>>;
  /** Terminal calls that end the process or throw, so nothing after one runs. */
  readonly endings: Endings;
}

/**
 * Does this statement's own subtree exit the unit (return/throw not
 * nested inside an inner function)? Any throw wins the classification.
 * A call that ends the process leaves the unit the way a return does.
 * Feeds `StructuredStatement.exitKind`, computed once per node here so
 * the generic engine never has to re-walk a subtree to find one.
 */
function exitKindOf(stmt: Node, endings: Endings): ExitKind {
  let sawReturn = false;
  let sawThrow = false;
  const ending = new Map(
    [...endings].map(([node, exit]) => [node.compilerNode, exit]),
  );
  const root = stmt.compilerNode;
  const visit = (raw: ts.Node): undefined => {
    if (raw !== root && OWN_SCOPE_KINDS.has(raw.kind)) {
      return undefined;
    }
    if (runsNothing(raw)) {
      return undefined;
    }
    const exit = ending.get(raw);
    if (
      raw.kind === SyntaxKind.ReturnStatement ||
      exit === "return" ||
      exit === "exit"
    ) {
      sawReturn = true;
    }
    if (raw.kind === SyntaxKind.ThrowStatement || exit === "throw") {
      sawThrow = true;
    }
    ts.forEachChild(raw, visit);
    return undefined;
  };
  visit(root);
  if (sawThrow) {
    return "throw";
  }
  return sawReturn ? "return" : null;
}

const statementsOf = (stmt: Statement | undefined): Statement[] => {
  if (stmt === undefined) {
    return [];
  }
  if (Node.isBlock(stmt)) {
    return stmt.getStatements();
  }
  return [stmt];
};

const LOOP_KINDS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.ForOfStatement,
  SyntaxKind.ForInStatement,
  SyntaxKind.ForStatement,
  SyntaxKind.WhileStatement,
  SyntaxKind.DoStatement,
]);

const isLoop = (stmt: Node): boolean => LOOP_KINDS.has(stmt.getKind());

/** What the clause break check stops at, and the break it looks for. */
const CLAUSE_BREAK_KINDS: ReadonlySet<SyntaxKind> = new Set([
  ...OWN_SCOPE_KINDS,
  ...LOOP_KINDS,
  SyntaxKind.SwitchStatement,
  SyntaxKind.BreakStatement,
]);

function getLoopBody(stmt: Statement): Statement | undefined {
  if (
    Node.isForOfStatement(stmt) ||
    Node.isForInStatement(stmt) ||
    Node.isForStatement(stmt) ||
    Node.isWhileStatement(stmt) ||
    Node.isDoStatement(stmt)
  ) {
    return stmt.getStatement();
  }
  return undefined;
}

const loopHeaderText = (stmt: Statement): string => {
  const text = stmt.getText();
  const bodyStart = text.indexOf("{");
  const header = bodyStart === -1 ? text : text.slice(0, bodyStart);
  return header.trim();
};

const conditionOf = (expr: Expression): ConditionHandle<ConditionNode> => ({
  sourceText: expr.getText(),
  expression: expr,
});

// ---------------------------------------------------------------------------
// Statement lowering
// ---------------------------------------------------------------------------

function lowerStatement(
  stmt: Statement,
  ctx: LowerContext,
): StructuredStatement<ConditionNode> {
  const structured = {
    ...buildStructured(stmt, ctx),
    callbacks: lowerCallbacksIn(ownExpressionsOf(stmt), ctx),
  };
  ctx.rawToStructured.set(stmt, structured);
  return structured;
}

function lowerList(
  stmts: readonly Statement[],
  ctx: LowerContext,
): StructuredStatement<ConditionNode>[] {
  return spliceBlocks(stmts).map((s) => lowerStatement(s, ctx));
}

/**
 * The parts of `stmt` that are not lowered as statements of their own:
 * its test, its header, the value it returns. A callback written in one
 * of these runs where the statement does, and a callback inside a child
 * block is collected when that block's own statements are lowered.
 */
function ownExpressionsOf(stmt: Statement): Node[] {
  if (Node.isIfStatement(stmt) || Node.isSwitchStatement(stmt)) {
    return [stmt.getExpression()];
  }
  if (Node.isWhileStatement(stmt) || Node.isDoStatement(stmt)) {
    return [stmt.getExpression()];
  }
  if (Node.isForOfStatement(stmt) || Node.isForInStatement(stmt)) {
    return [stmt.getInitializer(), stmt.getExpression()];
  }
  if (Node.isForStatement(stmt)) {
    return [
      stmt.getInitializer(),
      stmt.getCondition(),
      stmt.getIncrementor(),
    ].filter((n) => n !== undefined);
  }
  if (Node.isTryStatement(stmt)) {
    return [];
  }
  if (Node.isReturnStatement(stmt) || Node.isThrowStatement(stmt)) {
    const value = stmt.getExpression();
    return value === undefined ? [] : [value];
  }
  if (Node.isBreakStatement(stmt) || Node.isContinueStatement(stmt)) {
    return [];
  }
  return [stmt];
}

/**
 * The lowered bodies of the callbacks this statement passes to calls it
 * makes. Descent stops at anything the pack claimed as a sub-unit and at
 * every named declaration, so the set is the one the effect walk uses.
 */
function lowerCallbacksIn(
  parts: readonly Node[],
  ctx: LowerContext,
): StatementBlock<ConditionNode>[] {
  const bodies: StatementBlock<ConditionNode>[] = [];

  // Only a node that starts its own scope can be a stop or a callback,
  // so nothing else is wrapped.
  const entersScope = (node: Node): boolean => {
    if (isDescentStop(node, ctx.func, ctx.barriers)) {
      return false;
    }
    if (
      !(Node.isArrowFunction(node) || Node.isFunctionExpression(node)) ||
      !isInlineCallback(node, ctx.func, ctx.barriers)
    ) {
      return !startsItsOwnScope(node);
    }
    const body = node.getBody();
    // A concise body has no statements of its own, but a call in it
    // can still take a callback, so the walk keeps going through it.
    if (body !== undefined && Node.isBlock(body)) {
      bodies.push(lowerList(body.getStatements(), ctx));
      return false;
    }
    return true;
  };

  for (const part of parts) {
    const root = part.compilerNode;
    const visit = (raw: ts.Node): undefined => {
      if (
        raw !== root &&
        OWN_SCOPE_KINDS.has(raw.kind) &&
        !entersScope(wrapperOf(part, raw))
      ) {
        return undefined;
      }
      if (runsNothing(raw)) {
        return undefined;
      }
      ts.forEachChild(raw, visit);
      return undefined;
    };
    visit(root);
  }
  return bodies;
}

/**
 * The same, for an arrow written without braces. There is no statement
 * flow to enumerate, so the callbacks in the expression are all the
 * branching the body has.
 */
export function lowerExpressionBodyCallbacks(
  expression: Node,
  func: Node,
  barriers: DescentBarriers = NO_BARRIERS,
): StatementBlock<ConditionNode>[] {
  return lowerCallbacksIn([expression], {
    func,
    barriers,
    rawToStructured: new Map(),
    endings: NO_ENDINGS,
  });
}

/**
 * A bare block only scopes declarations, so its statements belong to
 * the surrounding list. People brace a switch case to scope a const,
 * and the branches inside used to stay hidden behind the block (#191).
 * Recursion keeps a block inside a block flat too.
 */
function spliceBlocks(stmts: readonly Statement[]): Statement[] {
  return stmts.flatMap((s) =>
    Node.isBlock(s) ? spliceBlocks(s.getStatements()) : [s],
  );
}

function buildStructured(
  stmt: Statement,
  ctx: LowerContext,
): StructuredStatement<ConditionNode> {
  const exitKind = exitKindOf(stmt, ctx.endings);
  if (Node.isIfStatement(stmt)) {
    const elseBranch = stmt.getElseStatement();
    return {
      kind: "if",
      condition: conditionOf(stmt.getExpression()),
      thenBody: lowerList(statementsOf(stmt.getThenStatement()), ctx),
      elseBody:
        elseBranch === undefined
          ? null
          : lowerList(statementsOf(elseBranch), ctx),
      exitKind,
    };
  }

  if (Node.isSwitchStatement(stmt)) {
    return {
      kind: "switch",
      groups: lowerSwitchGroups(stmt, ctx),
      exitKind,
    };
  }

  if (isLoop(stmt)) {
    return {
      kind: "loop",
      condition: { sourceText: loopHeaderText(stmt), expression: null },
      body: lowerList(statementsOf(getLoopBody(stmt)), ctx),
      exitKind,
      lines: lineRangeOf(stmt),
    };
  }

  if (Node.isTryStatement(stmt)) {
    const catchClause = stmt.getCatchClause();
    const finallyBlock = stmt.getFinallyBlock();
    return {
      kind: "try",
      site: stmt,
      lines: lineRangeOf(stmt),
      tryBody: lowerList(stmt.getTryBlock().getStatements(), ctx),
      handlers:
        catchClause === undefined
          ? []
          : [lowerList(catchClause.getBlock().getStatements(), ctx)],
      elseBody: null,
      finallyBody:
        finallyBlock === undefined
          ? null
          : lowerList(finallyBlock.getStatements(), ctx),
      exitKind,
    };
  }

  const ending = endingCallOf(stmt, ctx.endings);
  if (Node.isThrowStatement(stmt) || ending === "throw") {
    return {
      kind: "exit",
      exit: "throw",
      exitKind,
      caughtIn: catchesAround(stmt, ctx.func),
    };
  }
  if (ending === "exit") {
    return { kind: "exit", exit: "quit", exitKind };
  }
  if (Node.isReturnStatement(stmt) || ending === "return") {
    return { kind: "exit", exit: "return", exitKind };
  }
  if (Node.isBreakStatement(stmt)) {
    return { kind: "exit", exit: "break", exitKind };
  }
  if (Node.isContinueStatement(stmt)) {
    return { kind: "exit", exit: "continue", exitKind };
  }

  return { kind: "opaque", exitKind };
}

/** The tries around a throw whose `catch` catches it, innermost first. A `catch` catches anything. */
function catchesAround(stmt: Node, func: Node): CaughtIn[] {
  const found: CaughtIn[] = [];
  let child = stmt;
  let parent = stmt.getParent();
  while (
    parent !== undefined &&
    child !== func &&
    !OWN_SCOPE_KINDS.has(child.getKind())
  ) {
    if (
      Node.isTryStatement(parent) &&
      parent.getTryBlock() === child &&
      parent.getCatchClause() !== undefined
    ) {
      found.push({
        site: parent,
        handlers: [0],
        surely: true,
        ...jumpedOverIn(stmt, parent),
      });
    }
    child = parent;
    parent = parent.getParent();
  }
  return found;
}

/**
 * How a statement that is nothing but a call ending the path leaves, as
 * `process.exit(1);` and `return notFound();` do. A call written inside
 * something that decides whether it runs, `failed && process.exit(1)`,
 * does not end every path.
 */
function endingCallOf(
  stmt: Statement,
  endings: Endings,
): "return" | "throw" | "exit" | undefined {
  if (
    endings.size === 0 ||
    !(Node.isExpressionStatement(stmt) || Node.isReturnStatement(stmt))
  ) {
    return undefined;
  }
  const value = stmt.getExpression();
  return value === undefined ? undefined : endings.get(peelValue(value));
}

/**
 * Case-group lowering: merge TypeScript's stacked empty-bodied labels
 * onto the clause that finally has a body. The group's condition is
 * that clause, which tests every label stacked onto it. A default clause
 * anywhere but last is a shape the enumeration declines, checked here
 * against the raw clause order. An empty default still counts (it would
 * have blocked anything after it had it carried a body too): the
 * ordering rule is about TypeScript's own clause-list grammar, not about
 * the lowered shape, so it belongs in lowering rather than in the
 * generic engine.
 */
function lowerSwitchGroups(
  stmt: SwitchStatement,
  ctx: LowerContext,
): CaseGroup<ConditionNode>[] {
  const groups: CaseGroup<ConditionNode>[] = [];
  let sawDefault = false;

  for (const clause of stmt.getClauses()) {
    if (sawDefault) {
      throw new UnmodeledFlow("default clause is not last");
    }

    if (Node.isDefaultClause(clause)) {
      sawDefault = true;
      const stmts = clause.getStatements();
      if (stmts.length === 0) {
        continue; // empty default, behaves like no default at all
      }
      groups.push({
        condition: null,
        ...lowerGroupBody(stmts, ctx),
      });
      continue;
    }

    if (!Node.isCaseClause(clause)) {
      continue;
    }
    const stmts = clause.getStatements();
    const arm = caseArmOf(clause);
    if (arm === null || stmts.length === 0) {
      continue; // a stacked label falls into the next clause's body
    }
    groups.push({
      condition: { sourceText: caseArmText(arm), expression: clause },
      ...lowerGroupBody(stmts, ctx),
    });
  }

  return groups;
}

/**
 * Every break in a clause body must be the clause's last statement, or
 * the whole switch degrades. The caller splices bare blocks first, so
 * this walk catches a break behind if or try nesting, which the
 * lowered tree cannot express. A nested function, switch, or loop is
 * skipped, since each owns its own break.
 */
function validateClauseBreaks(stmts: readonly Statement[]): void {
  const last = stmts[stmts.length - 1];
  for (const stmt of stmts) {
    if (stmt === last && Node.isBreakStatement(stmt)) {
      continue;
    }

    // The descendant walk skips these when it meets them below the
    // root, and a spliced clause can have one AS the root.
    if (Node.isSwitchStatement(stmt) || isLoop(stmt)) {
      continue;
    }
    forEachDescendantOfKinds(stmt, CLAUSE_BREAK_KINDS, (node) => {
      if (Node.isBreakStatement(node)) {
        throw new UnmodeledFlow("non-trailing break in switch clause");
      }
      return true;
    });
    if (Node.isBreakStatement(stmt)) {
      throw new UnmodeledFlow("non-trailing break in switch clause");
    }
  }
}

function lowerGroupBody(
  rawStmts: Statement[],
  ctx: LowerContext,
): { hasTrailingBreak: boolean; body: StructuredStatement<ConditionNode>[] } {
  // Splice before the break rules run, so a break at the end of a
  // braced case counts as the clause's own trailing break.
  const stmts = spliceBlocks(rawStmts);
  validateClauseBreaks(stmts);
  const last = stmts[stmts.length - 1];
  const hasTrailingBreak = last !== undefined && Node.isBreakStatement(last);
  const kept = hasTrailingBreak ? stmts.slice(0, -1) : stmts;
  const body = lowerList(kept, ctx);
  // A trailing break still gets lowered (registered), even though it's
  // excluded from `body` and never enumerated, matching the legacy
  // collector, which also marked it "visited" so a caller-given
  // terminal that happens to name it still resolves a home.
  if (hasTrailingBreak && last !== undefined) {
    lowerStatement(last, ctx);
  }
  return { hasTrailingBreak, body };
}

// ---------------------------------------------------------------------------
// Function-body lowering + terminal association
// ---------------------------------------------------------------------------

export interface LoweredFunctionBody {
  statements: StructuredStatement<ConditionNode>[];
  terminalsByStmt: ReadonlyMap<
    StructuredStatement<ConditionNode>,
    readonly Node[]
  >;
  /**
   * Each given terminal's raw enclosing statement, for the
   * expression-level walk boundary the caller appends after the
   * generic engine returns. Branching below the statement level
   * (ternaries, &&/||, case clauses inside nested callbacks) stays
   * outside the lowered tree entirely, and is composed back in there.
   */
  terminalHomeRaw: ReadonlyMap<Node, Node>;
}

/**
 * Lower a function's block body and associate every caller-given
 * terminal with the statement that encloses it in the lowered tree.
 * Throws `UnmodeledFlow("terminal outside the statement flow")` when a
 * terminal is outside anything the lowering walked, a defensive
 * case, since every caller-given terminal is expected to live inside
 * the body it was found in.
 */
export function lowerFunctionBody(
  body: Block,
  terminalNodes: readonly Node[],
  func: Node = body,
  barriers: DescentBarriers = NO_BARRIERS,
  endings: Endings = NO_ENDINGS,
): LoweredFunctionBody {
  const rawToStructured = new Map<Node, StructuredStatement<ConditionNode>>();
  const ctx: LowerContext = { func, barriers, rawToStructured, endings };
  const statements = lowerList(body.getStatements(), ctx);

  const terminalsByStmt = new Map<StructuredStatement<ConditionNode>, Node[]>();
  const terminalHomeRaw = new Map<Node, Node>();

  for (const terminal of terminalNodes) {
    if (terminal === body) {
      continue; // synthetic fallthrough terminal, the caller handles it
    }
    const home = enclosingLoweredStatement(terminal, body, rawToStructured);
    const structuredHome =
      home === null ? undefined : rawToStructured.get(home);
    if (home === null || structuredHome === undefined) {
      throw new UnmodeledFlow("terminal outside the statement flow");
    }
    terminalHomeRaw.set(terminal, home);
    const list = terminalsByStmt.get(structuredHome) ?? [];
    list.push(terminal);
    terminalsByStmt.set(structuredHome, list);
  }

  return { statements, terminalsByStmt, terminalHomeRaw };
}

/**
 * The nearest ancestor (or self) that lowering visited. Walking up
 * from the terminal, the first statement lowered into the tree is the
 * one whose StructuredStatement should record this terminal.
 */
function enclosingLoweredStatement(
  terminal: Node,
  body: Node,
  rawToStructured: ReadonlyMap<Node, StructuredStatement<ConditionNode>>,
): Node | null {
  let current: Node | undefined = terminal;
  while (current !== undefined && current !== body) {
    if (Node.isStatement(current) && rawToStructured.has(current)) {
      return current;
    }
    current = current.getParent();
  }
  return null;
}
