/**
 * The value a status or a body is read from. A value a function takes
 * from its caller, or from a builder it was given, stays open until the
 * reader is back at the call.
 */

import { heldAt, localKeyOf, ownerOf } from "../builders.js";
import { goNodeAt } from "../factSource.js";
import { peeledValue, valueKeyOf } from "../facts/names.js";
import { WRITING, writesOf } from "./writes.js";

import type { GoFileNames } from "../facts/names.js";
import type { GoNode } from "../parser.js";
import type { GoResponseScope, WrittenStatusRule } from "../terminals.js";
import type { Write } from "./writes.js";

/**
 * A value a status or a body is read from. A parameter is what the caller
 * passed, and a field is what the builder had when the function started.
 */
export type SentValue =
  | {
      readonly kind: "written";
      readonly node: GoNode;
      readonly file: GoFileNames;
    }
  | OpenValue
  | { readonly kind: "zero"; readonly text: string }
  | { readonly kind: "unsettled"; readonly text: string };

/** A field of a builder the function was given, as the builder came. */
export interface OpenField {
  readonly kind: "field";
  readonly id: string;
  readonly field: string;
  readonly text: string;
}

/** A value only the caller can say. It has no node in it, so a terminal can include one as text. */
export type OpenValue =
  | { readonly kind: "parameter"; readonly key: string; readonly text: string }
  | OpenField
  /** The status written before the function was called, and the one it sends when there was none. */
  | ({ readonly kind: "earlier" } & WrittenStatusRule);

const OPEN_MARK = "\u0001";

/** An open value as the text of a terminal's status or body, which the call that fills it reads back. */
export function openText(value: OpenValue): string {
  return `${OPEN_MARK}${JSON.stringify(value)}`;
}

export function openValueIn(text: string | null | undefined): OpenValue | null {
  return text?.startsWith(OPEN_MARK) === true
    ? (JSON.parse(text.slice(OPEN_MARK.length)) as OpenValue)
    : null;
}

/** Whether the function was passed an argument for the parameter keyed `key`, itself or as a literal in one that was. */
function isPassed(key: string, scope: GoResponseScope): boolean {
  return (
    scope.passed.has(key) ||
    (scope.outer !== undefined && isPassed(key, scope.outer))
  );
}

/**
 * The field a parameter the function writes again is followed under, as if
 * it were a builder with one field. No field of a struct has this name.
 */
export const OWN_VALUE = "";

/** The parameter a value is read from as the caller passed it, by its key, or null for any other value. */
export function parameterIn(value: SentValue): string | null {
  if (value.kind === "field" && value.field === OWN_VALUE) {
    return value.id;
  }
  return value.kind === "parameter" ? value.key : null;
}

/** Whether the function writes the parameter again, itself or in a literal, so what the caller passed may be gone. */
function isRewritten(key: string, scope: GoResponseScope): boolean {
  const { kept, fn, outer, passed } = scope;
  if (outer !== undefined && !passed.has(key)) {
    return isRewritten(key, outer);
  }
  kept.rewritten ??= new Set(
    fn
      .descendantsOfType([...WRITING])
      .flatMap(writesOf)
      .flatMap((write) => parameterWritten(write, scope) ?? []),
  );
  return kept.rewritten.has(key);
}

/** The key of the parameter a write changes, or null for a write to anything else. */
export function parameterWritten(
  { target }: Write,
  scope: GoResponseScope,
): string | null {
  const key = target.type === "identifier" ? localKeyOf(target, scope) : null;
  return key !== null && isPassed(key, scope) ? key : null;
}

/** The value an expression gives, left open for a parameter and for a builder's field. */
export function valueAt(node: GoNode, scope: GoResponseScope): SentValue {
  const key = valueKeyOf(scope.names, node);
  if (isPassed(key, scope)) {
    return isRewritten(key, scope)
      ? { kind: "field", id: key, field: OWN_VALUE, text: node.text }
      : { kind: "parameter", key, text: node.text };
  }
  const value = peeledValue(scope.names, node);
  const field = fieldRead(value, scope);
  if (field !== null) {
    return field;
  }
  // A name that copies a field has the field's value at the time of the copy, which a later write leaves behind.
  const copied =
    value.type === "identifier"
      ? scope.run.db
          .lookup("binds", 0, key)
          .map((row) => goNodeAt(scope.run.db, String(row[1])))
      : [];
  return copied.some((one) => one !== null && fieldRead(one, scope) !== null)
    ? { kind: "unsettled", text: node.text }
    : { kind: "written", node, file: scope.names };
}

/** The builder's field a selector reads, unsettled for one deeper than the builder's own fields. */
function fieldRead(node: GoNode, scope: GoResponseScope): SentValue | null {
  const operand = node.childForFieldName("operand");
  if (node.type !== "selector_expression" || operand === null) {
    return null;
  }
  const from = heldAt(operand, scope);
  const field = node.childForFieldName("field")?.text ?? "";
  const owner = from?.kind === "builder" ? ownerOf(from, field) : null;
  if (owner !== null) {
    return { kind: "field", id: owner.id, field, text: node.text };
  }
  return (from !== null && from.kind !== "response") ||
    fieldRead(peeledValue(scope.names, operand), scope) !== null
    ? { kind: "unsettled", text: node.text }
    : null;
}
