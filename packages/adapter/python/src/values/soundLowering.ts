/**
 * The Python lowering a sound evaluator runs over: the plain one made
 * strict, since a sound run must never give a value some run of the
 * program would not have.
 *
 * - A call inlines only when it calls, by its plain name, an undecorated
 *   function defined under that name, and an `async def` only if awaited.
 * - A name is read only when it is bound once and each later write is a
 *   plain assignment the run reaches in order, outside a loop, `try` or `with`.
 * - A statement that may end the function some way the plain lowering
 *   leaves out, an `except` or a loop's `else`, is opaque.
 * - A statement widens every container it may change or hand on.
 */

import { children, field, isAsync } from "../ast.js";
import { isMethod } from "../receivers.js";
import { containerUses } from "./containerUses.js";
import { caughtInSameFunction, peelValue, pythonLowering } from "./lowering.js";
import {
  enclosingRoot,
  isWritten,
  NAMED_PARAMETER_TYPES,
  PARAMETER_HOLDERS,
} from "./nameWrites.js";
import { pythonSoundRows } from "./rows.js";

import type { Lowering, Statement } from "@suss/values";
import type { PyNode } from "../parser.js";
import type { LoweringOptions } from "./lowering.js";

const NO_OP: Statement<PyNode> = { kind: "block", body: [] };
const OPAQUE: Statement<PyNode> = { kind: "opaque" };

/** Statements that give the function no value and never change an object the evaluator keeps. */
const NO_OP_TYPES = new Set([
  "pass_statement",
  "comment",
  "break_statement",
  "continue_statement",
  "global_statement",
  "nonlocal_statement",
  "import_statement",
  "import_from_statement",
  "future_import_statement",
  "assert_statement",
  "type_alias_statement",
]);

/** Statements whose effect the evaluator cannot follow at all. */
const OPAQUE_TYPES = new Set([
  "delete_statement",
  "match_statement",
  "class_definition",
  "decorated_definition",
]);

const HANDLER_TYPES = new Set([
  "except_clause",
  "except_group_clause",
  "else_clause",
]);

/** A default every call shares, and that nothing can change in place. */
const IMMUTABLE_DEFAULT_TYPES = new Set([
  "none",
  "true",
  "false",
  "integer",
  "float",
  "string",
]);

/** Parameters that gather or divide arguments, which the engine does not bind the way Python does. */
const SPLAT_PARAMETER_TYPES = new Set([
  "list_splat_pattern",
  "dictionary_splat_pattern",
  "keyword_separator",
  "positional_separator",
]);

export function pythonSoundLowering(
  options: Omit<LoweringOptions, "rows">,
): Lowering<PyNode> {
  const base = pythonLowering({ ...options, rows: pythonSoundRows });
  const followedByRoot = new Map<number, ReadonlySet<string>>();
  return {
    ...base,
    expression: (node) =>
      node.type === "function_definition"
        ? { kind: "function", node }
        : base.expression(node),
    statement: (node) => soundStatementOf(node) ?? base.statement(node),
    callable: (node) => {
      const call = peelValue(node);
      const target = call.type === "call" ? base.callable(call) : null;
      return target !== null && callsExactly(node, call, target)
        ? target
        : null;
    },
    followsWrites: (root, name) => {
      let names = followedByRoot.get(root.id);
      if (names === undefined) {
        names = namesFollowed(root);
        followedByRoot.set(root.id, names);
      }
      return names.has(name);
    },
    escapingNames: containerUses(),
  };
}

function soundStatementOf(node: PyNode): Statement<PyNode> | null {
  if (NO_OP_TYPES.has(node.type)) {
    return NO_OP;
  }
  if (OPAQUE_TYPES.has(node.type)) {
    return OPAQUE;
  }
  // The `except` it lands in may read what the steps before it changed.
  if (node.type === "raise_statement" && caughtInSameFunction(node)) {
    return OPAQUE;
  }
  // A function defined here runs later and may change what it reads, so
  // the engine reads it as a function value.
  if (node.type === "function_definition") {
    return { kind: "expression", value: node };
  }
  // A `return` in a `finally` replaces whatever the body returned.
  if (
    node.type === "try_statement" &&
    children(node).some(
      (clause) =>
        HANDLER_TYPES.has(clause.type) ||
        (clause.type === "finally_clause" && returnsFrom(clause)),
    )
  ) {
    return OPAQUE;
  }
  if (
    (node.type === "for_statement" || node.type === "while_statement") &&
    field(node, "alternative") !== null
  ) {
    return OPAQUE;
  }
  // A context manager may swallow an exception, and then the body stops
  // anywhere and the statements after it still run.
  if (node.type === "with_statement") {
    return {
      kind: "branch",
      condition: null,
      arms: [children(field(node, "body")), []],
    };
  }
  return null;
}

/**
 * Whether the call runs `target` and nothing else: it calls by plain
 * name the function defined under that name, which nothing decorates,
 * and gets back what that function returns.
 */
function callsExactly(node: PyNode, call: PyNode, target: PyNode): boolean {
  const callee = field(call, "function");
  const name = callee === null ? null : peelValue(callee);
  if (
    name?.type !== "identifier" ||
    target.type !== "function_definition" ||
    field(target, "name")?.text !== name.text ||
    target.parent?.type === "decorated_definition" ||
    isMethod(target) ||
    hasSplatParameters(target) ||
    yieldsValues(target)
  ) {
    return false;
  }
  return !isAsync(target) || isAwaited(node);
}

function isAwaited(node: PyNode): boolean {
  let current = node;
  while (current.type === "parenthesized_expression") {
    const inner = children(current)[0];
    if (inner === undefined) {
      return false;
    }
    current = inner;
  }
  return current.type === "await";
}

/** A typed splat, `*args: int`, wraps its pattern, so each parameter's children are asked too. */
function hasSplatParameters(fn: PyNode): boolean {
  return children(field(fn, "parameters")).some((parameter) =>
    [parameter, ...children(parameter)].some((part) =>
      SPLAT_PARAMETER_TYPES.has(part.type),
    ),
  );
}

/** Whether a function's own body yields, which makes calling it give back a generator. */
function yieldsValues(fn: PyNode): boolean {
  return writesOwn(fn, "yield");
}

function returnsFrom(clause: PyNode): boolean {
  return writesOwn(clause, "return_statement");
}

/** Whether a node of `type` is written under `node`, outside any function nested in it. */
function writesOwn(node: PyNode, type: string): boolean {
  return children(node).some(
    (child) =>
      child.type === type ||
      (child.type !== "function_definition" &&
        child.type !== "lambda" &&
        writesOwn(child, type)),
  );
}

/**
 * The names whose every write in `root` the engine follows: the first
 * binds the name in a way it trusts, and each one after it is a plain
 * assignment statement the run reaches in order. Every identifier
 * anywhere in `root` that binds or writes counts, a nested function's
 * and a comprehension's included, so a name that is local to something
 * nested inside is untrusted too.
 */
function namesFollowed(root: PyNode): ReadonlySet<string> {
  const writes = new Map<string, PyNode[]>();
  const visit = (node: PyNode): void => {
    for (const child of children(node)) {
      if (child.type === "identifier" && isWritten(child)) {
        writes.set(child.text, [...(writes.get(child.text) ?? []), child]);
      }
      visit(child);
    }
  };
  visit(root);
  const followed = new Set<string>();
  for (const [name, [binding, ...again]] of writes) {
    if (
      binding !== undefined &&
      isTrusted(binding, root) &&
      again.every((write) => isRunInOrder(write, root))
    ) {
      followed.add(name);
    }
  }
  return followed;
}

/** Statements a run passes into once and in order, as long as an `else` belongs to an `if`. */
const IN_ORDER_TYPES = new Set([
  "block",
  "if_statement",
  "elif_clause",
  "else_clause",
]);

/**
 * Whether a write is a plain `name = value` statement that the run
 * reaches once and in order: one of `root`'s own statements, or one
 * inside an `if`. A loop can run a write any number of times, and a
 * `try` or a `with` can stop partway through its body.
 */
function isRunInOrder(id: PyNode, root: PyNode): boolean {
  const assignment = id.parent;
  if (
    assignment?.type !== "assignment" ||
    field(assignment, "left")?.id !== id.id ||
    assignment.parent?.type !== "expression_statement"
  ) {
    return false;
  }
  let parent = assignment.parent.parent;
  while (parent !== null && parent.id !== root.id) {
    if (!passesInOrder(parent)) {
      return false;
    }
    parent = parent.parent;
  }
  return parent !== null;
}

function passesInOrder(node: PyNode): boolean {
  if (node.type === "else_clause") {
    return node.parent?.type === "if_statement";
  }
  return IN_ORDER_TYPES.has(node.type);
}

/** The names `root` and the functions inside it write more than once. */
export function namesWrittenAgain(root: PyNode): ReadonlySet<string> {
  const writes = new Map<string, number>();
  const visit = (node: PyNode): void => {
    for (const child of children(node)) {
      if (child.type === "identifier" && isWritten(child)) {
        writes.set(child.text, (writes.get(child.text) ?? 0) + 1);
      }
      visit(child);
    }
  };
  visit(root);
  return new Set(
    [...writes].flatMap(([name, count]) => (count > 1 ? [name] : [])),
  );
}

/**
 * Whether the write that binds a name is one the engine follows: a plain
 * `name = value` statement in `root` itself, or a parameter of `root`
 * whose default, if it has one, nothing can change in place.
 */
function isTrusted(id: PyNode, root: PyNode): boolean {
  const parent = id.parent;
  if (parent === null) {
    return false;
  }
  if (parent.type === "assignment") {
    return (
      field(parent, "left")?.id === id.id &&
      parent.parent?.type === "expression_statement" &&
      enclosingRoot(parent)?.id === root.id
    );
  }
  if (PARAMETER_HOLDERS.has(parent.type)) {
    return parent.parent?.id === root.id;
  }
  if (!NAMED_PARAMETER_TYPES.has(parent.type)) {
    return false;
  }
  const fallback = field(parent, "value");
  return (
    parent.parent?.parent?.id === root.id &&
    (fallback === null || IMMUTABLE_DEFAULT_TYPES.has(fallback.type))
  );
}
