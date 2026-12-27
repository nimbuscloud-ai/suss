/** What Python's own library does with what it's given, as far as the order of a body depends on it. */

import type { KnownCalls } from "@suss/resolution";
import type { Expression } from "@suss/resolution/body";

/** The context managers of the standard library that stop an error in their body. */
const CATCHES: ReadonlySet<string> = new Set([
  "suppress",
  "assertRaises",
  "assertRaisesRegex",
]);

/** The builtins that go through all of a generator before they end. `map` and `enumerate` go on later. */
const USES_UP: ReadonlySet<string> = new Set([
  "all",
  "any",
  "bytes",
  "dict",
  "frozenset",
  "list",
  "max",
  "min",
  "set",
  "sorted",
  "sum",
  "tuple",
]);

/** The name of what an expression calls, `suppress` for `contextlib.suppress`. */
function nameCalled(callee: Expression): string | null {
  if (callee.kind === "member") {
    return callee.name;
  }
  return callee.kind === "read" ? callee.variable.name : null;
}

export const KNOWN_CALLS: Partial<KnownCalls> = {
  /** Any other context manager is taken to let an error through. */
  mayCatch: (object) =>
    object.kind === "call" && CATCHES.has(nameCalled(object.callee) ?? ""),

  usesUpArguments: ({ callee }) =>
    callee.kind === "member"
      ? callee.name === "join"
      : callee.kind === "read" &&
        callee.variable.declaredBy === "outside" &&
        USES_UP.has(callee.variable.name ?? ""),

  emptyIsFalse: true,
};
