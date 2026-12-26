/**
 * Rust's lowering for the value engine: the expression and statement
 * kinds, where a node is in its function, and the lookups across files,
 * which go through the project's facts when a project is bound. Without
 * them, a name declared outside every function and a call into another
 * function are holes, and only a closure called in place is followed.
 */

import { peeledValue } from "../facts/keys.js";
import { readRole } from "../facts/names.js";
import { identifierName } from "../modules.js";
import { rustConstantText } from "./constantText.js";
import { holeNameOf, lowerExpression, originOf } from "./expressions.js";
import { idOf, isDerived, parsedNodeOf, requiredField } from "./nodes.js";
import { pathOfOrigin, readingCallsOf, rustRows } from "./rows.js";
import { functionOf, siteFinder } from "./sites.js";
import { lowerStatement } from "./statements.js";
import { rustTruthiness } from "./truthiness.js";

import type { Lowering, Row } from "@suss/values";
import type { RustNode } from "../parser.js";
import type { ReadContext } from "./expressions.js";
import type { RustValueNode } from "./nodes.js";
import type { ReadingCalls } from "./rows.js";

export interface EvaluationContext extends ReadContext {
  /** The expression the facts say a name, a member or a call was written as, under a site when one is given. */
  readonly writtenTo: (node: RustNode, site?: string) => RustValueNode | null;
  /** The function, closure or constructor a value is, when calling it runs one of the project's. */
  readonly functionOf: (value: RustNode) => RustNode | null;
}

const nothing = (): null => null;

/** The context of a file read without a project's facts. */
export const WITHOUT_FACTS: EvaluationContext = {
  originOf: nothing,
  writtenTo: nothing,
  functionOf: nothing,
  calledFunction: nothing,
};

/** The function a call runs: a closure called in place, the one a made-up call is of, or the one the facts settle on. */
function callableOf(
  value: RustValueNode,
  context: EvaluationContext,
): RustValueNode | null {
  if (isDerived(value)) {
    return value.derived === "applied" ? value.node : null;
  }

  if (value.type !== "call_expression") {
    return null;
  }
  const bare = peeledValue(requiredField(value, "function"));
  return bare.type === "closure_expression"
    ? bare
    : context.calledFunction(value);
}

/** Whether a call only reads what it is given: every call a row reads is one. */
function leavesArgumentsAlone(
  value: RustValueNode,
  context: EvaluationContext,
  reading: ReadingCalls,
): boolean {
  const node = parsedNodeOf(value);
  if (node?.type !== "call_expression") {
    return false;
  }
  const bare = peeledValue(requiredField(node, "function"));
  if (bare.type === "field_expression") {
    const method = identifierName(requiredField(bare, "field").text);
    return reading.methods.has(method);
  }
  const origin = originOf(bare, context);
  return origin !== null && reading.callees.has(pathOfOrigin(origin));
}

/** The closures and `async` blocks written inside a function. */
function nestedFunctions(root: RustNode): RustNode[] {
  return root.descendantsOfType(["closure_expression", "async_block"]);
}

const ASSIGNMENTS = ["assignment_expression", "compound_assignment_expr"];

/** Whether a closure or an `async` block inside `root` assigns to `name`. */
function mutatedInNested(root: RustValueNode, name: string): boolean {
  return (
    !isDerived(root) &&
    nestedFunctions(root).some((fn) =>
      fn.descendantsOfType(ASSIGNMENTS).some((assignment) => {
        const left = requiredField(assignment, "left");
        return left.type === "identifier" && identifierName(left.text) === name;
      }),
    )
  );
}

/** The names a function reads that nothing inside it declares. */
function freeNamesOf(fn: RustValueNode): readonly string[] {
  const declared = new Set<string>();
  const read = new Set<string>();
  const identifiers = isDerived(fn) ? [] : fn.descendantsOfType("identifier");
  for (const identifier of identifiers) {
    const role = readRole(identifier);
    const name = identifierName(identifier.text);
    if (role === "pattern") {
      declared.add(name);
    }

    if (role === "read") {
      read.add(name);
    }
  }
  return [...read].filter((name) => !declared.has(name));
}

/** The lowering over one context, with the rows for the libraries the run's packs describe after Rust's own. */
export function rustLowering(
  context: EvaluationContext,
  packRows: readonly Row[] = [],
): Lowering<RustValueNode> {
  const rows = [...rustRows, ...packRows];
  const reading = readingCallsOf(rows);
  return {
    idOf,
    expression: (node) => lowerExpression(node, context),
    statement: lowerStatement,
    siteOf: siteFinder(lowerStatement),
    functionOf,
    writtenTo: (node, site) => {
      const parsed = parsedNodeOf(node);
      return parsed === null ? null : context.writtenTo(parsed, site);
    },
    callable: (node) => callableOf(node, context),
    leavesArgumentsAlone: (call) =>
      leavesArgumentsAlone(call, context, reading),
    mutatedInNestedFunction: mutatedInNested,
    freeNamesOf,
    holeNameOf,
    truthiness: rustTruthiness,
    constantText: rustConstantText,
    rows,
  };
}
