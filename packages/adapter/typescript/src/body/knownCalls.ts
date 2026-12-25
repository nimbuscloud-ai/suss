/** What the calls in a TypeScript body do to its order, for the paths a runtime pack lists. */

import type { Call, Expression } from "@suss/resolution/body";

/** Whether a call is one of these, such as `process.exit`. Nothing runs after it. */
export function endsWith(paths: readonly string[]): (call: Call) => boolean {
  return ({ callee }) =>
    callee.kind === "member" && paths.includes(pathOf(callee) ?? "");
}

/** `process.exit`, or null for a callee that isn't a name with fields after it. */
function pathOf(expression: Expression): string | null {
  if (expression.kind === "read") {
    return expression.variable.name;
  }
  const object =
    expression.kind === "member" ? pathOf(expression.object) : null;
  return object === null || expression.kind !== "member"
    ? null
    : `${object}.${expression.name}`;
}
