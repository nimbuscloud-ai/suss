/**
 * Converts an OpenAPI Schema object into a TypeShape. A `$ref` resolves
 * against the document and the files it refers to. A ref met again while it is still
 * being resolved becomes a `ref` placeholder, so a recursive schema does
 * not loop.
 *
 * 3.0's `nullable: true`, 2.0's `x-nullable: true` and 3.1's `"null"` in
 * `type` add `null` to the shape. Where the document's version has no way
 * to say whether a value may be null, as at a bare `$ref` in 3.0 or at
 * any schema in 2.0, the shape gets a null marked `unstated` instead,
 * which the body comparison reads as no claim either way. A
 * `discriminator` mapping narrows the discriminator property of each
 * variant to the value that selects it.
 */

import { dereferenced, lookupRef } from "./refs.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { RefScope } from "./refs.js";
import type {
  OpenApiDiscriminator,
  OpenApiSchema,
  OpenApiSpec,
  SchemaTypeName,
} from "./spec.js";

/** Whether a schema describes what a client sends or what it gets back. */
export type Direction = "request" | "response";

/** The rules a document follows for saying a value may be null. 3.2 follows 3.1. */
export type SpecVersion = "2.0" | "3.0" | "3.1";

export interface SchemaContext {
  refs: RefScope;
  /** Refs currently being resolved, used for cycle detection. */
  resolving: Set<string>;
  /**
   * The root document's version. A file a `$ref` reaches has no version
   * of its own, so it's read under the root's.
   */
  version: SpecVersion;
  /** `readOnly` and `writeOnly` make `required` apply in one direction only. */
  direction: Direction;
}

export function newContext(
  spec: OpenApiSpec,
  documents: ReadonlyMap<string, unknown> = new Map(),
  unresolved: Set<string> = new Set(),
): SchemaContext {
  return {
    refs: { root: spec, documents, unresolved },
    resolving: new Set(),
    version: specVersion(spec),
    direction: "response",
  };
}

/**
 * The version a document states in `openapi` or `swagger`. A document
 * that states neither is read as 3.0.
 */
export function specVersion(spec: OpenApiSpec): SpecVersion {
  if (spec.openapi === undefined) {
    return spec.swagger === undefined ? "3.0" : "2.0";
  }
  const [major = 0, minor = 0] = String(spec.openapi).split(".").map(Number);
  return major > 3 || (major === 3 && minor >= 1) ? "3.1" : "3.0";
}

/** The same document, read for bodies sent in `direction`. */
export function inDirection(
  ctx: SchemaContext,
  direction: Direction,
): SchemaContext {
  return { ...ctx, direction };
}

/**
 * The shape of a schema written at a position: a property, `items`,
 * `additionalProperties`, or the schema of a media type or a parameter.
 * Where the document's version can't say at that position whether the
 * value may be null, the shape gets a null marked `unstated`.
 */
export function schemaToShape(
  schema: OpenApiSchema | undefined,
  ctx: SchemaContext,
): TypeShape {
  const shape = shapeOf(schema, ctx);
  if (typeof schema !== "object" || schema === null) {
    return shape;
  }
  return NULLABILITY_UNSTATED[ctx.version](schema)
    ? withUnstatedNull(shape)
    : shape;
}

/**
 * For each version, whether a schema written at a position leaves open
 * whether the value may be null.
 */
const NULLABILITY_UNSTATED: Record<
  SpecVersion,
  (schema: OpenApiSchema) => boolean
> = {
  // 2.0 has no nullable keyword. go-swagger and NSwag write the vendor
  // key `x-nullable` beside a typed schema.
  "2.0": (schema) =>
    schema.$ref !== undefined || typeof schema["x-nullable"] !== "boolean",
  // 3.0 ignores every key beside a `$ref`, `nullable` among them.
  "3.0": (schema) => schema.$ref !== undefined,
  // 3.1 can write `anyOf` with `{ type: "null" }` anywhere.
  "3.1": () => false,
};

/**
 * Adds a null marked `unstated`, unless the shape already allows null or
 * makes no claim to begin with.
 */
function withUnstatedNull(shape: TypeShape): TypeShape {
  if (shape.type === "ref") {
    return shape;
  }
  return withNull(shape, { type: "null", unstated: true });
}

/**
 * The shape a schema states, wherever it's written. The parts of a
 * `oneOf`, `anyOf` or `allOf` and the target of a `$ref` are read this
 * way, since the schema around them is the one at the position.
 */
function shapeOf(
  schema: OpenApiSchema | undefined,
  ctx: SchemaContext,
): TypeShape {
  // A YAML key with nothing after it parses to null.
  if (typeof schema !== "object" || schema === null) {
    return { type: "unknown" };
  }

  if (schema.$ref !== undefined) {
    return resolveRef(schema.$ref, ctx);
  }

  // 3.1 writes `type: ["string", "null"]` where 3.0 writes
  // `nullable: true`.
  const { types, nullable, onlyNull } = statedTypes(schema);

  // 3.1's `const` is shorthand for a one-value enum.
  const effectiveEnum =
    schema.const !== undefined ? [schema.const] : schema.enum;

  if (Array.isArray(effectiveEnum) && effectiveEnum.length > 0) {
    return wrapNullable(enumShape(effectiveEnum), nullable);
  }

  if (schema.oneOf !== undefined || schema.anyOf !== undefined) {
    const rawVariants = schema.oneOf ?? schema.anyOf ?? [];
    const variants = rawVariants.map((v) =>
      shapeOf(
        schema.discriminator !== undefined
          ? applyDiscriminator(v, schema.discriminator)
          : v,
        ctx,
      ),
    );
    return wrapNullable({ type: "union", variants }, nullable);
  }

  if (schema.allOf !== undefined) {
    return wrapNullable(mergeAllOf(schema.allOf, ctx), nullable);
  }

  if (onlyNull) {
    return { type: "null" };
  }

  // A schema without a type doesn't constrain the value at all.
  if (types.length === 0) {
    return { type: "unknown" };
  }

  const shapes = types.map((type) => shapeOfType(type, schema, ctx));
  return wrapNullable(
    shapes.length === 1
      ? (shapes[0] as TypeShape)
      : { type: "union", variants: shapes },
    nullable,
  );
}

/**
 * The values an enum lists, as a union. An enum with an object or a list
 * reads as unknown, because dropping that value would narrow what it allows.
 */
function enumShape(values: readonly unknown[]): TypeShape {
  const variants: TypeShape[] = [];
  for (const value of values) {
    const shape = literalShape(value);
    if (shape === null) {
      return { type: "unknown" };
    }
    variants.push(shape);
  }
  return variants.length === 1
    ? (variants[0] as TypeShape)
    : { type: "union", variants };
}

function literalShape(value: unknown): TypeShape | null {
  if (value === null) {
    return { type: "null" };
  }
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return { type: "literal", value };
  }
  return null;
}

/**
 * The non-null types a schema lists, and whether it allows null. 3.0
 * writes one type and keeps null apart in `nullable`, 2.0 in the vendor
 * key `x-nullable`, and 3.1 lists `"null"` among the types.
 */
function statedTypes(schema: OpenApiSchema): {
  types: string[];
  nullable: boolean;
  onlyNull: boolean;
} {
  const written = typeList(schema);
  const types = [...new Set(written.filter((type) => type !== "null"))];
  const listsNull = types.length < written.length;
  return {
    types,
    nullable:
      listsNull || schema.nullable === true || schema["x-nullable"] === true,
    onlyNull: listsNull && types.length === 0,
  };
}

function typeList(schema: OpenApiSchema): readonly string[] {
  if (Array.isArray(schema.type)) {
    return schema.type;
  }
  return schema.type === undefined ? [] : [schema.type];
}

type ShapeOfType = (schema: OpenApiSchema, ctx: SchemaContext) => TypeShape;

const TYPE_SHAPES: Record<Exclude<SchemaTypeName, "null">, ShapeOfType> = {
  object: (schema, ctx) => objectToShape(schema, ctx),
  array: (schema, ctx) => ({
    type: "array",
    items: schemaToShape(schema.items, ctx),
  }),
  string: () => ({ type: "text" }),
  integer: () => ({ type: "integer" }),
  number: () => ({ type: "number" }),
  boolean: () => ({ type: "boolean" }),
};

/** A type name OpenAPI doesn't define, such as 2.0's `file`, says nothing about the value. */
function shapeOfType(
  type: string,
  schema: OpenApiSchema,
  ctx: SchemaContext,
): TypeShape {
  if (!Object.hasOwn(TYPE_SHAPES, type)) {
    return { type: "unknown" };
  }
  return TYPE_SHAPES[type as keyof typeof TYPE_SHAPES](schema, ctx);
}

function objectToShape(schema: OpenApiSchema, ctx: SchemaContext): TypeShape {
  if (
    schema.properties === undefined &&
    schema.additionalProperties !== undefined &&
    schema.additionalProperties !== false
  ) {
    const valueSchema =
      schema.additionalProperties === true
        ? undefined
        : schema.additionalProperties;
    return { type: "dictionary", values: schemaToShape(valueSchema, ctx) };
  }

  // A property missing from `required` may be absent, so its shape gets
  // `undefined` and the checker can tell it apart from a guaranteed one.
  const required = new Set(schema.required ?? []);
  const properties: Record<string, TypeShape> = {};
  for (const [name, propSchema] of Object.entries(schema.properties ?? {})) {
    const shape = schemaToShape(propSchema, ctx);
    properties[name] =
      required.has(name) && sentIn(propSchema, ctx)
        ? shape
        : makeOptional(shape);
  }
  return { type: "record", properties };
}

/** The flag that keeps a property out of bodies sent in each direction. */
const NOT_SENT: Record<Direction, "readOnly" | "writeOnly"> = {
  request: "readOnly",
  response: "writeOnly",
};

/**
 * OpenAPI applies `required` only in the direction a property is sent. A
 * required `writeOnly` password may be absent from a response. The flag
 * counts beside a `$ref` as well as on its target, which only makes more
 * properties optional.
 */
function sentIn(propSchema: OpenApiSchema, ctx: SchemaContext): boolean {
  if (typeof propSchema !== "object" || propSchema === null) {
    return true;
  }
  const flag = NOT_SENT[ctx.direction];
  if (propSchema[flag] === true) {
    return false;
  }
  if (propSchema.$ref === undefined) {
    return true;
  }
  return dereferenced<OpenApiSchema>(propSchema, ctx.refs)?.[flag] !== true;
}

function makeOptional(shape: TypeShape): TypeShape {
  if (shape.type === "union") {
    if (shape.variants.some((v) => v.type === "undefined")) {
      return shape;
    }
    return {
      type: "union",
      variants: [...shape.variants, { type: "undefined" }],
    };
  }
  return { type: "union", variants: [shape, { type: "undefined" }] };
}

function mergeAllOf(parts: OpenApiSchema[], ctx: SchemaContext): TypeShape {
  // An allOf of objects merges their properties. When any part is not an
  // object, the result is a union of the parts.
  const merged: Record<string, TypeShape> = {};
  let allObject = true;
  for (const part of parts) {
    const shape = shapeOf(part, ctx);
    if (shape.type !== "record") {
      allObject = false;
      break;
    }
    for (const [k, v] of Object.entries(shape.properties)) {
      merged[k] = v;
    }
  }
  if (allObject) {
    return { type: "record", properties: merged };
  }
  return {
    type: "union",
    variants: parts.map((p) => shapeOf(p, ctx)),
  };
}

/**
 * Wrapping the variant in an allOf lets the pinned discriminator value
 * combine with whatever the variant declares. A variant the mapping does
 * not list is left as it is.
 */
function applyDiscriminator(
  variant: OpenApiSchema,
  disc: OpenApiDiscriminator,
): OpenApiSchema {
  if (variant.$ref === undefined || disc.mapping === undefined) {
    return variant;
  }
  const entry = Object.entries(disc.mapping).find(
    ([, ref]) => ref === variant.$ref,
  );
  if (entry === undefined) {
    return variant;
  }
  const [literal] = entry;
  return {
    allOf: [
      variant,
      {
        type: "object",
        required: [disc.propertyName],
        properties: { [disc.propertyName]: { const: literal } },
      },
    ],
  };
}

function wrapNullable(shape: TypeShape, nullable: boolean): TypeShape {
  return nullable ? withNull(shape, { type: "null" }) : shape;
}

/**
 * The shape with `nullVariant` added as one more value it may take. A
 * shape that already allows null stays as it is, and so does an unknown
 * one, which allows anything.
 */
function withNull(shape: TypeShape, nullVariant: TypeShape): TypeShape {
  if (shape.type === "unknown" || allowsNull(shape)) {
    return shape;
  }
  if (shape.type === "union") {
    return { type: "union", variants: [...shape.variants, nullVariant] };
  }
  return { type: "union", variants: [shape, nullVariant] };
}

function allowsNull(shape: TypeShape): boolean {
  return (
    shape.type === "null" ||
    (shape.type === "union" && shape.variants.some(allowsNull))
  );
}

function resolveRef(ref: string, ctx: SchemaContext): TypeShape {
  const name = placeholderName(ref);
  if (ctx.resolving.has(ref)) {
    // A recursive schema stops at a named ref, which a reader can follow
    // through its own map of named schemas.
    return { type: "ref", name };
  }

  const target = lookupRef(ctx.refs, ref);
  if (typeof target !== "object" || target === null) {
    ctx.refs.unresolved.add(ref);
    return { type: "ref", name };
  }

  ctx.resolving.add(ref);
  try {
    return shapeOf(target as OpenApiSchema, ctx);
  } finally {
    ctx.resolving.delete(ref);
  }
}

/**
 * 3.x keeps named schemas under components and 2.0 under definitions, and
 * a placeholder for one of those has only the schema's name. Any other
 * ref keeps its whole text, so a reader can still see what it pointed at.
 */
function placeholderName(ref: string): string {
  const match = /^#\/(?:components\/schemas|definitions)\/([^/]+)$/.exec(ref);
  return match === null ? ref : match[1];
}
