/**
 * The JSON shape serde gives a struct or an enum that derives `Serialize`
 * or `Deserialize`, read from its fields and its serde attributes.
 *
 * The two directions differ, so each gets its own shape. A field with an
 * alias can be read under any of its keys, and a field with a default can
 * be left out of what is read; a field with `skip_serializing_if` can be
 * left out of what is written. An enum is externally tagged, serde's
 * default. A serde attribute the reader doesn't handle, `tag`, `untagged`
 * and `with` among them, makes both shapes unknown. A rule then can't
 * claim a field is missing from a type serde reads some other way.
 */

import { stringLiteralValue } from "./facts/literals.js";
import { valuesIn } from "./facts/values.js";
import { attributesOn } from "./macros/attributes.js";
import { pathText } from "./macros/tokens.js";
import { identifierName } from "./modules.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { RustNode } from "./parser.js";

type Direction = "serialize" | "deserialize";

const DIRECTIONS: readonly Direction[] = ["serialize", "deserialize"];

/** One word inside `#[serde(..)]`: `default`, `rename = "id"`, or `rename(serialize = "a", deserialize = "b")`. */
interface SerdeWord {
  readonly name: string;
  /** Whether it is written with no value. */
  readonly bare: boolean;
  /** The string it gives in each direction, null where it gives none. */
  readonly value: Readonly<Record<Direction, string | null>>;
}

/** The serde words written on an item, or the words that can't be read. */
interface SerdeWords {
  readonly words: readonly SerdeWord[];
  readonly unread: readonly string[];
}

const NO_VALUE = { serialize: null, deserialize: null };

/** Reads `name = "x"` and `name(serialize = "x", deserialize = "y")`. */
const WORD_READERS: Record<string, (word: RustNode) => SerdeWord | null> = {
  identifier: (word) => ({ name: word.text, bare: true, value: NO_VALUE }),
  assignment_expression: (word) => {
    const name = word.childForFieldName("left");
    const value = word.childForFieldName("right");
    const text = value === null ? null : stringLiteralValue(value);
    return name?.type !== "identifier" || text === null
      ? null
      : {
          name: name.text,
          bare: false,
          value: { serialize: text, deserialize: text },
        };
  },
  call_expression: (word) => {
    const name = word.childForFieldName("function");
    const parts = valuesIn(word.childForFieldName("arguments")).map(
      (part) => WORD_READERS.assignment_expression?.(part) ?? null,
    );
    const value = { serialize: null, deserialize: null } as Record<
      Direction,
      string | null
    >;
    for (const part of parts) {
      if (part === null || !(DIRECTIONS as string[]).includes(part.name)) {
        return null;
      }
      value[part.name as Direction] = part.value.serialize;
    }
    return name?.type === "identifier"
      ? { name: name.text, bare: false, value }
      : null;
  },
};

/** The words of every `#[serde(..)]` on an item, a `cfg_attr` one included. */
function serdeWordsOf(item: RustNode): SerdeWords {
  const words: SerdeWord[] = [];
  const unread: string[] = [];
  for (const attribute of attributesOn(item)) {
    if (attribute.path !== "serde" || attribute.reading.kind === "path") {
      continue;
    }

    if (attribute.reading.kind !== "call") {
      unread.push("serde");
      continue;
    }
    const args = attribute.reading.call.childForFieldName("arguments");
    for (const arg of valuesIn(args)) {
      const word = WORD_READERS[arg.type]?.(arg) ?? null;
      if (word === null) {
        unread.push(arg.text);
        continue;
      }
      words.push(word);
    }
  }
  return { words, unread };
}

/** The attribute macros other than serde's that rewrite serde attributes before serde reads them. */
const REWRITING_ATTRIBUTES: ReadonlySet<string> = new Set([
  "serde_as",
  "serde_with::serde_as",
  "skip_serializing_none",
  "serde_with::skip_serializing_none",
]);

/** The words each kind of item can have that the reader takes into the shape, or that change nothing in it. */
const CONTAINER_WORDS: ReadonlySet<string> = new Set([
  "rename",
  "rename_all",
  "rename_all_fields",
  "default",
  "deny_unknown_fields",
  "transparent",
  "bound",
  "crate",
  "expecting",
]);

const FIELD_WORDS: ReadonlySet<string> = new Set([
  "rename",
  "alias",
  "default",
  "skip",
  "skip_serializing",
  "skip_deserializing",
  "skip_serializing_if",
  "flatten",
  "borrow",
  "bound",
]);

const VARIANT_WORDS: ReadonlySet<string> = new Set([
  "rename",
  "rename_all",
  "alias",
  "skip",
  "skip_serializing",
  "skip_deserializing",
  "bound",
  "borrow",
]);

/** The serde words of an item the reader can use, and the ones that leave the type unread. */
interface ItemWords {
  readonly words: readonly SerdeWord[];
  readonly unread: readonly string[];
}

function wordsOf(item: RustNode, handled: ReadonlySet<string>): ItemWords {
  const { words, unread } = serdeWordsOf(item);
  const others = words
    .filter((word) => !handled.has(word.name))
    .map((word) => word.name);
  return { words, unread: [...unread, ...others] };
}

function word(words: ItemWords, name: string): SerdeWord | undefined {
  return words.words.find((each) => each.name === name);
}

function every(words: ItemWords, name: string): SerdeWord[] {
  return words.words.filter((each) => each.name === name);
}

/** Capitalizes after each `_` and drops it, as serde's PascalCase does to a field's name. */
function pascalOfField(name: string): string {
  return name
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

/** Puts `_` before each capital but the first and lowers it, as serde's snake_case does to a variant's name. */
function snakeOfVariant(name: string): string {
  return [...name]
    .map((char, at) =>
      at > 0 && char >= "A" && char <= "Z"
        ? `_${char.toLowerCase()}`
        : char.toLowerCase(),
    )
    .join("");
}

type Rename = (name: string) => string;

/** serde's `rename_all` rules for a field's name, written in snake_case. */
const FIELD_RULES: Readonly<Record<string, Rename>> = {
  lowercase: (name) => name,
  snake_case: (name) => name,
  UPPERCASE: (name) => name.toUpperCase(),
  SCREAMING_SNAKE_CASE: (name) => name.toUpperCase(),
  PascalCase: pascalOfField,
  camelCase: (name) => {
    const pascal = pascalOfField(name);
    return pascal.charAt(0).toLowerCase() + pascal.slice(1);
  },
  "kebab-case": (name) => name.replaceAll("_", "-"),
  "SCREAMING-KEBAB-CASE": (name) => name.toUpperCase().replaceAll("_", "-"),
};

/** serde's `rename_all` rules for a variant's name, written in PascalCase. */
const VARIANT_RULES: Readonly<Record<string, Rename>> = {
  lowercase: (name) => name.toLowerCase(),
  UPPERCASE: (name) => name.toUpperCase(),
  PascalCase: (name) => name,
  camelCase: (name) => name.charAt(0).toLowerCase() + name.slice(1),
  snake_case: snakeOfVariant,
  SCREAMING_SNAKE_CASE: (name) => snakeOfVariant(name).toUpperCase(),
  "kebab-case": (name) => snakeOfVariant(name).replaceAll("_", "-"),
  "SCREAMING-KEBAB-CASE": (name) =>
    snakeOfVariant(name).toUpperCase().replaceAll("_", "-"),
};

const UNCHANGED: Rename = (name) => name;

/** The rule a `rename_all` gives in a direction, or null for a rule serde doesn't have. */
function ruleOf(
  words: ItemWords,
  name: string,
  direction: Direction,
  rules: Readonly<Record<string, Rename>>,
): Rename | null {
  const written = word(words, name)?.value[direction] ?? null;
  if (written === null) {
    return UNCHANGED;
  }
  return Object.hasOwn(rules, written) ? (rules[written] ?? null) : null;
}

/** The key serde writes or reads a field or a variant under, before any alias. */
function keyOf(
  written: string,
  words: ItemWords,
  direction: Direction,
  rule: Rename,
): string {
  return (
    word(words, "rename")?.value[direction] ?? rule(identifierName(written))
  );
}

/** One variant per distinct shape, with a nested union's variants taken into this one. */
function unionOf(shapes: readonly TypeShape[]): TypeShape {
  const distinct = new Map<string, TypeShape>();
  for (const shape of shapes) {
    for (const variant of shape.type === "union" ? shape.variants : [shape]) {
      distinct.set(JSON.stringify(variant), variant);
    }
  }
  const variants = [...distinct.values()];
  return variants.length === 1
    ? (variants[0] as TypeShape)
    : { type: "union", variants };
}

const UNKNOWN: TypeShape = { type: "unknown" };
const TEXT: TypeShape = { type: "text" };
const INTEGER: TypeShape = { type: "integer" };
const NUMBER: TypeShape = { type: "number" };
const NULL: TypeShape = { type: "null" };
const ABSENT: TypeShape = { type: "undefined" };

/** The standard library's scalar types, by name. */
const SCALARS: Readonly<Record<string, TypeShape>> = {
  String: TEXT,
  str: TEXT,
  char: TEXT,
  bool: { type: "boolean" },
  f32: NUMBER,
  f64: NUMBER,
  ...Object.fromEntries(
    ["8", "16", "32", "64", "128", "size"].flatMap((bits) => [
      [`u${bits}`, INTEGER],
      [`i${bits}`, INTEGER],
    ]),
  ),
};

type Container = (args: readonly TypeShape[]) => TypeShape;

const listOf: Container = ([item]) => ({
  type: "array",
  items: item ?? UNKNOWN,
});
const mapOf: Container = ([, value]) => ({
  type: "dictionary",
  values: value ?? UNKNOWN,
});
const inner: Container = (args) => args.at(-1) ?? UNKNOWN;

/** The standard library's generic types serde reads, by name. */
const CONTAINERS: Readonly<Record<string, Container>> = {
  Vec: listOf,
  VecDeque: listOf,
  LinkedList: listOf,
  HashSet: listOf,
  BTreeSet: listOf,
  BinaryHeap: listOf,
  HashMap: mapOf,
  BTreeMap: mapOf,
  Option: ([value]) => unionOf([value ?? UNKNOWN, NULL]),
  Box: inner,
  Arc: inner,
  Rc: inner,
  Cow: inner,
};

const STANDARD_CRATES: ReadonlySet<string> = new Set(["std", "core", "alloc"]);

/** Types outside the standard library whose value can be any JSON at all. */
const ANY_JSON: ReadonlySet<string> = new Set([
  "serde_json::Value",
  "serde_json::value::Value",
]);

/** The name of a type written as a path, when the path is bare or in the standard library, or null otherwise. */
function standardName(path: string): string | null {
  const segments = path.split("::");
  return segments.length === 1 || STANDARD_CRATES.has(segments[0] ?? "")
    ? (segments.at(-1) ?? null)
    : null;
}

/** The type parameters an item declares, whose shapes are unknown wherever they are used. */
function typeParametersOf(item: RustNode): Set<string> {
  const parameters = item.childForFieldName("type_parameters");
  return new Set(
    (parameters?.namedChildren ?? []).flatMap((parameter) => {
      const name = parameter.childForFieldName("name");
      return parameter.type === "type_parameter" && name !== null
        ? [name.text]
        : [];
    }),
  );
}

/** The shape of a named type: a scalar, a parameter, any JSON, or a reference to the type. */
function namedShape(path: string, generics: ReadonlySet<string>): TypeShape {
  if (generics.has(path) || ANY_JSON.has(path)) {
    return UNKNOWN;
  }
  const standard = standardName(path);
  const scalar =
    standard !== null && Object.hasOwn(SCALARS, standard)
      ? SCALARS[standard]
      : undefined;
  return scalar ?? { type: "ref", name: path.split("::").at(-1) ?? path };
}

/** The path a generic type is written with, `Vec` for `Vec<u8>`. */
function genericPathOf(type: RustNode): string {
  const path = type.childForFieldName("type");
  return path === null ? "" : pathText([path]);
}

/** The types a generic type is given, lifetimes left out. */
function typeArgumentsOf(type: RustNode): RustNode[] {
  return valuesIn(type.childForFieldName("type_arguments")).filter(
    (arg) => arg.type !== "lifetime",
  );
}

type TypeReader = (type: RustNode, generics: ReadonlySet<string>) => TypeShape;

const TYPE_READERS: Readonly<Record<string, TypeReader>> = {
  primitive_type: (type, generics) => namedShape(type.text, generics),
  type_identifier: (type, generics) => namedShape(type.text, generics),
  scoped_type_identifier: (type, generics) =>
    namedShape(pathText([type]), generics),
  generic_type: (type, generics) => {
    const path = genericPathOf(type);
    const standard = standardName(path);
    const container =
      standard !== null && Object.hasOwn(CONTAINERS, standard)
        ? CONTAINERS[standard]
        : undefined;
    const args = typeArgumentsOf(type).map((arg) => shapeOfType(arg, generics));
    return container === undefined
      ? namedShape(path, generics)
      : container(args);
  },
  reference_type: (type, generics) => {
    const referenced = type.childForFieldName("type");
    return referenced === null ? UNKNOWN : shapeOfType(referenced, generics);
  },
  array_type: (type, generics) => {
    const element = type.childForFieldName("element");
    return listOf([
      element === null ? UNKNOWN : shapeOfType(element, generics),
    ]);
  },
  unit_type: () => NULL,
};

/** The JSON shape serde gives a value of a Rust type. A type this doesn't read is unknown. */
export function shapeOfType(
  type: RustNode,
  generics: ReadonlySet<string> = new Set(),
): TypeShape {
  return TYPE_READERS[type.type]?.(type, generics) ?? UNKNOWN;
}

/** The type inside `Option<..>`, or null for any other type. */
export function optionInner(type: RustNode): RustNode | null {
  const [value] = typeArgumentsOf(type);
  return type.type === "generic_type" &&
    standardName(genericPathOf(type)) === "Option" &&
    value !== undefined
    ? value
    : null;
}

/** The type item a written type refers to, when the caller can find it. */
export type FindType = (type: RustNode) => RustNode | null;

/** What reading one type needs. */
interface Reading {
  readonly direction: Direction;
  readonly find: FindType;
  /** The items being read, so a type that flattens itself stops. */
  readonly within: ReadonlySet<RustNode>;
}

/** A record with what it lists, before it becomes a shape. */
interface Fields {
  readonly properties: Record<string, TypeShape>;
  readonly requiredAnyOf: { keys: string[] }[];
  readonly spreads: { sourceText: string }[];
}

function recordOf(fields: Fields): TypeShape {
  return {
    type: "record",
    properties: fields.properties,
    ...(fields.requiredAnyOf.length > 0
      ? { requiredAnyOf: fields.requiredAnyOf }
      : {}),
    ...(fields.spreads.length > 0 ? { spreads: fields.spreads } : {}),
  };
}

/** The keys a field is read or written under: its key, and when deserializing, its aliases. */
function keysOfField(
  name: string,
  words: ItemWords,
  reading: Reading,
  rule: Rename,
): string[] {
  const key = keyOf(name, words, reading.direction, rule);
  const aliases =
    reading.direction === "deserialize"
      ? every(words, "alias").flatMap((alias) => alias.value.deserialize ?? [])
      : [];
  return [...new Set([key, ...aliases])];
}

/** Whether serde leaves a field out in this direction. */
function skipped(words: ItemWords, direction: Direction): boolean {
  return (
    word(words, "skip") !== undefined ||
    word(
      words,
      `skip_${direction === "serialize" ? "serializing" : "deserializing"}`,
    ) !== undefined
  );
}

/** Whether a field can be absent from the JSON in this direction. */
function mayBeAbsent(
  type: RustNode,
  words: ItemWords,
  reading: Reading,
  containerDefault: boolean,
): boolean {
  if (reading.direction === "serialize") {
    return word(words, "skip_serializing_if") !== undefined;
  }
  return (
    containerDefault ||
    word(words, "default") !== undefined ||
    optionInner(type) !== null
  );
}

/**
 * The fields a flattened field puts into its record, or a spread when they
 * can't be read. A flattened `Option` that is `None` puts in none of them,
 * when serde writes the record and when it reads one.
 */
function flattened(type: RustNode, reading: Reading): Fields {
  const inside = optionInner(type);
  const target = reading.find(inside ?? type);
  const shape =
    target === null || reading.within.has(target)
      ? null
      : directedShape(target, reading);
  if (shape?.type !== "record" || shape.spreads !== undefined) {
    return {
      properties: {},
      requiredAnyOf: [],
      spreads: [{ sourceText: type.text }],
    };
  }
  const optional = inside !== null;
  return {
    properties: Object.fromEntries(
      Object.entries(shape.properties).map(([key, value]) => [
        key,
        optional ? unionOf([value, ABSENT]) : value,
      ]),
    ),
    requiredAnyOf: optional ? [] : [...(shape.requiredAnyOf ?? [])],
    spreads: [],
  };
}

/** The record serde reads or writes the named fields of a struct or a struct variant as. */
function fieldsRecord(
  list: RustNode,
  reading: Reading,
  rule: Rename,
  containerDefault: boolean,
  generics: ReadonlySet<string>,
): Fields {
  const fields: Fields = { properties: {}, requiredAnyOf: [], spreads: [] };
  const declarations = list.namedChildren.filter(
    (child) => child.type === "field_declaration",
  );
  for (const declaration of declarations) {
    const name = declaration.childForFieldName("name");
    const type = declaration.childForFieldName("type");
    const words = wordsOf(declaration, FIELD_WORDS);
    if (name === null || type === null || skipped(words, reading.direction)) {
      continue;
    }

    if (word(words, "flatten") !== undefined) {
      const inner = flattened(type, reading);
      Object.assign(fields.properties, inner.properties);
      fields.requiredAnyOf.push(...inner.requiredAnyOf);
      fields.spreads.push(...inner.spreads);
      continue;
    }
    const keys = keysOfField(name.text, words, reading, rule);
    const absent = mayBeAbsent(type, words, reading, containerDefault);
    const value = shapeOfType(optionInner(type) ?? type, generics);
    const written = optionInner(type) === null ? value : unionOf([value, NULL]);
    const optional = absent || keys.length > 1;
    for (const key of keys) {
      fields.properties[key] = optional ? unionOf([written, ABSENT]) : written;
    }
    if (!absent && keys.length > 1) {
      fields.requiredAnyOf.push({ keys });
    }
  }
  return fields;
}

/** The types in a tuple struct's or a tuple variant's `(..)`. */
function tupleTypes(list: RustNode): RustNode[] {
  return list.childrenForFieldName("type");
}

type BodyReader = (
  body: RustNode,
  reading: Reading,
  rule: Rename,
  containerDefault: boolean,
  generics: ReadonlySet<string>,
) => TypeShape;

/** A struct's or a variant's body: named fields, a newtype's one field, or a tuple serde writes as a list. */
const BODY_READERS: Readonly<Record<string, BodyReader>> = {
  field_declaration_list: (body, reading, rule, containerDefault, generics) =>
    recordOf(fieldsRecord(body, reading, rule, containerDefault, generics)),
  ordered_field_declaration_list: (
    body,
    _reading,
    _rule,
    _default,
    generics,
  ) => {
    const [only, ...rest] = tupleTypes(body);
    return only === undefined || rest.length > 0
      ? UNKNOWN
      : shapeOfType(only, generics);
  },
};

function bodyShape(
  body: RustNode | null,
  reading: Reading,
  rule: Rename,
  containerDefault: boolean,
  generics: ReadonlySet<string>,
): TypeShape {
  if (body === null) {
    return NULL;
  }
  const read = BODY_READERS[body.type];
  return read === undefined
    ? UNKNOWN
    : read(body, reading, rule, containerDefault, generics);
}

/** The rule for the fields of a struct variant: the variant's own `rename_all`, or the enum's `rename_all_fields`. */
function variantFieldRule(
  words: ItemWords,
  enumWords: ItemWords,
  direction: Direction,
): Rename | null {
  return word(words, "rename_all") === undefined
    ? ruleOf(enumWords, "rename_all_fields", direction, FIELD_RULES)
    : ruleOf(words, "rename_all", direction, FIELD_RULES);
}

/**
 * A variant written in this direction: a string for a unit variant, and
 * a one-key object for any other. Null when a `rename_all` rule isn't one
 * serde has.
 */
function variantShapes(
  variant: RustNode,
  enumWords: ItemWords,
  reading: Reading,
  generics: ReadonlySet<string>,
): TypeShape[] | null {
  const name = variant.childForFieldName("name");
  const body = variant.childForFieldName("body");
  const words = wordsOf(variant, VARIANT_WORDS);
  const rule = ruleOf(
    enumWords,
    "rename_all",
    reading.direction,
    VARIANT_RULES,
  );
  const fieldRule = variantFieldRule(words, enumWords, reading.direction);
  if (rule === null || fieldRule === null) {
    return null;
  }

  if (name === null || skipped(words, reading.direction)) {
    return [];
  }
  const keys = keysOfField(name.text, words, reading, rule);
  if (body === null) {
    return keys.map((key) => ({ type: "literal", value: key }));
  }
  const value = bodyShape(body, reading, fieldRule, false, generics);
  return keys.map((key) => ({ type: "record", properties: { [key]: value } }));
}

function enumShape(
  item: RustNode,
  words: ItemWords,
  reading: Reading,
): TypeShape {
  const generics = typeParametersOf(item);
  const variants = (item.childForFieldName("body")?.namedChildren ?? []).filter(
    (child) => child.type === "enum_variant",
  );
  const shapes = variants.map((variant) =>
    variantShapes(variant, words, reading, generics),
  );
  const read = shapes.flatMap((shape) => shape ?? []);
  return shapes.includes(null) || read.length === 0 ? UNKNOWN : unionOf(read);
}

function structShape(
  item: RustNode,
  words: ItemWords,
  reading: Reading,
): TypeShape {
  const rule = ruleOf(words, "rename_all", reading.direction, FIELD_RULES);
  const body = item.childForFieldName("body");
  const generics = typeParametersOf(item);
  if (rule === null) {
    return UNKNOWN;
  }

  if (word(words, "transparent") !== undefined) {
    return transparentShape(body, reading, generics);
  }
  return bodyShape(
    body,
    reading,
    rule,
    word(words, "default") !== undefined,
    generics,
  );
}

/** `#[serde(transparent)]` reads and writes a struct as its one field that isn't skipped. */
function transparentShape(
  body: RustNode | null,
  reading: Reading,
  generics: ReadonlySet<string>,
): TypeShape {
  const named = (body?.namedChildren ?? []).filter(
    (child) =>
      child.type === "field_declaration" &&
      !skipped(wordsOf(child, FIELD_WORDS), reading.direction),
  );
  const types =
    body?.type === "ordered_field_declaration_list"
      ? tupleTypes(body)
      : named.flatMap((field) => field.childForFieldName("type") ?? []);
  const [only, ...rest] = types;
  return only === undefined || rest.length > 0
    ? UNKNOWN
    : shapeOfType(only, generics);
}

const ITEM_SHAPES: Readonly<
  Record<
    string,
    (item: RustNode, words: ItemWords, reading: Reading) => TypeShape
  >
> = {
  struct_item: structShape,
  enum_item: enumShape,
};

/** The traits serde derives, under the paths serde's derive macros can be written as. */
const SERDE_DERIVES: Readonly<Record<string, Direction>> = {
  Serialize: "serialize",
  Deserialize: "deserialize",
  "serde::Serialize": "serialize",
  "serde::Deserialize": "deserialize",
  "serde_derive::Serialize": "serialize",
  "serde_derive::Deserialize": "deserialize",
};

/** The directions an item derives serde for. */
function derivedDirections(item: RustNode): Set<Direction> {
  const directions = new Set<Direction>();
  for (const attribute of attributesOn(item)) {
    if (attribute.path !== "derive" || attribute.reading.kind !== "call") {
      continue;
    }
    const args = attribute.reading.call.childForFieldName("arguments");
    for (const derived of valuesIn(args)) {
      const path = pathText([derived]);
      const direction = Object.hasOwn(SERDE_DERIVES, path)
        ? SERDE_DERIVES[path]
        : undefined;
      if (direction !== undefined) {
        directions.add(direction);
      }
    }
  }
  return directions;
}

/** Each serde word written anywhere on a type that the reader doesn't handle. */
function unreadWords(item: RustNode): string[] {
  const rewriting = attributesOn(item)
    .map((attribute) => attribute.path)
    .filter((path) => REWRITING_ATTRIBUTES.has(path));
  const own = wordsOf(item, CONTAINER_WORDS).unread;
  const body = item.childForFieldName("body");
  const members = (body?.namedChildren ?? []).flatMap(
    (member) => MEMBER_WORDS[member.type]?.(member) ?? [],
  );
  return [...rewriting, ...own, ...members];
}

/** The unread words of a field, or of a variant and the fields inside it. */
const MEMBER_WORDS: Readonly<Record<string, (member: RustNode) => string[]>> = {
  field_declaration: (field) => [...wordsOf(field, FIELD_WORDS).unread],
  enum_variant: (variant) => {
    const body = variant.childForFieldName("body");
    const fields = (body?.namedChildren ?? []).flatMap((field) =>
      field.type === "field_declaration"
        ? [...wordsOf(field, FIELD_WORDS).unread]
        : [],
    );
    return [...wordsOf(variant, VARIANT_WORDS).unread, ...fields];
  },
};

/** The shape serde gives a type in one direction, assuming it derives that direction. */
function directedShape(item: RustNode, reading: Reading): TypeShape {
  if (unreadWords(item).length > 0) {
    return UNKNOWN;
  }
  const read = ITEM_SHAPES[item.type];
  return read === undefined
    ? UNKNOWN
    : read(item, wordsOf(item, CONTAINER_WORDS), {
        ...reading,
        within: new Set([...reading.within, item]),
      });
}

/** The shapes serde gives a struct or an enum. */
export interface SerdeShapes {
  /** The JSON serializing a value gives, or null when the type doesn't derive `Serialize`. */
  readonly serialized: TypeShape | null;
  /** The JSON deserializing a value reads, or null when the type doesn't derive `Deserialize`. */
  readonly deserialized: TypeShape | null;
  /** The serde attributes that left both shapes unknown, as written. */
  readonly unread: readonly string[];
}

const NO_TYPE: FindType = () => null;

/**
 * The shapes serde gives a struct or an enum, or null when it derives
 * neither `Serialize` nor `Deserialize`. `find` gives the item a type
 * written in a field refers to, for a `flatten` to read that type's
 * fields. Without it, a flattened field adds a spread to the record.
 */
export function serdeShapes(
  item: RustNode,
  find: FindType = NO_TYPE,
): SerdeShapes | null {
  const directions = derivedDirections(item);
  if (directions.size === 0 || ITEM_SHAPES[item.type] === undefined) {
    return null;
  }
  const shapeIn = (direction: Direction): TypeShape | null =>
    directions.has(direction)
      ? directedShape(item, { direction, find, within: new Set() })
      : null;
  return {
    serialized: shapeIn("serialize"),
    deserialized: shapeIn("deserialize"),
    unread: unreadWords(item),
  };
}
