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
import { holeNameOf, lowerExpression, originOf } from "./expressions.js";
import { idOf, isDerived, parsedNodeOf, requiredField } from "./nodes.js";
import { isReadingCallee, isReadingMethod, rustRows } from "./rows.js";
import { functionOf, siteFinder } from "./sites.js";
import { lowerStatement } from "./statements.js";
import { rustTruthiness } from "./truthiness.js";

import type { Lowering } from "@suss/values";
import type { RustNode } from "../parser.js";
import type { ReadContext } from "./expressions.js";
import type { RustValueNode } from "./nodes.js";

export interface EvaluationContext extends ReadContext {
  /** The expression the facts say a name, a member or a call was written as, under a site when one is given. */
  readonly writtenTo: (node: RustNode, site?: string) => RustValueNode | null;
}

const nothing = (): null => null;

/** The context of a file read without a project's facts. */
export const WITHOUT_FACTS: EvaluationContext = {
  originOf: nothing,
  writtenTo: nothing,
  calledFunction: nothing,
};

/** The function a call runs: a closure called in place, or the one the facts settle on. */
function callableOf(
  value: RustValueNode,
  context: EvaluationContext,
): RustValueNode | null {
  const node = parsedNodeOf(value);
  if (node?.type !== "call_expression") {
    return null;
  }
  const bare = peeledValue(requiredField(node, "function"));
  if (bare.type === "closure_expression") {
    return bare;
  }
  return context.calledFunction(node);
}

/** Whether a call only reads what it is given: every call a row reads is one. */
function leavesArgumentsAlone(
  value: RustValueNode,
  context: EvaluationContext,
): boolean {
  const node = parsedNodeOf(value);
  if (node?.type !== "call_expression") {
    return false;
  }
  const bare = peeledValue(requiredField(node, "function"));
  if (bare.type === "field_expression") {
    return isReadingMethod(identifierName(requiredField(bare, "field").text));
  }
  const origin = originOf(bare, context);
  return origin !== null && isReadingCallee(origin.module, origin.name);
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

export function rustLowering(
  context: EvaluationContext,
): Lowering<RustValueNode> {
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
    leavesArgumentsAlone: (call) => leavesArgumentsAlone(call, context),
    mutatedInNestedFunction: mutatedInNested,
    freeNamesOf,
    holeNameOf,
    truthiness: rustTruthiness,
    rows: rustRows,
  };
}
