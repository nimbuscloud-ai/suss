/**
 * Which calls may change what they are handed, and which locals a
 * statement hands a call by address. Go code reads into a variable
 * through its address, as `json.Unmarshal(b, &v)` and `row.Scan(&n)`
 * do. A method that takes a pointer gets its receiver's address the
 * same way, without an `&` in the source. Once such a call returns, the
 * local has whatever value the call wrote. The plain reader writes an
 * unknown value to the local after the statement, and the sound reader
 * stops following it.
 */

import { declaresType, localDeclarationFor } from "./bindings.js";
import { namedOf, peelParens } from "./nodes.js";
import { BUILTIN, originOf } from "./origin.js";
import { leavesArgumentsAlone } from "./rows.js";
import { declaredAsPointer, declaredValueOf, takesAddress } from "./writes.js";

import type { GoNode } from "../parser.js";
import type { FileView } from "./origin.js";
import type { StatementContext } from "./statements.js";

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

/** The local variable at the root of `x`, `x.f` or `x[i]`, when it is one. */
export function localRootOf(node: GoNode): GoNode | null {
  const bare = peelParens(node);
  if (bare.type === "identifier") {
    const local = localDeclarationFor(bare);
    return local === null || declaresType(local) ? null : bare;
  }
  const operand = bare.childForFieldName("operand");
  return operand === null ? null : localRootOf(operand);
}

/** The local a pointer local was declared to point at, as `x` in `p := &x`. */
export function pointeeOf(pointer: GoNode): GoNode | null {
  const bare = peelParens(pointer);
  const local = bare.type === "identifier" ? localDeclarationFor(bare) : null;
  const value = local === null ? undefined : declaredValueOf(local.name);
  return value === undefined ? null : addressedLocal(value);
}

/** What `&x`, `&x.f` or `&x[i]` takes the address of, when it starts at a local. */
function addressedLocal(argument: GoNode): GoNode | null {
  const bare = peelParens(argument);
  const operand = bare.childForFieldName("operand");
  return takesAddress(bare) && operand !== null && localRootOf(operand) !== null
    ? operand
    : null;
}

/** The calls written in a statement, leaving out those in a function literal, which runs at another time. */
function callsIn(node: GoNode): GoNode[] {
  if (node.type === "func_literal") {
    return [];
  }
  const own = node.type === "call_expression" ? [node] : [];
  return [...own, ...namedOf(node).flatMap(callsIn)];
}

/** Whether a method declaration takes its receiver by value, so a call can't change the caller's copy. */
function takesValueReceiver(method: GoNode): boolean {
  const receiver = method
    .childForFieldName("receiver")
    ?.namedChildren.find((child) => child.type === "parameter_declaration");
  const type = receiver?.childForFieldName("type");
  return (
    method.type === "method_declaration" &&
    type !== null &&
    type !== undefined &&
    peelParens(type).type !== "pointer_type"
  );
}

/**
 * The receiver of a method call, `x` or `x.f`, when it starts at a
 * local. Null when the facts find a method that takes its receiver by
 * value.
 */
function receiverOf(
  call: GoNode,
  calledFunction: (call: GoNode) => GoNode | null,
): GoNode | null {
  const callee = call.childForFieldName("function");
  const operand =
    callee?.type === "selector_expression"
      ? callee.childForFieldName("operand")
      : null;
  if (operand === null || localRootOf(operand) === null) {
    return null;
  }
  const method = calledFunction(call);
  return method !== null && takesValueReceiver(method) ? null : operand;
}

/** A local declared as a pointer and handed to a call as it is, which the call can write through as through `&x`. */
function pointerLocal(argument: GoNode): GoNode | null {
  const bare = peelParens(argument);
  return bare.type === "identifier" &&
    localRootOf(bare) !== null &&
    declaredAsPointer(bare)
    ? bare
    : null;
}

/**
 * What a statement hands a call that may write through it: each `x` of
 * an `&x`, a local declared as a pointer, and the receiver of a method
 * call that may take a pointer.
 */
export function addressesHandedOn(
  statement: GoNode,
  context: StatementContext,
): GoNode[] {
  return callsIn(statement)
    .filter((call) => changesArguments(call, context.viewOf))
    .flatMap((call) => [
      ...namedOf(call.childForFieldName("arguments")).flatMap(
        (argument) => addressedLocal(argument) ?? pointerLocal(argument) ?? [],
      ),
      ...[receiverOf(call, context.calledFunction)].flatMap((receiver) =>
        receiver === null ? [] : [receiver],
      ),
    ]);
}

/** The locals an expression reads outside every call in it, by declaration. */
function localsReadOutsideCalls(node: GoNode): number[] {
  if (node.type === "call_expression" || node.type === "func_literal") {
    return [];
  }
  const local = node.type === "identifier" ? localDeclarationFor(node) : null;
  const own = local === null ? [] : [local.name.id];
  return [...own, ...namedOf(node).flatMap(localsReadOutsideCalls)];
}

/**
 * The values of a list, such as the results a `return` gives back, that
 * read a local a call in the list may change, outside every call. Go
 * reads such a local after the calls, so the reader can't tell what the
 * value is.
 */
export function readAfterCalls(
  values: readonly GoNode[],
  context: StatementContext,
): GoNode[] {
  if (values.every((value) => callsIn(value).length === 0)) {
    return [];
  }
  const reads = values.map(localsReadOutsideCalls);
  if (reads.every((locals) => locals.length === 0)) {
    return [];
  }
  const changed = new Set(
    values
      .flatMap((value) => addressesHandedOn(value, context))
      .flatMap((target) => {
        const root = localRootOf(target);
        const local = root === null ? null : localDeclarationFor(root);
        return local === null ? [] : [local.name.id];
      }),
  );
  return values.filter((_value, at) =>
    (reads[at] ?? []).some((local) => changed.has(local)),
  );
}
