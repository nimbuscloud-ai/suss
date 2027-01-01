/**
 * Struct tags, read the way `reflect.StructTag` reads them, and the JSON
 * fields of a struct, worked out the way `encoding/json` works them out.
 *
 * A tag is `key:"value"` pairs separated by spaces. The first pair with a
 * key wins, and a pair written wrong ends the tag there. Every key is
 * parsed, and only `json` is read here; a pack reads `binding`, `gorm`
 * and the rest from the pairs. An untagged embedded struct gives its
 * fields to the struct around it, and a name two fields at the same depth
 * both claim is dropped, as `encoding/json` drops it.
 */

import { stringLiteralValue, unquoteGo } from "./facts/literals.js";
import { baseOfType, isExported } from "./facts/names.js";

import type { GoNode } from "./parser.js";

/** One `key:"value"` pair of a tag, the value still quoted. */
export interface StructTagPair {
  readonly key: string;
  readonly quoted: string;
}

const SPACE = 0x20;
const DELETE = 0x7f;

/** How long the key that starts `text` is: a run of characters other than a space, a quote, a colon or a control character. */
function keyLength(text: string): number {
  let at = 0;
  while (at < text.length) {
    const code = text.charCodeAt(at);
    if (
      code <= SPACE ||
      code === DELETE ||
      text[at] === '"' ||
      text[at] === ":"
    ) {
      break;
    }
    at += 1;
  }
  return at;
}

/** Where the quoted value that starts `text` ends, or -1 when it is not closed. */
function quotedEnd(text: string): number {
  let at = 1;
  while (at < text.length && text[at] !== '"') {
    at += text[at] === "\\" ? 2 : 1;
  }
  return at < text.length ? at + 1 : -1;
}

/** The pairs of a tag in the order written, up to the first one written wrong. */
export function parseStructTag(tag: string): StructTagPair[] {
  const pairs: StructTagPair[] = [];
  let rest = tag.replace(/^ +/, "");
  while (rest !== "") {
    const key = rest.slice(0, keyLength(rest));
    if (key === "" || rest[key.length] !== ":") {
      break;
    }
    const value = rest.slice(key.length + 1);
    const end = value.startsWith('"') ? quotedEnd(value) : -1;
    if (end === -1) {
      break;
    }
    pairs.push({ key, quoted: value.slice(0, end) });
    rest = value.slice(end).replace(/^ +/, "");
  }
  return pairs;
}

/** The value of the first pair with `key`, or null when there is none or its value does not unquote. */
export function lookupStructTag(
  pairs: readonly StructTagPair[],
  key: string,
): string | null {
  const pair = pairs.find((one) => one.key === key);
  return pair === undefined ? null : unquoteGo(pair.quoted);
}

/** The text of a field's tag, or null when it has none. */
export function fieldTagOf(field: GoNode): string | null {
  const tag = field.childForFieldName("tag");
  return tag === null ? null : stringLiteralValue(tag);
}

/** What a `json` tag says about a field. */
export interface JsonTag {
  /** The name the tag writes, or null when the field's own name is used. */
  readonly name: string | null;
  /** `json:"-"`, which leaves the field out. */
  readonly skip: boolean;
  readonly omitEmpty: boolean;
  readonly omitZero: boolean;
  /** Whether `,string` is written, which applies only to a bool, a number or a string. */
  readonly asString: boolean;
}

/** The characters `encoding/json` accepts in a name, besides letters and digits. */
const VALID_NAME = /^[\p{L}\p{Nd}!#$%&()*+\-./:;<=>?@[\]^_{|}~ ]+$/u;

/** What the `json` value of a tag says, from `json:"id,omitempty"` or none at all. */
export function jsonTagOf(value: string | null): JsonTag {
  const comma = value?.indexOf(",") ?? -1;
  const written = comma === -1 ? (value ?? "") : (value ?? "").slice(0, comma);
  const options = comma === -1 ? [] : (value ?? "").slice(comma + 1).split(",");
  return {
    name: VALID_NAME.test(written) ? written : null,
    skip: value === "-",
    omitEmpty: options.includes("omitempty"),
    omitZero: options.includes("omitzero"),
    asString: options.includes("string"),
  };
}

/** A field of a struct as `encoding/json` writes and reads it. */
export interface JsonField {
  readonly name: string;
  /** Whether a tag wrote the name, which wins over an untagged field of the same name and depth. */
  readonly tagged: boolean;
  readonly omitEmpty: boolean;
  readonly omitZero: boolean;
  /** Whether the value is written as a JSON string, by `,string` on a field of a kind it applies to. */
  readonly quoted: boolean;
  /** The Go field names from the outer struct to this field, through each embedded struct. */
  readonly path: readonly string[];
  readonly declaration: GoNode;
  /** Every pair of the field's tag, for a pack that reads another key. */
  readonly tag: readonly StructTagPair[];
}

export interface JsonFields {
  readonly fields: JsonField[];
  /** Untagged embedded types the resolver could not find, whose fields are missing from `fields`. */
  readonly unresolved: GoNode[];
}

/** The type a named type is declared as, or null when the run cannot see its declaration. */
export type ResolveType = (named: GoNode) => GoNode | null;

const NAMED_TYPES: ReadonlySet<string> = new Set([
  "type_identifier",
  "qualified_type",
  "generic_type",
]);

/** How many named types to follow before giving up, past any chain a program writes. */
const MAX_NAMED_HOPS = 16;

/**
 * The type a named type comes down to, after any parentheses and the
 * declarations it is defined by: a type written out, or a predeclared
 * one such as `string`. Null when a declaration on the way is not found.
 */
function underlyingOf(type: GoNode, resolve: ResolveType): GoNode | null {
  let at: GoNode | null = type;
  for (let hop = 0; at !== null && hop < MAX_NAMED_HOPS; hop += 1) {
    if (at.type === "parenthesized_type") {
      at = at.namedChildren[0] ?? null;
      continue;
    }

    if (!NAMED_TYPES.has(at.type)) {
      return at;
    }
    const declared = resolve(at);
    if (declared === null) {
      return isPredeclared(at) ? at : null;
    }
    at = declared;
  }
  return null;
}

function isPredeclared(type: GoNode): boolean {
  return type.type === "type_identifier" && PREDECLARED.has(type.text);
}

/** The predeclared types `,string` applies to. */
const SCALARS: ReadonlySet<string> = new Set([
  "bool",
  "string",
  "byte",
  "rune",
  "int",
  "int8",
  "int16",
  "int32",
  "int64",
  "uint",
  "uint8",
  "uint16",
  "uint32",
  "uint64",
  "uintptr",
  "float32",
  "float64",
]);

const PREDECLARED: ReadonlySet<string> = new Set([
  ...SCALARS,
  "complex64",
  "complex128",
  "error",
  "any",
]);

/** Whether a type comes down to a bool, a number or a string, through an unnamed pointer. */
function isScalar(type: GoNode, resolve: ResolveType): boolean {
  const pointed =
    type.type === "pointer_type" ? (type.namedChildren[0] ?? type) : type;
  const underlying = underlyingOf(pointed, resolve);
  return underlying?.type === "type_identifier" && SCALARS.has(underlying.text);
}

/** The Go name of an embedded field: its type's name without a package or type arguments. */
function embeddedName(type: GoNode): string | null {
  const named =
    type.type === "generic_type" ? type.childForFieldName("type") : type;
  if (named?.type === "qualified_type") {
    return named.childForFieldName("name")?.text ?? null;
  }
  return named?.type === "type_identifier" ? named.text : null;
}

/** A struct waiting to be read, at the path of embedded fields that reaches it. */
interface Pending {
  readonly struct: GoNode;
  readonly path: readonly string[];
  readonly index: readonly number[];
}

/** A field found, with the position sequence `encoding/json` sorts it by. */
interface Found extends JsonField {
  readonly index: readonly number[];
}

/** One field of a struct being read, as `encoding/json` sees it. */
interface StructField {
  readonly name: string;
  readonly embedded: boolean;
  readonly type: GoNode;
  readonly declaration: GoNode;
}

function structFieldsOf(struct: GoNode): StructField[] {
  const list = struct.namedChildren.find(
    (child) => child.type === "field_declaration_list",
  );
  return (list?.namedChildren ?? [])
    .filter((child) => child.type === "field_declaration")
    .flatMap((declaration): StructField[] => {
      const type = declaration.childForFieldName("type");
      if (type === null) {
        return [];
      }
      const names = declaration.childrenForFieldName("name");
      if (names.length > 0) {
        return names.map((name) => ({
          name: name.text,
          embedded: false,
          type,
          declaration,
        }));
      }
      const name = embeddedName(type);
      return name === null ? [] : [{ name, embedded: true, type, declaration }];
    });
}

/**
 * Whether `encoding/json` reads a field at all: an exported field, or an
 * embedded struct of any name, which can have exported fields. An
 * embedded type not found may be a struct.
 */
function isRead(field: StructField, underlying: GoNode | null): boolean {
  return (
    isExported(field.name) ||
    (field.embedded &&
      (underlying === null || underlying.type === "struct_type"))
  );
}

function compareIndex(a: readonly number[], b: readonly number[]): number {
  for (let at = 0; at < Math.min(a.length, b.length); at += 1) {
    const differs = (a[at] ?? 0) - (b[at] ?? 0);
    if (differs !== 0) {
      return differs;
    }
  }
  return a.length - b.length;
}

/** Shallowest first, then tagged first, then in the order written. */
function byDominance(a: Found, b: Found): number {
  if (a.index.length !== b.index.length) {
    return a.index.length - b.index.length;
  }

  if (a.tagged !== b.tagged) {
    return a.tagged ? -1 : 1;
  }
  return compareIndex(a.index, b.index);
}

/** The field a name goes to, or null when two fields at the same depth claim it equally. */
function dominantField(claims: Found[]): Found | null {
  const [first, second] = claims.sort(byDominance);
  if (
    first === undefined ||
    (second !== undefined &&
      second.index.length === first.index.length &&
      second.tagged === first.tagged)
  ) {
    return null;
  }
  return first;
}

/**
 * The JSON fields of a struct type, in the order written. `resolve`
 * finds what a named type is declared as, so an embedded struct's fields
 * can be taken into the outer one. A struct embedded twice at one depth
 * gives each of its names twice, so both are dropped.
 */
export function jsonFieldsOf(struct: GoNode, resolve: ResolveType): JsonFields {
  const found: Found[] = [];
  const unresolved: GoNode[] = [];
  const visited = new Set<number>();
  let next: Pending[] = [{ struct, path: [], index: [] }];
  let nextCount = new Map<number, number>();
  while (next.length > 0) {
    const current = next;
    const count = nextCount;
    next = [];
    nextCount = new Map();
    for (const pending of current) {
      if (visited.has(pending.struct.id)) {
        continue;
      }
      visited.add(pending.struct.id);
      structFieldsOf(pending.struct).forEach((field, position) => {
        const underlying = underlyingOf(field.type, resolve);
        if (!isRead(field, underlying)) {
          return;
        }
        const pairs = parseStructTag(fieldTagOf(field.declaration) ?? "");
        const json = jsonTagOf(lookupStructTag(pairs, "json"));
        if (json.skip) {
          return;
        }
        const path = [...pending.path, field.name];
        const index = [...pending.index, position];
        const explores = field.embedded && json.name === null;
        if (explores && underlying === null) {
          unresolved.push(field.type);
          return;
        }

        if (explores && underlying?.type === "struct_type") {
          const seen = (nextCount.get(underlying.id) ?? 0) + 1;
          nextCount.set(underlying.id, seen);
          if (seen === 1) {
            next.push({ struct: underlying, path, index });
          }
          return;
        }
        const one: Found = {
          name: json.name ?? field.name,
          tagged: json.name !== null,
          omitEmpty: json.omitEmpty,
          omitZero: json.omitZero,
          quoted: json.asString && isScalar(field.type, resolve),
          path,
          declaration: field.declaration,
          tag: pairs,
          index,
        };
        found.push(one);
        if ((count.get(pending.struct.id) ?? 0) > 1) {
          found.push(one);
        }
      });
    }
  }
  return { fields: dominantFields(found), unresolved };
}

/** The JSON fields of the struct a type is, also through a pointer, or none for any other type. */
function fieldsOfStruct(type: GoNode, resolve: ResolveType): JsonField[] {
  const struct = underlyingOf(baseOfType(type), resolve);
  return struct?.type === "struct_type"
    ? jsonFieldsOf(struct, resolve).fields
    : [];
}

/** How many structs deep the fields of a type are listed, since a struct can have a pointer to its own type. */
const MAX_DEPTH = 4;

/** The path of each field a struct type has a tag for, with a nested struct's own fields after it. */
export function taggedPathsOf(
  type: GoNode,
  resolve: ResolveType,
  depth = MAX_DEPTH,
): string[][] {
  if (depth === 0) {
    return [];
  }
  return fieldsOfStruct(type, resolve)
    .filter((field) => field.tagged)
    .flatMap(({ name, declaration }) => {
      const inner = declaration.childForFieldName("type");
      const inside =
        inner === null ? [] : taggedPathsOf(inner, resolve, depth - 1);
      return [[name], ...inside.map((path) => [name, ...path])];
    });
}

/** What a selector reads: the JSON keys that lead to it, and the type it has. */
export interface ReadField {
  readonly keys: readonly string[];
  /** Null when the keys end before the selector does. */
  readonly type: GoNode | null;
}

/**
 * What `members`, read one after the other off a value of this type,
 * take: the keys `["customer", "name"]` for `order.Customer.Name`. They
 * end at the first member no tag writes the key of, and at a list or a
 * map, whose entries have no key a struct gives.
 */
export function fieldReadAt(
  type: GoNode,
  members: readonly string[],
  resolve: ResolveType,
): ReadField {
  if (members.length === 0) {
    return { keys: [], type };
  }
  const [found] = fieldsOfStruct(type, resolve)
    .map((field) => ({ field, taken: membersTaken(field.path, members) }))
    .filter(({ taken }) => taken > 0)
    .sort((a, b) => a.field.path.length - b.field.path.length);
  if (found === undefined || !found.field.tagged) {
    return { keys: [], type: null };
  }
  const { field, taken } = found;
  const inner = field.declaration.childForFieldName("type");
  const inside: ReadField =
    inner === null
      ? { keys: [], type: null }
      : fieldReadAt(inner, members.slice(taken), resolve);
  return { keys: [field.name, ...inside.keys], type: inside.type };
}

/**
 * How many of the members it takes to reach the field at `path`, or 0
 * when they go elsewhere. A selector can leave out the embedded structs,
 * so `reply.ID` and `reply.Base.ID` are both the field at `Base.ID`.
 */
function membersTaken(
  path: readonly string[],
  members: readonly string[],
): number {
  const written = path.findIndex((_, from) =>
    path.slice(from).every((name, step) => members[step] === name),
  );
  return written === -1 ? 0 : path.length - written;
}

/** Each name's dominant field, in the order the fields are written. */
function dominantFields(found: readonly Found[]): JsonField[] {
  const byName = new Map<string, Found[]>();
  for (const field of found) {
    byName.set(field.name, [...(byName.get(field.name) ?? []), field]);
  }
  return [...byName.values()]
    .map(dominantField)
    .filter((field): field is Found => field !== null)
    .sort((a, b) => compareIndex(a.index, b.index))
    .map(({ index: _index, ...field }) => field);
}
