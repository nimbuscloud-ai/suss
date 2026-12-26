/**
 * Values that fit a schema, for a test that wants to see every field and
 * every word a summary can have without listing them itself.
 */

import type { z } from "zod";

/** What zod keeps of a schema, as far as the samples need it. */
interface Definition {
  readonly type: string;
  readonly shape?: Record<string, z.ZodType>;
  readonly element?: z.ZodType;
  readonly innerType?: z.ZodType;
  readonly in?: z.ZodType;
  readonly options?: readonly z.ZodType[];
  readonly items?: readonly z.ZodType[];
  readonly valueType?: z.ZodType;
  readonly entries?: Record<string, string>;
  readonly values?: readonly unknown[];
  readonly getter?: () => z.ZodType;
}

const definitionOf = (schema: z.ZodType): Definition =>
  schema._zod.def as unknown as Definition;

/** How often a schema may be inside itself. */
const DEEPEST = 2;

/** Every text of a sample, and the key of every map in one. */
export const EVERY_TEXT = "password";

type Samples = (definition: Definition, seen: Seen) => unknown[];

type Seen = ReadonlyMap<z.ZodType, number>;

const inner =
  (key: "innerType" | "in"): Samples =>
  (definition, seen) =>
    within(definition[key] as z.ZodType, seen);

const SAMPLES: Record<string, Samples> = {
  string: () => [EVERY_TEXT],
  number: () => [2],
  boolean: () => [true, false],
  null: () => [null],
  unknown: () => [EVERY_TEXT],
  any: () => [EVERY_TEXT],
  enum: ({ entries = {} }) => Object.values(entries),
  literal: ({ values = [] }) => [...values],
  optional: inner("innerType"),
  nullable: inner("innerType"),
  default: inner("innerType"),
  readonly: inner("innerType"),
  pipe: inner("in"),
  union: ({ options = [] }, seen) =>
    options.flatMap((option) => within(option, seen)),
  array: ({ element }, seen) =>
    within(element as z.ZodType, seen).map((item) => [item]),
  tuple: ({ items = [] }, seen) => [items.map((item) => within(item, seen)[0])],
  record: ({ valueType }, seen) =>
    within(valueType as z.ZodType, seen).map((value) => ({
      [EVERY_TEXT]: value,
    })),
  lazy: ({ getter }, seen) => within((getter as () => z.ZodType)(), seen),
  object: ({ shape = {} }, seen) => objects(shape, seen),
};

/** An object with all of its fields, and one more for each other sample a field has. */
function objects(shape: Record<string, z.ZodType>, seen: Seen): unknown[] {
  const fields = Object.entries(shape).map(
    ([key, schema]) => [key, schema, within(schema, seen)] as const,
  );
  const missing = fields.some(
    ([, schema, samples]) =>
      samples.length === 0 && definitionOf(schema).type !== "optional",
  );
  if (missing) {
    return [];
  }

  const filled = fields.filter(([, , samples]) => samples.length > 0);
  const whole = Object.fromEntries(
    filled.map(([key, , samples]) => [key, samples[0]]),
  );
  return [
    whole,
    ...filled.flatMap(([key, , samples]) =>
      samples.slice(1).map((sample) => ({ ...whole, [key]: sample })),
    ),
  ];
}

function within(schema: z.ZodType, seen: Seen): unknown[] {
  const times = seen.get(schema) ?? 0;
  if (times === DEEPEST) {
    return [];
  }

  const definition = definitionOf(schema);
  const samples = SAMPLES[definition.type];
  if (samples === undefined) {
    throw new Error(`There are no samples for a ${definition.type} schema.`);
  }
  return samples(definition, new Map(seen).set(schema, times + 1));
}

/** Values that fit the schema, with every word of each enum in at least one. */
export const samplesOf = (schema: z.ZodType): unknown[] =>
  within(schema, new Map());

/** The fields that are maps from any text to a text, as their path in the schema. */
export function textMapsIn(schema: z.ZodType): string[] {
  const found = new Set<string>();
  const seen = new Set<z.ZodType>();
  const walk = (at: z.ZodType, path: string): void => {
    if (seen.has(at)) {
      return;
    }

    seen.add(at);
    const definition = definitionOf(at);
    if (
      definition.valueType !== undefined &&
      ["string", "enum"].includes(definitionOf(definition.valueType).type)
    ) {
      found.add(path);
    }
    for (const [key, field] of Object.entries(definition.shape ?? {})) {
      walk(field, key);
    }
    const others = [
      definition.element,
      definition.innerType,
      definition.in,
      definition.valueType,
      definition.getter?.(),
      ...(definition.options ?? []),
      ...(definition.items ?? []),
    ];
    for (const other of others) {
      if (other !== undefined) {
        walk(other, path);
      }
    }
  };
  walk(schema, "");
  return [...found].sort();
}
