/**
 * Where a node is in its function, and what a function's parameters and
 * body are. A node's place is found by lowering its function from the
 * top and going into whichever statement covers it, so the path always
 * matches the statements the engine runs, made-up ones included. A node
 * outside every function has no place, and the engine reads it with
 * nothing bound.
 */

import { listsOfTry } from "@suss/values";

import { BLANK, enclosingFunction, FUNCTION_TYPES } from "../facts/names.js";
import { statementsOf } from "../paths/syntax.js";
import { bindingNameOf } from "./bindings.js";
import { derived, isDerived, namedOf } from "./nodes.js";
import { hasPrelude, initializerOf, loopConditionOf } from "./statements.js";
import { defaultOf, tagOf, testedCasesOf } from "./switches.js";

import type { FunctionShape, Parameter, Site, Statement } from "@suss/values";
import type { GoNode } from "../parser.js";
import type { Derived, DerivedKind, GoValueNode } from "./nodes.js";

type Lower = (node: GoValueNode) => Statement<GoValueNode>;

function within(node: GoNode, outer: GoNode | null): boolean {
  return (
    outer !== null &&
    node.tree === outer.tree &&
    outer.startIndex <= node.startIndex &&
    node.endIndex <= outer.endIndex
  );
}

/** What a made-up statement covers, so a node inside it is found through it. */
const COVERS: Partial<
  Record<DerivedKind, (statement: Derived, node: GoNode) => boolean>
> = {
  afterInit: ({ node: statement }, node) =>
    statement !== null &&
    node !== statement &&
    within(node, statement) &&
    !within(node, initializerOf(statement)),
  loopTest: ({ node: statement }, node) =>
    statement !== null && within(node, loopConditionOf(statement)),
  tag: ({ node: statement }, node) =>
    statement !== null && within(node, tagOf(statement)),
  caseLink: ({ node: statement, index }, node) =>
    statement !== null &&
    [...testedCasesOf(statement).slice(index), defaultOf(statement)].some(
      (clause) => within(node, clause),
    ),
  asWritten: ({ node: statement }, node) => within(node, statement),
};

function covers(statement: GoValueNode, node: GoNode): boolean {
  if (!isDerived(statement)) {
    return within(node, statement);
  }
  return COVERS[statement.derived]?.(statement, node) ?? false;
}

/** The lists of statements a statement runs, each searched in turn. */
const INNER: Record<
  Statement<GoValueNode>["kind"],
  (shape: Statement<GoValueNode>) => readonly (readonly GoValueNode[])[]
> = {
  block: (shape) => (shape.kind === "block" ? [shape.body] : []),
  loop: (shape) => (shape.kind === "loop" ? [shape.body] : []),
  // The last arm first: a clause that falls through lists the next
  // clause's statements too, and a node there is reached through its own.
  branch: (shape) => (shape.kind === "branch" ? [...shape.arms].reverse() : []),
  try: (shape) => (shape.kind === "try" ? listsOfTry(shape) : []),
  declare: () => [],
  assign: () => [],
  expression: () => [],
  return: () => [],
  throw: () => [],
  opaque: () => [],
};

function pathTo(
  node: GoNode,
  body: readonly GoValueNode[],
  lower: Lower,
): GoValueNode[] {
  const path: GoValueNode[] = [];
  let lists: readonly (readonly GoValueNode[])[] = [body];
  for (;;) {
    const next = lists
      .map((list) => list.find((statement) => covers(statement, node)))
      .find((statement) => statement !== undefined);
    if (next === undefined) {
      return path;
    }
    path.push(next);
    const shape = lower(next);
    lists = INNER[shape.kind](shape);
  }
}

/** The made-up nodes with no place of their own, which the engine reads with nothing bound. */
const PLACELESS = new Set<DerivedKind>(["oneOf", "number", "unknown"]);

/** `siteOf` over one lowering's statements, remembered by node. */
export function siteFinder(
  lower: Lower,
  functionOf: (fn: GoValueNode) => FunctionShape<GoValueNode> | null,
): (node: GoValueNode) => Site<GoValueNode> | null {
  const sites = new Map<unknown, Site<GoValueNode> | null>();
  const siteOf = (node: GoValueNode): Site<GoValueNode> | null => {
    if (isDerived(node)) {
      return node.node === null || PLACELESS.has(node.derived)
        ? null
        : siteOf(node.node);
    }
    const known = sites.get(node.id);
    if (known !== undefined) {
      return known;
    }
    const root = enclosingFunction(node);
    const shape = root === null ? null : functionOf(root);
    const body = shape === null || "expression" in shape.body ? [] : shape.body;
    const site =
      root === null ? null : { root, path: pathTo(node, body, lower) };
    sites.set(node.id, site);
    return site;
  };
  return siteOf;
}

/** The parameters a call fills by position. A variadic one is left to the prelude. */
function parametersOf(fn: GoNode): Parameter<GoValueNode>[] {
  const found: Parameter<GoValueNode>[] = [];
  let position = 0;
  for (const declaration of namedOf(fn.childForFieldName("parameters"))) {
    const names = declaration.childrenForFieldName("name");
    const variadic = declaration.type === "variadic_parameter_declaration";
    for (const name of names) {
      if (!variadic && name.text !== BLANK) {
        found.push({ name: bindingNameOf(name), default: null, position });
      }
      position += 1;
    }
    if (names.length === 0) {
      position += 1;
    }
  }
  return found;
}

/**
 * A function's parameters and body. A method's receiver is not a
 * parameter, since a call passes it apart from the arguments, so a read
 * of it goes to the facts.
 */
export function functionOf(
  node: GoValueNode,
): FunctionShape<GoValueNode> | null {
  if (isDerived(node) || !FUNCTION_TYPES.has(node.type)) {
    return null;
  }
  const prelude = hasPrelude(node) ? [derived("prelude", node)] : [];
  return {
    parameters: parametersOf(node),
    body: [...prelude, ...statementsOf(node)],
  };
}
