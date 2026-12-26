/**
 * The values a `return` inside an `if`, a `switch` or a loop gives back
 * that the plain reader can't read. The value engine's plain run keeps
 * only the objects an arm that returns made itself, and reads an object
 * from before the branch in the state of the arms that go on. A struct,
 * map or slice a function builds for a local is one object for the
 * whole function, so a write in the returning arm goes missing, and a
 * write after the branch shows up in what the arm gave back. The plain
 * reader leaves such a value unknown. The sound reader keeps what each
 * arm returned, so it reads the value as the arm left it.
 */

import { ownNodesOfType, statementsOf } from "../paths/syntax.js";
import { localDeclarationFor } from "./bindings.js";
import { namedResultsOf, structTypeOf } from "./expressions.js";
import { namedOf, peelParens } from "./nodes.js";
import { isUniverse } from "./origin.js";
import { takesAddress } from "./writes.js";

import type { GoNode } from "../parser.js";
import type { ReadContext } from "./expressions.js";

/** The declaration of the local a returned value is or points at: `x` for `x` or `&x`. */
function returnedLocal(item: GoNode): GoNode | null {
  const bare = peelParens(item);
  const operand = takesAddress(bare) ? bare.childForFieldName("operand") : bare;
  const local =
    operand?.type === "identifier" ? localDeclarationFor(operand) : null;
  return local?.name ?? null;
}

/** The node a value is written as, out past any parentheses and the `&` of `&T{}`. */
function outermostOf(value: GoNode): GoNode {
  const parent = value.parent;
  return parent !== null &&
    (parent.type === "parenthesized_expression" || takesAddress(parent))
    ? outermostOf(parent)
    : value;
}

/** The declaration of the local a value is written to, at its position on the left of `:=`, `=` or a var spec. */
function localGiven(value: GoNode): GoNode[] {
  const at = outermostOf(value);
  const holder = at.parent;
  const statement = holder?.type === "expression_list" ? holder.parent : null;
  if (holder === null || statement === null) {
    return [];
  }
  const index = namedOf(holder).findIndex((one) => one.id === at.id);
  const lefts =
    statement.type === "var_spec"
      ? statement.childrenForFieldName("name")
      : namedOf(statement.childForFieldName("left"));
  const target = lefts[index];
  const local =
    target?.type === "identifier" ? localDeclarationFor(target) : null;
  return local === null ? [] : [local.name];
}

/** Whether a type's zero value is a struct, which the reader builds as an object. */
function zeroIsStruct(type: GoNode | null, context: ReadContext): boolean {
  return type !== null && structTypeOf(type, context) !== null;
}

const BUILDS = new Set(["composite_literal", "call_expression", "var_spec"]);

/** The locals each kind of node gives a value the function builds. */
const BUILT_BY: Record<
  string,
  (node: GoNode, context: ReadContext) => GoNode[]
> = {
  composite_literal: localGiven,
  call_expression: (call, context) => {
    const callee = call.childForFieldName("function");
    return callee?.text === "new" && isUniverse(callee, context.viewOf(call))
      ? localGiven(call)
      : [];
  },
  var_spec: (spec, context) =>
    spec.childForFieldName("value") === null &&
    zeroIsStruct(spec.childForFieldName("type"), context)
      ? spec.childrenForFieldName("name")
      : [],
};

const builtByFunction = new WeakMap<GoNode, ReadonlySet<number>>();

/** The declarations of the locals and named results `fn` gives a struct, a map or a slice it builds. */
function builtLocalsIn(fn: GoNode, context: ReadContext): ReadonlySet<number> {
  const known = builtByFunction.get(fn);
  if (known !== undefined) {
    return known;
  }
  const body = fn.childForFieldName("body");
  const written = (body === null ? [] : ownNodesOfType(body, BUILDS)).flatMap(
    (node) => BUILT_BY[node.type]?.(node, context) ?? [],
  );
  const results = namedResultsOf(fn).filter((name) =>
    zeroIsStruct(name.parent?.childForFieldName("type") ?? null, context),
  );
  const found = new Set([...written, ...results].map((name) => name.id));
  builtByFunction.set(fn, found);
  return found;
}

/**
 * What a `return` inside a branch or a loop of `fn` gives back that the
 * function built: each value that is such a local or its address, or,
 * for a bare `return`, each named result that is one. A `return` that is
 * one of the function's own statements gives back nothing of the kind.
 */
export function builtGivenFromArm(
  statement: GoNode,
  fn: GoNode,
  context: ReadContext,
): GoNode[] {
  if (statementsOf(fn).some((own) => own.id === statement.id)) {
    return [];
  }
  const built = builtLocalsIn(fn, context);
  const [values] = namedOf(statement);
  if (values === undefined) {
    return namedResultsOf(fn).filter((name) => built.has(name.id));
  }
  return namedOf(values).filter((item) => {
    const local = returnedLocal(item);
    return local !== null && built.has(local.id);
  });
}
