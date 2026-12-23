/**
 * What a client's conditions read off its response, for the two
 * spellings a condition can't show by itself:
 *
 *   if requests.get(url).status_code == 404: ...
 *
 *   status = r.status_code
 *   if status == 404: ...
 *
 * Only the response of the request in hand counts. Its status never
 * changes, so a copy of it is still the status at the test. A copy of
 * anything else, `before = task.status`, may be out of date by then, and
 * the condition keeps the local's own name.
 */

import { field } from "./ast.js";
import { onlyValueSetTo } from "./facts/values.js";
import { responseNameOf } from "./responseHandOff.js";
import { peelValue } from "./values/lowering.js";

import type { ValueRef } from "@suss/behavioral-ir";
import type { PyNode } from "./parser.js";
import type { GuardInputs } from "./paths/predicates.js";
import type { HandOffOptions } from "./responseHandOff.js";

/** The reads of the response's status in a client's body, by the id of the node a condition tests. */
export function statusReadsIn(
  body: PyNode,
  members: ReadonlySet<string>,
  response: HandOffOptions,
): GuardInputs {
  const found = new Map<number, ValueRef>();
  const copies = new Set<string>();
  for (const attribute of nodesOf(body, "attribute")) {
    const read = statusRead(attribute, members, response);
    if (read === null) {
      continue;
    }

    if (read.type === "derived") {
      found.set(attribute.id, read);
    }
    const local = localSetTo(attribute);
    if (local !== null && !isAssignedIn(body, attribute.text)) {
      copies.add(local);
    }
  }

  for (const name of copies.size === 0 ? [] : nodesOf(body, "identifier")) {
    const copied = copies.has(name.text) ? onlyValueSetTo(name) : null;
    const read =
      copied === null ? null : statusRead(peelValue(copied), members, response);
    if (read !== null) {
      found.set(name.id, read);
    }
  }
  return found;
}

/** `r.status_code`, or `requests.get(url).status_code` with the call's whole text, as TypeScript has it. */
function statusRead(
  node: PyNode,
  members: ReadonlySet<string>,
  response: HandOffOptions,
): ValueRef | null {
  const member = field(node, "attribute")?.text;
  const written = field(node, "object");
  if (member === undefined || written === null || !members.has(member)) {
    return null;
  }

  const object = peelValue(written);
  const name = responseNameOf(object, response);
  if (name === null) {
    return null;
  }
  return object.type === "identifier"
    ? { type: "dependency", name, accessChain: [member] }
    : {
        type: "derived",
        from: { type: "unresolved", sourceText: object.text },
        derivation: { type: "propertyAccess", property: member },
      };
}

/** The local a statement sets to exactly this value. */
function localSetTo(value: PyNode): string | null {
  const parent = value.parent;
  if (parent?.type === "parenthesized_expression") {
    return localSetTo(parent);
  }
  const targetField = parent === null ? undefined : TARGET[parent.type];
  const target =
    parent === null || targetField === undefined
      ? null
      : field(parent, targetField);
  return target?.type === "identifier" ? target.text : null;
}

/** Where each statement that sets a name writes it. */
const TARGET: Record<string, string> = {
  assignment: "left",
  named_expression: "name",
};

function isAssignedIn(body: PyNode, member: string): boolean {
  return ["assignment", "augmented_assignment"].some((type) =>
    nodesOf(body, type).some((one) => field(one, "left")?.text === member),
  );
}

function nodesOf(body: PyNode, type: string): PyNode[] {
  return body
    .descendantsOfType(type)
    .filter((node): node is PyNode => node !== null);
}
