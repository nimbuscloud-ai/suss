/**
 * The statements that the path engine walks, for a function, for a module
 * or for one clause of a `try`.
 */

import {
  type BodyWithNodes,
  type PathStatements,
  type StatementBlock,
  type StructuredStatement,
  statementsOfPaths,
  statementsOfSteps,
  terminalsByStatement,
  UnmodeledFlow,
} from "@suss/extractor";
import { tryAt } from "@suss/resolution/body";

import { LATER_BODY_TYPES, spanOf } from "../ast.js";
import { bodiesOf } from "../body/index.js";
import { type AroundBody, questionsAbout } from "./bodyQuestions.js";

import type { Body, Steps, Try } from "@suss/resolution/body";
import type { PyNode } from "../parser.js";

export interface StatementsIn {
  readonly statements: StatementBlock<PyNode>;
  readonly terminalsByStmt: ReadonlyMap<
    StructuredStatement<PyNode>,
    readonly PyNode[]
  >;
}

/** `body` is the block of a function, or a module. */
export function bodyWithNodes(
  body: PyNode,
  around: AroundBody = {},
): BodyWithNodes<PyNode, PyNode> {
  return {
    read: (asked) =>
      statementsOfPaths(bodyAround(body), asked, questionsAbout(body, around)),
    spanOf,
    lineOf: (offset) => body.tree.pointAt(offset).row + 1,
  };
}

/**
 * The statements of a body with these ends in them. This throws
 * `UnmodeledFlow` for an end that isn't in any of them.
 */
export function statementsOfBody(
  body: PyNode,
  ends: readonly PyNode[],
): StatementsIn {
  return withEnds(bodyWithNodes(body).read(ends.map(spanOf)), ends);
}

/** The same for an `except` or a `finally`, as if nothing were around it. */
export function statementsOfClause(
  clause: PyNode,
  ends: readonly PyNode[],
  around: AroundBody = {},
): StatementsIn {
  const read = statementsOfSteps(
    stepsOfClause(clause),
    ends.map(spanOf),
    questionsAbout(clause, around),
  );
  return withEnds(read, ends);
}

function stepsOfClause(clause: PyNode): Steps {
  const tried =
    clause.parent === null
      ? null
      : tryAt(bodyAround(clause).steps, spanOf(clause.parent));
  if (tried === null) {
    throw new UnmodeledFlow("a try without steps");
  }
  return clause.type === "finally_clause"
    ? tried.cleanup
    : stepsOfHandler(tried, clause.startIndex);
}

/** The steps of the handler that starts there. Each `except*` has a `try` for itself, around the one before it. */
function stepsOfHandler({ handlers, steps }: Try, start: number): Steps {
  const [first] = steps;
  const handler = handlers.find((one) => one.start === start);
  return handler === undefined && first?.kind === "try"
    ? stepsOfHandler(first, start)
    : (handler?.steps ?? []);
}

/** The body that a node's statements are in. */
function bodyAround(node: PyNode): Body {
  const bodies = bodiesOf(node.tree.rootNode);
  let owner = node.parent;
  while (owner !== null && !LATER_BODY_TYPES.has(owner.type)) {
    owner = owner.parent;
  }
  return owner === null ? bodies.file.body : bodies.of(owner).body;
}

const withEnds = (
  { statements, homeOf }: PathStatements<PyNode>,
  ends: readonly PyNode[],
): StatementsIn => ({
  statements,
  terminalsByStmt: terminalsByStatement(ends, (end) => homeOf(spanOf(end)))
    .terminalsByStmt,
});
