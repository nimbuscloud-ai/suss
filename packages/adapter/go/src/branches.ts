/**
 * Whether one call in a function has run by the time another does, going
 * by the branches, loops and returns around the two. A router's `Use` in
 * an `if` covers the routes in that same arm, may cover what comes after
 * the `if`, and never covers the other arm.
 */

import { FUNCTION_TYPES, statementListOf } from "./facts/names.js";
import { localDeclarationFor } from "./values/bindings.js";
import { namedOf, peelParens } from "./values/nodes.js";
import { declaredValueOf } from "./values/writes.js";

import type { Coverage } from "@suss/extractor";
import type { GoNode } from "./parser.js";

/** Whether a function literal runs in place, where it is written, given the call it is an argument of. */
export type RunsInPlace = (call: GoNode) => boolean;

/** Whether the first of two calls in one function has run by the time the second does. */
export function coversCall(
  before: GoNode,
  after: GoNode,
  runsInPlace: RunsInPlace,
): Coverage {
  let coverage: Coverage = "always";
  let child = before;
  let at = before.parent;
  for (; at !== null && !contains(at, after); child = at, at = at.parent) {
    if (isConditional(at, child, runsInPlace)) {
      coverage = "sometimes";
    }
    const end = isArm(at) ? endingOf(at) : null;
    if (end === "leaves") {
      return "never";
    }
  }
  const arms = at === null ? null : armsBetween(at, child, after);
  if (arms === "apart") {
    return loopAround(at as GoNode) === null ? "never" : "sometimes";
  }
  return coverage;
}

/** Whether a call has run by the time the function it is in returns. */
export function runsByReturn(call: GoNode, runsInPlace: RunsInPlace): Coverage {
  let child = call;
  for (let at = call.parent; at !== null; child = at, at = at.parent) {
    if (isBody(at, runsInPlace)) {
      return returnsBefore(at, call) ? "sometimes" : "always";
    }
    if (isConditional(at, child, runsInPlace)) {
      return "sometimes";
    }
  }
  return "always";
}

/** Whether a call is under `defer`, so it runs when its function returns. */
export function isDeferredCall(call: GoNode): boolean {
  return call.parent?.type === "defer_statement";
}

const CLAUSES: ReadonlySet<string> = new Set([
  "expression_case",
  "default_case",
  "type_case",
  "communication_case",
]);

/** Whether a node runs its child on only some of the ways through it. */
function isConditional(
  node: GoNode,
  child: GoNode,
  runsInPlace: RunsInPlace,
): boolean {
  if (node.type === "if_statement") {
    return (
      isField(node, "consequence", child) || isField(node, "alternative", child)
    );
  }
  if (node.type === "for_statement") {
    return isField(node, "body", child) && !runsAtLeastOnce(node);
  }
  if (node.type === "binary_expression") {
    const operator = node.childForFieldName("operator")?.text;
    const isLazy = operator === "&&" || operator === "||";
    return isLazy && isField(node, "right", child);
  }
  if (node.type === "func_literal") {
    return !literalRunsInPlace(node, runsInPlace);
  }
  return CLAUSES.has(node.type) || node.type === "go_statement";
}

function isField(node: GoNode, field: string, child: GoNode): boolean {
  return node.childForFieldName(field)?.id === child.id;
}

/** Whether a literal is called where it is written, or passed to a call that runs it there. */
function literalRunsInPlace(
  literal: GoNode,
  runsInPlace: RunsInPlace,
): boolean {
  const parent = literal.parent;
  if (parent?.type === "call_expression") {
    return true;
  }
  const call = parent?.type === "argument_list" ? parent.parent : null;
  return call !== null && call !== undefined && runsInPlace(call);
}

/** Whether a node is the body a call's own function has, past any literal passed in place. */
function isBody(node: GoNode, runsInPlace: RunsInPlace): boolean {
  if (!FUNCTION_TYPES.has(node.type)) {
    return false;
  }
  const isPassed = node.parent?.type === "argument_list";
  return !isPassed || !literalRunsInPlace(node, runsInPlace);
}

/** A loop with no condition, or one over a list written out with something in it. */
function runsAtLeastOnce(loop: GoNode): boolean {
  const range = loop.namedChildren.find((one) => one.type === "range_clause");
  if (range === undefined) {
    return namedOf(loop).length === 1;
  }
  const over = range.childForFieldName("right");
  const written = over === null ? null : literalBehind(peelParens(over));
  return namedOf(written?.childForFieldName("body") ?? null).length > 0;
}

/** The literal an expression is, or the one a local name is set to where it is declared. */
function literalBehind(over: GoNode): GoNode | null {
  const declared =
    over.type === "identifier" ? localDeclarationFor(over)?.name : undefined;
  const value = declared === undefined ? over : declaredValueOf(declared);
  return value?.type === "composite_literal" ? value : null;
}

/** Whether a node is one way through a branch. */
function isArm(node: GoNode): boolean {
  return (
    CLAUSES.has(node.type) ||
    (node.type === "block" && node.parent?.type === "if_statement")
  );
}

/** Whether an arm ends by leaving the function, so nothing after the branch runs once it does. */
function endingOf(arm: GoNode): "leaves" | null {
  const statements = namedOf(statementListOf(arm) ?? arm);
  const last = statements[statements.length - 1];
  if (last === undefined) {
    return null;
  }
  return last.type === "return_statement" || endsProgram(last)
    ? "leaves"
    : null;
}

const ENDS_PROGRAM = /^(panic|os\.Exit|log\.(Fatal|Panic)\w*)$/;

function endsProgram(statement: GoNode): boolean {
  const call =
    statement.type === "expression_statement"
      ? statement.namedChildren[0]
      : undefined;
  const callee = call?.childForFieldName("function")?.text ?? "";
  return call?.type === "call_expression" && ENDS_PROGRAM.test(callee);
}

/** Whether two nodes under a branch are on ways through it that never both run. */
function armsBetween(
  branch: GoNode,
  child: GoNode,
  after: GoNode,
): "apart" | null {
  if (branch.type === "if_statement") {
    const alternative = branch.childForFieldName("alternative");
    return isField(branch, "consequence", child) &&
      alternative !== null &&
      contains(alternative, after)
      ? "apart"
      : null;
  }
  const isOther = branch.namedChildren.some(
    (one) =>
      CLAUSES.has(one.type) && one.id !== child.id && contains(one, after),
  );
  return CLAUSES.has(child.type) && isOther ? "apart" : null;
}

/** The innermost loop a node is in, inside its own function, or null. */
export function loopAround(node: GoNode): GoNode | null {
  for (
    let at: GoNode | null = node;
    at !== null && !FUNCTION_TYPES.has(at.type);
    at = at.parent
  ) {
    if (at.type === "for_statement") {
      return at;
    }
  }
  return null;
}

/**
 * Whether a function may return before it gets to a call. A return that
 * gives back an error isn't counted, since a program that gets one while
 * it sets up its routes stops.
 */
function returnsBefore(fn: GoNode, call: GoNode): boolean {
  const pending = [fn.childForFieldName("body")];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (node === null || node.startIndex >= call.startIndex) {
      continue;
    }

    if (node.type === "return_statement" && !givesError(fn, node)) {
      return true;
    }

    if (!FUNCTION_TYPES.has(node.type)) {
      pending.push(...node.namedChildren);
    }
  }
  return false;
}

function givesError(fn: GoNode, statement: GoNode): boolean {
  const result = fn.childForFieldName("result");
  const results =
    result?.type === "parameter_list" ? namedOf(result) : [result];
  const last = results[results.length - 1];
  const type = last?.childForFieldName("type") ?? last;
  const given = namedOf(namedOf(statement)[0] ?? null);
  return type?.text === "error" && given[given.length - 1]?.text !== "nil";
}

function contains(outer: GoNode, inner: GoNode): boolean {
  return (
    outer.startIndex <= inner.startIndex && outer.endIndex >= inner.endIndex
  );
}
