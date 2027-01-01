/**
 * The zod schemas for the primitives every suss IR uses.
 *
 * `TypeShape` is the structure of a value. `BoundaryBinding` and its
 * `Semantics` variants identify a boundary. `SourceLocation` says where
 * something is in the source, and `Confidence` says how much to trust a
 * claim. Behavioral summaries and intent docs are both built from these,
 * so they live in a package of their own and neither IR depends on the
 * other.
 *
 * The schemas are the source of truth. The package index derives the
 * types from them with `z.infer`.
 */

import { z } from "zod";

import { ownValue, setOwnValue } from "./ownValues.js";
import { SemanticsSchema } from "./semantics/registry.js";

// The `@suss/ir-core/schemas` subpath is public, so it re-exports each
// protocol's schema from that protocol's own module.
export { DeployableUnitSchema } from "./deployableUnit.js";
export { FunctionCallSemanticsSchema } from "./semantics/functionCall.js";
export { GraphqlOperationSemanticsSchema } from "./semantics/graphqlOperation.js";
export { GraphqlResolverSemanticsSchema } from "./semantics/graphqlResolver.js";
export { MessageBusSemanticsSchema } from "./semantics/messageBus.js";
export { SemanticsSchema } from "./semantics/registry.js";
export { RestSemanticsSchema } from "./semantics/rest.js";
export { RuntimeConfigSemanticsSchema } from "./semantics/runtimeConfig.js";
export { StorageSemanticsSchema } from "./semantics/storage.js";

// ---------------------------------------------------------------------------
// Confidence: how a claim was produced, and how much to trust it.
// ---------------------------------------------------------------------------

export const ConfidenceSourceSchema = z.enum([
  "inferred_static",
  "inferred_ai",
  "declared",
  "derived",
]);

export const ConfidenceLevelSchema = z.enum(["high", "medium", "low"]);

/**
 * The result of checking a claim by running the code (`suss
 * corroborate`). The harness generates inputs that satisfy the claim's
 * own conditions and runs the function on them.
 *
 * - `observed`: every run agreed with the claim.
 * - `refuted`: at least one run disagreed, which is either an extractor
 *   bug or a surprise. `counterexample` gives the input.
 * - `untested`: no run produced a verdict. No satisfying input was
 *   found, or every run hit a dependency the harness cannot supply.
 *
 * Corroboration adds evidence to a derived claim and never rewrites it.
 */
export const CorroborationSchema = z.object({
  outcome: z.enum(["observed", "refuted", "untested"]),
  /** Executions that produced a verdict for this claim. */
  runs: z.number(),
  /** Present when refuted: the input and observation that disagreed. */
  counterexample: z.unknown().optional(),
  /** Present when untested: why no verdict was reachable. */
  reason: z.string().optional(),
});

export const ConfidenceInfoSchema = z.object({
  source: ConfidenceSourceSchema,
  level: ConfidenceLevelSchema,
  /** Why the level is below high, as a sentence a reader can check against the code. */
  reason: z.string().optional(),
  corroboration: CorroborationSchema.optional(),
});

// ---------------------------------------------------------------------------
// Source location.
// ---------------------------------------------------------------------------

export const SourceLocationSchema = z.object({
  file: z.string(),
  /** Line numbers, for a person reading the summary or an editor link. */
  range: z.object({ start: z.number(), end: z.number() }),
  /**
   * Character offsets of the unit in its file. Identity and joins use
   * these, because two functions can share a line but never an offset
   * range. `range` gives the same place in lines. Absent on a summary
   * with no source position, such as one read from a contract.
   */
  span: z.object({ start: z.number(), end: z.number() }).optional(),
  /**
   * 2 for the second function with the unit's name in the file, 3 for
   * the third. It counts every function that is written there, also one
   * no summary describes, so a new call to one of them doesn't change
   * the number the id takes from here. Absent for the first.
   */
  ordinal: z.number().optional(),
  exportName: z.string().nullable(),
  /**
   * The project the extract ran on, by the name the project gives
   * itself.
   *
   * Paths are relative to wherever the extract ran, so two services in
   * one repository can both report `src/handlers.ts`, and merging their
   * summaries would mix them up. This field tells them apart, and a
   * reader groups by it.
   */
  workspace: z.string().optional(),
  /**
   * The module of the application the unit belongs to, by the name the
   * project's `suss.json` gives it. Set only when the project lists its
   * modules, and then on every unit whose file is under a module's root.
   */
  module: z.string().optional(),
  /**
   * True when the unit is test code and `file` does not show it, because
   * the file's own project starts below the directory `file` is measured
   * from, as `packages/api/test/app.js` is in an extract of the whole
   * repository. Absent when `file` shows it or the unit is not test code.
   */
  inTests: z.boolean().optional(),
  /**
   * The git repository the extract ran in. Summaries from several
   * repositories can share a folder, and two of them can both have
   * `src/index.ts::handler`; this says which one each came from, and
   * which commit, so a link opens the file that was read. `path` is
   * where `file` is measured from, relative to the repository's top.
   * Absent outside a repository.
   */
  repository: z
    .object({
      name: z.string(),
      path: z.string(),
      remote: z.string().optional(),
      commit: z.string().optional(),
    })
    .optional(),
});

// ---------------------------------------------------------------------------
// Boundary binding: transport (the wire), semantics (the pairing rule),
// and recognition (how the unit was found).
// ---------------------------------------------------------------------------

export const BoundaryBindingSchema = z.object({
  transport: z.string(),
  semantics: SemanticsSchema,
  recognition: z.string(),
});

// ---------------------------------------------------------------------------
// TypeShape: the structure of a value, used to compare bodies,
// payloads, and fields across every IR.
// ---------------------------------------------------------------------------

// Exported as a named type rather than a `z.infer`, so that consuming
// packages' declaration files refer to `TypeShape` by name instead of
// inlining this recursive union, which bloats their .d.ts enormously.
export type TypeShape =
  | {
      type: "record";
      properties: Record<string, TypeShape>;
      spreads?: Array<{ sourceText: string }> | undefined;
      /**
       * Sets of keys of which a value needs at least one, as for a field
       * a request may send with either of two keys. Each key is
       * optional in `properties`, so a reader that skips this sees every
       * one of them as optional.
       */
      requiredAnyOf?: Array<{ keys: string[] }> | undefined;
      /**
       * The fields a consumer reads with a default to fall back on, as in
       * `value.items ?? []`. Each entry lists the fields one expression
       * takes the first of before its default, as paths from this value.
       */
      readsWithDefault?: Array<{ paths: string[][] }> | undefined;
      /**
       * The keys of the fields a consumer only hands on with the whole
       * value, as in `return order`. Nothing in the summary says whether
       * the code that gets the value reads them. Each key is optional in
       * `properties`, so a reader that skips this sees fields the
       * consumer does without.
       */
      handedOn?: string[] | undefined;
      /**
       * Set on the shape of what a consumer reads when it reads every
       * field off this value null-safe, as `value?.field` does in
       * TypeScript. A null or undefined value then gives undefined back,
       * where a plain read throws.
       */
      nullSafe?: true | undefined;
    }
  | { type: "dictionary"; values: TypeShape }
  | { type: "array"; items: TypeShape }
  | {
      type: "literal";
      value: string | number | boolean;
      raw?: string | undefined;
    }
  | { type: "text" }
  | { type: "integer" }
  | { type: "number" }
  | { type: "boolean" }
  | {
      type: "null";
      /**
       * The source can't say at this place whether the value may be null,
       * as at a bare `$ref` in an OpenAPI 3.0 document. A body comparison
       * reads this variant as no claim either way.
       */
      unstated?: boolean | undefined;
    }
  | { type: "undefined" }
  | { type: "union"; variants: TypeShape[] }
  | {
      type: "ref";
      name: string;
      /**
       * Where this type is written down, when it is written down
       * anywhere. It is the key into the summary's table of definitions.
       *
       * A name does not identify a type. Every instantiation of one
       * generic reports the generic's own name and file, so `Omit<User,
       * "secret">` and `Omit<Order, "total">` are both `Omit`, and a
       * table keyed on that gives the second one the first one's fields.
       * This key is built from what the type actually is.
       */
      def?: string | undefined;
      /**
       * The file that declares this type, when the project declares it.
       * Absent for a name the language or a dependency defines, which
       * means the same thing everywhere.
       *
       * A name on its own does not identify a type. Two modules that each
       * declare a `User` produce the same ref, and `from` is the only
       * field that tells them apart.
       */
      from?: string | undefined;
    }
  | { type: "unknown" };

/**
 * The key a table of definitions uses for the type a ref points at,
 * which is the ref's `def`. Null for a ref without one, such as a name
 * the language or a dependency defines, and such a ref is never looked
 * up.
 */
export function typeDefinitionKey(ref: {
  def?: string | undefined;
}): string | null {
  return ref.def ?? null;
}

export const TypeShapeSchema: z.ZodType<TypeShape> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("record"),
      properties: z.record(z.string(), TypeShapeSchema),
      spreads: z.array(z.object({ sourceText: z.string() })).optional(),
      requiredAnyOf: z
        .array(z.object({ keys: z.array(z.string()) }))
        .optional(),
      readsWithDefault: z
        .array(z.object({ paths: z.array(z.array(z.string())) }))
        .optional(),
      handedOn: z.array(z.string()).optional(),
      nullSafe: z.literal(true).optional(),
    }),
    z.object({ type: z.literal("dictionary"), values: TypeShapeSchema }),
    z.object({ type: z.literal("array"), items: TypeShapeSchema }),
    z.object({
      type: z.literal("literal"),
      value: z.union([z.string(), z.number(), z.boolean()]),
      raw: z.string().optional(),
    }),
    z.object({ type: z.literal("text") }),
    z.object({ type: z.literal("integer") }),
    z.object({ type: z.literal("number") }),
    z.object({ type: z.literal("boolean") }),
    z.object({
      type: z.literal("null"),
      unstated: z.boolean().optional(),
    }),
    z.object({ type: z.literal("undefined") }),
    z.object({
      type: z.literal("union"),
      variants: z.array(TypeShapeSchema),
    }),
    z.object({
      type: z.literal("ref"),
      name: z.string(),
      from: z.string().optional(),
      def: z.string().optional(),
    }),
    z.object({ type: z.literal("unknown") }),
  ]),
);

/**
 * How many levels of a shape are spelled out: when an extractor reads a
 * type into a shape, and when definitions are substituted back in.
 *
 * Both use this one number, so a shape read back out of a table looks
 * like one that was never in a table, and an extractor can leave out a
 * definition that no substitution would reach.
 */
export const MAX_SHAPE_DEPTH = 6;

/**
 * A shape with the definitions it refers to substituted back into it.
 *
 * Comparing two shapes means comparing their structure, and a ref has
 * none. Substituting the definitions once means no comparison has to
 * look anything up in a table.
 *
 * Substituting a definition does not count as a level of nesting. If it
 * did, a type six levels deep would come back three deep, and a
 * consumer reading a field past that would be told the provider lacks
 * it. A type that refers to itself stops at a key already substituted
 * on this path, the same cycle guard the shape walk uses.
 */
export function withDefinitionsInlined(
  shape: TypeShape,
  definitions: Record<string, TypeShape> | undefined,
  depth = 0,
  inProgress: ReadonlySet<string> = new Set(),
): TypeShape {
  if (definitions === undefined || depth >= MAX_SHAPE_DEPTH) {
    return shape;
  }
  const deeper = (inner: TypeShape): TypeShape =>
    withDefinitionsInlined(inner, definitions, depth + 1, inProgress);

  if (shape.type === "ref") {
    const key = typeDefinitionKey(shape);
    // A ref without a key has no definition anywhere, as with a name the
    // language defines.
    if (key === null) {
      return shape;
    }
    const defined = ownValue(definitions, key);
    // A ref missing from the table stays a ref, so a reader still sees
    // the name. A key already on this path stays a ref too, or a
    // recursive type would never finish.
    if (defined === undefined || inProgress.has(key)) {
      return shape;
    }
    return withDefinitionsInlined(
      defined,
      definitions,
      depth,
      new Set([...inProgress, key]),
    );
  }
  return withChildShapes(shape, deeper);
}

type ChildRebuild = (
  shape: TypeShape,
  each: (inner: TypeShape) => TypeShape,
) => TypeShape;

const CHILD_REBUILDS: { [K in TypeShape["type"]]?: ChildRebuild } = {
  record: (shape, each) => {
    if (shape.type !== "record") {
      return shape;
    }
    const properties: Record<string, TypeShape> = {};
    for (const [name, value] of Object.entries(shape.properties)) {
      setOwnValue(properties, name, each(value));
    }
    return { ...shape, properties };
  },
  array: (shape, each) =>
    shape.type === "array" ? { ...shape, items: each(shape.items) } : shape,
  dictionary: (shape, each) =>
    shape.type === "dictionary"
      ? { ...shape, values: each(shape.values) }
      : shape,
  union: (shape, each) =>
    shape.type === "union"
      ? { ...shape, variants: shape.variants.map(each) }
      : shape,
};

/** The shape with `each` applied to every shape written directly inside it. One with nothing inside, such as a ref, comes back as it is. */
export function withChildShapes(
  shape: TypeShape,
  each: (inner: TypeShape) => TypeShape,
): TypeShape {
  return CHILD_REBUILDS[shape.type]?.(shape, each) ?? shape;
}
