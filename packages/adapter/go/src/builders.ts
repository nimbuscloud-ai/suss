/**
 * Where a function keeps the response object, for the response reader.
 * A Go handler often puts its writer in a struct next to the status and
 * sends later, as `New(w).WithStatus(404).Write()` does. Such a struct
 * is a builder here.
 *
 * `heldAt` says which expressions are the response object or a builder,
 * and `builderStepsIn` lists where the function makes a builder, writes
 * its fields, or uses it in a way the reader doesn't follow. The reader
 * plays those steps along each path, so the status a `Write` method sends
 * is the one that path put in the field. A value a function takes from
 * its caller stays open until the reader is back at the call.
 */

import { spanOfKey } from "@suss/resolution";

import { goNodeAt } from "./factSource.js";
import {
  BLANK,
  baseOfType,
  enclosingScope,
  isNameRead,
  nameKey,
  nodeKey,
  peeledValue,
  valueKeyOf,
} from "./facts/names.js";
import { ownNodesOfType } from "./paths/syntax.js";
import { localDeclarationFor } from "./values/bindings.js";

import type { GoFileNames } from "./facts/names.js";
import type { GoNode } from "./parser.js";
import type { ResolveType } from "./tags.js";
import type { GoResponseScope, WrittenStatusRule } from "./terminals.js";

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

function resultAt(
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
function heldUnder(key: string, scope: GoResponseScope): Held | null {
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

function isNew(node: GoNode): boolean {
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
function sameHeld(one: Held | null, other: Held): boolean {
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
function entriesOf(literal: GoNode, declares: readonly string[]): Entry[] {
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
function fieldNamesOf(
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
const OWN_VALUE = "";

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
function parameterWritten(
  { target }: Write,
  scope: GoResponseScope,
): string | null {
  const key = target.type === "identifier" ? localKeyOf(target, scope) : null;
  return key !== null && isPassed(key, scope) ? key : null;
}

/** What the function's own body writes to its parameters. A handler has none, since nothing in the run calls it. */
export function parameterStepsIn(scope: GoResponseScope): PlacedStep[] {
  if (scope.passed.size === 0 && scope.outer === undefined) {
    return [];
  }
  return ownNodesOfType(scope.fn, WRITING)
    .flatMap(writesOf)
    .flatMap((write): PlacedStep[] => {
      const id = parameterWritten(write, scope);
      if (id === null) {
        return [];
      }
      const value = valueWritten(write, scope);
      return [
        {
          node: write.statement,
          step: { kind: "set", id, field: OWN_VALUE, value },
        },
      ];
    });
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

/** One name or field a statement writes, with the value it gets. */
interface Write {
  readonly statement: GoNode;
  readonly target: GoNode;
  /** The expression on the right, or the call when the write takes one of its results. */
  readonly value: GoNode | null;
  readonly result: number | null;
  /** Whether the target gets the value itself, where `+=` and `++` work a new one out. */
  readonly replaces: boolean;
}

const WRITING: ReadonlySet<string> = new Set([
  "assignment_statement",
  "short_var_declaration",
  "var_spec",
  "inc_statement",
  "dec_statement",
]);

function writesOf(statement: GoNode): Write[] {
  const left = statement.childForFieldName("left");
  const targets =
    statement.type === "var_spec"
      ? statement.childrenForFieldName("name")
      : (left ?? statement).namedChildren;
  const values =
    (
      statement.childForFieldName("right") ??
      statement.childForFieldName("value")
    )?.namedChildren ?? [];
  const operator = statement.childForFieldName("operator")?.text ?? "=";
  const steps = left === null && statement.type !== "var_spec";
  const [only = null] = values;
  const each = targets.length === values.length;
  return targets.map((target, at) => ({
    statement,
    target,
    value: each ? (values[at] ?? null) : only,
    result: each || only === null ? null : at,
    replaces: operator === "=" && !steps,
  }));
}

function heldByWrite(write: Write, scope: GoResponseScope): Held | null {
  if (write.value === null) {
    return null;
  }
  return write.result === null
    ? heldAt(write.value, scope)
    : resultAt(write.value, write.result, scope);
}

/** What the function's own body does to the builders it makes or was given, in no particular order. */
export function builderStepsIn(scope: GoResponseScope): PlacedStep[] {
  const written = ownNodesOfType(scope.fn, WRITING)
    .flatMap(writesOf)
    .flatMap((write) => stepsOfWrite(write, scope));
  const literals = ownNodesOfType(scope.fn, LITERALS).flatMap((literal) =>
    stepsOfLiteral(literal, scope),
  );
  const steps = [...written, ...literals];
  return steps.length > 0 || keepsBuilder(scope)
    ? [...steps, ...unfollowedUses(scope)]
    : steps;
}

const LITERALS: ReadonlySet<string> = new Set(["composite_literal"]);

const CALLS: ReadonlySet<string> = new Set(["call_expression"]);

/** Whether a name the function can read, or a call it makes, has a builder. */
function keepsBuilder(scope: GoResponseScope): boolean {
  const results = ownNodesOfType(scope.fn, CALLS).flatMap(
    (call) => scope.resultsOf?.(call) ?? [],
  );
  return results.some(isBuilder) || namesBuilder(scope);
}

function namesBuilder(scope: GoResponseScope): boolean {
  return (
    [...scope.given.values(), ...scope.kept.found.values()].some(isBuilder) ||
    (scope.outer !== undefined && namesBuilder(scope.outer))
  );
}

/** Whether a value is a builder, or lost, which may be one. */
function isBuilder(held: Held | null): boolean {
  return held !== null && held.kind !== "response";
}

function stepsOfWrite(write: Write, scope: GoResponseScope): PlacedStep[] {
  const { statement, target } = write;
  const steps =
    target.type === "identifier"
      ? stepsOfName(write, scope)
      : stepsOfPlace(write, scope);
  return steps.map((step) => ({
    node: step.kind === "unread" ? step.call : statement,
    step,
  }));
}

/** The key a local name is kept under, whether the identifier declares it or writes it again. */
function localKeyOf(identifier: GoNode, scope: GoResponseScope): string | null {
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

/**
 * A write to a name. A pointer that moves to another builder is unread,
 * since a second name can still point to the first one.
 */
function stepsOfName(write: Write, scope: GoResponseScope): BuilderStep[] {
  const { statement, target, value } = write;
  const unread: BuilderStep = { kind: "unread", call: statement };
  const held = heldByWrite(write, scope);
  if (target.text === BLANK) {
    return [];
  }
  const key = localKeyOf(target, scope);
  const named = key === null ? null : heldUnder(key, scope);
  if (named?.kind !== "builder") {
    return held !== null && named === null ? [unread] : [];
  }

  if (held?.kind !== "builder") {
    return named.id === key ? [madeInPlace(named.id, value, scope)] : [];
  }

  if (held.id === named.id) {
    return [];
  }
  return named.pointer
    ? [unread, { kind: "lost", id: named.id }]
    : [{ kind: "copied", from: held.id, to: named.id }];
}

/** A name declared with a struct that only later gets the response stored in a field. */
function madeInPlace(
  id: string,
  value: GoNode | null,
  scope: GoResponseScope,
): BuilderStep {
  const written = value === null ? null : peeledValue(scope.names, value);
  const known =
    written === null || isNew(written) || written.type === "composite_literal";
  return {
    kind: "made",
    id,
    fields:
      written?.type === "composite_literal"
        ? literalValues(written, scope)
        : new Map(),
    rest: known ? "zero" : "unsettled",
  };
}

/** A write to a field, an element, or what a pointer points to. */
function stepsOfPlace(write: Write, scope: GoResponseScope): BuilderStep[] {
  const { statement, target } = write;
  const unread: BuilderStep = { kind: "unread", call: statement };
  const held = heldByWrite(write, scope);
  const operand = target.childForFieldName("operand");
  const from = operand === null ? null : heldAt(operand, scope);
  if (target.type !== "selector_expression" || from?.kind !== "builder") {
    return held !== null ||
      (target.type === "unary_expression" && from?.kind === "builder")
      ? [unread]
      : [];
  }
  const field = target.childForFieldName("field")?.text ?? "";
  const owner = ownerOf(from, field);
  const kept = owner?.keeps.get(field) ?? null;
  if (held !== null || kept !== null) {
    return kept !== null && sameHeld(held, kept) ? [] : [unread];
  }
  return owner === null
    ? []
    : [
        {
          kind: "set",
          id: owner.id,
          field,
          value: valueWritten(write, scope),
        },
      ];
}

/** The value a write leaves in its target, unsettled for `+=` and for one result of a call. */
function valueWritten(
  { target, value, result, replaces }: Write,
  scope: GoResponseScope,
): SentValue {
  return replaces && result === null && value !== null
    ? valueAt(value, scope)
    : { kind: "unsettled", text: target.text };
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

function stepsOfLiteral(literal: GoNode, scope: GoResponseScope): PlacedStep[] {
  const held = heldAt(literal, scope);
  if (held?.kind === "builder") {
    const fields = literalValues(literal, scope);
    return [
      {
        node: literal,
        step: { kind: "made", id: held.id, fields, rest: "zero" },
      },
    ];
  }
  return held?.kind === "lost"
    ? [{ node: literal, step: { kind: "unread", call: literal } }]
    : [];
}

const USES: ReadonlySet<string> = new Set([
  "identifier",
  "call_expression",
  "composite_literal",
  "selector_expression",
  "func_literal",
]);

/** The places a builder is used in a way the reader doesn't follow, which count as handing the response to code it didn't read. */
function unfollowedUses(scope: GoResponseScope): PlacedStep[] {
  return ownNodesOfType(scope.fn, USES)
    .filter((node) =>
      node.type === "func_literal"
        ? !isPassedOn(node, scope) && capturesBuilder(node, scope)
        : isUnfollowed(node, scope),
    )
    .map((node) => ({ node, step: { kind: "unread", call: node } }));
}

/** Whether a function literal is an argument of a call the reader follows, where it is read when that function calls it. */
function isPassedOn(literal: GoNode, scope: GoResponseScope): boolean {
  const { parent } = literal;
  const call = parent?.type === "argument_list" ? parent.parent : null;
  return call !== null && (scope.resultsOf?.(call) ?? null) !== null;
}

/** Whether a function literal reads a builder of the function around it. */
function capturesBuilder(literal: GoNode, scope: GoResponseScope): boolean {
  return literal
    .descendantsOfType(["identifier"])
    .some((name) => isNameRead(name) && isBuilder(heldAt(name, scope)));
}

function isUnfollowed(node: GoNode, scope: GoResponseScope): boolean {
  if (node.type === "identifier" && !isNameRead(node)) {
    return false;
  }
  const held = heldAt(node, scope);
  if (held === null || held.kind === "response") {
    return false;
  }
  return held.kind === "lost"
    ? node.type !== "composite_literal"
    : !isFollowed(node, held);
}

/** The places a builder can be written that the reader reads, by what the expression is written in. */
const FOLLOWED_IN: Record<string, (node: GoNode, held: Builder) => boolean> = {
  parenthesized_expression: isFollowedAround,
  unary_expression: isFollowedAround,
  literal_element: () => true,
  argument_list: () => true,
  expression_statement: () => true,
  binary_expression: () => true,
  expression_list: (node) => LISTS.has(node.parent?.parent?.type ?? ""),
  selector_expression: (node, held) =>
    node.parent?.parent?.type === "call_expression" &&
    node.parent.fieldName === "function"
      ? true
      : ownerOf(held, node.parent?.childForFieldName("field")?.text ?? "") !==
        null,
};

/** The statements that write or return the values they list. */
const LISTS: ReadonlySet<string> = new Set([
  "assignment_statement",
  "short_var_declaration",
  "var_spec",
  "return_statement",
]);

function isFollowed(node: GoNode, held: Builder): boolean {
  return FOLLOWED_IN[node.parent?.type ?? ""]?.(node, held) ?? false;
}

function isFollowedAround(node: GoNode, held: Builder): boolean {
  return node.parent !== null && isFollowed(node.parent, held);
}
