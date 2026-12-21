/**
 * The JSON shape of a Go type, and of a value the source writes out, the
 * way `encoding/json` writes them. A struct's keys come from its json
 * tags: the tag's name or the field's own, `omitempty` and `omitzero`
 * make a key optional, `-` leaves the field out, and an untagged embedded
 * struct's fields are written at the top level. A pointer may be nil and
 * is written as null.
 *
 * A nil slice or map is also written as null, which these shapes leave
 * out: a field typed `[]T` reads as an array. A type the run cannot see,
 * such as a library's, reads as a reference to its name, except the few
 * standard library types whose JSON form is known. A type that writes
 * itself through `MarshalJSON` is read by its fields all the same.
 */

import { stringLiteralValue } from "./facts/literals.js";
import { baseOfType, literalTypeOf } from "./facts/names.js";
import { jsonFieldsOf } from "./tags.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { GoNode } from "./parser.js";
import type { JsonField, ResolveType } from "./tags.js";

/** How deep a shape goes into named types before it gives a reference, past any type a program nests. */
const MAX_DEPTH = 8;

const UNKNOWN: TypeShape = { type: "unknown" };
const INTEGER: TypeShape = { type: "integer" };
const NUMBER: TypeShape = { type: "number" };
const TEXT: TypeShape = { type: "text" };
const BOOLEAN: TypeShape = { type: "boolean" };
const NULL: TypeShape = { type: "null" };

const PREDECLARED_SHAPES: Record<string, TypeShape> = {
  string: TEXT,
  bool: BOOLEAN,
  byte: INTEGER,
  rune: INTEGER,
  int: INTEGER,
  int8: INTEGER,
  int16: INTEGER,
  int32: INTEGER,
  int64: INTEGER,
  uint: INTEGER,
  uint8: INTEGER,
  uint16: INTEGER,
  uint32: INTEGER,
  uint64: INTEGER,
  uintptr: INTEGER,
  float32: NUMBER,
  float64: NUMBER,
};

/** Standard library types that write themselves as JSON in a known form, by the text a file spells them with. */
const LIBRARY_SHAPES: Record<string, TypeShape> = {
  "time.Time": TEXT,
  "time.Duration": INTEGER,
  "json.Number": NUMBER,
  "json.RawMessage": UNKNOWN,
};

/** A key that may be left out reads as its value or `undefined`, as the other adapters write an optional property. */
function mayBeAbsent(shape: TypeShape): TypeShape {
  return unionOf([shape, { type: "undefined" }]);
}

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

/** Where a shape is read: how a named type is declared, and how deep the reading has gone. */
interface Reading {
  readonly resolve: ResolveType;
  readonly depth: number;
}

function deeper(reading: Reading): Reading {
  return { ...reading, depth: reading.depth + 1 };
}

type TypeReader = (type: GoNode, reading: Reading) => TypeShape;

const TYPE_SHAPES: Record<string, TypeReader> = {
  type_identifier: namedShape,
  qualified_type: namedShape,
  generic_type: (type, reading) => {
    const named = type.childForFieldName("type");
    return named === null ? UNKNOWN : namedShape(named, reading);
  },
  parenthesized_type: (type, reading) => innerShape(type, reading),
  pointer_type: (type, reading) => unionOf([innerShape(type, reading), NULL]),
  slice_type: (type, reading) => {
    const element = type.childForFieldName("element");
    // `encoding/json` writes a byte slice as one base64 string.
    if (element?.type === "type_identifier" && element.text === "byte") {
      return TEXT;
    }
    return { type: "array", items: elementShape(element, reading) };
  },
  array_type: (type, reading) => ({
    type: "array",
    items: elementShape(type.childForFieldName("element"), reading),
  }),
  map_type: (type, reading) => ({
    type: "dictionary",
    values: elementShape(type.childForFieldName("value"), reading),
  }),
  struct_type: (type, reading) => structShape(type, reading, new Map()),
};

function innerShape(type: GoNode, reading: Reading): TypeShape {
  const inner = type.namedChildren[0];
  return inner === undefined ? UNKNOWN : typeShapeIn(inner, reading);
}

function elementShape(element: GoNode | null, reading: Reading): TypeShape {
  return element === null ? UNKNOWN : typeShapeIn(element, deeper(reading));
}

/** A named type: what it is declared as, else a predeclared or known library type, else a reference. */
function namedShape(type: GoNode, reading: Reading): TypeShape {
  const predeclared =
    type.type === "type_identifier" ? PREDECLARED_SHAPES[type.text] : undefined;
  const declared = reading.resolve(type);
  if (declared === null) {
    return (
      predeclared ??
      LIBRARY_SHAPES[type.text] ?? { type: "ref", name: type.text }
    );
  }
  return reading.depth >= MAX_DEPTH
    ? { type: "ref", name: type.text }
    : typeShapeIn(declared, deeper(reading));
}

function typeShapeIn(type: GoNode, reading: Reading): TypeShape {
  return TYPE_SHAPES[type.type]?.(type, reading) ?? UNKNOWN;
}

/** The JSON shape `encoding/json` writes a value of this type in. */
export function shapeOfType(type: GoNode, resolve: ResolveType): TypeShape {
  return typeShapeIn(type, { resolve, depth: 0 });
}

/**
 * A struct's fields as a record. A field the literal writes takes the
 * shape of what it writes there, when that says more than its type. An
 * embedded type the run cannot see is a spread, since its fields are
 * written too.
 */
function structShape(
  struct: GoNode,
  reading: Reading,
  written: ReadonlyMap<string, GoNode>,
): TypeShape {
  const { fields, unresolved } = jsonFieldsOf(struct, reading.resolve);
  const properties: Record<string, TypeShape> = {};
  for (const field of fields) {
    const shape = fieldShape(field, reading, written);
    properties[field.name] =
      field.omitEmpty || field.omitZero ? mayBeAbsent(shape) : shape;
  }
  return unresolved.length === 0
    ? { type: "record", properties }
    : {
        type: "record",
        properties,
        spreads: unresolved.map((type) => ({ sourceText: type.text })),
      };
}

function fieldShape(
  field: JsonField,
  reading: Reading,
  written: ReadonlyMap<string, GoNode>,
): TypeShape {
  if (field.quoted) {
    return TEXT;
  }
  const [name, ...embedded] = field.path;
  const value =
    name === undefined || embedded.length > 0 ? undefined : written.get(name);
  const fromValue =
    value === undefined ? UNKNOWN : writtenShapeIn(value, deeper(reading));
  if (fromValue.type !== "unknown") {
    return fromValue;
  }
  const type = field.declaration.childForFieldName("type");
  return type === null ? UNKNOWN : typeShapeIn(type, deeper(reading));
}

type WrittenReader = (node: GoNode, reading: Reading) => TypeShape;

const WRITTEN_SHAPES: Record<string, WrittenReader> = {
  interpreted_string_literal: stringShape,
  raw_string_literal: stringShape,
  int_literal: (node) => {
    const digits = node.text.replaceAll("_", "");
    return /^\d+$/.test(digits) && !/^0\d/.test(digits)
      ? { type: "literal", value: Number(digits) }
      : INTEGER;
  },
  float_literal: () => NUMBER,
  true: () => ({ type: "literal", value: true }),
  false: () => ({ type: "literal", value: false }),
  nil: () => NULL,
  parenthesized_expression: (node, reading) => {
    const inner = node.namedChildren[0];
    return inner === undefined ? UNKNOWN : writtenShapeIn(inner, reading);
  },
  unary_expression: (node, reading) => {
    const operand = node.childForFieldName("operand");
    return node.childForFieldName("operator")?.text === "&" && operand !== null
      ? writtenShapeIn(operand, reading)
      : UNKNOWN;
  },
  composite_literal: (node, reading) => {
    const type = node.childForFieldName("type");
    const body = node.childForFieldName("body");
    return type === null || body === null
      ? UNKNOWN
      : literalShape(type, body, reading);
  },
  // `{Name: "x"}` inside `[]User{..}`, whose type the literal around it gives.
  literal_value: (node, reading) => {
    const type = literalTypeOf(node);
    return type === null ? UNKNOWN : literalShape(type, node, reading);
  },
};

function stringShape(node: GoNode): TypeShape {
  const value = stringLiteralValue(node);
  return value === null ? TEXT : { type: "literal", value };
}

function writtenShapeIn(node: GoNode, reading: Reading): TypeShape {
  if (reading.depth > MAX_DEPTH) {
    return UNKNOWN;
  }
  return WRITTEN_SHAPES[node.type]?.(node, reading) ?? UNKNOWN;
}

/**
 * The shape of a value the source writes out at this node, without
 * following any name it uses: a literal as itself, and a composite
 * literal as the JSON its type and its elements give.
 */
export function writtenShapeOf(node: GoNode, resolve: ResolveType): TypeShape {
  return writtenShapeIn(node, { resolve, depth: 0 });
}

/** One element of a composite literal: the key it is written under, if any, and the value. */
interface Element {
  readonly key: GoNode | null;
  readonly value: GoNode;
}

function elementsOf(body: GoNode): Element[] {
  return body.namedChildren.flatMap((element): Element[] => {
    if (element.type === "keyed_element") {
      const key = element.childForFieldName("key");
      const value = element.childForFieldName("value");
      return value === null
        ? []
        : [
            {
              key: key?.namedChildren[0] ?? null,
              value: value.namedChildren[0] ?? value,
            },
          ];
    }
    return element.type === "literal_element"
      ? [{ key: null, value: element.namedChildren[0] ?? element }]
      : [];
  });
}

/** The type a literal's type comes down to, through the declarations of named types, or null for one the run cannot see. */
function underlyingOf(type: GoNode, resolve: ResolveType): GoNode | null {
  let at: GoNode | null = baseOfType(type);
  for (let hop = 0; at !== null && hop < MAX_DEPTH; hop += 1) {
    if (at.type === "generic_type") {
      at = at.childForFieldName("type");
      continue;
    }

    if (at.type !== "type_identifier" && at.type !== "qualified_type") {
      return at;
    }
    at = resolve(at);
  }
  return null;
}

/** A composite literal's type and its body, through `&` and parentheses, or null for any other node. */
function compositeOf(node: GoNode): { type: GoNode; body: GoNode } | null {
  if (
    node.type === "parenthesized_expression" ||
    (node.type === "unary_expression" &&
      node.childForFieldName("operator")?.text === "&")
  ) {
    const inner = node.childForFieldName("operand") ?? node.namedChildren[0];
    return inner === undefined || inner === null ? null : compositeOf(inner);
  }
  const type =
    node.type === "literal_value"
      ? literalTypeOf(node)
      : node.childForFieldName("type");
  const body =
    node.type === "literal_value" ? node : node.childForFieldName("body");
  return node.type === "composite_literal" || node.type === "literal_value"
    ? type === null || body === null
      ? null
      : { type, body }
    : null;
}

const KINDS: Record<string, "object" | "list"> = {
  struct_type: "object",
  map_type: "object",
  slice_type: "list",
  array_type: "list",
  implicit_length_array_type: "list",
};

/**
 * Whether a composite literal written at this node builds an object, a
 * struct or a map, or a list, a slice or an array. A literal of a type
 * the run cannot see is an object when its elements are written under
 * keys, and neither otherwise.
 */
export function literalKindOf(
  node: GoNode,
  resolve: ResolveType,
): "object" | "list" | null {
  const composite = compositeOf(node);
  if (composite === null) {
    return null;
  }
  const underlying = underlyingOf(composite.type, resolve);
  if (underlying !== null) {
    return KINDS[underlying.type] ?? null;
  }
  const elements = elementsOf(composite.body);
  return elements.length > 0 && elements.every((one) => one.key !== null)
    ? "object"
    : null;
}

/** The text of each element a slice or array literal writes, or null for any other value. */
export function listItemsOf(
  node: GoNode,
  resolve: ResolveType,
): string[] | null {
  const composite = compositeOf(node);
  return composite === null || literalKindOf(node, resolve) !== "list"
    ? null
    : elementsOf(composite.body).map((element) => element.value.text);
}

function literalShape(type: GoNode, body: GoNode, reading: Reading): TypeShape {
  const elements = elementsOf(body);
  const underlying = underlyingOf(type, reading.resolve);
  const read =
    underlying === null ? undefined : LITERAL_SHAPES[underlying.type];
  if (underlying !== null && read !== undefined) {
    return read(underlying, elements, reading);
  }
  // A type the run cannot see: only string keys say what it writes,
  // `gin.H{"id": 1}`.
  return stringKeyedRecord(elements, reading) ?? namedShape(type, reading);
}

type LiteralReader = (
  type: GoNode,
  elements: readonly Element[],
  reading: Reading,
) => TypeShape;

const LITERAL_SHAPES: Record<string, LiteralReader> = {
  struct_type: (type, elements, reading) =>
    structShape(type, reading, writtenFields(elements)),
  map_type: (type, elements, reading) =>
    stringKeyedRecord(elements, reading, type.childForFieldName("value")) ??
    typeShapeIn(type, reading),
  slice_type: listShape,
  array_type: listShape,
  implicit_length_array_type: listShape,
};

/**
 * An item of a list or map literal. One written without its type, as
 * `{Sku: "a"}` in `Lines{..}`, is a literal of the element type, which a
 * named list or map type only gives through its declaration.
 */
function itemShape(
  value: GoNode,
  elementType: GoNode | null,
  reading: Reading,
): TypeShape {
  if (
    value.type !== "literal_value" ||
    elementType === null ||
    reading.depth > MAX_DEPTH
  ) {
    return writtenShapeIn(value, reading);
  }
  return literalShape(baseOfType(elementType), value, reading);
}

function listShape(
  type: GoNode,
  elements: readonly Element[],
  reading: Reading,
): TypeShape {
  const [first] = elements;
  const written =
    first === undefined
      ? UNKNOWN
      : itemShape(
          first.value,
          type.childForFieldName("element"),
          deeper(reading),
        );
  if (written.type !== "unknown") {
    return { type: "array", items: written };
  }
  return {
    type: "array",
    items: elementShape(type.childForFieldName("element"), reading),
  };
}

/** The value each struct field is written with, by the field's Go name. */
function writtenFields(elements: readonly Element[]): Map<string, GoNode> {
  const written = new Map<string, GoNode>();
  for (const element of elements) {
    if (element.key?.type === "identifier") {
      written.set(element.key.text, element.value);
    }
  }
  return written;
}

/** A record of the elements, when every one is written under a string key, else null. */
function stringKeyedRecord(
  elements: readonly Element[],
  reading: Reading,
  valueType: GoNode | null = null,
): TypeShape | null {
  const properties: Record<string, TypeShape> = {};
  for (const element of elements) {
    const key = element.key === null ? null : stringLiteralValue(element.key);
    if (key === null) {
      return null;
    }
    properties[key] = itemShape(element.value, valueType, deeper(reading));
  }
  return elements.length === 0 ? null : { type: "record", properties };
}
