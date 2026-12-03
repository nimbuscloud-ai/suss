/**
 * What an object says for one of its fields, for a reader that has to
 * know whether the field may be left out or set to something suss did
 * not read. A request's method is one: the library sends its default
 * only when the options leave the method out, and an options object
 * suss read in part says neither.
 */

import {
  force,
  literalsOf,
  mayBeReplaced,
  mayHaveUnread,
  SET_CAP,
  takenOverUnread,
} from "./value.js";

import type { FieldReading } from "@suss/ir-core";
import type { Value } from "./value.js";

export type { FieldReading };

export const UNREAD_FIELD: FieldReading = { kind: "unread" };

export const ABSENT_FIELD: FieldReading = {
  kind: "read",
  texts: [],
  orAbsent: true,
};

/** What `value` says for the field `name`, or with a null name what the value itself is as text. */
export function fieldReadingOf(
  value: Value,
  name: string | null,
): FieldReading {
  return name === null ? readTexts(value) : readField(value, name);
}

/**
 * What an object has for one field: a value, which may be left out on
 * some runs, no field at all, or something suss did not read.
 */
export type FieldValue =
  | { readonly kind: "set"; readonly value: Value; readonly orAbsent: boolean }
  | { readonly kind: "absent" }
  | { readonly kind: "unread" };

const UNREAD_VALUE: FieldValue = { kind: "unread" };

const ABSENT_VALUE: FieldValue = { kind: "absent" };

/**
 * What `object` has for `name`, when `object` is what a call passes for
 * its options. A field something later may replace is still set, and
 * its value has the mark `mayBeReplaced` reads.
 */
export function fieldValueOf(object: Value, name: string): FieldValue {
  const forced = force(object);
  if (takenOverUnread(forced)) {
    return UNREAD_VALUE;
  }
  if (forced.kind !== "record") {
    return isLeftOut(forced) ? ABSENT_VALUE : UNREAD_VALUE;
  }
  const field = forced.fields.get(name);
  if (field === undefined) {
    return mayHaveUnread(forced, name) ? UNREAD_VALUE : ABSENT_VALUE;
  }
  if (takenOverUnread(field.value)) {
    return UNREAD_VALUE;
  }
  if (field.presence === "one") {
    return { kind: "set", value: field.value, orAbsent: false };
  }
  // An open object with the field on only some runs may have it set by
  // whatever suss did not read on the others.
  return mayHaveUnread(forced, name)
    ? UNREAD_VALUE
    : { kind: "set", value: field.value, orAbsent: true };
}

/** What `object` says for `name`, when `object` is what a call passes for its options. */
export function readField(object: Value, name: string): FieldReading {
  const field = fieldValueOf(object, name);
  if (field.kind !== "set") {
    return field.kind === "absent" ? ABSENT_FIELD : UNREAD_FIELD;
  }
  const reading = readTexts(field.value);
  return reading.kind === "unread" || !field.orAbsent
    ? reading
    : { ...reading, orAbsent: true };
}

/**
 * The texts a field can be, with `fallback` standing in for a field left
 * out, or null when suss couldn't read it. A field that may be left out
 * where there is no fallback is null too, unless no run sets it.
 */
export function textsWithFallback(
  reading: FieldReading,
  fallback: string | undefined,
): readonly string[] | null {
  if (reading.kind === "unread") {
    return null;
  }
  if (!reading.orAbsent) {
    return reading.texts;
  }
  if (fallback !== undefined) {
    return [...reading.texts, fallback];
  }
  return reading.texts.length === 0 ? [] : null;
}

/** Every text a value can be, where a value that is always undefined counts as left out. */
export function readTexts(value: Value): FieldReading {
  const forced = force(value);
  if (takenOverUnread(forced)) {
    return UNREAD_FIELD;
  }
  if (isLeftOut(forced)) {
    return ABSENT_FIELD;
  }
  const texts = literalsOf(forced, SET_CAP);
  if (texts === null) {
    return UNREAD_FIELD;
  }
  return {
    kind: "read",
    texts,
    orAbsent: false,
    ...(mayBeReplaced(forced) ? { mayBeReplaced: true as const } : {}),
  };
}

function isLeftOut(value: Value): boolean {
  return (
    value.kind === "constant" &&
    value.options.length > 0 &&
    value.options.every((option) => option === undefined)
  );
}
