/**
 * Packs that another pack already includes, as `sqlmodel` has all of
 * `sqlalchemy`'s patterns. Read with both, every call would be recorded
 * twice, and the two could give one model two table names, so whatever
 * picks or loads packs leaves the included one out.
 */

import type { PackDeclaration } from "@suss/ir-core";

/** A pack's `-f` name, with the `-f` names of the packs it includes. */
export interface PackIncluding {
  readonly name: string;
  readonly includes: readonly string[];
}

/** The pack among `others` that has all the patterns of the pack `name`. */
export function packThatIncludes(
  name: string,
  others: readonly PackIncluding[],
): PackIncluding | undefined {
  return others.find((other) => other.includes.includes(name));
}

/** The items without each one whose pack another item's pack includes. */
export function withoutIncludedPacks<T>(
  items: readonly T[],
  nameOf: (item: T) => string,
  declared: ReadonlyArray<{ name: string; declares: PackDeclaration }>,
): T[] {
  const names = new Set(items.map(nameOf));
  const present = declared
    .filter(({ name }) => names.has(name))
    .map(({ name, declares }) => ({ name, includes: declares.includes ?? [] }));
  return items.filter(
    (item) => packThatIncludes(nameOf(item), present) === undefined,
  );
}
