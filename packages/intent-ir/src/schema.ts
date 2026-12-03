/**
 * The intent file format a team writes, or `suss infer` drafts. There
 * are two top-level forms, told apart by `kind`:
 *
 *   kind: boundary  system intent: what one boundary should do, as
 *                   outcomes named by id.
 *   kind: prd       outcome intent: human scenarios (when / expect)
 *                   that refer to system-intent outcomes by id.
 *
 * Boundaries reuse @suss/ir-core's vocabulary, so intent and behavior
 * describe a boundary the same way. A transition says how it ends and
 * what it did, as DESIGN.md explains. `intentDocToSummary` normalizes a
 * document into the form the checker compares against code.
 */

import { z } from "zod";

import {
  type EffectRelation,
  EffectRelationSchema,
  MessageBusSemanticsSchema,
  StorageSemanticsSchema,
  UnitInvocationSemanticsSchema,
} from "@suss/ir-core";

import { toCoveringTest } from "./coveringTest.js";

// ---------------------------------------------------------------------------
// Provenance: how this intent doc came to exist. Findings against
// `inferred` (not-yet-curated) intent are downgraded; curation moves it
// to `inferred, curated` and findings fire at full severity.
// ---------------------------------------------------------------------------

export const IntentSourceSchema = z
  .enum(["author", "inferred", "inferred, curated"])
  .default("author")
  .describe(
    "Where the document came from: somebody wrote it, suss inferred it, or suss inferred it and somebody has since curated it.",
  );

/** The provenance of a doc `suss infer` wrote and nobody has curated. */
const UNCURATED_SOURCE = "inferred";

/**
 * The fields somebody supplies while curating, which the code cannot.
 * A boundary document leaves the first three; a PRD leaves those and
 * the words of every scenario.
 */
const CURATED_FIELDS = ["title", "purpose", "audience", "when", "expect"];

/** A scenario's blank arrives as `scenarios.0.when`, so read the last part. */
function blankIn(field: string): string {
  return field.slice(field.lastIndexOf(".") + 1);
}

/**
 * The blanks a draft is still waiting on, given which fields its schema
 * failures landed on. Empty for a doc that failed some other way, so a
 * reader can tell an uncurated draft from a broken file.
 *
 * `suss infer intent` writes those fields empty, which the schema
 * rejects on purpose: an uncurated draft is not something to check yet,
 * and a placeholder that validated would read as finished.
 */
export function blanksLeftEmpty(
  doc: unknown,
  failedFields: string[],
): string[] {
  if ((doc as { source?: unknown }).source !== UNCURATED_SOURCE) {
    return [];
  }
  const blanks = failedFields.map(blankIn);
  if (
    blanks.length === 0 ||
    !blanks.every((field) => CURATED_FIELDS.includes(field))
  ) {
    return [];
  }
  return CURATED_FIELDS.filter((blank) => blanks.includes(blank));
}

/** What fills a blank so the rest of a draft can be read. */
const PLACEHOLDER = "not written yet";

/** The blanks a PRD leaves inside each scenario rather than at the top. */
const SCENARIO_BLANKS = new Set(["when", "expect"]);

/**
 * The same draft with a placeholder in each blank, so a reader that
 * wants the parts a draft does state can validate it and get them. Code
 * that fills blanks this way must not show the placeholders to anybody,
 * since those words come from suss and not from the team.
 */
export function fillBlanks(doc: unknown, blanks: string[]): unknown {
  const filled = { ...(doc as Record<string, unknown>) };
  for (const blank of blanks.filter((one) => !SCENARIO_BLANKS.has(one))) {
    filled[blank] = PLACEHOLDER;
  }

  const scenarios = filled.scenarios;
  if (!Array.isArray(scenarios)) {
    return filled;
  }

  const inScenario = blanks.filter((one) => SCENARIO_BLANKS.has(one));
  filled.scenarios = scenarios.map((scenario: unknown) => ({
    ...(scenario as Record<string, unknown>),
    ...Object.fromEntries(inScenario.map((blank) => [blank, PLACEHOLDER])),
  }));
  return filled;
}

// ---------------------------------------------------------------------------
// Body shapes: the authoring form, which becomes an ir-core TypeShape.
// ---------------------------------------------------------------------------

const PrimitiveTypeName = z.enum([
  "string",
  "integer",
  "number",
  "boolean",
  "null",
  "unknown",
]);

export type AuthoredShape =
  | {
      type: z.infer<typeof PrimitiveTypeName> | "array" | "object";
      items?: AuthoredShape | undefined;
      properties?: Record<string, AuthoredShape> | undefined;
      required?: string[] | undefined;
    }
  | { const: AuthoredConstant }
  | {
      properties: Record<string, AuthoredShape>;
      required?: string[] | undefined;
    };

/** A literal a value has to equal, such as a finding kind or a flag that is always true. */
export type AuthoredConstant = string | number | boolean | null;

// A property can itself be an array, a nested object or one literal. The
// last two forms are strict, so a misspelt `type:` is refused instead of
// being read as an object with nothing declared in it.
const ShapeSchema: z.ZodType<AuthoredShape> = z.lazy(() =>
  z.union([
    z.object({ type: PrimitiveTypeName }),
    z.object({ type: z.literal("array"), items: ShapeSchema.optional() }),
    z.object({
      type: z.literal("object"),
      properties: z.record(z.string(), ShapeSchema).optional(),
      required: z.array(z.string()).optional(),
    }),
    z.strictObject({
      const: z.union([z.string(), z.number(), z.boolean(), z.null()]),
    }),
    z.strictObject({
      properties: z.record(z.string(), ShapeSchema),
      required: z.array(z.string()).optional(),
    }),
  ]),
);

// The top level accepts a full shape (`type: array`, `type: object`, a
// bare primitive) or the shorthand `properties:` with no `type:`, which
// existing documents use.
export const BodyShapeSchema = z.union([
  ShapeSchema,
  z.object({
    properties: z.record(z.string(), ShapeSchema).optional(),
    required: z.array(z.string()).optional(),
  }),
]);

// ---------------------------------------------------------------------------
// receives: the fields of the value the boundary is handed. See DESIGN.md.
// ---------------------------------------------------------------------------

/**
 * One declared field. Naming it is a complete declaration on its own,
 * so `{}` and `{ required: true }` are both valid; the shape keys say
 * more about it when the author wants to.
 *
 * `required` here is the boolean "the boundary needs this field", not
 * the list of property names an object shape takes under the same word.
 * Nested properties go through ShapeSchema, where that list still works.
 */
const REQUIRED = {
  required: z
    .boolean()
    .default(false)
    .describe("Whether the boundary needs this field."),
};

const InputFieldSchema = z.union([
  z.strictObject({ ...REQUIRED, type: PrimitiveTypeName }),
  z.strictObject({
    ...REQUIRED,
    type: z.literal("array"),
    items: ShapeSchema.optional(),
  }),
  z.strictObject({
    ...REQUIRED,
    type: z.literal("object"),
    properties: z.record(z.string(), ShapeSchema).optional(),
  }),
  z.strictObject(REQUIRED),
]);

const ReceivesSchema = z
  .record(z.string().min(1), InputFieldSchema)
  .describe(
    "The fields the boundary is handed, by field name. On a function-call boundary a name is a parameter, on a message bus it is a field of the message body.",
  )
  .optional();

/**
 * A request comes in four parts the sender fills separately, so the
 * REST spelling has a section per part. `body` is a shape rather than a
 * map of fields, because a body is one value with properties under it.
 */
const RestReceivesSchema = z
  .strictObject({
    headers: z
      .record(z.string().min(1), InputFieldSchema)
      .describe("The request headers the boundary depends on, by name.")
      .optional(),
    query: z
      .record(z.string().min(1), InputFieldSchema)
      .describe("The query-string parameters the boundary depends on, by name.")
      .optional(),
    params: z
      .record(z.string().min(1), InputFieldSchema)
      .describe("The path parameters the boundary depends on, by name.")
      .optional(),
    body: BodyShapeSchema.describe(
      "The shape of the request body the boundary depends on.",
    ).optional(),
  })
  .describe("The parts of the request the boundary depends on.")
  .optional();

// ---------------------------------------------------------------------------
// Boundary: REST or function-call, in @suss/ir-core's vocabulary.
// ---------------------------------------------------------------------------

// Strict, so a misspelt key stops the run instead of vanishing. That
// rejects unknown keys only; the optional fields below stay optional.
const RestBoundarySchema = z.strictObject({
  transport: z.literal("http").default("http"),
  semantics: z.literal("rest"),
  method: z.string().min(1).describe("The HTTP method the route handles."),
  path: z
    .string()
    .min(1)
    .describe("The route path, written the way the framework declares it."),
  receives: RestReceivesSchema,
});

// Permissive on purpose. A boundary without a key (`package` plus
// `exportPath`, or `module` plus `exportName`) stays authorable as pending
// intent, and the checker reports it as `unkeyableBoundary`.
const FunctionCallBoundarySchema = z.strictObject({
  transport: z.string().default("in-process"),
  semantics: z.literal("function-call"),
  module: z
    .string()
    .describe(
      "The repo-relative module path, when the boundary is a unit inside this repository.",
    )
    .optional(),
  exportName: z
    .string()
    .describe("The name the module or package exports the function under.")
    .optional(),
  package: z
    .string()
    .describe(
      "The package name, when the boundary is something a package publishes.",
    )
    .optional(),
  exportPath: z
    .array(z.string())
    .describe(
      "The path to the export inside the package: the sub-path, then any nested names.",
    )
    .optional(),
  receives: ReceivesSchema,
});

// Both fields come from the ir-core schema, so a bus added there can be
// written here with no edit. A doc without a channel is valid but cannot
// pair, and the checker reports it.
const MessageBusBoundarySchema = z.strictObject({
  semantics: z.literal("message-bus"),
  messageBus: MessageBusSemanticsSchema.shape.messageBus.describe(
    "Which bus carries the message, in the name suss gives that bus.",
  ),
  channel: MessageBusSemanticsSchema.shape.channel
    .default(null)
    .describe(
      "The queue or topic the message travels on. Null when the document does not name one.",
    ),
  receives: ReceivesSchema,
});

// The same reuse. A store has no identity key at all, so every storage
// boundary intent is valid but cannot pair. DESIGN.md explains why.
const StorageBoundarySchema = z.strictObject({
  semantics: z.literal("storage"),
  storageSystem: StorageSemanticsSchema.shape.storageSystem
    .default(null)
    .describe(
      "Which store this is: postgresql, aws.dynamodb, s3, and so on. Null when the document does not say which engine.",
    ),
  scope: StorageSemanticsSchema.shape.scope
    .default("default")
    .describe(
      "The ORM, schema or deployment scope the container is in. A setup with one database uses default.",
    ),
  container: StorageSemanticsSchema.shape.container
    .default(null)
    .describe(
      "The table, bucket, collection or index. Null when the document does not name one.",
    ),
  accessPath: StorageSemanticsSchema.shape.accessPath
    .default(null)
    .describe(
      "A secondary way into the container, such as a DynamoDB index or an Elasticsearch alias. Null means the container's own primary way in.",
    ),
  receives: ReceivesSchema,
});

// Both fields come from the ir-core schema, as for the bus and the store.
// A doc without an instance name is valid but cannot pair, and the
// checker reports it.
const UnitInvocationBoundarySchema = z.strictObject({
  semantics: z.literal("unit-invocation"),
  deploymentTarget:
    UnitInvocationSemanticsSchema.shape.deploymentTarget.describe(
      "What sort of deployed thing this is: a Lambda function, an ECS task's container, a plain container, a k8s deployment or an edge worker.",
    ),
  instanceName: UnitInvocationSemanticsSchema.shape.instanceName
    .default(null)
    .describe(
      "The name the deployment medium knows the unit by, such as a CloudFormation logical id. Null when the document does not name one.",
    ),
  receives: ReceivesSchema,
});

export const BoundarySchema = z.discriminatedUnion("semantics", [
  RestBoundarySchema,
  FunctionCallBoundarySchema,
  MessageBusBoundarySchema,
  StorageBoundarySchema,
  UnitInvocationBoundarySchema,
]);

// ---------------------------------------------------------------------------
// Transition outcomes: exactly one of response / returns / throws.
// ---------------------------------------------------------------------------

const ResponseOutcomeSchema = z.object({
  status: z
    .number()
    .int()
    .min(100)
    .max(599)
    .describe("The HTTP status code the response carries."),
  body: BodyShapeSchema.describe("The shape of the response body.").optional(),
});

const ReturnsOutcomeSchema = z.object({
  body: BodyShapeSchema.describe("The shape of the returned value.").optional(),
});

const ThrowsOutcomeSchema = z.object({
  errorType: z
    .string()
    .describe("The name of the error class this outcome raises.")
    .optional(),
});

// A key with no value (`returns:` alone on a line) parses to null in
// YAML. A null outcome is read as the empty one, so `returns:` and
// `returns: {}` both mean an outcome with no body.
function emptyIfNull<T extends z.ZodTypeAny>(schema: T) {
  return z
    .preprocess((v) => (v === null ? {} : v), schema)
    .meta({ [ACCEPTS_NULL]: true });
}

/**
 * The meta key `emptyIfNull` leaves on a field for the JSON Schema
 * generator, which rewrites the field to accept null and takes the key
 * back out. JSON Schema has no word for a preprocess, so without this
 * the published schema would reject a bare `returns:` that suss takes.
 */
export const ACCEPTS_NULL = "x-suss-accepts-null";

/** One effect, written `- writes: postgresql:invoices`. */
export type DeclaredEffect = Partial<Record<EffectRelation, string>> & {
  /** The columns it touches, when the outcome turns on which ones. */
  fields?: string[];
  /** What it picks the item out by. */
  by?: string | string[];
  /** The shape of what it writes, such as the report a command prints. */
  shape?: BodyShape;
  /**
   * Where the value of a column under `fields` or `by` comes from, by
   * column: `{ tenant_id: input.headers.x-tenant-id }`. Only a `results`
   * line takes it.
   */
  from?: Record<string, string>;
};

/** What a source written in `from` starts with. */
export const INPUT_SOURCE_PREFIX = "input.";

/**
 * A column's source: a path off the value the boundary is handed,
 * written after `input.` the way `receives` writes it, such as
 * `input.headers.x-tenant-id` or `input.body.email`.
 */
const SourcesSchema = z
  .record(
    z.string().min(1),
    z.string().regex(/^input\.[^.]+(\.[^.]+)*$/, {
      message:
        "a source is written input.<path>, such as input.headers.x-tenant-id or input.body.email",
    }),
  )
  .describe(
    "Where the value of a column the line lists under fields or by comes from, keyed by the column: input.<path>, spelled the way receives spells it.",
  );

/** One field or a list of them, so a single field can be written inline. */
const ONE_OR_MORE = z.union([
  z.string().min(1),
  z.array(z.string().min(1)).min(1),
]);

// The verb is the key and the boundary is the string `suss ask` takes.
// The members come off ir-core's verbs, so one added there is
// authorable here with no edit.
function effectByVerb<T extends DeclaredEffect>(
  extra: z.ZodRawShape = {},
): [z.ZodType<T>, ...Array<z.ZodType<T>>] {
  return EffectRelationSchema.options.map((verb) =>
    z.strictObject({
      [verb]: z.string().min(1),
      fields: z.array(z.string().min(1)).min(1).optional(),
      by: ONE_OR_MORE.optional(),
      shape: BodyShapeSchema.describe(
        "The shape of what the effect writes, such as the report a command prints.",
      ).optional(),
      ...extra,
    }),
  ) as unknown as [z.ZodType<T>, ...Array<z.ZodType<T>>];
}

/** An effect as a change list states one, which says nothing of sources. */
export const EffectLineSchema = z.union(effectByVerb<DeclaredEffect>());

/** A `results` line, which can also say where a column's value comes from. */
export const EffectOutcomeSchema = z.union(
  effectByVerb<DeclaredEffect>({ from: SourcesSchema.optional() }),
);

/** One `always` line: an effect, and the outcomes that do not have to have it. */
export type DeclaredAlways = DeclaredEffect & { except?: string[] };

export const AlwaysEffectSchema = z.union(
  effectByVerb<DeclaredAlways>({
    except: z
      .array(z.string().min(1))
      .min(1)
      .describe("The ids of the outcomes that do not have to have the effect.")
      .optional(),
  }),
);

// ---------------------------------------------------------------------------
// when: what the branch turned on, in the same verbs `results` takes.
// ---------------------------------------------------------------------------

/** The words a clause has for what was true of its subject. */
const CHECKS = {
  /** What a lookup came back with. */
  finds: z.enum(["nothing", "something"]),
  /** What state the value was in: `set`, `missing`, `null`, `a string`. */
  is: z.string().min(1),
  /** The value it was equal to. */
  equals: z.union([z.string(), z.number(), z.boolean(), z.null()]),
  /** A property it had. */
  has: z.string().min(1),
} as const;

/** Which value the clause is about: a boundary, or something the caller sent. */
const SUBJECT_KEYS: ReadonlyArray<EffectRelation | "input"> = [
  ...EffectRelationSchema.options,
  "input",
];

/**
 * A clause says which subject, says at most one thing about it, and can
 * narrow that with `where`. A guard that maps to none of this stays the
 * sentence the drafter wrote.
 */
const WHEN_CLAUSE_BY_SUBJECT = SUBJECT_KEYS.map((key) =>
  z
    .strictObject({
      [key]: z.string().min(1),
      where: z.string().min(1).optional(),
      ...Object.fromEntries(
        Object.entries(CHECKS).map(([check, schema]) => [
          check,
          schema.optional(),
        ]),
      ),
    })
    .refine(
      (clause) =>
        Object.keys(CHECKS).filter(
          (check) => (clause as Record<string, unknown>)[check] !== undefined,
        ).length <= 1,
      {
        message: `a when clause says at most one of ${Object.keys(CHECKS).join(", ")} about its subject`,
      },
    ),
) as unknown as [z.ZodType<WhenClause>, ...Array<z.ZodType<WhenClause>>];

/** One clause of a structured `when`, or the sentence for a guard that maps to none. */
export type WhenClause =
  | string
  | ({ where?: string } & Partial<Record<EffectRelation | "input", string>> & {
        finds?: "nothing" | "something";
        is?: string;
        equals?: string | number | boolean | null;
        has?: string;
      });

const WhenSchema = z.union([
  z.string().min(1),
  z.array(z.union([z.string().min(1), ...WHEN_CLAUSE_BY_SUBJECT])).min(1),
]);

const BoundaryTransitionSchema = z
  .strictObject({
    id: z
      .string()
      .min(1)
      .describe(
        "The outcome's name. A PRD scenario links to it as <intent-name>.<id>.",
      ),
    when: WhenSchema.describe(
      "What has to hold for this outcome, either as a list of clauses or as one sentence.",
    ),
    response: emptyIfNull(ResponseOutcomeSchema)
      .describe("This outcome sends an HTTP response.")
      .optional(),
    returns: emptyIfNull(ReturnsOutcomeSchema)
      .describe("This outcome returns a value to its caller.")
      .optional(),
    throws: emptyIfNull(ThrowsOutcomeSchema)
      .describe("This outcome raises an error.")
      .optional(),
    exits: z
      .number()
      .int()
      .min(0)
      .max(255)
      .describe("This outcome ends the process with this exit code.")
      .optional(),
    results: z
      .array(EffectOutcomeSchema)
      .min(1)
      .describe(
        "The effects this outcome has, written in the same verbs suss ask uses: reads, writes, invokes.",
      )
      .optional(),
  })
  .refine((t) => endingsOf(t).length <= 1, {
    message:
      "a transition ends one way: give it at most one of response, returns, throws, or exits",
  })
  .refine((t) => endingsOf(t).length === 1 || t.results !== undefined, {
    message:
      "each transition must declare an outcome: response, returns, throws, exits, or the effects it results in",
  });

function endingsOf(t: {
  response?: unknown;
  returns?: unknown;
  throws?: unknown;
  exits?: unknown;
}): unknown[] {
  return [t.response, t.returns, t.throws, t.exits].filter(
    (o) => o !== undefined,
  );
}

// ---------------------------------------------------------------------------
// kind: boundary: system intent for one boundary.
// ---------------------------------------------------------------------------

// Strict for the same reason the boundary blocks are: suss reports
// `scenario:` written for `scenarios:` and stops.
const BoundaryIntentFields = z.strictObject({
  kind: z
    .literal("boundary")
    .describe("Makes this document boundary intent for one boundary."),
  name: z
    .string()
    .min(1)
    .describe(
      "What this document is called. A PRD scenario links to an outcome of it as <name>.<outcome-id>.",
    ),
  purpose: z
    .string()
    .min(1)
    .describe("What the boundary is for, in the author's own words."),
  audience: z
    .string()
    .min(1)
    .describe("Who calls this boundary and depends on what it does."),
  source: IntentSourceSchema,
  boundary: BoundarySchema.describe(
    "Which boundary in the code the document is about.",
  ),
  transitions: z
    .array(BoundaryTransitionSchema)
    .min(1)
    .describe("Every outcome the boundary can produce, one entry each."),
  always: z
    .array(AlwaysEffectSchema)
    .min(1)
    .describe(
      "Effects that every transition producing a declared outcome has, apart from the outcomes listed under except.",
    )
    .optional(),
});

const BoundaryIntentSchema = BoundaryIntentFields.superRefine((doc, ctx) => {
  for (const [line, entry] of (doc.always ?? []).entries()) {
    for (const [at, id] of (entry.except ?? []).entries()) {
      const problem = exceptProblem(doc.transitions, id);
      if (problem !== null) {
        ctx.addIssue({
          code: "custom",
          path: ["always", line, "except", at],
          message: problem,
        });
      }
    }
  }
  for (const [at, transition] of doc.transitions.entries()) {
    for (const [line, effect] of (transition.results ?? []).entries()) {
      for (const column of Object.keys(effect.from ?? {})) {
        if (!listsColumn(effect, column)) {
          ctx.addIssue({
            code: "custom",
            path: ["transitions", at, "results", line, "from", column],
            message: `from says where ${column} comes from, and the line lists ${column} under neither fields nor by`,
          });
        }
      }
    }
  }
});

/** Whether a line lists a column under `fields` or `by`. */
function listsColumn(effect: DeclaredEffect, column: string): boolean {
  return (
    (effect.fields ?? []).includes(column) ||
    oneOrMore(effect.by).includes(column)
  );
}

/**
 * Why an `except` id cannot exempt anything, or null when it can. An
 * outcome that states only its effects has no ending, so the checker
 * counts every transition as producing it, and exempting it would
 * exempt the whole unit.
 */
function exceptProblem(
  transitions: Array<{ id: string } & Parameters<typeof endingsOf>[0]>,
  id: string,
): string | null {
  const outcome = transitions.find((t) => t.id === id);
  if (outcome === undefined) {
    return `except lists ${id}, and there is no transition with that id (known: ${transitions.map((t) => t.id).join(", ")})`;
  }
  if (endingsOf(outcome).length === 0) {
    return `except lists ${id}, which states only its effects; an outcome without a response, returns, throws or exits matches every transition, so it cannot be exempted`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// kind: prd: outcome intent (human scenarios).
// ---------------------------------------------------------------------------

const PrdScenarioSchema = z.strictObject({
  title: z
    .string()
    .min(1)
    .describe("A short name for the scenario.")
    .optional(),
  when: z
    .string()
    .min(1)
    .describe("The condition the scenario covers, in the author's own words."),
  expect: z
    .string()
    .min(1)
    .describe("What should happen then, in the author's own words."),
  /**
   * Links to system-intent outcomes, each written
   * `<intent-name>.<outcome-id>`. A scenario is backed by a link or by
   * `coveredBy`, and the checker warns about one with neither. The
   * schema still accepts it, so a PRD can be written before either
   * exists.
   *
   * The field is `link` and not `then`, because Promise resolution
   * treats an object with a `then` property as a thenable.
   */
  link: ONE_OR_MORE.describe(
    "The boundary-intent outcomes this scenario is about, each written <intent-name>.<outcome-id>.",
  ).optional(),
  /**
   * The tests that exercise this scenario, for a promise about which
   * values come back that no outcome can state. Each is spelled the way
   * the runner prints it, as `toCoveringTest` reads it.
   */
  coveredBy: ONE_OR_MORE.describe(
    "The tests that exercise this scenario, each written the way its runner prints it: for vitest or RSpec, the test file, then each describe or context title, then the test's own title, joined with ' > '; for pytest, the node id, as in tests/test_orders.py::TestCancel::test_twice.",
  ).optional(),
  about: ONE_OR_MORE.describe(
    "What a covering test has to reach for the scenario to count as covered: a boundary or a unit, spelled the way suss ask takes one. Without it, a test has to reach one of the boundaries the PRD's other scenarios link to.",
  ).optional(),
});

const PrdFields = z.strictObject({
  kind: z
    .literal("prd")
    .describe("Makes this document a PRD, a set of scenarios for a feature."),
  title: z.string().min(1).describe("What this document is called."),
  purpose: z
    .string()
    .min(1)
    .describe("What the feature is for, in the author's own words."),
  audience: z.string().min(1).describe("Who the feature is for."),
  source: IntentSourceSchema,
  scenarios: z
    .array(PrdScenarioSchema)
    .min(1)
    .describe("The situations the feature covers, one entry each."),
});

const PrdSchema = PrdFields.superRefine((doc, ctx) => {
  const linksAnything = doc.scenarios.some((s) => s.link !== undefined);
  for (const [at, scenario] of doc.scenarios.entries()) {
    const label =
      scenario.title === undefined ? `#${at + 1}` : `"${scenario.title}"`;
    for (const [line, spelled] of oneOrMore(scenario.coveredBy).entries()) {
      if (toCoveringTest(spelled).titles.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["scenarios", at, "coveredBy", line],
          message: `scenario ${label} lists the test "${spelled}", which has no title; write the file, then each describe title, then the test's own title, joined with " > ", or for pytest the node id, file::test_name`,
        });
      }
    }

    if (scenario.about !== undefined && scenario.coveredBy === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["scenarios", at, "about"],
        message: `scenario ${label} says what a covering test has to reach, and doesn't list a test under coveredBy`,
      });
    }

    // With no link anywhere in the PRD there is no boundary to fall back
    // on, so a covering test would count whatever it called.
    if (
      scenario.coveredBy !== undefined &&
      scenario.about === undefined &&
      !linksAnything
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["scenarios", at, "about"],
        message: `scenario ${label} lists a covering test, and the scenarios in this PRD don't link to an outcome, so there is nothing to check the test reaches; say what it has to reach under about`,
      });
    }
  }
});

/** A field written as one string or a list of them, as a list. */
export function oneOrMore(written: string | string[] | undefined): string[] {
  if (written === undefined) {
    return [];
  }
  return typeof written === "string" ? [written] : written;
}

// ---------------------------------------------------------------------------
// Top-level discriminated union.
// ---------------------------------------------------------------------------

export const IntentDocSchema = z.discriminatedUnion("kind", [
  BoundaryIntentSchema,
  PrdSchema,
]);

export type IntentDoc = z.infer<typeof IntentDocSchema>;
export type BoundaryIntent = z.infer<typeof BoundaryIntentSchema>;
export type Prd = z.infer<typeof PrdSchema>;
export type PrdScenario = z.infer<typeof PrdScenarioSchema>;
export type When = z.infer<typeof WhenSchema>;
export type Boundary = z.infer<typeof BoundarySchema>;
/** A boundary block as somebody writes it, before defaults are put in. */
export type AuthoredBoundary = z.input<typeof BoundarySchema>;
export type BoundaryTransition = z.infer<typeof BoundaryTransitionSchema>;
export type EffectOutcome = z.infer<typeof EffectOutcomeSchema>;
export type BodyShape = z.infer<typeof BodyShapeSchema>;
export type AuthoredInputField = z.infer<typeof InputFieldSchema>;
/** One `receives` block as somebody writes it, before defaults are put in. */
export type AuthoredReceives = Record<string, z.input<typeof InputFieldSchema>>;
/** The same, in the four sections a REST boundary writes it under. */
export type AuthoredRestReceives = NonNullable<
  z.input<typeof RestReceivesSchema>
>;
export type IntentSource = z.infer<typeof IntentSourceSchema>;
export type PrimitiveTypeName = z.infer<typeof PrimitiveTypeName>;
