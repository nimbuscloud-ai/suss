/**
 * The pieces of Go syntax the lowering and the exit reader share: the
 * statements a block or a case lists, a walk of a function's own body
 * that leaves nested function literals to themselves, and where each
 * `break`, `continue` and `goto` goes.
 */

import { FUNCTION_TYPES } from "../facts/names.js";

import type { GoNode } from "../parser.js";

/** The statements a `break` can leave. */
const BREAKABLE = new Set([
  "for_statement",
  "expression_switch_statement",
  "type_switch_statement",
  "select_statement",
]);

/** The statements whose cases a `break` ends, rather than a loop. */
const SWITCH_TYPES: ReadonlySet<string> = new Set([
  "expression_switch_statement",
  "type_switch_statement",
  "select_statement",
]);

/** The statements a block, a case clause or a function body lists, comments left out. */
export function statementsOf(owner: GoNode | null): GoNode[] {
  if (owner === null) {
    return [];
  }
  const holder = FUNCTION_TYPES.has(owner.type)
    ? owner.childForFieldName("body")
    : owner;
  const list = holder?.namedChildren.find(
    (child) => child.type === "statement_list",
  );
  return (list?.namedChildren ?? []).filter(
    (child) => child.type !== "comment",
  );
}

/** The statement a label is written on, or null for a label at the end of a block. */
export function labeledStatementOf(labeled: GoNode): GoNode | null {
  return (
    labeled.namedChildren.find(
      (child) => child.type !== "label_name" && child.type !== "comment",
    ) ?? null
  );
}

/** The label written after a `break`, `continue` or `goto`, or null. */
export function labelOf(jump: GoNode): string | null {
  return (
    jump.namedChildren.find((child) => child.type === "label_name")?.text ??
    null
  );
}

/**
 * Every node of these types in `root`'s own function, in source order. A
 * function literal is one of them, and what is in its body belongs to the
 * literal.
 */
export function ownNodesOfType(
  root: GoNode,
  types: ReadonlySet<string>,
): GoNode[] {
  const found = root.descendantsOfType(types);
  const literals =
    found.length === 0 ? [] : root.descendantsOfType(FUNCTION_TYPES);
  if (literals.length === 0) {
    return found;
  }
  let next = 0;
  let lastInside = 0;
  return found.filter((node) => {
    for (; next < literals.length; next++) {
      const literal = literals[next] as GoNode;
      if (literal.id >= node.id) {
        break;
      }
      lastInside = Math.max(lastInside, literal.lastId);
    }
    return node.id > lastInside;
  });
}

/** The nearest node around `node` that `matches`, stopping at the function `node` is written in. */
function enclosingInFunction(
  node: GoNode,
  matches: (candidate: GoNode) => boolean,
): GoNode | null {
  for (let at = node.parent; at !== null; at = at.parent) {
    if (FUNCTION_TYPES.has(at.type)) {
      return null;
    }

    if (matches(at)) {
      return at;
    }
  }
  return null;
}

const LEAVES: Record<string, (candidate: GoNode) => boolean> = {
  break_statement: (candidate) => BREAKABLE.has(candidate.type),
  continue_statement: (candidate) => candidate.type === "for_statement",
};

/**
 * The statement a `break` or `continue` leaves: the one its label is
 * written on, or else the innermost loop, and for a `break` the innermost
 * switch or select too. Null when its function has no such statement
 * around it, which Go does not compile.
 */
export function jumpTargetOf(jump: GoNode): GoNode | null {
  const label = labelOf(jump);
  if (label !== null) {
    const labeled = enclosingInFunction(
      jump,
      (candidate) =>
        candidate.type === "labeled_statement" && labelOf(candidate) === label,
    );
    return labeled === null ? null : labeledStatementOf(labeled);
  }
  const leaves = LEAVES[jump.type];
  return leaves === undefined ? null : enclosingInFunction(jump, leaves);
}

const LABELED = new Set(["labeled_statement"]);

/** The labeled statement a `goto` jumps to, anywhere in its function. */
export function gotoTargetOf(jump: GoNode, fn: GoNode): GoNode | null {
  const label = labelOf(jump);
  return (
    ownNodesOfType(fn, LABELED).find((labeled) => labelOf(labeled) === label) ??
    null
  );
}

/** Whether a switch or a select is between a jump and the statement it leaves. */
export function leavesThroughSwitch(jump: GoNode, target: GoNode): boolean {
  for (let at = jump.parent; at !== null && at !== target; at = at.parent) {
    if (SWITCH_TYPES.has(at.type)) {
      return true;
    }
  }
  return false;
}

/** Whether `node` is `ancestor` or written inside it. */
function isWithin(node: GoNode, ancestor: GoNode): boolean {
  for (let at: GoNode | null = node; at !== null; at = at.parent) {
    if (at === ancestor) {
      return true;
    }
  }
  return false;
}

/**
 * The call a `defer` or `go` statement runs later, and the function
 * literal it calls, when it calls one written in place.
 */
export function laterCallOf(statement: GoNode): {
  call: GoNode | null;
  literal: GoNode | null;
} {
  const call =
    statement.namedChildren.find((child) => child.type === "call_expression") ??
    null;
  const callee = call?.childForFieldName("function") ?? null;
  return {
    call,
    literal: callee?.type === "func_literal" ? callee : null,
  };
}

/**
 * Whether a node runs when the call a `defer` or `go` statement makes
 * runs, rather than when the statement does: the call itself, or
 * anything in the body of the literal it calls. Its arguments and its
 * receiver are evaluated at the statement.
 */
export function runsWithLaterCall(
  node: GoNode,
  later: { call: GoNode | null; literal: GoNode | null },
): boolean {
  if (node === later.call) {
    return true;
  }
  const body = later.literal?.childForFieldName("body") ?? null;
  return body !== null && isWithin(node, body);
}

/** The one-based line a node starts on. */
export function firstLineOf(node: GoNode): number {
  return node.startPosition.row + 1;
}

/** The one-based line a node ends on. */
export function lastLineOf(node: GoNode): number {
  return node.endPosition.row + 1;
}

/** The lines a node spans, one-based. */
export function linesOf(node: GoNode): { start: number; end: number } {
  return { start: firstLineOf(node), end: lastLineOf(node) };
}
