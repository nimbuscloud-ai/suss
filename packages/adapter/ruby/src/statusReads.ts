/**
 * What a client's conditions read off its response, for the two
 * spellings a condition can't show by itself:
 *
 *   return if Faraday.get(url).status == 404
 *
 *   status = r.status
 *   return if status == 404
 *
 * Only the response of the request in hand counts. Its status never
 * changes, so a copy of it is still the status at the test. A copy of
 * anything else, `before = task.status`, may be out of date by then, and
 * the condition keeps the local's own name.
 */

import { field, readAsType } from "./ast.js";
import { soleValueOf } from "./facts/locals.js";
import { CONVERSIONS } from "./paths/predicates.js";
import { type ResponseInHand, responseNameOf } from "./responseHandOff.js";

import type { ValueRef } from "@suss/behavioral-ir";
import type { RbNode } from "./parser.js";
import type { GuardInputs } from "./paths/predicates.js";

/** The reads of the response's status in a client's method, by the id of the node a condition tests. */
export function statusReadsIn(
  method: RbNode,
  members: ReadonlySet<string>,
  response: ResponseInHand,
): GuardInputs {
  const found = new Map<number, ValueRef>();
  const add = (node: RbNode, read: ValueRef): void => {
    found.set(node.id, read);
    const around = node.parent;
    if (around !== null && isConversionOf(around, node)) {
      add(around, read);
    }
  };

  const copies = new Set<string>();
  for (const call of nodesOf(method, "call")) {
    const read = statusRead(call, members, response);
    if (read === null) {
      continue;
    }

    if (read.type === "derived") {
      add(call, read);
    }
    const local = localSetTo(call);
    if (local !== null && !isAssignedIn(method, call.text)) {
      copies.add(local);
    }
  }

  for (const name of copies.size === 0 ? [] : nodesOf(method, "identifier")) {
    const copied = copies.has(name.text) ? soleValueOf(name) : null;
    const read =
      copied === null
        ? null
        : statusRead(withoutConversions(copied), members, response);
    if (read !== null) {
      add(name, read);
    }
  }
  return found;
}

/** `r.status`, or `Faraday.get(url).status` with the call's whole text, as TypeScript has it. */
function statusRead(
  node: RbNode,
  members: ReadonlySet<string>,
  response: ResponseInHand,
): ValueRef | null {
  const member = field(node, "method")?.text;
  const object = field(node, "receiver");
  if (
    member === undefined ||
    object === null ||
    !members.has(member) ||
    field(node, "arguments") !== null ||
    field(node, "block") !== null
  ) {
    return null;
  }

  const name = responseNameOf(object, response);
  if (name === null) {
    return null;
  }
  return readAsType(object) === "identifier"
    ? { type: "dependency", name, accessChain: [member] }
    : {
        type: "derived",
        from: { type: "unresolved", sourceText: object.text },
        derivation: { type: "propertyAccess", property: member },
      };
}

/** `r.code.to_i` around `r.code`. */
function isConversionOf(node: RbNode, converted: RbNode): boolean {
  return (
    node.type === "call" &&
    CONVERSIONS.has(field(node, "method")?.text ?? "") &&
    field(node, "receiver")?.id === converted.id
  );
}

function withoutConversions(node: RbNode): RbNode {
  const receiver = field(node, "receiver");
  return receiver !== null && isConversionOf(node, receiver)
    ? withoutConversions(receiver)
    : node;
}

/** The local a statement sets to exactly this value, or to a conversion of it. */
function localSetTo(value: RbNode): string | null {
  const parent = value.parent;
  if (parent !== null && isConversionOf(parent, value)) {
    return localSetTo(parent);
  }
  const target = parent?.type === "assignment" ? field(parent, "left") : null;
  return target?.type === "identifier" ? target.text : null;
}

function isAssignedIn(method: RbNode, member: string): boolean {
  return ["assignment", "operator_assignment"].some((type) =>
    nodesOf(method, type).some((one) => field(one, "left")?.text === member),
  );
}

function nodesOf(method: RbNode, type: string): RbNode[] {
  return method
    .descendantsOfType(type)
    .filter((node): node is RbNode => node !== null);
}
