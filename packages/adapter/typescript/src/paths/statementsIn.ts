/**
 * The statements that the path engine walks, for a function or for one
 * clause of a `try`, and which of them each terminal is in.
 */

import { type Block, type CatchClause, Node, SyntaxKind } from "ts-morph";

import {
  type Home,
  type PathStatements,
  type Span,
  type StatementBlock,
  type StructuredStatement,
  statementsOfPaths,
  statementsOfSteps,
  terminalsByStatement,
  UnmodeledFlow,
} from "@suss/extractor";
import { type Visitor, visitStep } from "@suss/resolution/body";

import { bodiesOf } from "../body/index.js";
import { NO_BARRIERS, startsItsOwnScope } from "../walk/descent.js";
import { spanOf } from "../walk/nodeKeys.js";
import {
  type AroundBody,
  type Endings,
  questionsAbout,
} from "./bodyQuestions.js";

import type { Steps, Try } from "@suss/resolution/body";
import type { ConditionNode } from "../conditions.js";

export interface StatementsIn {
  readonly statements: StatementBlock<ConditionNode>;
  readonly terminalsByStmt: ReadonlyMap<
    StructuredStatement<ConditionNode>,
    readonly Node[]
  >;
  /**
   * The syntax that each terminal's statement is made from. A test between
   * the two, as in `return found ? json(found) : none()`, isn't on any path.
   */
  readonly homes: ReadonlyMap<Node, Node>;
}

/** A function with no call that ends a path. */
export const NO_ENDINGS: Endings = new Map();

const NOTHING_AROUND: AroundBody = {
  barriers: NO_BARRIERS,
  endings: NO_ENDINGS,
};

/**
 * The statements of a function. This throws `UnmodeledFlow` for a terminal
 * that isn't in any of them.
 */
export function statementsOfFunction(
  func: Node,
  terminals: readonly Node[],
  around: AroundBody = NOTHING_AROUND,
): StatementsIn {
  const { body } = bodiesOf(func.getSourceFile().compilerNode).of(
    func.compilerNode,
  );
  const read = statementsOfPaths(
    body,
    terminals.map(spanOf),
    questionsAbout(func, around),
  );
  return withTerminals(func, read, terminals);
}

/** The same for a `catch`, or for the block of a `finally`, as if nothing were around it. */
export function statementsOfClause(
  clause: CatchClause | Block,
  terminals: readonly Node[],
): StatementsIn {
  const read = statementsOfSteps(
    stepsOfClause(clause),
    terminals.map(spanOf),
    questionsAbout(clause, NOTHING_AROUND),
  );
  return withTerminals(clause, read, terminals);
}

function stepsOfClause(clause: CatchClause | Block): Steps {
  const tried = clause.getParentIfKindOrThrow(SyntaxKind.TryStatement);
  const { body } = bodiesOf(clause.getSourceFile().compilerNode).of(
    clause.compilerNode,
  );
  const step = tryAt(body.steps, spanOf(tried));
  if (step === null) {
    throw new UnmodeledFlow("a try without a step");
  }
  return Node.isCatchClause(clause)
    ? step.handlers.flatMap(({ steps }) => steps)
    : step.cleanup;
}

function tryAt(steps: Steps, place: Span): Try | null {
  let found: Try | null = null;
  const visitor: Visitor = {
    step: (one) => {
      if (one.start > place.start || one.end < place.end) {
        return;
      }

      if (one.kind === "try" && one.start === place.start) {
        found = one;
        return;
      }
      visitStep(one, visitor);
    },
    expression: () => {},
    target: () => {},
    test: () => {},
    fragment: () => {},
  };
  for (const step of steps) {
    visitor.step(step);
  }
  return found;
}

// ---------------------------------------------------------------------------
// Terminals
// ---------------------------------------------------------------------------

function withTerminals(
  root: Node,
  read: PathStatements<ConditionNode>,
  terminals: readonly Node[],
): StatementsIn {
  const { terminalsByStmt, homes } = terminalsByStatement(
    terminals,
    (terminal) => homeOf(terminal, root, read),
  );
  return {
    statements: read.statements,
    terminalsByStmt,
    homes: new Map(
      [...homes].map(([node, { span }]) => [node, nodeAround(node, span)]),
    ),
  };
}

/**
 * A node that no step is made from belongs to what's around it, up to its
 * statement. A caller asks for an arrow without braces to get what it returns.
 */
function homeOf(
  terminal: Node,
  root: Node,
  read: PathStatements<ConditionNode>,
): Home<ConditionNode> | null {
  if (terminal === root && Node.isArrowFunction(root)) {
    const value = root.getBody();
    return Node.isBlock(value) ? null : read.homeOf(spanOf(value));
  }
  let at = outOfArrows(terminal, root);
  while (at !== undefined && at !== root) {
    const home = read.homeOf(spanOf(at));
    if (home !== null || Node.isStatement(at)) {
      return home;
    }
    at = at.getParent();
  }
  return null;
}

/**
 * The arrow around a node that has no braces, or the outermost of several.
 * An arrow like that has no statements, so its paths are the ones of the
 * statement that passes it on. A node outside of `root` has none.
 */
function outOfArrows(node: Node, root: Node): Node | undefined {
  let found = node;
  let isInArrow = true;
  let at: Node = node;
  while (at !== root) {
    const parent = at.getParent();
    if (parent === undefined) {
      return undefined;
    }

    if (parent !== root && startsItsOwnScope(parent)) {
      isInArrow &&= Node.isArrowFunction(parent) && !Node.isBlock(at);
      found = isInArrow ? parent : found;
    }
    at = parent;
  }
  return found;
}

/** The node itself or the nearest one around it that covers the place. */
function nodeAround(node: Node, { start, end }: Span): Node {
  let at = node;
  while (at.getStart() > start || at.getEnd() < end) {
    at = at.getParentOrThrow();
  }
  return at;
}
