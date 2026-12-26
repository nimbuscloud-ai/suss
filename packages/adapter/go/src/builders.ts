/**
 * Where a function keeps the response object, for the response reader.
 * A Go handler often puts its writer in a struct next to the status and
 * sends later, as `New(w).WithStatus(404).Write()` does. Such a struct
 * is a builder here. A function literal that uses the response, or a
 * builder, keeps it too. `heldAt` says which expressions do.
 */

import {
  baseOfType,
  enclosingFunction,
  enclosingScope,
  nameKey,
  nodeKey,
  peeledValue,
} from "./facts/names.js";
import { SERVE_HTTP } from "./handlerTypes.js";
import {
  readsVariable,
  variableAt,
  writesToFieldsOf,
  writesToName,
} from "./responses/writes.js";
import { localDeclarationFor } from "./values/bindings.js";

import type { TerminalPattern } from "@suss/extractor";
import type { GoNode } from "./parser.js";
import type { Write } from "./responses/writes.js";
import type { ResolveType } from "./tags.js";
import type { GoResponseScope } from "./terminals.js";

/** What an expression keeps the response in, or the next handler, which can respond when it is handed the response. */
export type Held = HeldResponse | NextHandler | Builder | Closure | Lost;

/** The response object itself, with the parameter addresses a pack finds it at. */
export interface HeldResponse {
  readonly kind: "response";
  readonly addresses: readonly string[];
  /** Parameter addresses reached by reading a field off this object, as `c.Writer` reaches `role:context.Writer`. */
  readonly properties?: Readonly<Record<string, readonly string[]>>;
  /** False for a parameter a status is kept on and nothing is sent through, as `*http.Request` is for chi's `render.Status`. */
  readonly canSend?: false;
  /**
   * How the expression got to the response, when it isn't the parameter
   * itself. A pack lists what the parameter's own methods send, so one it
   * leaves out sends nothing. It says nothing of another type's methods,
   * so any of those it leaves out may have sent.
   */
  readonly through?: Through;
}

/** A type assertion, a library's wrapper such as a response controller, or a stream encoder with the pattern that found it. */
export type Through =
  | { readonly by: "assertion" | "wrapper" }
  | { readonly by: "encoder"; readonly pattern: TerminalPattern };

/** The handler that middleware is handed at this parameter, or that handler's `ServeHTTP`. Calling it hands the request on. */
export interface NextHandler {
  readonly kind: "next";
  readonly position: number;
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

/** A function literal that uses something kept outside it, with the scope it is written in. */
export interface Closure {
  readonly kind: "closure";
  readonly literal: GoNode;
  readonly scope: GoResponseScope;
}

/** A value that may keep the response object, in a way the reader doesn't follow. */
export interface Lost {
  readonly kind: "lost";
}

export const LOST: Lost = { kind: "lost" };

/** What each name and literal of a function was found to keep, so each is worked out once. */
export interface KeptValues {
  readonly found: Map<string, Held | null>;
  /** The ones being worked out, which two names written from each other ask about again. */
  readonly open: Set<string>;
  readonly askedAgain: Set<string>;
}

export function noKeptValues(): KeptValues {
  return { found: new Map(), open: new Set(), askedAgain: new Set() };
}

type HeldReader = (node: GoNode, scope: GoResponseScope) => Held | null;

const HELD_BY: Record<string, HeldReader> = {
  parenthesized_expression: heldInside,
  literal_element: heldInside,
  type_assertion_expression: (node, scope) => {
    const held = heldInside(node, scope);
    return held?.kind === "response" && held.through === undefined
      ? { ...held, through: { by: "assertion" } }
      : held;
  },
  unary_expression: (node, scope) => {
    const operator = node.childForFieldName("operator")?.text ?? "";
    const operand = node.childForFieldName("operand");
    const held = operand === null ? null : heldAt(operand, scope);
    return held === null ? null : (POINTED[operator]?.(held) ?? LOST);
  },
  identifier: heldInLocal,
  selector_expression: (node, scope) => {
    const operand = node.childForFieldName("operand");
    const from = operand === null ? null : heldAt(operand, scope);
    const field = node.childForFieldName("field")?.text ?? "";
    if (from?.kind === "next") {
      return field === SERVE_HTTP ? from : null;
    }

    if (from?.kind === "response" && from.through === undefined) {
      const addresses = from.properties?.[field];
      return addresses === undefined ? null : { kind: "response", addresses };
    }

    if (from?.kind !== "builder") {
      return from?.kind === "lost" ? LOST : null;
    }
    return ownerOf(from, field)?.keeps.get(field) ?? null;
  },
  index_expression: (node, scope) => {
    const operand = node.childForFieldName("operand");
    return operand === null || heldAt(operand, scope) === null ? null : LOST;
  },
  call_expression: (node, scope) => resultAt(node, 0, scope),
  composite_literal: (node, scope) =>
    workedOut(nodeKey(scope.file, node), scope.kept, () =>
      literalHeld(node, scope),
    ),
  func_literal: (node, scope) =>
    workedOut(nodeKey(scope.file, node), scope.kept, () =>
      keptByNamesIn(node, scope).length > 0
        ? { kind: "closure", literal: node, scope }
        : null,
    ),
};

/** What `&x` and `*x` keep, for an `x` that keeps the response. The address of a pointer can be used to move it, so it is lost. */
const POINTED: Record<string, (held: Held) => Held> = {
  "&": (held) =>
    held.kind === "builder" && !held.pointer
      ? { ...held, pointer: true }
      : LOST,
  "*": (held) =>
    held.kind === "builder" && held.pointer
      ? { ...held, pointer: false }
      : LOST,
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

/** What the names used in a node keep. A function literal's own names count for nothing outside it. */
export function keptByNamesIn(node: GoNode, scope: GoResponseScope): Held[] {
  return node
    .descendantsOfType(["identifier"])
    .flatMap((name) => heldInLocal(name, scope) ?? []);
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

/** What a local name keeps, asked at any identifier that declares, writes or reads it. */
export function heldInLocal(
  identifier: GoNode,
  scope: GoResponseScope,
): Held | null {
  const declaration = localDeclarationFor(identifier)?.name;
  return declaration === undefined ? null : heldUnder(declaration, scope);
}

/** What the name declared at `declaration` keeps, read in the function that declares it. */
function heldUnder(declaration: GoNode, scope: GoResponseScope): Held | null {
  if (enclosingFunction(declaration)?.id !== scope.fn.id) {
    return scope.outer === undefined
      ? null
      : heldUnder(declaration, scope.outer);
  }
  const key = keyOfLocal(declaration, scope.file);
  return (
    scope.given.get(key) ??
    workedOut(key, scope.kept, () => heldByName(declaration, key, scope))
  );
}

/** The key a local name is kept under, by the identifier that declares it. */
export function keyOfLocal(declaration: GoNode, file: string): string {
  const around = enclosingScope(declaration) ?? declaration;
  return nameKey(nodeKey(file, around), declaration.text);
}

/**
 * A local name keeps what every write gives it, or what the function
 * stores in its fields. A write worked out from the name itself, as
 * `b = b.WithStatus(404)` is, says nothing here. The step for that write
 * checks that it is still the same builder.
 */
function heldByName(
  declaration: GoNode,
  key: string,
  scope: GoResponseScope,
): Held | null {
  const writes = writesToName(declaration).filter(
    ({ value }) => value !== null && value.type !== "nil",
  );
  const each = writes
    .filter(({ value }) => value !== null && !readsVariable(value, declaration))
    .map((write) => {
      const held = heldByWrite(write, scope);
      return held !== null && outlivesItsPass(write, declaration, held)
        ? LOST
        : held;
    });
  const held = joined(each);
  if (held !== null) {
    return held.kind === "builder" && !held.pointer
      ? { ...held, id: key }
      : held;
  }
  const keeps = storedThrough(declaration, scope);
  return keeps.size === 0
    ? null
    : builtInPlace({ declaration, key, writes, keeps }, scope);
}

/** What a write gives its target. */
export function heldByWrite(
  { value, taken }: Write,
  scope: GoResponseScope,
): Held | null {
  if (value === null) {
    return null;
  }

  if (taken === null) {
    return heldAt(value, scope);
  }

  if (taken.from !== "results") {
    return heldAt(value, scope) === null ? null : LOST;
  }

  if (value.type === "call_expression") {
    return resultAt(value, taken.position, scope);
  }
  // `f, ok := w.(http.Flusher)` gives the response first and a bool after it.
  return taken.position === 0 ? heldAt(value, scope) : null;
}

const PASSES: ReadonlySet<string> = new Set(["for_statement", "func_literal"]);

const MADE_IN_A_PASS: ReadonlySet<string> = new Set([
  "call_expression",
  "composite_literal",
  "func_literal",
]);

/**
 * Whether a write in a loop, or in a function literal, gives a name
 * declared outside it something made inside. The next pass makes another
 * one under the same id, while the name still has the last.
 */
function outlivesItsPass(
  { statement, value }: Write,
  declaration: GoNode,
  held: Held,
): boolean {
  const isCopied = held.kind === "builder" && !held.pointer;
  const isGiven = held.kind === "response" || held.kind === "next";
  const around = outermostPass(statement, declaration);
  if (isGiven || isCopied || around === null) {
    return false;
  }
  const parts =
    value?.descendantsOfType([...MADE_IN_A_PASS, "identifier"]) ?? [];
  return parts.some(
    (node) =>
      MADE_IN_A_PASS.has(node.type) ||
      isInside(localDeclarationFor(node)?.name, around),
  );
}

/** The outermost loop or function literal around a write that the name is declared outside of. */
function outermostPass(statement: GoNode, declaration: GoNode): GoNode | null {
  let found: GoNode | null = null;
  for (
    let at = statement.parent;
    at !== null && !isInside(declaration, at);
    at = at.parent
  ) {
    found = PASSES.has(at.type) ? at : found;
  }
  return found;
}

function isInside(node: GoNode | undefined, around: GoNode): boolean {
  return (
    node !== undefined &&
    node.startIndex >= around.startIndex &&
    node.endIndex <= around.endIndex
  );
}

/** A name whose fields get the response one at a time. */
interface Stored {
  readonly declaration: GoNode;
  readonly key: string;
  readonly writes: readonly Write[];
  readonly keeps: ReadonlyMap<string, Held>;
}

const VARIABLES: ReadonlySet<string> = new Set(["expression_list", "var_spec"]);

/**
 * The struct a name was declared with, when the fields that keep the
 * response are stored after. Only a struct the function makes there is
 * followed, since code that already has the struct can send through it.
 */
function builtInPlace(
  { declaration, key, writes, keeps }: Stored,
  scope: GoResponseScope,
): Held {
  const [only, ...more] = writes;
  const value = only?.value ?? null;
  const written = value === null ? null : peeledValue(scope.names, value);
  const type =
    written === null ? scope.source.declaredTypeOf(key) : typeMadeBy(written);
  const isVariable = VARIABLES.has(declaration.parent?.type ?? "");
  if (type === null || !isVariable || more.length > 0) {
    return LOST;
  }
  return {
    kind: "builder",
    id: key,
    pointer: written !== null && (isNew(written) || written.id !== value?.id),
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

/** The type a struct literal or a `new(T)` makes a value of. */
export function typeMadeBy(node: GoNode): GoNode | null {
  if (node.type === "composite_literal") {
    return node.childForFieldName("type");
  }
  return isNew(node)
    ? (node.childForFieldName("arguments")?.namedChildren[0] ?? null)
    : null;
}

/** The fields a function stores the response in through a name, as `s.w = w` does. */
function storedThrough(
  declaration: GoNode,
  scope: GoResponseScope,
): ReadonlyMap<string, Held> {
  const byField = new Map<string, (Held | null)[]>();
  for (const write of writesToFieldsOf(declaration)) {
    const field = write.target.childForFieldName("field")?.text ?? "";
    byField.set(field, [
      ...(byField.get(field) ?? []),
      heldByWrite(write, scope),
    ]);
  }
  return new Map(
    [...byField].flatMap(([field, each]) => {
      const held = joined(each);
      return held === null ? [] : [[field, held] as const];
    }),
  );
}

/** How many names or types to follow from one to the next, past any chain a program writes. */
const MAX_HOPS = 16;

/**
 * The function literal an expression gives: one written there, one a
 * local name was declared with, or the one the caller passed for a
 * parameter. Null for a name written more than once, and for any other
 * expression.
 */
export function literalAt(
  node: GoNode,
  scope: GoResponseScope,
  hops: number = MAX_HOPS,
): Closure | null {
  if (node.type === "func_literal") {
    return { kind: "closure", literal: node, scope };
  }

  if (node.type === "parenthesized_expression") {
    const [inner] = node.namedChildren;
    return inner === undefined ? null : literalAt(inner, scope, hops);
  }
  const declaration =
    node.type === "identifier" ? localDeclarationFor(node)?.name : undefined;
  return declaration === undefined || hops === 0
    ? null
    : literalNamed(declaration, scope, hops - 1);
}

function literalNamed(
  declaration: GoNode,
  scope: GoResponseScope,
  hops: number,
): Closure | null {
  if (enclosingFunction(declaration)?.id !== scope.fn.id) {
    return scope.outer === undefined
      ? null
      : literalNamed(declaration, scope.outer, hops);
  }
  const written = writesToName(declaration).filter(
    ({ value, taken }) => value !== null || taken !== null,
  );
  const [only, ...more] = written;
  if (variableAt(declaration)?.addressed === true || more.length > 0) {
    return null;
  }
  const passed = scope.passed.get(keyOfLocal(declaration, scope.file));
  if (passed !== undefined) {
    return only === undefined
      ? literalAt(passed.node, passed.scope, hops)
      : null;
  }
  return only === undefined || only.value === null || only.taken !== null
    ? null
    : literalAt(only.value, scope, hops);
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

type KeyOfHeld = {
  readonly [Kind in Held["kind"]]: (
    held: Extract<Held, { kind: Kind }>,
  ) => unknown;
};

const KEY_OF_HELD: KeyOfHeld = {
  response: (held) => held,
  next: (held) => held,
  lost: (held) => held,
  closure: ({ literal }) => ["closure", literal.id],
  builder: ({ id, pointer, type, keeps, declares }) => {
    const fields = [...keeps]
      .map(([field, one]) => `${field}=${heldKey(one)}`)
      .sort();
    // Types in two packages can have one name, and different fields.
    const declared = declares === null ? null : [...declares];
    return [id, pointer, type, fields, declared];
  },
};

/** A text that two values share when they keep the same thing. */
export function heldKey(held: Held): string {
  // The table gives each kind the value of that kind, which TypeScript can't follow through the lookup.
  const key = KEY_OF_HELD[held.kind] as (held: Held) => unknown;
  return JSON.stringify(key(held));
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

    if (field === null || !isStruct || !isKeptInField(held)) {
      return LOST;
    }
    keeps.set(field, held);
  }
  return keeps.size === 0
    ? null
    : {
        kind: "builder",
        id: nodeKey(scope.file, literal),
        pointer: false,
        type: typeNameOf(type),
        keeps,
        declares: declares === null ? null : new Set(declares),
      };
}

/** Whether a field with the value is followed. A struct kept by value is a copy, and only pointers are followed inside a builder. */
function isKeptInField(held: Held): boolean {
  return (
    held.kind === "response" ||
    held.kind === "next" ||
    (held.kind === "builder" && held.pointer)
  );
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
