/**
 * Which calls may change what they are handed, and which locals a
 * statement hands a call by address. Go code reads into a variable
 * through its address, as `json.Unmarshal(b, &v)` and `row.Scan(&n)`
 * do. Once such a call returns, the local has whatever value the call
 * wrote. The plain reader writes an unknown value to the local after
 * the statement, and the sound reader stops following it.
 */

import { declaresType, localDeclarationFor } from "./bindings.js";
import { namedOf, peelParens } from "./nodes.js";
import { BUILTIN, originOf } from "./origin.js";
import { leavesArgumentsAlone } from "./rows.js";
import { takesAddress } from "./writes.js";

import type { GoNode } from "../parser.js";
import type { FileView } from "./origin.js";

/** The builtins that change an argument: `copy` its destination, `delete` and `clear` a map. */
const CHANGING_BUILTINS = new Set(["copy", "delete", "clear", "close"]);

export function changesArguments(
  call: GoNode,
  viewOf: (node: GoNode) => FileView,
): boolean {
  const callee = call.childForFieldName("function");
  const origin = callee === null ? null : originOf(callee, viewOf(call));
  if (origin === null) {
    return true;
  }
  if (origin.module === BUILTIN) {
    return CHANGING_BUILTINS.has(origin.name);
  }
  return !leavesArgumentsAlone(origin);
}

/** The local `&x` takes the address of, when it is one. */
function addressedLocal(argument: GoNode): GoNode | null {
  const bare = peelParens(argument);
  const operand = bare.childForFieldName("operand");
  if (!takesAddress(bare) || operand?.type !== "identifier") {
    return null;
  }
  const local = localDeclarationFor(operand);
  return local === null || declaresType(local) ? null : operand;
}

/** The calls written in a statement, leaving out those in a function literal, which runs at another time. */
function callsIn(node: GoNode): GoNode[] {
  if (node.type === "func_literal") {
    return [];
  }
  const own = node.type === "call_expression" ? [node] : [];
  return [...own, ...namedOf(node).flatMap(callsIn)];
}

/** Each `x` of an `&x` that a statement hands a call that may write through it. */
export function addressesHandedOn(
  statement: GoNode,
  viewOf: (node: GoNode) => FileView,
): GoNode[] {
  return callsIn(statement)
    .filter((call) => changesArguments(call, viewOf))
    .flatMap((call) =>
      namedOf(call.childForFieldName("arguments")).flatMap(
        (argument) => addressedLocal(argument) ?? [],
      ),
    );
}
