/** The library calls a pack says end a request, and what a path ends at when a call ends it. */

import { originOf } from "../values/origin.js";

import type { PyStatusCall } from "../pack.js";
import type { PyNode } from "../parser.js";
import type { ModuleBinding } from "../scope.js";

/** The listed call with this callee, found through what the file imported the name from. */
export function importedStatusCall(
  callee: PyNode,
  calls: readonly PyStatusCall[],
  module: ModuleBinding,
): PyStatusCall | undefined {
  const origin = originOf(callee, module);
  return origin === null
    ? undefined
    : calls.find((call) => call.callee === `${origin.module}.${origin.name}`);
}

/** What a path ends at when it ends at this call: the statement that is only the call, or else the call itself. */
export function callStatementOf(call: PyNode): PyNode {
  const parent = call.parent;
  return parent?.type === "expression_statement" &&
    parent.namedChildren.length === 1
    ? parent
    : call;
}

/** The call in what `callStatementOf` gave. */
export function endingCallIn(statement: PyNode): PyNode {
  return statement.type === "expression_statement"
    ? (statement.namedChild(0) ?? statement)
    : statement;
}
