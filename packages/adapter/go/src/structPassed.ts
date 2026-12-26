/**
 * What a struct has in one field when a call is passed it. The struct is
 * a literal in the call, or a local name that later statements may fill:
 *
 *     o := Options{Router: r}
 *     o.Base = "/v1"
 *     With(o)
 */

import { loopAround } from "./branches.js";
import { enclosingFunction, localDeclarationOf } from "./facts/names.js";
import { valueInLiteral } from "./fieldSets.js";
import { valueGiven } from "./routerTypes.js";
import { peelParens } from "./values/nodes.js";
import { declaredValueOf } from "./values/writes.js";
import { isParameter } from "./valuesBefore.js";

import type { GoNode } from "./parser.js";

/** A field's name, and its position among the struct's fields. */
export interface FieldAsked {
  readonly name: string;
  readonly position: number;
}

export interface FieldInStruct {
  /** The value, `"leftOut"` when nothing gives the field one, or `"unread"` when suss can't tell. */
  readonly given: GoNode | "leftOut" | "unread";
  /** Every value a statement gives the field on this struct. */
  readonly sets: readonly GoNode[];
}

const UNREAD: FieldInStruct = { given: "unread", sets: [] };

export function fieldPassed(
  argument: GoNode,
  field: FieldAsked,
): FieldInStruct {
  const { node, isAddress } = pointedTo(argument);
  if (node.type === "composite_literal") {
    return { given: inLiteral(node, field), sets: [] };
  }
  const declared =
    node.type === "identifier"
      ? localDeclarationOf(node)?.declaration.name
      : undefined;
  if (declared === undefined || isParameter(declared)) {
    return UNREAD;
  }
  const first = declaredWith(declared, field);
  const uses = usesOf(declared).filter((use) => use.id !== node.id);
  const sets = uses.flatMap((use) => setBy(use, field.name) ?? []);
  const values = sets.flatMap(({ value }) => value ?? []);
  const isPointer = isAddress || first?.isAddress === true;
  if (first === null || !uses.every((use) => keepsFields(use, isPointer))) {
    return { given: "unread", sets: values };
  }

  // A statement in a branch may not have run, and one in a loop around the call may run before the next call.
  const block = blockAround(node);
  const isOrdered = sets.every(
    ({ value, member }) =>
      value !== null &&
      blockAround(member)?.id === block?.id &&
      (member.startIndex < node.startIndex || loopAround(node) === null),
  );
  const last = sets
    .filter(({ member }) => member.startIndex < node.startIndex)
    .at(-1);
  return {
    given: isOrdered ? (last?.value ?? first.given) : "unread",
    sets: values,
  };
}

/** Every read of a local name in its function. */
export function usesOf(declared: GoNode): GoNode[] {
  const fn = enclosingFunction(declared);
  return (fn?.descendantsOfType("identifier") ?? []).filter(
    (use): use is GoNode =>
      use !== null &&
      use.id !== declared.id &&
      use.text === declared.text &&
      localDeclarationOf(use)?.declaration.name.id === declared.id,
  );
}

function pointedTo(written: GoNode): { node: GoNode; isAddress: boolean } {
  const node = peelParens(written);
  const operand =
    node.type === "unary_expression" &&
    node.childForFieldName("operator")?.text === "&"
      ? node.childForFieldName("operand")
      : null;
  return operand === null
    ? { node, isAddress: false }
    : { node: peelParens(operand), isAddress: true };
}

function inLiteral(literal: GoNode, field: FieldAsked): GoNode | "leftOut" {
  return valueInLiteral(literal, field.name, field.position) ?? "leftOut";
}

/** What a field has where the struct's name is declared, or null for a name set some other way than from a literal or with `var o Options`. */
function declaredWith(
  declared: GoNode,
  field: FieldAsked,
): { given: GoNode | "leftOut"; isAddress: boolean } | null {
  const value = declaredValueOf(declared);
  if (value !== undefined) {
    const { node, isAddress } = pointedTo(value);
    return node.type === "composite_literal"
      ? { given: inLiteral(node, field), isAddress }
      : null;
  }
  const spec = declared.parent;
  const isEmpty =
    spec?.type === "var_spec" &&
    spec.childForFieldName("value") === null &&
    spec.childForFieldName("type")?.type !== "pointer_type";
  return isEmpty ? { given: "leftOut", isAddress: false } : null;
}

/** The field a use of the struct sets, when it is the one asked about. Its value is null for one like `o.Base += "/v2"`. */
function setBy(
  use: GoNode,
  field: string,
): { member: GoNode; value: GoNode | null } | null {
  const member = memberSet(use);
  if (member?.childForFieldName("field")?.text !== field) {
    return null;
  }
  const statement = member.parent?.parent;
  const isWhole = statement?.childForFieldName("operator")?.text === "=";
  return { member, value: isWhole ? valueGiven(member).value : null };
}

/** `o.Base` in `o.Base = "/v1"`, or null for any other use of `o`. */
function memberSet(use: GoNode): GoNode | null {
  const member = use.parent;
  const isSet =
    member?.type === "selector_expression" &&
    member.parent?.type === "expression_list" &&
    member.parent.fieldName === "left";
  return isSet ? member : null;
}

/** Whether a use of a struct can't change its fields, or changes one by a statement this reads. */
function keepsFields(use: GoNode, isPointer: boolean): boolean {
  const { parent } = use;
  if (parent?.type === "selector_expression") {
    const call = parent.parent;
    const isCalled = call?.childForFieldName("function")?.id === parent.id;
    return !isCalled && call?.type !== "unary_expression";
  }
  return parent?.type === "argument_list" && !isPointer;
}

function blockAround(node: GoNode): GoNode | null {
  let at = node.parent;
  while (at !== null && at.type !== "block" && at.type !== "statement_list") {
    at = at.parent;
  }
  return at;
}
