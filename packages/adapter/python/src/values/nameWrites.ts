/**
 * Where Python binds a name or writes to a target, and which function
 * the write belongs to. A `for`, a `with ... as`, a `del`, an import and
 * a pattern bind as much as an assignment does.
 */

import { children, field } from "../ast.js";
import { isRoot } from "./lowering.js";

import type { PyNode } from "../parser.js";

export const PARAMETER_HOLDERS: ReadonlySet<string> = new Set([
  "parameters",
  "lambda_parameters",
]);

export const NAMED_PARAMETER_TYPES: ReadonlySet<string> = new Set([
  "default_parameter",
  "typed_parameter",
  "typed_default_parameter",
]);

/** Nodes an assignment target passes through on its way down to a name. */
const PATTERN_TYPES = new Set([
  "pattern_list",
  "tuple_pattern",
  "list_pattern",
  "list_splat_pattern",
  "tuple",
  "list",
  "expression_list",
  "parenthesized_expression",
  "as_pattern_target",
]);

/** A `case` pattern and an import, which bind every name written inside them. */
const BINDING_PLACES = [
  "case_pattern",
  "import_statement",
  "import_from_statement",
];

/** Whether a name or an entry is the target of an assignment, a `for`, a `del` or another write. */
export function isWritten(target: PyNode): boolean {
  if (BINDING_PLACES.some((type) => inside(target, type))) {
    return true;
  }
  let current = target;
  let parent = current.parent;
  while (parent !== null && PATTERN_TYPES.has(parent.type)) {
    current = parent;
    parent = current.parent;
  }
  return parent !== null && bindsThrough(parent, current, target);
}

/** Whether `parent` binds or writes `target`, reached through its child `current`. */
function bindsThrough(
  parent: PyNode,
  current: PyNode,
  target: PyNode,
): boolean {
  if (
    parent.type === "assignment" ||
    parent.type === "augmented_assignment" ||
    parent.type === "for_statement" ||
    parent.type === "for_in_clause"
  ) {
    return field(parent, "left")?.id === current.id;
  }
  if (parent.type === "named_expression") {
    return field(parent, "name")?.id === current.id;
  }
  if (parent.type === "as_pattern") {
    return current.type === "as_pattern_target";
  }
  if (
    parent.type === "function_definition" ||
    parent.type === "class_definition"
  ) {
    return field(parent, "name")?.id === target.id;
  }
  if (NAMED_PARAMETER_TYPES.has(parent.type)) {
    return (field(parent, "name") ?? children(parent)[0])?.id === current.id;
  }
  return (
    PARAMETER_HOLDERS.has(parent.type) ||
    parent.type === "dictionary_splat_pattern" ||
    parent.type === "delete_statement" ||
    parent.type === "global_statement" ||
    parent.type === "nonlocal_statement"
  );
}

function inside(node: PyNode, type: string): boolean {
  let current = node.parent;
  while (current !== null) {
    if (current.type === type) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

/** The function, lambda or module a node is written in. */
export function enclosingRoot(node: PyNode): PyNode | null {
  let current = node.parent;
  while (current !== null && !isRoot(current)) {
    current = current.parent;
  }
  return current;
}
