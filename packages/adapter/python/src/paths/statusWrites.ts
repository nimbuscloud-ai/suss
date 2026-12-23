/**
 * A status a route sets on a response object before the library sends
 * it: FastAPI's `response.status_code = 202` on the `Response` it was
 * handed, or Flask's `resp.status_code = 404` on what `make_response`
 * built. Each one is a mark for the path engine, and a return sends the
 * last status set on its path on the object the status goes out with.
 * The pack's `statusWrites` say which attributes set it.
 */

import { unreadableReading, writtenReading } from "@suss/extractor";

import { children, field, rangeOf } from "../ast.js";
import { statusNumberOf } from "./raisedResponses.js";

import type { Reading } from "@suss/extractor";
import type { PyNode } from "../parser.js";
import type { RaisedResponseOptions } from "./raisedResponses.js";

/** One assignment that sets a status. */
export interface StatusWrite {
  node: PyNode;
  /** The name of the object the status is set on. */
  target: string;
  reading: Reading<number>;
}

/** A body written in one of these belongs to the function or class it declares. */
const OWN_SCOPE_TYPES = new Set([
  "function_definition",
  "lambda",
  "class_definition",
]);

/** Every assignment in the body's own statements to one of `attributes` on a plain name, in source order. */
export function statusWritesIn(
  body: PyNode | null,
  attributes: readonly string[],
  options: Pick<RaisedResponseOptions, "module" | "facts" | "constants">,
  found: StatusWrite[] = [],
): StatusWrite[] {
  for (const child of children(body)) {
    if (OWN_SCOPE_TYPES.has(child.type)) {
      continue;
    }
    const write =
      child.type === "assignment"
        ? statusWriteAt(child, attributes, options)
        : null;
    if (write !== null) {
      found.push(write);
    }
    statusWritesIn(child, attributes, options, found);
  }
  return found;
}

function statusWriteAt(
  assignment: PyNode,
  attributes: readonly string[],
  options: Pick<RaisedResponseOptions, "module" | "facts" | "constants">,
): StatusWrite | null {
  const left = field(assignment, "left");
  const value = field(assignment, "right");
  const object = left?.type === "attribute" ? field(left, "object") : null;
  const attribute = left === null ? null : field(left, "attribute");
  if (
    value === null ||
    object?.type !== "identifier" ||
    attribute === null ||
    !attributes.includes(attribute.text)
  ) {
    return null;
  }
  const status = statusNumberOf(value, options);
  return {
    node: assignment,
    target: object.text,
    reading:
      status === null
        ? unreadableReading(
            "This route sets a status that does not come to a number here, so this outcome has no status here",
            rangeOf(value),
          )
        : writtenReading(status, rangeOf(value)),
  };
}

/**
 * The status the last write on a path sets on one of `targets`, or null
 * when the path set none on them. `passed` is the marks in the order the
 * path passed them, and two writes in one statement count in source order.
 */
export function statusSetLastOn(
  passed: readonly PyNode[],
  writesAt: ReadonlyMap<number, readonly StatusWrite[]>,
  targets: readonly string[],
): Reading<number> | null {
  for (let at = passed.length - 1; at >= 0; at--) {
    const writes = writesAt.get((passed[at] as PyNode).id) ?? [];
    const last = [...writes]
      .reverse()
      .find((write) => targets.includes(write.target));
    if (last !== undefined) {
      return last.reading;
    }
  }
  return null;
}

/**
 * What to say in a body whose paths suss couldn't read, when it sets a
 * status on one of `targets` somewhere. The path may have set it or not,
 * so there is no status, only the reason.
 */
export function statusSetSomewhere(
  writes: readonly StatusWrite[],
  targets: readonly string[],
): Reading<number> | null {
  const write = writes.find(({ target }) => targets.includes(target));
  return write === undefined
    ? null
    : unreadableReading(
        "This route sets a status on the response, and suss couldn't tell which of its paths do, so this outcome has no status here",
        rangeOf(write.node),
      );
}
