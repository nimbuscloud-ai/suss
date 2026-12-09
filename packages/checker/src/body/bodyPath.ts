/**
 * Where in the response body a consumer's value comes from.
 *
 * A value is part of the body when it starts at a call's result and goes
 * through one of the consumer's body accessors right away: fetch's
 * `res.json()`, where the accessor is the last part of the call's name,
 * or the `.data` read off what `axios.get(...)` returned. What's read
 * after the accessor is the path, so `body.kind` after
 * `const body = await res.json()` is `["kind"]` and the body itself is
 * `[]`. A value a parameter brought in, such as `props.data.kind`, is not
 * the response, and a method call or an index ends the path with nothing.
 * The README beside this file says how a helper's reads count.
 */

import { type DispatchTable, dispatchByType } from "@suss/ir-core";

import type { Derivation, ValueRef } from "@suss/behavioral-ir";

/** The members a derivation reads: one for a property, none for an await, null for anything else. */
const MEMBERS_READ: DispatchTable<Derivation, string[] | null> = {
  propertyAccess: (d) => [d.property],
  destructured: (d) => [d.field],
  awaited: () => [],
  methodCall: () => null,
  indexAccess: () => null,
};

/** A value read off a call's result: the call's name, and the members read off what it gave back. */
interface ReadOffCall {
  callee: string;
  members: string[];
}

function readOffCall(ref: ValueRef): ReadOffCall | null {
  if (ref.type === "dependency") {
    return { callee: ref.name, members: [...ref.accessChain] };
  }

  if (ref.type !== "derived") {
    return null;
  }

  const from = readOffCall(ref.from);
  const step = dispatchByType(MEMBERS_READ, ref.derivation);
  return from === null || step === null
    ? null
    : { callee: from.callee, members: [...from.members, ...step] };
}

/** The path inside the body that `ref` reads, or null when it doesn't read the body. */
export function bodyPathOf(
  ref: ValueRef,
  accessors: ReadonlySet<string>,
): string[] | null {
  const read = readOffCall(ref);
  if (read === null) {
    return null;
  }

  const lastOfCallee = read.callee.split(".").at(-1) ?? "";
  if (accessors.has(lastOfCallee)) {
    return read.members;
  }

  const [first, ...rest] = read.members;
  return first !== undefined && accessors.has(first) ? rest : null;
}
