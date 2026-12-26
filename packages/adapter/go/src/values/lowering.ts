/**
 * Go's lowering for the value engine: the expression and statement
 * kinds, where a node is in its function, and the lookups across files,
 * which go through the project's facts when a project is bound. Without
 * them, a name declared outside every function or a call to a declared
 * function is a hole, and only a function literal called in place is
 * followed.
 */

import {
  bindingNameOf,
  declaresType,
  localDeclarationFor,
} from "./bindings.js";
import { goConstantText } from "./constantText.js";
import { holeNameOf, lowerExpression } from "./expressions.js";
import { changesArguments } from "./handedOn.js";
import {
  idOf,
  isDerived,
  parsedNodeOf,
  peelParens,
  writtenElsewhere,
} from "./nodes.js";
import { isUniverse } from "./origin.js";
import { functionOf, siteFinder } from "./sites.js";
import { plainStatement } from "./statements.js";
import { goTruthiness } from "./truthiness.js";
import { writesIn } from "./writes.js";

import type { Lowering, Row, Statement } from "@suss/values";
import type { GoNode } from "../parser.js";
import type { GoValueNode } from "./nodes.js";
import type { StatementContext } from "./statements.js";

export interface EvaluationContext extends StatementContext {
  /** The expression the facts say a name, a member or a call was written as, with each project call followed, under a site when one is given. */
  readonly writtenTo: (node: GoNode, site?: string) => GoValueNode | null;
  /** `writtenTo` for the evaluator, which runs a call itself, so a name set to one comes to the call. */
  readonly evaluatedAs: (node: GoNode, site?: string) => GoValueNode | null;
}

const nothing = (): null => null;

/** The context of a file read without a project's facts. */
export const WITHOUT_FACTS: EvaluationContext = {
  viewOf: () => ({ names: null }),
  packageTypes: nothing,
  declaredTypeOf: nothing,
  calledFunction: nothing,
  writtenTo: nothing,
  evaluatedAs: nothing,
};

export interface LoweringOptions {
  readonly context: EvaluationContext;
  readonly rows: readonly Row[];
  /** The statement lowering, when it differs from the plain one. */
  readonly statement?: (
    node: GoValueNode,
    context: StatementContext,
  ) => Statement<GoValueNode>;
}

/** The function a call runs: a literal called in place, or the one the facts settle on. */
function callableOf(
  value: GoValueNode,
  context: EvaluationContext,
): GoValueNode | null {
  const node = parsedNodeOf(value);
  if (node?.type !== "call_expression") {
    return null;
  }
  const callee = node.childForFieldName("function");
  const bare = callee === null ? null : peelParens(callee);
  if (bare === null) {
    return null;
  }
  if (bare.type === "func_literal") {
    return bare;
  }
  return isUniverse(bare, context.viewOf(bare))
    ? null
    : context.calledFunction(node);
}

function contains(outer: GoNode, node: GoNode): boolean {
  return (
    node.tree === outer.tree &&
    outer.startIndex <= node.startIndex &&
    node.endIndex <= outer.endIndex
  );
}

/** The variables a function reads that are declared in a function around it. */
function freeNamesOf(fn: GoValueNode): readonly string[] {
  if (isDerived(fn)) {
    return [];
  }
  const found = new Set<string>();
  for (const identifier of fn.descendantsOfType("identifier")) {
    const declaration = localDeclarationFor(identifier);
    if (
      declaration !== null &&
      !declaresType(declaration) &&
      !contains(fn, declaration.name)
    ) {
      found.add(bindingNameOf(declaration.name));
    }
  }
  return [...found];
}

/**
 * Lowers each node once. An evaluator runs the statements ahead of a value
 * again for most values it is asked for, and what a node lowers to depends
 * only on the facts, which an evaluator never outlives.
 */
function onceForEach<T extends object>(
  lower: (node: GoValueNode) => T,
): (node: GoValueNode) => T {
  const lowered = new Map<unknown, T>();
  return (node) => {
    const id = idOf(node);
    const known = lowered.get(id);
    if (known !== undefined) {
      return known;
    }
    const fresh = lower(node);
    lowered.set(id, fresh);
    return fresh;
  };
}

export function goLowering(options: LoweringOptions): Lowering<GoValueNode> {
  const { context, rows } = options;
  const lowerOne = options.statement ?? plainStatement;
  const statement = onceForEach((node) => lowerOne(node, context));
  return {
    idOf,
    expression: onceForEach((node) => lowerExpression(node, context)),
    statement,
    siteOf: siteFinder(statement, functionOf),
    functionOf,
    writtenTo: (node, site) => {
      const parsed = parsedNodeOf(node);
      const written =
        parsed === null ? null : context.evaluatedAs(parsed, site);
      return written === null ? null : writtenElsewhere(written);
    },
    callable: (node) => callableOf(node, context),
    leavesArgumentsAlone: (call) => {
      const parsed = parsedNodeOf(call);
      return (
        parsed?.type === "call_expression" &&
        !changesArguments(parsed, context.viewOf)
      );
    },
    mutatedInNestedFunction: (root, name) =>
      !isDerived(root) && writesIn(root).get(name)?.changedInNested === true,
    freeNamesOf,
    holeNameOf,
    truthiness: goTruthiness,
    constantText: goConstantText,
    rows,
  };
}
