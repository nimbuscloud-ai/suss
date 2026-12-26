/**
 * What a function's own body does with everything that keeps the response:
 * the builders it makes, the fields it writes, and each place it uses the
 * response, a builder or a function literal that has one. The reader
 * plays these steps along each path, so the status a `Write` method sends
 * is the one that path put in the field.
 *
 * A use is followed only where `FOLLOWED_IN` says how. Any other may send
 * a response or change a field, so it leaves an unread step.
 */

import {
  entriesOf,
  fieldNamesOf,
  heldAt,
  heldByWrite,
  heldInLocal,
  isNew,
  keptByNamesIn,
  keyOfLocal,
  ownerOf,
  sameHeld,
} from "../builders.js";
import { BLANK, isNameRead, peeledValue } from "../facts/names.js";
import { ownNodesOfType } from "../paths/syntax.js";
import { listedMethods } from "../terminals.js";
import { localDeclarationFor } from "../values/bindings.js";
import { peelParens } from "../values/nodes.js";
import { EVERY_BUILDER } from "./state.js";
import {
  fieldRead,
  followedKeyOf,
  OWN_VALUE,
  statusVariablesOf,
  valueAt,
} from "./values.js";
import { WRITING, writesOf } from "./writes.js";

import type { Builder, Held } from "../builders.js";
import type { GoNode } from "../parser.js";
import type { GoResponseScope } from "../terminals.js";
import type { SentValue } from "./values.js";
import type { Write } from "./writes.js";

/** What one place in a function does to a builder, played in the order a path passes it. */
export type BuilderStep =
  | {
      readonly kind: "made";
      readonly id: string;
      readonly fields: ReadonlyMap<string, SentValue>;
      /** What a field no entry fills has. */
      readonly rest: "zero" | "unsettled";
    }
  | { readonly kind: "copied"; readonly from: string; readonly to: string }
  /** The builder's fields may have any value from here on. */
  | { readonly kind: "lost"; readonly id: string }
  /** Something got a pointer to the field, and can write it at any time after. */
  | { readonly kind: "pointedTo"; readonly id: string; readonly field: string }
  | {
      readonly kind: "set";
      readonly id: string;
      readonly field: string;
      readonly value: SentValue;
    }
  | { readonly kind: "unread"; readonly call: GoNode };

export interface PlacedStep<Step = BuilderStep> {
  readonly node: GoNode;
  readonly step: Step;
}

/** What the function's own body writes to its parameters, and to the variables it decides a status in. */
export function variableStepsIn(scope: GoResponseScope): PlacedStep[] {
  if (scope.passed.size === 0 && statusVariablesOf(scope).size === 0) {
    return [];
  }
  return ownNodesOfType(scope.fn, WRITING)
    .flatMap(writesOf)
    .flatMap((write): PlacedStep[] => {
      const { statement, target } = write;
      const id = followedKeyOf(target, scope);
      const value = valueWritten(write, scope);
      return id === null
        ? []
        : [
            {
              node: statement,
              step: { kind: "set", id, field: OWN_VALUE, value },
            },
          ];
    });
}

/** Whether a pack lists what a call does, for a call on something it got from the response object. */
export type IsListed = (call: GoNode) => boolean;

/** What the function's own body does to the builders it makes or was given, in no particular order. */
export function builderStepsIn(
  scope: GoResponseScope,
  isListed: IsListed,
): PlacedStep[] {
  const written = ownNodesOfType(scope.fn, WRITING)
    .flatMap(writesOf)
    .flatMap((write) => placedAt(write.statement, stepsOfWrite(write, scope)));
  // A method runs when its call does, which is later for `defer w.Flush()`.
  const used = ownNodesOfType(scope.fn, USES).flatMap((node) =>
    placedAt(
      (node.parent === null ? null : calledBy(node.parent)) ?? node,
      stepsOfUse(node, scope, isListed),
    ),
  );
  return [...written, ...used];
}

function placedAt(node: GoNode, steps: readonly BuilderStep[]): PlacedStep[] {
  return steps.map((step) => ({ node, step }));
}

/**
 * What it does to hand these to code the reader doesn't follow. That code
 * may send a response, now or whenever it runs again, and it can write
 * every field of a builder it was handed.
 */
export function handedOver(at: GoNode, each: readonly Held[]): BuilderStep[] {
  const ids = new Set(each.flatMap((held) => buildersIn(held)));
  const lost = [...ids].map((id): BuilderStep => ({ kind: "lost", id }));
  return each.some((held) => canRespondWith(held))
    ? [{ kind: "unread", call: at }, ...lost]
    : lost;
}

/** Whether code handed this can respond with it. The next handler can't respond until it is handed the response as well. */
function canRespondWith(
  held: Held,
  within: ReadonlySet<number> = new Set(),
): boolean {
  if (held.kind === "builder") {
    return [...held.keeps.values()].some((one) => canRespondWith(one, within));
  }

  if (held.kind === "response") {
    return held.canSend !== false;
  }

  if (held.kind !== "closure") {
    return held.kind !== "next";
  }
  const { literal, scope } = held;
  const inside = new Set([...within, literal.id]);
  return (
    !within.has(literal.id) &&
    keptByNamesIn(literal, scope).some((one) => canRespondWith(one, inside))
  );
}

/** The ids of the builders something is, has in a field, or uses from outside a function literal. A lost value can have any of them. */
export function buildersIn(
  held: Held | null,
  within: ReadonlySet<number> = new Set(),
): string[] {
  if (held?.kind === "lost") {
    return [EVERY_BUILDER];
  }

  if (held?.kind === "builder") {
    const inFields = [...held.keeps.values()];
    return [held.id, ...inFields.flatMap((one) => buildersIn(one, within))];
  }

  if (held?.kind !== "closure" || within.has(held.literal.id)) {
    return [];
  }
  const inside = new Set([...within, held.literal.id]);
  return keptByNamesIn(held.literal, held.scope).flatMap((one) =>
    buildersIn(one, inside),
  );
}

function stepsOfWrite(write: Write, scope: GoResponseScope): BuilderStep[] {
  return write.target.type === "identifier"
    ? stepsOfName(write, scope)
    : stepsOfPlace(write, scope);
}

/**
 * A write to a name. When it gives the name something else than the
 * reader takes the name to keep, everything done through the name after
 * it is in doubt. A name whose value is lost needs no step here, since
 * the write runs no code and each use of the name has a step of its own.
 */
function stepsOfName(write: Write, scope: GoResponseScope): BuilderStep[] {
  const { statement, target, value } = write;
  if (target.text === BLANK) {
    return [];
  }
  const held = heldByWrite(write, scope);
  const named = heldInLocal(target, scope);
  if (named === null) {
    return held === null ? [] : handedOver(statement, [held]);
  }

  if (named.kind === "lost") {
    return [];
  }
  const declaration = localDeclarationFor(target)?.name;
  const isMadeHere =
    named.kind === "builder" &&
    declaration !== undefined &&
    named.id === keyOfLocal(declaration, scope.file);
  if (isMadeHere && held === null && isMadeBy(value, scope)) {
    return [madeInPlace(named.id, value, scope)];
  }

  if (value === null || value.type === "nil") {
    return [];
  }
  const both = held === null ? [named] : [named, held];
  if (held?.kind !== "builder" || named.kind !== "builder") {
    return held !== null && sameHeld(held, named)
      ? []
      : handedOver(statement, both);
  }

  if (held.id === named.id) {
    return [];
  }
  return named.pointer
    ? handedOver(statement, both)
    : [{ kind: "copied", from: held.id, to: named.id }];
}

/** Whether a name declared with this value has a new struct, whose fields the function stores after. */
function isMadeBy(value: GoNode | null, scope: GoResponseScope): boolean {
  const written = value === null ? null : peeledValue(scope.names, value);
  return (
    written === null || isNew(written) || written.type === "composite_literal"
  );
}

function madeInPlace(
  id: string,
  value: GoNode | null,
  scope: GoResponseScope,
): BuilderStep {
  const written = value === null ? null : peeledValue(scope.names, value);
  const fields =
    written?.type === "composite_literal"
      ? literalValues(written, scope)
      : new Map<string, SentValue>();
  return { kind: "made", id, fields, rest: "zero" };
}

/** A write to a field, an element, or what a pointer points to. */
function stepsOfPlace(write: Write, scope: GoResponseScope): BuilderStep[] {
  const { statement } = write;
  const target = peelParens(write.target);
  const held = heldByWrite(write, scope);
  const operand = target.childForFieldName("operand");
  const from = operand === null ? null : heldAt(operand, scope);
  const both = [held, from].flatMap((one) => one ?? []);
  if (target.type !== "selector_expression" || from?.kind !== "builder") {
    return both.length === 0 ? [] : handedOver(statement, both);
  }
  const field = target.childForFieldName("field")?.text ?? "";
  const owner = ownerOf(from, field);
  const kept = owner?.keeps.get(field) ?? null;
  if (held !== null || kept !== null) {
    return kept !== null && sameHeld(held, kept)
      ? []
      : handedOver(statement, both);
  }
  const value = valueWritten(write, scope);
  return owner === null ? [] : [{ kind: "set", id: owner.id, field, value }];
}

/**
 * The value a write leaves in its target, unsettled for `+=`, one result
 * of a call and an element of a list. `a, b = b, a` reads both sides
 * before it writes either, which steps played one after the other can't.
 */
function valueWritten(
  { statement, target, value, taken }: Write,
  scope: GoResponseScope,
): SentValue {
  const unsettled: SentValue = { kind: "unsettled", text: target.text };
  if (taken !== null) {
    return unsettled;
  }

  if (value === null) {
    const isDeclared = statement.type === "var_spec";
    return isDeclared ? { kind: "zero", text: target.text } : unsettled;
  }
  const written = valueAt(value, scope);
  return written.kind === "field" && writesOf(statement).length > 1
    ? unsettled
    : written;
}

/** The value a struct literal gives each field that doesn't keep the response. */
function literalValues(
  literal: GoNode,
  scope: GoResponseScope,
): ReadonlyMap<string, SentValue> {
  const type = literal.childForFieldName("type");
  const declares =
    type === null ? null : fieldNamesOf(type, scope.source.resolveType);
  return new Map(
    entriesOf(literal, declares ?? []).flatMap(({ field, value }) => {
      const written =
        value.type === "literal_element" ? value.namedChildren[0] : value;
      return field === null || written === undefined
        ? []
        : [[field, valueAt(written, scope)] as const];
    }),
  );
}

/** Every kind of expression that can keep the response. */
const USES: ReadonlySet<string> = new Set([
  "identifier",
  "selector_expression",
  "index_expression",
  "call_expression",
  "composite_literal",
  "func_literal",
  "parenthesized_expression",
  "type_assertion_expression",
  "unary_expression",
]);

function stepsOfUse(
  node: GoNode,
  scope: GoResponseScope,
  isListed: IsListed,
): BuilderStep[] {
  if (node.type === "identifier" && !isNameRead(node)) {
    return [];
  }
  const held = heldAt(node, scope);
  if (held === null) {
    return pointerTaken(node, scope);
  }

  if (node.type === "composite_literal" && held.kind === "builder") {
    const fields = literalValues(node, scope);
    return [{ kind: "made", id: held.id, fields, rest: "zero" }];
  }

  if (node.type === "composite_literal") {
    return handedOver(node, keptByNamesIn(node, scope));
  }
  const { parent } = node;
  const isFollowed = FOLLOWED_IN[parent?.type ?? ""];
  const method = parent === null ? null : calledBy(parent);
  return isFollowed?.(node, held, scope, isListed) === true
    ? []
    : handedOver(method ?? node, [held]);
}

/** A builder's field that `&b.status` takes the address of, or that a method is called on, which can have a pointer receiver. */
function pointerTaken(node: GoNode, scope: GoResponseScope): BuilderStep[] {
  const { parent } = node;
  const isAddress = node.childForFieldName("operator")?.text === "&";
  const isMethod =
    node.type === "selector_expression" &&
    parent?.type === "call_expression" &&
    node.fieldName === "function";
  const pointed =
    isAddress || isMethod ? node.childForFieldName("operand") : null;
  const read =
    pointed === null || heldAt(pointed, scope) !== null
      ? null
      : fieldRead(peelParens(pointed), scope);
  return read?.kind === "field"
    ? [{ kind: "pointedTo", id: read.id, field: read.field }]
    : [];
}

type IsFollowed = (
  node: GoNode,
  held: Held,
  scope: GoResponseScope,
  isListed: IsListed,
) => boolean;

const always: IsFollowed = () => true;

/**
 * Whether the reader follows a use, by what the expression is written in.
 * A wrapper around it keeps the response too and is asked about itself. A
 * call has a step of its own for what it is handed, and so has a write.
 */
const FOLLOWED_IN: Record<string, IsFollowed> = {
  parenthesized_expression: always,
  type_assertion_expression: always,
  unary_expression: always,
  literal_element: ({ parent }) => parent?.fieldName !== "key",
  argument_list: always,
  call_expression: always,
  expression_statement: always,
  go_statement: always,
  defer_statement: always,
  binary_expression: always,
  expression_list: ({ parent }) => LISTS.has(parent?.parent?.type ?? ""),
  selector_expression: (node, held, scope, isListed) =>
    node.parent !== null &&
    (SELECTED_FROM[held.kind]?.(node.parent, held, scope, isListed) ?? false),
};

/** The statements that write or return the values they list. */
const LISTS: ReadonlySet<string> = new Set([
  "assignment_statement",
  "short_var_declaration",
  "var_spec",
  "return_statement",
]);

/** Whether the reader follows a selector, by what it selects from. Nothing is followed from a value it lost. */
const SELECTED_FROM: Partial<Record<Held["kind"], IsFollowed>> = {
  builder: (selector, held) =>
    calledBy(selector) !== null ||
    ownerOf(held as Builder, fieldOf(selector)) !== null,
  response: (selector, held, scope, isListed) => {
    const call = calledBy(selector);
    const field = fieldOf(selector);
    const isParameter = held.kind === "response" && held.through === undefined;
    const isProperty = isParameter && held.properties?.[field] !== undefined;
    return call === null
      ? isProperty || (isParameter && !listedMethods(scope.patterns).has(field))
      : isParameter || isListed(call);
  },
};

function fieldOf(selector: GoNode): string {
  return selector.childForFieldName("field")?.text ?? "";
}

/** The call a selector is the callee of, or null for a field or a method that isn't called there. */
function calledBy({ parent, fieldName }: GoNode): GoNode | null {
  return parent?.type === "call_expression" && fieldName === "function"
    ? parent
    : null;
}
