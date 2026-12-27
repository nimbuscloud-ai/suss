/**
 * The calls that catch an exception the way an `except` does: the
 * `contextlib.suppress` a `with` enters, and an `asyncio.gather` that
 * gives exceptions back among its results.
 */

import { children, field } from "./ast.js";
import { evaluatedValue, moduleOf } from "./values/evaluator.js";
import { originOf } from "./values/origin.js";
import { pythonTruthiness } from "./values/truthiness.js";

import type { Database } from "@suss/datalog";
import type { PyNode } from "./parser.js";

/** The managers that end a `with` normally when its body raised. */
const SWALLOWING_MANAGERS = new Set(["contextlib.suppress"]);

const GATHERING_CALLS = new Set(["asyncio.gather"]);

/** The keyword that has a gathering call give exceptions back. */
const GIVES_BACK = "return_exceptions";

/** The managers of a `with` that swallow what its body raises. */
export function suppressorsOf(withStatement: PyNode): PyNode[] {
  return managersOf(withStatement).filter((one) =>
    callsOneOf(one, SWALLOWING_MANAGERS),
  );
}

/** The manager one item of a `with` enters, when it swallows what the body raises. */
export function suppressorIn(item: PyNode): PyNode | null {
  const entered = enteredBy(item);
  return entered !== null && callsOneOf(entered, SWALLOWING_MANAGERS)
    ? entered
    : null;
}

/** The expression of every manager that a `with` enters. */
export function managersOf(withStatement: PyNode): PyNode[] {
  const clause = children(withStatement).find(
    (child) => child.type === "with_clause",
  );
  return children(clause ?? null)
    .filter((item) => item.type === "with_item")
    .flatMap((item) => enteredBy(item) ?? []);
}

/** The `lock` of `with lock as held:`. */
function enteredBy(item: PyNode): PyNode | null {
  const value = field(item, "value") ?? item.namedChild(0);
  return value?.type === "as_pattern" ? value.namedChild(0) : value;
}

/** Whether a call gathers what its arguments return, their exceptions included. */
export function gathersExceptions(call: PyNode, db?: Database): boolean {
  const keyword = children(field(call, "arguments")).find(
    (arg) =>
      arg.type === "keyword_argument" &&
      field(arg, "name")?.text === GIVES_BACK,
  );
  const value = keyword === undefined ? null : field(keyword, "value");
  return (
    value !== null &&
    callsOneOf(call, GATHERING_CALLS) &&
    pythonTruthiness(evaluatedValue(value, db)) === true
  );
}

/** Whether the node is a call to one of these, by the dotted path the file imports it as. */
export function callsOneOf(node: PyNode, paths: ReadonlySet<string>): boolean {
  const callee = node.type === "call" ? field(node, "function") : null;
  const origin = callee === null ? null : originOf(callee, moduleOf(callee));
  return origin !== null && paths.has(`${origin.module}.${origin.name}`);
}
