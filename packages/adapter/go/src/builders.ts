/**
 * Where a function keeps the response object, for the response reader.
 * A Go handler often puts its writer in a struct next to the status and
 * sends later, as `New(w).WithStatus(404).Write()` does. Such a struct
 * is a builder here. `heldAt` says which expressions are the response
 * object or a builder.
 */

import { spanOfKey } from "@suss/resolution";

import { goNodeAt } from "./factSource.js";
import {
  baseOfType,
  enclosingScope,
  nameKey,
  nodeKey,
  valueKeyOf,
} from "./facts/names.js";
import { localDeclarationFor } from "./values/bindings.js";

import type { GoNode } from "./parser.js";
import type { ResolveType } from "./tags.js";
import type { GoResponseScope } from "./terminals.js";

/** What an expression keeps the response in. */
export type Held = HeldResponse | Builder | Lost;

/** The response object itself, with the parameter addresses a pack finds it at. */
export interface HeldResponse {
  readonly kind: "response";
  readonly addresses: readonly string[];
}

/** A struct with the response object in one of its fields. */
export interface Builder {
  readonly kind: "builder";
  /** Which struct this is. Two pointers to one struct share it. */
  readonly id: string;
  /** Whether the expression is a pointer, which writes through to the struct it came from. A plain struct is copied. */
  readonly pointer: boolean;
  readonly type: string | null;
  /** The fields that keep the response object or another builder. */
  readonly keeps: ReadonlyMap<string, Held>;
  /** Every field the struct declares, or null for a struct declared outside the run. */
  readonly declares: ReadonlySet<string> | null;
}

/** A value that may keep the response object, in a way the reader doesn't follow. */
export interface Lost {
  readonly kind: "lost";
}

export const LOST: Lost = { kind: "lost" };

/** What each name and struct literal of a function was found to keep, so each is worked out once. */
export interface KeptValues {
  readonly found: Map<string, Held | null>;
  /** The ones being worked out, which two names written from each other ask about again. */
  readonly open: Set<string>;
  readonly askedAgain: Set<string>;
  /** The parameters the function writes again, or null until something asks. */
  rewritten: ReadonlySet<string> | null;
}

export function noKeptValues(): KeptValues {
  return {
    found: new Map(),
    open: new Set(),
    askedAgain: new Set(),
    rewritten: null,
  };
}

type HeldReader = (node: GoNode, scope: GoResponseScope) => Held | null;

const HELD_BY: Record<string, HeldReader> = {
  parenthesized_expression: heldInside,
  literal_element: heldInside,
  type_assertion_expression: heldInside,
  unary_expression: (node, scope) => {
    const operator = node.childForFieldName("operator")?.text;
    const operand = node.childForFieldName("operand");
    const held =
      operand === null || (operator !== "&" && operator !== "*")
        ? null
        : heldAt(operand, scope);
    return held?.kind === "builder"
      ? { ...held, pointer: operator === "&" }
      : held;
  },
  identifier: (node, scope) => heldUnder(valueKeyOf(scope.names, node), scope),
  selector_expression: (node, scope) => {
    const operand = node.childForFieldName("operand");
    const from = operand === null ? null : heldAt(operand, scope);
    if (from?.kind !== "builder") {
      return from?.kind === "lost" ? LOST : null;
    }
    const field = node.childForFieldName("field")?.text ?? "";
    return ownerOf(from, field)?.keeps.get(field) ?? null;
  },
  call_expression: (node, scope) => resultAt(node, 0, scope),
  composite_literal: (node, scope) =>
    workedOut(nodeKey(scope.file, node), scope.kept, () =>
      literalHeld(node, scope),
    ),
};

export function resultAt(
  call: GoNode,
  position: number,
  scope: GoResponseScope,
): Held | null {
  return scope.resultsOf?.(call)?.[position] ?? null;
}

function heldInside(node: GoNode, scope: GoResponseScope): Held | null {
  const inner = node.namedChildren[0];
  return inner === undefined ? null : heldAt(inner, scope);
}

/** Whether the expression is the response object or keeps it, and where. Null when it does neither. */
export function heldAt(node: GoNode, scope: GoResponseScope): Held | null {
  return HELD_BY[node.type]?.(node, scope) ?? null;
}

/** What `find` gives, worked out once for the key. A value that keeps the response and is worked out from itself is lost. */
function workedOut(
  key: string,
  kept: KeptValues,
  find: () => Held | null,
): Held | null {
  const known = kept.found.get(key);
  if (known !== undefined) {
    return known;
  }

  if (kept.open.has(key)) {
    kept.askedAgain.add(key);
    return null;
  }
  kept.open.add(key);
  const found = find();
  kept.open.delete(key);
  const held = kept.askedAgain.delete(key) && found !== null ? LOST : found;
  kept.found.set(key, held);
  return held;
}

/** What the name keyed `key` keeps, read in the function that declares it. */
export function heldUnder(key: string, scope: GoResponseScope): Held | null {
  const given = scope.given.get(key);
  if (given !== undefined) {
    return given;
  }

  if (declaredWithin(key, scope)) {
    return workedOut(key, scope.kept, () => heldByName(key, scope));
  }
  return scope.outer === undefined ? null : heldUnder(key, scope.outer);
}

function declaredWithin(key: string, scope: GoResponseScope): boolean {
  const span = spanOfKey(key.slice(0, key.lastIndexOf("#")));
  return (
    span !== null &&
    span.file === scope.file &&
    span.start >= scope.fn.startIndex &&
    span.end <= scope.fn.endIndex
  );
}

/**
 * A local name keeps what every write gives it, and what the function
 * stores in its fields. The facts leave out a write worked out from the
 * name itself, as `b = b.WithStatus(404)` is, and the step for that write
 * checks that it is still the same builder.
 */
function heldByName(key: string, scope: GoResponseScope): Held | null {
  const { db } = scope.run;
  const written = ["binds", "endsHolding", "mayHold"].flatMap((relation) =>
    db.lookup(relation, 0, key).map((row) => String(row[1])),
  );
  const nodes = written.map((value) => goNodeAt(db, value));
  const each = written
    .filter((_, at) => nodes[at]?.type !== "nil")
    .map((value) => heldByValue(value, scope));
  const unstated = db.lookup("writesUnstated", 0, key).length > 0;
  const held = joined(unstated && written.length > 0 ? [...each, null] : each);
  const stored = storedThrough(key, scope);
  if (stored.size === 0) {
    return held?.kind === "builder" && !held.pointer
      ? { ...held, id: key }
      : held;
  }
  const [only = null, ...more] = nodes;
  return held !== null || more.length > 0
    ? LOST
    : builtInPlace(key, only, stored, scope);
}

/** The struct a name was declared with, when the fields that keep the response are stored one at a time after. */
function builtInPlace(
  key: string,
  written: GoNode | null,
  keeps: ReadonlyMap<string, Held>,
  scope: GoResponseScope,
): Held {
  const type = writtenType(written) ?? scope.source.declaredTypeOf(key);
  if (type === null) {
    return LOST;
  }
  return {
    kind: "builder",
    id: key,
    pointer: written !== null && (isPointed(written) || isNew(written)),
    type: typeNameOf(type),
    keeps,
    declares: declaredFields(type, scope.source.resolveType),
  };
}

export function isNew(node: GoNode): boolean {
  return (
    node.type === "call_expression" &&
    node.childForFieldName("function")?.text === "new"
  );
}

/** The type a struct literal or a `new(T)` writes. */
function writtenType(node: GoNode | null): GoNode | null {
  if (node?.type === "composite_literal") {
    return node.childForFieldName("type");
  }
  return node !== null && isNew(node)
    ? (node.childForFieldName("arguments")?.namedChildren[0] ?? null)
    : null;
}

/** The fields a function stores the response in through a name, as `s.w = w` does. */
function storedThrough(
  key: string,
  scope: GoResponseScope,
): ReadonlyMap<string, Held> {
  const byField = new Map<string, (Held | null)[]>();
  for (const [, field, value] of scope.run.db.lookup(
    "storesProperty",
    0,
    key,
  )) {
    byField.set(String(field), [
      ...(byField.get(String(field)) ?? []),
      heldByValue(String(value), scope),
    ]);
  }
  return new Map(
    [...byField].flatMap(([field, each]) => {
      const held = joined(each);
      return held === null ? [] : [[field, held] as const];
    }),
  );
}

/** What the value a fact gives by key keeps: a name, one result of a call, or an expression. */
function heldByValue(key: string, scope: GoResponseScope): Held | null {
  const { db } = scope.run;
  const node = goNodeAt(db, key);
  if (node === null) {
    return heldUnder(key, scope);
  }

  if (node.type !== "identifier") {
    return heldAt(node, scope);
  }
  const [taken] = db.lookup("readsProperty", 0, key);
  const call = taken === undefined ? null : goNodeAt(db, String(taken[1]));
  return call === null ? null : resultAt(call, Number(taken?.[2]), scope);
}

/** One answer for several values: what they all keep, or lost when they differ. */
export function joined(each: readonly (Held | null)[]): Held | null {
  const [first = null] = each;
  if (each.every((one) => one === null)) {
    return null;
  }
  return first !== null && each.every((one) => sameHeld(one, first))
    ? first
    : LOST;
}

/** Whether two values keep the same thing. Two plain structs are the same when their fields are, since a name copies either one. */
export function sameHeld(one: Held | null, other: Held): boolean {
  if (one?.kind === "builder" && other.kind === "builder" && !one.pointer) {
    return heldKey({ ...one, id: "" }) === heldKey({ ...other, id: "" });
  }
  return one !== null && heldKey(one) === heldKey(other);
}

/** A text that two values share when they keep the same thing. */
export function heldKey(held: Held): string {
  if (held.kind !== "builder") {
    return JSON.stringify(held);
  }
  const { id, pointer, type, keeps, declares } = held;
  const fields = [...keeps]
    .map(([field, one]) => `${field}=${heldKey(one)}`)
    .sort();
  // Types in two packages can have one name, and different fields.
  const declared = declares === null ? null : [...declares];
  return JSON.stringify([id, pointer, type, fields, declared]);
}

/** The builder whose own field `field` names, going through the builders a struct embeds, as Go promotes their fields. */
export function ownerOf(builder: Builder, field: string): Builder | null {
  if (builder.keeps.has(field) || builder.declares?.has(field) === true) {
    return builder;
  }
  for (const embedded of embeddedIn(builder)) {
    const owner = ownerOf(embedded, field);
    if (owner !== null) {
      return owner;
    }
  }
  return null;
}

/**
 * What a method declared on `type` runs on, when the call is made on
 * `builder`. That is a builder, null for an embedded struct without the
 * response, and lost where suss can't find the type.
 */
export function receiverIn(builder: Builder, type: string): Held | null {
  if (builder.type === type) {
    return builder;
  }
  const embedded = embeddedIn(builder).map((one) => receiverIn(one, type));
  const found = embedded.find((one) => one?.kind === "builder");
  if (found !== undefined) {
    return found;
  }
  return builder.declares?.has(type) === true || embedded.includes(null)
    ? null
    : LOST;
}

function embeddedIn(builder: Builder): Builder[] {
  return [...builder.keeps].flatMap(([field, held]) =>
    held.kind === "builder" && held.type === field ? [held] : [],
  );
}

/** Whether the expression is written under a `&`. The facts key a pointer by the value it points to. */
function isPointed(node: GoNode): boolean {
  const { parent } = node;
  if (parent?.type === "parenthesized_expression") {
    return isPointed(parent);
  }
  return (
    parent?.type === "unary_expression" &&
    parent.childForFieldName("operator")?.text === "&"
  );
}

interface Entry {
  /** The field a struct literal's entry fills, or null when suss can't tell. */
  readonly field: string | null;
  readonly value: GoNode;
}

/** The entries of a struct literal, by the key written or by the order the struct declares its fields in. */
export function entriesOf(
  literal: GoNode,
  declares: readonly string[],
): Entry[] {
  const elements = (
    literal.childForFieldName("body")?.namedChildren ?? []
  ).filter((element) => element.type !== "comment");
  return elements.map((element, at) => {
    if (element.type !== "keyed_element") {
      return { field: declares[at] ?? null, value: element };
    }
    const value = element.childForFieldName("value") ?? element;
    return { field: element.childForFieldName("key")?.text ?? null, value };
  });
}

/** A struct literal with the response in a field is a builder. A list, a map or a struct inside a literal of its own that has it is lost. */
function literalHeld(literal: GoNode, scope: GoResponseScope): Held | null {
  const type = literal.childForFieldName("type");
  const declares = fieldNamesOf(type, scope.source.resolveType);
  const isStruct = NAMED_TYPES.has(type?.type ?? "");
  const keeps = new Map<string, Held>();
  for (const { field, value } of entriesOf(literal, declares ?? [])) {
    const held = heldInElement(value, scope);
    if (held === null) {
      continue;
    }

    if (field === null || held.kind === "lost" || !isStruct) {
      return LOST;
    }

    // A struct kept by value is a copy, and only pointers are followed inside a builder.
    if (held.kind === "builder" && !held.pointer) {
      return LOST;
    }
    keeps.set(field, held);
  }
  return keeps.size === 0
    ? null
    : {
        kind: "builder",
        id: nodeKey(scope.file, literal),
        pointer: isPointed(literal),
        type: typeNameOf(type),
        keeps,
        declares: declares === null ? null : new Set(declares),
      };
}

function heldInElement(element: GoNode, scope: GoResponseScope): Held | null {
  const value =
    element.type === "literal_element" ? element.namedChildren[0] : element;
  if (value?.type !== "literal_value") {
    return value === undefined ? null : heldAt(value, scope);
  }
  const inside = value.namedChildren.some(
    (one) =>
      heldInElement(one.childForFieldName("value") ?? one, scope) !== null,
  );
  return inside ? LOST : null;
}

/** How many named types to follow, past any chain a program writes. */
const MAX_HOPS = 16;

const NAMED_TYPES: ReadonlySet<string> = new Set([
  "type_identifier",
  "qualified_type",
  "generic_type",
]);

/** The struct a type comes down to through pointers and named types, or null when it is not a struct. */
function structOf(type: GoNode | null, resolve: ResolveType): GoNode | null {
  let at = type;
  for (let hop = 0; at !== null && hop < MAX_HOPS; hop += 1) {
    const base = baseOfType(at);
    if (base.type === "struct_type") {
      return base;
    }
    at = NAMED_TYPES.has(base.type) ? resolve(base) : null;
  }
  return null;
}

/** The last part of a named type as written, `Builder` for `*response.Builder`, which is also the name a struct embeds it under. */
function typeNameOf(type: GoNode | null): string | null {
  if (type === null || type.type === "type_identifier") {
    return type?.text ?? null;
  }

  // The facts give a declared name's type as the struct its declaration writes.
  if (type.parent?.type === "type_spec") {
    return type.parent.childForFieldName("name")?.text ?? null;
  }
  return typeNameOf(
    type.childForFieldName("name") ??
      type.childForFieldName("type") ??
      (type.type === "pointer_type" ? (type.namedChildren[0] ?? null) : null),
  );
}

/** The fields a type's struct declares, in order, with an embedded type under its own name. */
export function fieldNamesOf(
  type: GoNode | null,
  resolve: ResolveType,
): string[] | null {
  const list = structOf(type, resolve)?.namedChildren.find(
    (child) => child.type === "field_declaration_list",
  );
  if (list === undefined) {
    return null;
  }
  return list.namedChildren
    .filter((child) => child.type === "field_declaration")
    .flatMap((declaration) => {
      const names = declaration.childrenForFieldName("name");
      const embedded = declaration.childForFieldName("type");
      return names.length === 0 && embedded !== null
        ? [typeNameOf(embedded) ?? ""]
        : names.map((name) => name.text);
    });
}

function declaredFields(
  type: GoNode,
  resolve: ResolveType,
): ReadonlySet<string> | null {
  const names = fieldNamesOf(type, resolve);
  return names === null ? null : new Set(names);
}

/** The key a local name is kept under, whether the identifier declares it or writes it again. */
export function localKeyOf(
  identifier: GoNode,
  scope: GoResponseScope,
): string | null {
  const declared = localDeclarationFor(identifier)?.name;
  const around = declared === undefined ? null : enclosingScope(declared);
  return around === null
    ? null
    : nameKey(nodeKey(scope.file, around), identifier.text);
}

/** What a local name keeps, asked at an identifier that declares it. */
export function heldInLocal(
  identifier: GoNode,
  scope: GoResponseScope,
): Held | null {
  const key = localKeyOf(identifier, scope);
  return key === null ? null : heldUnder(key, scope);
}
