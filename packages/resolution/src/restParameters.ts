/**
 * A parameter that takes any number of arguments: `...args` in
 * TypeScript, and `*args` and `**options` in Python and Ruby.
 *
 * It is stated the way a written list or dictionary is, as an object with
 * its entries under their positions or names. Each entry is also a
 * parameter of the function, so the rules for a property and for an
 * argument find what a caller passed for `args[1]` or `options["url"]`.
 *
 * An adapter states this only when nothing changes the parameter. After
 * `args.shift()` every entry is under another position.
 */

import type { AddRow } from "./valuePositions.js";

/**
 * How many entries are stated. The source doesn't say how many arguments
 * the callers pass, and few functions are passed more than this.
 */
export const REST_ENTRIES = 8;

/** A rest parameter, and the position of the first argument it takes. */
export interface RestParameter {
  readonly key: string;
  readonly position: number;
}

/** The key of one entry of a rest parameter, which has no expression of its own in the source. */
export function restEntryKey(rest: string, entry: number | string): string {
  return `${rest}[${entry}]`;
}

/** The keys of the entries of a rest parameter that takes arguments by position. */
export function restEntryKeys(rest: string): string[] {
  return Array.from({ length: REST_ENTRIES }, (_, entry) =>
    restEntryKey(rest, entry),
  );
}

const ENTRY_KEY = /^(.*)\[\w+\]$/s;

/** The key of the rest parameter whose entry this key is, or null for any other key. */
export function restOfEntry(key: string): string | null {
  return ENTRY_KEY.exec(key)?.[1] ?? null;
}

/** The rest parameter of a function as a list, and each entry of it as a parameter. */
export function addRestParameterRows(
  add: AddRow,
  func: string,
  { key, position }: RestParameter,
): void {
  add("objectValue", [key]);
  for (const [entry, entryKey] of restEntryKeys(key).entries()) {
    add("holdsProperty", [key, String(entry), entryKey]);
    add("paramOf", [func, String(position + entry), entryKey]);
  }
}

/**
 * What a function's `**options` has under each of these names. Its
 * callers can pass any others too. Whoever asks for one of those adds its
 * rows with `addNamedRestEntry` first.
 */
export function addNamedRestRows(
  add: AddRow,
  func: string,
  rest: string,
  names: Iterable<string>,
): void {
  add("objectValue", [rest]);
  for (const name of names) {
    addNamedRestEntry(add, func, rest, name);
  }
}

/** One keyword argument of the function that arrives in its `**options`. */
export function addNamedRestEntry(
  add: AddRow,
  func: string,
  rest: string,
  name: string,
): void {
  add("holdsProperty", [rest, name, restEntryKey(rest, name)]);
  add("paramNamed", [func, name, restEntryKey(rest, name)]);
}

/** The arguments a call passes by spreading the rest parameter at `key`, the first of them at `position`. */
export function addSpreadRestRows(
  add: AddRow,
  call: string,
  { key, position }: RestParameter,
): void {
  for (const [entry, entryKey] of restEntryKeys(key).entries()) {
    add("callArg", [call, String(position + entry), entryKey]);
  }
}
