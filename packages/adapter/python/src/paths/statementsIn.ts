/**
 * The statements that the path engine walks, for a function, for a module
 * or for one clause of a `try`.
 */

import {
  type BodyWithNodes,
  type StatementsWithEnds,
  statementsOfPaths,
  statementsOfSteps,
  statementsWithEnds,
  UnmodeledFlow,
} from "@suss/extractor";
import { tryAt } from "@suss/resolution/body";

import { LATER_BODY_TYPES, spanOf } from "../ast.js";
import { bodiesOf } from "../body/index.js";
import { type AroundBody, questionsAbout } from "./bodyQuestions.js";

import type { Body, Steps, Try } from "@suss/resolution/body";
import type { PyNode } from "../parser.js";

type StatementsIn = StatementsWithEnds<PyNode, PyNode>;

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
  const read = bodyWithNodes(body).read(ends.map(spanOf));
  return statementsWithEnds(read, ends, spanOf);
}

/** The same for an `except` or a `finally`, as if nothing were around it. */
export function statementsOfClause(
  clause: PyNode,
  ends: readonly PyNode[],
  around: AroundBody = {},
): StatementsIn {
  const unit = bodyAround(clause);
  const read = statementsOfSteps(
    unit,
    stepsOfClause(clause, unit),
    ends.map(spanOf),
    questionsAbout(clause, around),
  );
  return statementsWithEnds(read, ends, spanOf);
}

function stepsOfClause(clause: PyNode, unit: Body): Steps {
  const tried =
    clause.parent === null ? null : tryAt(unit.steps, spanOf(clause.parent));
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
