/**
 * What a function has done by one place in it, when suss doesn't follow
 * the function's paths: one with a `goto`, or with too many paths to list.
 * A step counts as run only where its block always runs it on the way to
 * that place. Any other step that can come first is in doubt.
 */

import { ownNodesOfType } from "../paths/syntax.js";
import {
  canGoOnPast,
  loopsAround,
  onSomePaths,
  whatEndsTheList,
} from "./placing.js";

import type { IdSet } from "@suss/extractor";
import type { GoNode } from "../parser.js";
import type { PlacedStep } from "./builderSteps.js";
import type { Step } from "./state.js";

interface Body {
  readonly fn: GoNode;
  /** The statements that leave the function. */
  readonly exits: IdSet<GoNode>;
  /** The labeled statements a `goto` jumps to. */
  readonly gotoLabels: readonly GoNode[];
  /** Whether one of them is jumped to from after it. */
  readonly jumpsBack: boolean;
}

/** The steps a path has passed by `at`, or by the end of the function when it is null. */
export function stepsWithoutPaths(
  at: GoNode | null,
  placed: readonly PlacedStep<Step>[],
  body: Body,
): Step[] {
  const each = placed.map(({ node, step }) => {
    if (hasRunBy(at, node, body)) {
      return { hasRun: true, steps: [step] };
    }
    const steps = canComeBefore(at, node, body) ? onSomePaths(step, node) : [];
    return { hasRun: false, steps };
  });
  // The ones in doubt can come in any order, so they count before the others too.
  const inAnyOrder = each.flatMap((one) => (one.hasRun ? [] : one.steps));
  return [...inAnyOrder, ...each.flatMap((one) => one.steps)];
}

const RUNS_PART_OF_IT: ReadonlySet<string> = new Set([
  "if_statement",
  "for_statement",
  "expression_switch_statement",
  "type_switch_statement",
  "select_statement",
]);

/** Whether a statement runs everything in it, as a call does and an `if` doesn't. */
function runsAllOfIt(statement: GoNode): boolean {
  return statement.type === "labeled_statement"
    ? statement.namedChildren.every(runsAllOfIt)
    : !RUNS_PART_OF_IT.has(statement.type);
}

/**
 * Whether a node has run by the time `at` does, whatever path led there.
 * That is true of an earlier statement of a block around `at`, unless a
 * `goto` can land between the two, and of a node in `at` itself.
 */
function hasRunBy(
  at: GoNode | null,
  node: GoNode,
  { fn, gotoLabels }: Body,
): boolean {
  if (at !== null && contains(at, node)) {
    return true;
  }
  const statement = listedAround(node);
  const list = statement?.parent ?? null;
  if (statement === null || list === null || !runsAllOfIt(statement)) {
    return false;
  }
  const from = at === null ? fn.endIndex : at.startIndex;
  const isAround =
    at === null ? list.parent?.parent?.id === fn.id : contains(list, at);
  const isLandedIn = gotoLabels.some(
    (label) =>
      label.parent?.id === list.id &&
      label.startIndex >= statement.endIndex &&
      label.startIndex <= from,
  );
  return isAround && from >= statement.endIndex && !isLandedIn;
}

/** The statement a node is in, out of the ones its innermost block lists. */
function listedAround(node: GoNode): GoNode | null {
  for (let at: GoNode | null = node; at !== null; at = at.parent) {
    if (at.parent?.type === "statement_list") {
      return at;
    }
  }
  return null;
}

/** Whether `other` is in the statement a node is written in, the innermost one of a block. */
export function isWithinStatementOf(node: GoNode, other: GoNode): boolean {
  const statement = listedAround(node);
  return statement === null || contains(statement, other);
}

function contains(around: GoNode, node: GoNode): boolean {
  return (
    node.startIndex >= around.startIndex && node.endIndex <= around.endIndex
  );
}

const GOTOS: ReadonlySet<string> = new Set(["goto_statement"]);

/** Whether a `goto` of the function jumps to one of the labels from after it. */
export function jumpsBackTo(
  gotoLabels: readonly GoNode[],
  fn: GoNode,
): boolean {
  return gotoLabels.some((label) =>
    ownNodesOfType(fn, GOTOS).some(
      (jump) => label.startIndex < jump.startIndex,
    ),
  );
}

/** Whether some path can run the node and get to `at` after it. */
function canComeBefore(at: GoNode | null, node: GoNode, body: Body): boolean {
  if (at === null || body.jumpsBack) {
    return canGoOnPast(node, body.fn, body.exits);
  }

  if (node.startIndex < at.startIndex) {
    const last = lastWithout(at, node);
    return (
      whatEndsTheList(last, body.exits, at.startIndex) !== "leaves" &&
      canGoOnPast(node, last.parent ?? last, body.exits)
    );
  }
  const shared = loopsAround(node, body.fn).find((loop) => contains(loop, at));
  return shared !== undefined && canGoOnPast(node, shared, body.exits);
}

/** The outermost node around `node` that `other` isn't in. */
function lastWithout(other: GoNode, node: GoNode): GoNode {
  let last = node;
  while (last.parent !== null && !contains(last.parent, other)) {
    last = last.parent;
  }
  return last;
}
