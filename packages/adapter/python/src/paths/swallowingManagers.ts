/**
 * Context managers of the project that may keep an error to themselves.
 *
 *   class Quietly:
 *       def __exit__(self, kind, error, trace):
 *           return True
 *
 * The path engine knows `contextlib.suppress`. It takes any other manager
 * to raise the error again, which is what nearly all of them do. So whoever
 * ends a path at a call has to look at the managers around that call first.
 */

import {
  booleanLiteralValue,
  children,
  field,
  isFunction,
  stripDecorators,
} from "../ast.js";
import { partsOf } from "../body/making.js";
import { resolveName, scopeAt } from "../scope.js";
import { managersOf, suppressorsOf } from "../suppressors.js";
import {
  calledDefinition,
  moduleOf,
  writtenNodeOf,
} from "../values/evaluator.js";
import { blockOf, endsInRaise, ownNodesIn } from "./lastStatement.js";

import type { Database } from "@suss/datalog";
import type { PyNode } from "../parser.js";

/** Whether a call is in a `with` whose manager may swallow what the call raises. */
export const isInSwallowingManager = (call: PyNode, db: Database): boolean =>
  withsAround(call).some((one) => mayKeepAnError(one, db));

/** Whether a function's statements have a `with` like that anywhere. */
export const hasSwallowingManager = (block: PyNode, db: Database): boolean =>
  ownNodesIn(block, "with_statement").some((one) => mayKeepAnError(one, db));

function withsAround(node: PyNode): PyNode[] {
  const found: PyNode[] = [];
  let around = node.parent;
  while (around !== null && !isFunction(around)) {
    if (around.type === "with_statement") {
      found.push(around);
    }
    around = around.parent;
  }
  return found;
}

const mayKeepAnError = (statement: PyNode, db: Database): boolean =>
  managersOf(statement).some((manager) => maySwallow(manager, db));

function maySwallow(manager: PyNode, db: Database): boolean {
  const made = madeBy(manager, db);
  const callee = made === null ? null : field(made, "function");
  if (made === null || callee === null) {
    return false;
  }
  const cls = writtenNodeOf(callee, db);
  if (cls?.type === "class_definition") {
    return exitsOf(cls, db).some(mayReturnTrue);
  }
  const written = calledDefinition(made, db);
  return written === null
    ? mayComeFromAStar(callee)
    : keepsWhatItIsGiven(written);
}

/** Whether only a `from x import *` can have brought the name in, so that nobody knows what it is. */
function mayComeFromAStar(callee: PyNode): boolean {
  const module = moduleOf(callee);
  return (
    callee.type === "identifier" &&
    module.openImports.length > 0 &&
    resolveName(scopeAt(callee, module), callee.text) === null
  );
}

/** The call a manager was made by, at the `with` or before it. */
function madeBy(manager: PyNode, db: Database): PyNode | null {
  const made = manager.type === "call" ? manager : writtenNodeOf(manager, db);
  return made?.type === "call" ? made : null;
}

/**
 * A `@contextmanager` function gets the error at its `yield`. A `suppress`
 * around that keeps it, and so may an `except` that doesn't end in a raise.
 */
const keepsWhatItIsGiven = (fn: PyNode): boolean =>
  ownNodesIn(fn, "yield").some(
    (given) =>
      withsAround(given).some((one) => suppressorsOf(one).length > 0) ||
      handlersAround(given, fn).some((one) => !endsInRaise(blockOf(one))),
  );

const EXITS: ReadonlySet<string> = new Set(["__exit__", "__aexit__"]);

/** The method that is handed the error, from the class or from the nearest one it inherits from. */
function exitsOf(
  cls: PyNode,
  db: Database,
  seen: ReadonlySet<PyNode> = new Set(),
): PyNode[] {
  if (seen.has(cls)) {
    return [];
  }

  const own = children(field(cls, "body"))
    .map((member) => stripDecorators(member).definition)
    .filter((member) => EXITS.has(field(member, "name")?.text ?? ""));
  if (own.length > 0) {
    return own;
  }
  const beneath = new Set([...seen, cls]);
  return children(field(cls, "superclasses"))
    .flatMap((base) => writtenNodeOf(base, db) ?? [])
    .filter((base) => base.type === "class_definition")
    .flatMap((base) => exitsOf(base, db, beneath));
}

/** An `__exit__` swallows the error by returning something true. */
const mayReturnTrue = (exit: PyNode): boolean =>
  ownNodesIn(exit, "return_statement")
    .flatMap((returned) => partsOf(returned).slice(0, 1))
    .some(
      (value) => value.type !== "none" && booleanLiteralValue(value) !== false,
    );

function handlersAround(node: PyNode, fn: PyNode): PyNode[] {
  const found: PyNode[] = [];
  let inside = node;
  let around = node.parent;
  while (around !== null && around.id !== fn.id) {
    // Only what the `try` block itself raises gets to the handlers.
    if (around.type === "try_statement" && inside.type === "block") {
      const isHandler = ({ type }: PyNode) => type === "except_clause";
      found.push(...partsOf(around).filter(isHandler));
    }
    inside = around;
    around = around.parent;
  }
  return found;
}
