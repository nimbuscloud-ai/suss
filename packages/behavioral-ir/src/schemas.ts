/**
 * The zod schemas for the behavioral summary IR, and the one place any
 * of it is written by hand.
 *
 * Everything else is generated from these. The TypeScript types the
 * package exports come from them through `z.infer`, and the published
 * JSON Schema is generated at build time through `z.toJSONSchema`. Edit
 * a schema here and both follow. Edit either of those directly and the
 * next build overwrites the change.
 *
 * The primitives shared with the other suss IRs come from
 * `@suss/ir-core`, and these schemas build on them. The package exports
 * the types and the parse functions, and these schemas stay internal.
 */

import { z } from "zod";

import {
  BoundaryBindingSchema,
  ConfidenceInfoSchema,
  DeployableUnitSchema,
  SourceLocationSchema,
  TypeShapeSchema,
} from "@suss/ir-core/schemas";

import {
  CaughtBySchema,
  ClassLibrariesSchema,
  HandedErrorSchema,
  RaisedClassSchema,
  SubclassSchema,
} from "./caughtBy.js";

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const CodeUnitKindSchema = z.enum([
  "handler",
  "loader",
  "action",
  "component",
  "hook",
  "middleware",
  "resolver",
  "consumer",
  "client",
  "worker",
  /**
   * A function reachable from a package's `package.json` entry points,
   * the provider side of an in-process `function-call` boundary.
   */
  "library",
  /** The consumer side, one unit per function that calls into a package. */
  "caller",
  /**
   * What a module does when it is first imported, one per source file.
   * Always a consumer: it reads channels other units declare.
   */
  "module-init",
  /**
   * The function handed to `setTimeout`, `setInterval` or a library that
   * runs work later. The runtime calls it later, so what it reaches is
   * recorded on this unit and not on the unit that scheduled it.
   */
  "scheduled-callback",
  /**
   * One test case, named by its title path. It exists so a PRD scenario
   * can say which test covers it and suss can check that the test
   * reaches what the scenario is about. It provides no boundary.
   */
  "test",
]);

export const ComparisonOpSchema = z.enum([
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
]);

export const OpaqueReasonSchema = z.enum([
  "complexExpression",
  "externalFunction",
  "dynamicValue",
  "unsupportedSyntax",
]);

/** Why suss couldn't read a value that a function takes from its callers. */
export const UnreadReasonSchema = z.enum([
  /** The call passes the function to code that isn't in the run, which decides what to call it with. */
  "handedOver",
  /** The call spreads a list or a dictionary, and what is in it wasn't read. */
  "spreadArguments",
  /** The function was bound to some arguments before the call. */
  "boundArguments",
  /** The value comes from a parameter of the function that makes the call, and nothing calls that one. */
  "noCaller",
  /** More calls lead to the function than suss follows. */
  "tooManyCallers",
  /** The call passes something that suss couldn't work out. */
  "unreadValue",
  /** Something is called by the function's name, and suss couldn't tell what object the call is on. */
  "unreadCaller",
]);

export const FindingKindSchema = z.enum([
  "unhandledProviderCase",
  /** A consumer path reads a field a response it runs on does not include. */
  "misreadProviderResponse",
  "deadConsumerBranch",
  "providerContractViolation",
  "consumerContractViolation",
  "lowConfidence",
  /** Two providers at one boundary declare contracts that disagree. */
  "contractDisagreement",
  /** A contract declares an operation no extracted provider implements. */
  "contractOperationUnimplemented",
  /** A REST consumer calls a method and path no provider exposes. */
  "restMethodOnUnknownPath",
  /** An rpc client calls a method that no copy of its service in the run declares. */
  "rpcMethodUnknown",
  /** The shipped document spreads a fragment nothing defines, so the query throws when it runs. */
  "graphqlUnknownFragment",
  /** The provider requires authentication the consumer's call lacks. */
  "authPolicyMismatch",
  /** No declared scenario exercises a branch a component takes on a prop. */
  "scenarioCoverageGap",
  /** No code could be matched to a runtime, so nothing paired against its contract. */
  "runtimeScopeUnknown",
  /** Code requires an env var the runtime contract does not mark required. */
  "envVarRequiredButUnmarked",
  /** The consumer uses a field the provider's contract does not declare. */
  "boundaryFieldUnknown",
  /** An `aspect` of "read" means the field has writers but no reader. */
  "boundaryFieldUnused",
  /** Both sides declare the field and disagree about its type. */
  "boundaryShapeMismatch",
  /** The provider requires a field the consumer does not supply. */
  "boundaryFieldRequired",
  /** The value has the declared type and breaks an enum or length rule. */
  "boundaryConstraintViolation",
  /** The consumer picks items by something the provider does not key on. */
  "boundarySelectorMismatch",
  /** Code sends to a queue or topic no provider in scope declares. */
  "messageBusProducerOrphan",
  /** A consumer receives from a channel nothing in the project sends to. */
  "messageBusConsumerOrphan",
  /** A declared queue or topic nothing produces to or consumes from. */
  "messageBusUnused",
  /** A subscription deploys switched off, so its target receives nothing. */
  "messageBusConsumerDisabled",
  /** A channel that can deliver twice reaches a consumer that acts twice. */
  "repeatUnsafeConsumer",
  /** Code invokes a deployed unit no deployment in scope declares. */
  "unitInvocationTargetUnknown",
  /** A pack marked a boundary it cannot summarise, so nothing will pair. */
  "unsupportedSemantics",
  /** Too many predicates were opaque to pair on. Reported per pair, unlike `lowConfidence`. */
  "opaquePredicateBlocking",
  /** One consumer matched two providers, and pairing with both would be wrong. */
  "ambiguousProvider",
]);

export const FindingSeveritySchema = z.enum(["error", "warning", "info"]);

/**
 * A problem with the run itself rather than with a boundary.
 *
 * A boundary finding points at two sides that disagree. This kind has
 * no two sides to point at. It says the run could not get far enough
 * to compare anything, so it goes in its own list and a reader looking
 * for disagreements does not find one of these mixed in with them.
 */
export const RunFindingKindSchema = z.enum([
  /** The run read summaries and paired nothing, so nothing was checked. */
  "nothingPaired",
  /** A file in the summaries directory could not be read as summaries. */
  "unreadableInput",
  /** More boundaries went unpaired than the caller's floor allows. */
  "mostlyUnpaired",
  /** An extract left a pack out because an option it needs was not set. */
  "packNeedsConfig",
  /** A path in a pack's config file points where nothing exists, so the pack read nothing there. */
  "packPathMissing",
  /** TypeScript could not read all of a tsconfig, so the extract read the project with its defaults in place of what it could not read. */
  "tsconfigPartlyRead",
  /** The project has source suss reads, and no pack recognized anything in it. */
  "noPackMatched",
  /** The project has no source file in a language suss reads. */
  "notCovered",
  /** One of the project's reads failed or ran past its time limit, so its summaries are missing. */
  "readFailed",
  /** No extracted code serves or calls any operation a contract document declares, so nothing was compared with it. */
  "contractUnpaired",
]);

export const RunFindingSchema = z.object({
  kind: RunFindingKindSchema,
  severity: FindingSeveritySchema,
  description: z.string(),
  /** What to do about it. A run-level problem has no boundary to point at. */
  remedy: z.string(),
});

/**
 * Which side of a field a boundary finding concerns. `send` and `receive`
 * are a payload's two directions; `construct` is a scenario setting an
 * input; `selector` is a query's `where` rather than its data.
 */
export const BoundaryAspectSchema = z.enum([
  "read",
  "write",
  "send",
  "receive",
  "construct",
  "selector",
]);

export const CodeUnitIdentitySchema = z.object({
  /** Workspace, file, and export path. Names alone collide by the hundreds. */
  id: z.string().optional(),
  name: z.string(),
  /**
   * "binding" means other code can call the unit by this name. "label"
   * means discovery made the name up, and it is never used as a binding.
   */
  nameKind: z.enum(["binding", "label"]).optional(),
  exportPath: z.array(z.string()).nullable(),
  boundaryBinding: BoundaryBindingSchema.nullable(),
  deployableUnit: DeployableUnitSchema.optional(),
});

export const LiteralSchema = z.object({
  type: z.literal("literal"),
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
});

export const DerivationSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("propertyAccess"), property: z.string() }),
  z.object({
    type: z.literal("methodCall"),
    method: z.string(),
    args: z.array(z.string()),
  }),
  z.object({ type: z.literal("destructured"), field: z.string() }),
  z.object({ type: z.literal("awaited") }),
  z.object({
    type: z.literal("indexAccess"),
    index: z.union([z.string(), z.number()]),
  }),
]);

// These types are hand-written rather than inferred because zod v4
// needs an explicit annotation on a `z.lazy()` to close the recursion.

export interface ValueRef {
  type: "input" | "dependency" | "derived" | "literal" | "state" | "unresolved";
}

export interface Derivation {
  type:
    | "propertyAccess"
    | "methodCall"
    | "destructured"
    | "awaited"
    | "indexAccess";
}

type ValueRefT =
  | { type: "input"; inputRef: string; path: string[] }
  | { type: "dependency"; name: string; accessChain: string[] }
  | {
      type: "derived";
      from: ValueRefT;
      derivation: z.infer<typeof DerivationSchema>;
    }
  | { type: "literal"; value: string | number | boolean | null }
  | { type: "state"; name: string }
  | { type: "unresolved"; sourceText: string };

export const ValueRefSchema: z.ZodType<ValueRefT> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("input"),
      inputRef: z.string(),
      path: z.array(z.string()),
    }),
    z.object({
      type: z.literal("dependency"),
      name: z.string(),
      accessChain: z.array(z.string()),
    }),
    z.object({
      type: z.literal("derived"),
      from: ValueRefSchema,
      derivation: DerivationSchema,
    }),
    LiteralSchema,
    z.object({ type: z.literal("state"), name: z.string() }),
    z.object({ type: z.literal("unresolved"), sourceText: z.string() }),
  ]),
);

type PredicateT =
  | {
      type: "nullCheck";
      subject: ValueRefT;
      negated: boolean;
      /**
       * The one empty value a strict equality tests for: `x === null` is
       * false when `x` is undefined. Absent when the check matches both,
       * as `x == null` does, and as a test in a language with one empty
       * value always does.
       */
      strictly?: "null" | "undefined" | undefined;
    }
  | { type: "truthinessCheck"; subject: ValueRefT; negated: boolean }
  | {
      type: "comparison";
      left: ValueRefT;
      op: z.infer<typeof ComparisonOpSchema>;
      right: ValueRefT;
    }
  | { type: "typeCheck"; subject: ValueRefT; expectedType: string }
  | {
      type: "propertyExists";
      subject: ValueRefT;
      property: string;
      negated: boolean;
    }
  | { type: "compound"; op: "and" | "or"; operands: PredicateT[] }
  | { type: "negation"; operand: PredicateT }
  | { type: "call"; callee: string; args: ValueRefT[] }
  | {
      type: "opaque";
      sourceText: string;
      reason: z.infer<typeof OpaqueReasonSchema>;
    };

export const PredicateSchema: z.ZodType<PredicateT> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("nullCheck"),
      subject: ValueRefSchema,
      negated: z.boolean(),
      strictly: z.enum(["null", "undefined"]).optional(),
    }),
    z.object({
      type: z.literal("truthinessCheck"),
      subject: ValueRefSchema,
      negated: z.boolean(),
    }),
    z.object({
      type: z.literal("comparison"),
      left: ValueRefSchema,
      op: ComparisonOpSchema,
      right: ValueRefSchema,
    }),
    z.object({
      type: z.literal("typeCheck"),
      subject: ValueRefSchema,
      expectedType: z.string(),
    }),
    z.object({
      type: z.literal("propertyExists"),
      subject: ValueRefSchema,
      property: z.string(),
      negated: z.boolean(),
    }),
    z.object({
      type: z.literal("compound"),
      op: z.enum(["and", "or"]),
      operands: z.array(PredicateSchema),
    }),
    z.object({ type: z.literal("negation"), operand: PredicateSchema }),
    z.object({
      type: z.literal("call"),
      callee: z.string(),
      args: z.array(ValueRefSchema),
    }),
    z.object({
      type: z.literal("opaque"),
      sourceText: z.string(),
      reason: OpaqueReasonSchema,
    }),
  ]),
);

// ---------------------------------------------------------------------------
// Render tree
// ---------------------------------------------------------------------------

type RenderNodeT =
  | {
      type: "element";
      tag: string;
      /**
       * Attribute values as source text, quotes included. A boolean
       * shorthand such as `<input disabled>` maps to the empty string.
       */
      attrs?: Record<string, string> | undefined;
      /**
       * Where the tag's component is declared, when the walk resolved
       * it: the file and name the child unit's summary is keyed by, so
       * a checker can join this render edge to that summary. Host tags
       * and unresolved references leave it unset.
       */
      target?: { file: string; name: string } | undefined;
      children: RenderNodeT[];
    }
  | { type: "text"; value: string }
  | { type: "expression"; sourceText: string }
  | {
      // A null `whenFalse` covers both `{cond && <X/>}` and an else
      // written as `null`; React renders nothing either way. They are
      // not called `then`/`else`: a `then` property makes a thenable.
      type: "conditional";
      condition: string;
      whenTrue: RenderNodeT;
      whenFalse: RenderNodeT | null;
    };

export const RenderNodeSchema: z.ZodType<RenderNodeT> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("element"),
      tag: z.string(),
      attrs: z.record(z.string(), z.string()).optional(),
      target: z.object({ file: z.string(), name: z.string() }).optional(),
      children: z.array(RenderNodeSchema),
    }),
    z.object({ type: z.literal("text"), value: z.string() }),
    z.object({ type: z.literal("expression"), sourceText: z.string() }),
    z.object({
      type: z.literal("conditional"),
      condition: z.string(),
      whenTrue: RenderNodeSchema,
      whenFalse: RenderNodeSchema.nullable(),
    }),
  ]),
);

// ---------------------------------------------------------------------------
// Inputs, Outputs, Effects
// ---------------------------------------------------------------------------

export const InputSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("parameter"),
    name: z.string(),
    position: z.number(),
    /**
     * What the parameter is for, in the library's own vocabulary. Null
     * when nobody could tell which role it has, rather than guessing;
     * the summary then includes a gap explaining why.
     */
    role: z.string().nullable(),
    /**
     * Which field of the role's value the parameter is, when the library
     * hands a handler one field rather than the whole value: FastAPI's
     * `x_tenant_id: str = Header()` is the `x-tenant-id` header.
     */
    field: z.string().optional(),
    shape: TypeShapeSchema.nullable(),
    /**
     * The value the parameter takes when a caller passes nothing for it,
     * as the source writes it: a `literal`, or an `unresolved` quoting a
     * default the program works out when it runs. Absent for a parameter
     * with no default.
     */
    default: ValueRefSchema.optional(),
  }),
  z.object({
    type: z.literal("injection"),
    name: z.string(),
    mechanism: z.string(),
    shape: TypeShapeSchema.nullable(),
  }),
  z.object({
    type: z.literal("hookReturn"),
    hook: z.string(),
    destructuredFields: z.array(z.string()),
  }),
  z.object({
    type: z.literal("contextValue"),
    context: z.string(),
    accessedFields: z.array(z.string()),
  }),
  z.object({ type: z.literal("closure"), name: z.string() }),
]);

export const OutputSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("response"),
    statusCode: ValueRefSchema.nullable(),
    body: TypeShapeSchema.nullable(),
    headers: z.record(z.string(), ValueRefSchema),
  }),
  z.object({
    type: z.literal("throw"),
    exceptionType: z.string().nullable(),
    message: z.string().nullable(),
    /**
     * The classes and modules `exceptionType` inherits from, as far as the
     * run read them. Absent when the adapter did not read its ancestry.
     */
    exceptionAncestors: z.array(z.string()).optional(),
    /** True when the ancestry reaches a class the run did not read. */
    ancestryIncomplete: z.boolean().optional(),
    ...SubclassSchema.shape,
    ...ClassLibrariesSchema.shape,
    /**
     * The status the framework itself responds with when no error handler
     * catches the throw, as Rails does for a record `find` did not find.
     */
    statusWhenUncaught: z.number().int().optional(),
    /**
     * What the code writes for that status when suss couldn't read a number
     * there, as `statusCode` in `throw new HttpException(text, statusCode)`.
     */
    unreadStatus: ValueRefSchema.optional(),
  }),
  z.object({
    type: z.literal("render"),
    component: z.string(),
    props: z.record(z.string(), z.unknown()).optional(),
    /** The full rendered tree, when the pack understands the render form. */
    root: RenderNodeSchema.optional(),
  }),
  z.object({
    type: z.literal("return"),
    value: TypeShapeSchema.nullable(),
  }),
  z.object({ type: z.literal("delegate"), to: z.string() }),
  z.object({
    type: z.literal("emit"),
    event: z.string(),
    payload: TypeShapeSchema.optional(),
  }),
  z.object({ type: z.literal("void") }),
  /**
   * The process ends here, with this exit code: `process.exit(1)`,
   * `sys.exit(1)`, Ruby's `exit 1`. Null when the call gives a code the
   * reader could not work out. Nothing runs after it, which is what
   * makes it a terminal rather than an effect.
   */
  z.object({ type: z.literal("exit"), code: ValueRefSchema.nullable() }),
]);

/** Where the type checker found something declared, by file and character span. */
/** A class by the file it is declared in and its name there. */
const ClassPlaceSchema = z.object({ file: z.string(), name: z.string() });

const DeclarationPlaceSchema = z.object({
  file: z.string(),
  span: z.object({ start: z.number(), end: z.number() }),
  /**
   * The subclass the method runs on, when the call reaches a method that
   * subclass inherits and the method does something else on it. The
   * link then picks the summary with the same `receiverClass`.
   */
  receiverClass: ClassPlaceSchema.optional(),
});

/**
 * How many sites in one transition produced this effect. A path that
 * inserts twice into the same table says so here, since the transition
 * lists the effect once. Absent means one.
 */
const repeatCount = { count: z.number().int().min(2).optional() };

/** A first and a last line, both one-based and inclusive. */
const LinesSchema = z.object({ start: z.number(), end: z.number() });

/**
 * The lines the call or read behind an effect is written on, in the file
 * the transition's own `location` is in. When `count` folded several
 * sites into one effect, these are the first site's lines. Absent when
 * no line of source produced the effect, such as one a contract declares.
 */
const writtenAt = { location: LinesSchema.optional() };

export const EffectSchema = z.discriminatedUnion("type", [
  z.object({
    ...repeatCount,
    ...writtenAt,
    type: z.literal("mutation"),
    target: z.string(),
    operation: z.enum(["create", "update", "delete"]),
  }),
  z.object({
    ...repeatCount,
    ...writtenAt,
    type: z.literal("invocation"),
    callee: z.string(),
    /**
     * The summary this call reaches: the one whose unit is declared
     * where the type checker resolved `callee` to. Absent when the
     * callee is declared outside the run (a library method), when
     * more than one summary describes that unit, or when nothing could
     * be resolved and no summary in the same file has that name, since
     * a guess is worse than a gap.
     */
    summary: z.string().optional(),
    /**
     * Where the type checker found the callee declared. The adapter sets
     * it while extracting, and the naming step replaces it with
     * `summary`. It is present only between those two steps, which is
     * when the extraction cache stores a summary.
     */
    declaredAt: DeclarationPlaceSchema.optional(),
    /**
     * Where an argument that is itself a project function is declared,
     * keyed by its position among the call's arguments. Same lifecycle
     * as `declaredAt`: an adapter sets it while extracting, naming
     * turns each entry into `argsSummary` and removes it.
     */
    argsDeclaredAt: z.record(z.string(), DeclarationPlaceSchema).optional(),
    /** The summary each `argsDeclaredAt` position reached, once resolved. */
    argsSummary: z.record(z.string(), z.string()).optional(),
    /**
     * Where each function is declared that the call may run when it
     * takes one out of a table or picks a member by a computed name,
     * as `COMMANDS[name](args)` or Ruby's `send(kind)` does, or when its
     * receiver has a union type. Same lifecycle as `declaredAt`: naming
     * turns it into `possibleSummaries`.
     */
    possibleDeclaredAt: z.array(DeclarationPlaceSchema).optional(),
    /**
     * The summaries the call may reach that way, one of which runs. A
     * call the source narrows to one function has `summary` instead.
     */
    possibleSummaries: z.array(z.string()).optional(),
    /**
     * How many types the value a method is called on may be, when that
     * decides which method runs. Two types can share a method, so
     * `possibleSummaries` may list fewer. Absent for a call that isn't a
     * method of such a value.
     */
    receiverTypes: z.number().int().min(2).optional(),
    /**
     * Set when what the call runs is a task beside this unit, as Go's
     * `go refresh()` starts. The unit may return before the task does
     * anything, and an error in the task isn't the unit's.
     */
    startsTask: z.literal(true).optional(),
    /**
     * Set when the callee is one of this unit's own parameters: its
     * index among them. A caller elsewhere that passes a function into
     * that parameter (`argsSummary` at the matching position) reaches
     * this call through it.
     */
    calleeParameter: z.number().optional(),
    /**
     * The class the call was sent to: the receiver's class, or the class
     * itself for a class method. An adapter sets it when it settled the
     * receiver on a class the run defines, whether or not it found the
     * method, so a test that calls a method a concern or the library
     * gives that class still says which class it used. Only a test
     * unit's calls have it.
     */
    receiverClass: ClassPlaceSchema.optional(),
    /**
     * Where the call's receiver can have been made, each a construction
     * written `file:line:column`. A field the callee reads off its
     * receiver then has the value that construction gave it.
     */
    receiverConstructions: z.array(z.string()).optional(),
    /** Set when the call is on this unit's own receiver, so it runs on the same object. */
    onOwnReceiver: z.literal(true).optional(),
    args: z.array(z.unknown()),
    async: z.boolean(),
    /** Absent for a call that always fires within its transition. */
    preconditions: z.array(PredicateSchema).optional(),
    /**
     * The handlers around the call, innermost first, for each different
     * set of them a folded call is written under. Absent when one of those
     * calls has none. An adapter sets it and composition takes it off.
     */
    caughtBy: z.array(z.array(CaughtBySchema)).optional(),
    /**
     * Set on the call a transition ends at, when the function it runs
     * throws on every path. The transition's conditions are then the ones
     * the call runs under. An adapter sets it and composition takes it off.
     */
    neverReturns: z.literal(true).optional(),
  }),
  z.object({
    ...repeatCount,
    ...writtenAt,
    type: z.literal("emission"),
    event: z.string(),
    payload: z.unknown().optional(),
  }),
  z.object({
    ...repeatCount,
    ...writtenAt,
    type: z.literal("stateChange"),
    variable: z.string(),
    newValue: z.unknown().optional(),
  }),
  /**
   * Code talking to something across a boundary. Every shipped recognizer
   * keeps `interaction.class` matching `binding.semantics.name`, though
   * the IR does not enforce it.
   */
  z
    .object({
      ...repeatCount,
      ...writtenAt,
      type: z.literal("interaction"),
      binding: BoundaryBindingSchema,
      /** Source text of the call expression, for inspect rendering. */
      callee: z.string().optional(),
      /** All the effects from one call site share this id. */
      groupId: z.string().optional(),
      preconditions: z.array(PredicateSchema).optional(),
      /**
       * Set at a call of a function that makes this access with a value
       * from its callers, when suss couldn't read what the call gives it.
       */
      unread: UnreadReasonSchema.optional(),
      /**
       * The container this access reaches when the unit runs on an object
       * made at each construction, keyed `file:line:column`. Set when the
       * container depends on which object that is, so `binding` has none.
       */
      containerByConstruction: z.record(z.string(), z.string()).optional(),
      interaction: z.discriminatedUnion("class", [
        z.object({
          class: z.literal("storage-access"),
          kind: z.enum(["read", "write"]),
          fields: z.array(z.string()),
          selector: z.array(z.string()).optional(),
          operation: z.string().optional(),
          /**
           * The relation fields this access travelled through, starting
           * from the container in the binding. A query that asks for a
           * related record alongside its own gets one access per
           * relation, and `fields` on each are the fields asked of the
           * container that relation points at. Only the provider's
           * contract says which container that is, so the pairing pass
           * resolves the path there and moves the access to the
           * container it arrives at. Absent means the access is on the
           * container in the binding.
           */
          relationPath: z.array(z.string()).optional(),
          /**
           * Set when the columns this access fills are the ones the
           * contract declares for the last name in `relationPath`,
           * rather than columns the call states. A Prisma `connect`
           * sets the foreign key of the model that declares the
           * relation, and the call gives the relation's name and never
           * the column's. So `fields` arrives empty, the pairing pass
           * looks the name up on the container the rest of the path
           * arrives at, and the access counts against that container
           * rather than the one the relation points to.
           */
          relationKey: z.boolean().optional(),
        }),
        z.object({
          class: z.literal("service-call"),
          /** Absent when suss couldn't read the method the call sends. */
          method: z.string().optional(),
          payload: z.unknown().optional(),
          responseShape: TypeShapeSchema.optional(),
        }),
        z.object({
          class: z.literal("message-send"),
          body: z.unknown().optional(),
          routingKey: z.string().optional(),
        }),
        /**
         * Calling a deployed unit by name and waiting, or not, for what
         * it gives back. Distinct from a service call, whose identity is
         * a method and a URL path, and from a message send, which goes to
         * whoever subscribes rather than to one named callee.
         */
        z.object({
          class: z.literal("unit-invoke"),
          /** What the caller hands over, when the source states it. */
          payload: z.unknown().optional(),
        }),
        /**
         * The fields a consumer pulls out of a message, with no channel,
         * since a handler signature does not say which one it is for. The
         * checker uses the enclosing summary's `binding.semantics.channel`.
         */
        z.object({
          class: z.literal("message-receive"),
          body: z.unknown().optional(),
          /**
           * What the consumer reads off the decoded message body, as a
           * `TypeShape` record with optional fields and `requiredAnyOf`
           * recorded the same way HTTP response reads are.
           */
          reads: TypeShapeSchema.optional(),
        }),
        z.object({
          class: z.literal("config-read"),
          /**
           * The variable, or null when the code works the name out at
           * run time, as a helper reading `process.env[name]` does. Each
           * call to such a helper records its own read with the name it
           * passes, so pairing skips a read with no name.
           */
          name: z.string().nullable(),
          defaulted: z.boolean(),
          /**
           * The value the read falls back to when the variable is not set,
           * as the code writes it: `"dev"` for `process.env.STAGE ?? "dev"`,
           * 60 for `ENV.fetch("TIMEOUT", 60)`. It is the read's own
           * fallback, before anything the code does with the value after.
           * Present only when it settles to one string, number or boolean.
           */
          default: z.union([z.string(), z.number(), z.boolean()]).optional(),
        }),
        /**
         * A read of something the runtime provides on its own: the
         * working directory, the platform, the module's own location.
         * Separate from `config-read` because no deploy file declares
         * these and none can fail to, so pairing a read of `__dirname`
         * against a template's environment would accuse the code of
         * missing a variable nobody was ever going to set.
         */
        z.object({
          class: z.literal("metadata-read"),
          name: z.string(),
        }),
        /**
         * A scheduled callback. Nothing pairs against these, so the
         * enclosing binding uses `function-call` semantics and the
         * interaction is there for dataflow and inspect rendering.
         * `hasDelay` says a delay argument was passed, not what it was.
         */
        z.object({
          class: z.literal("schedule"),
          /**
           * What scheduled the callback, as the source spells it:
           * a runtime primitive (`setTimeout`, `process.nextTick`) or a
           * library hook (`useQuery`). Open, because each pack knows its
           * own scheduling surface; nothing dispatches on the value.
           */
          via: z.string(),
          callbackRef: z.discriminatedUnion("type", [
            z.object({ type: z.literal("literal") }),
            z.object({ type: z.literal("identifier"), name: z.string() }),
            z.object({ type: z.literal("opaque"), reason: z.string() }),
          ]),
          hasDelay: z.boolean(),
        }),
        /**
         * A write to one of the process's own streams, such as
         * `process.stdout.write(report)` or `print(report)`. The binding
         * uses `io` semantics and says which stream. `payload` is the
         * shape of what was written, and `serialized` says whether the
         * code wrote it as JSON or as text.
         */
        z.object({
          class: z.literal("stream-write"),
          payload: TypeShapeSchema.nullable(),
          serialized: z.enum(["json", "text"]),
        }),
      ]),
    })
    // A reader that follows a value into what was written finds the
    // write by its call site, so a write has to say which one it was.
    .refine(
      (effect) =>
        effect.interaction.class !== "stream-write" ||
        effect.groupId !== undefined,
      { message: "a stream-write effect needs a groupId", path: ["groupId"] },
    ),
]);

// ---------------------------------------------------------------------------
// Transition, Gap, BehavioralSummary
// ---------------------------------------------------------------------------

/**
 * A place in a transition's effects that is given a value: a column an
 * access writes (`field`) or picks rows by (`selector`). `effect` is the
 * access's position in the transition's `effects`.
 */
export const ProvenanceSlotSchema = z.discriminatedUnion("slot", [
  z.object({
    slot: z.literal("field"),
    effect: z.number().int().min(0),
    name: z.string(),
  }),
  z.object({
    slot: z.literal("selector"),
    effect: z.number().int().min(0),
    name: z.string(),
  }),
]);

/**
 * Where the value in one slot came from. An `input` source is a path
 * off one of the unit's inputs, spelled the way a guard spells one. An
 * `unresolved` source is where the walk stopped, with the source text
 * of what it could not follow.
 */
export const ProvenanceEntrySchema = z.object({
  at: ProvenanceSlotSchema,
  from: z.array(ValueRefSchema),
});

/**
 * Why a transition can never run: one of its conditions can never be
 * true. `condition` is that condition's position in `conditions`.
 * `values` is every value the condition's subject can have, read from
 * the code that produces it, and `every` says what the language makes of
 * each of them, so a condition that needs the other answer fails on all
 * of them.
 */
export const UnreachableSchema = z.object({
  condition: z.number().int().min(0),
  values: TypeShapeSchema,
  every: z.enum(["truthy", "falsy"]),
});

export const TransitionSchema = z.object({
  id: z.string(),
  conditions: z.array(PredicateSchema),
  output: OutputSchema,
  effects: z.array(EffectSchema),
  location: LinesSchema,
  isDefault: z.boolean(),
  confidence: ConfidenceInfoSchema.optional(),
  expectedInput: TypeShapeSchema.optional(),
  /** Absent when no effect of the transition is given a value suss read. */
  provenance: z.array(ProvenanceEntrySchema).optional(),
  /** Absent unless the transition can never run. */
  unreachable: UnreachableSchema.optional(),
  /**
   * The class of what the transition raises, beside a response the raise
   * sends or a throw whose class the adapter read, until composition
   * takes it off.
   */
  raised: RaisedClassSchema.optional(),
  /** Set on each path through an error handler, until composition takes it off. */
  handedError: HandedErrorSchema.optional(),
  /**
   * Set on a throw of what a catch caught, when every call in the `try`
   * leads to code the run reads, and on a path that ends at a call marked
   * `neverReturns`. Composition already passes on what those calls raise at
   * each call, so this throw adds nothing of its own, and composition takes
   * the mark off.
   */
  raisedAtCalls: z.literal(true).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const GapSchema = z.object({
  /**
   * "unhandledCase" is a statement about the code. "unreadOutcome"
   * means no pack terminal matched part of what the unit produces, so a
   * checker should not count that against the handler.
   * "unfollowedCall" means the walk met a call it could not resolve, so
   * whatever that call does is missing from everything below it.
   */
  type: z.enum(["unhandledCase", "unreadOutcome", "unfollowedCall"]),
  conditions: z.array(PredicateSchema),
  consequence: z.enum([
    "frameworkDefault",
    "implicitThrow",
    "fallthrough",
    "unknown",
  ]),
  description: z.string(),
  /**
   * The call the walk stopped at, as the source writes it, for an
   * `unfollowedCall`. A reader deciding whether a gap affects their
   * question needs to see which call it was, and `description` gives it
   * only in prose that nothing should parse.
   */
  callee: z.string().optional(),
  /**
   * True when every place the unit makes an `unfollowedCall` uses its
   * result as a value: assigned, compared, tested, passed or called on.
   * Such a call returns something to the unit, so it is not where the
   * unit sends a response.
   */
  usedAsValue: z.boolean().optional(),
  /** True when the `unfollowedCall` is a hook, or a call in one, that may respond for the route. */
  mayRespond: z.boolean().optional(),
  /** The file's name and the line, `auth.ts:12`, for an `unfollowedCall` written outside the unit. */
  at: z.string().optional(),
});

/**
 * Where the boundary binding's values came from, when the unit takes one
 * from its own parameters. A helper that sends whatever method its caller
 * passes has, in its binding, the method its library sends when none is
 * given, and says here that the method is really the parameter. A reader
 * then puts each call's argument, or the parameter's default, in its
 * place. Each list is in the value references `provenance` uses.
 *
 * A helper that picks its request by the verb it is passed has one unit
 * per request. `when` lists the conditions every path to that request
 * passes, as a branch records them, so it says which verb picks each.
 */
export const BindingFromSchema = z.object({
  /** Where the REST method came from. */
  method: z.array(ValueRefSchema).optional(),
  /** Where the REST host came from. */
  host: z.array(ValueRefSchema).optional(),
  /** What must be true of the unit's inputs for the request to be sent. */
  when: z.array(PredicateSchema).optional(),
});

export const BehavioralSummarySchema = z.object({
  /** Absent means version 1, which parse entry points normalize first. */
  schemaVersion: z.number().optional(),
  kind: CodeUnitKindSchema,
  location: SourceLocationSchema,
  identity: CodeUnitIdentitySchema,
  /** Absent unless the binding takes a value from the unit's parameters. */
  bindingFrom: BindingFromSchema.optional(),
  inputs: z.array(InputSchema),
  transitions: z.array(TransitionSchema),
  gaps: z.array(GapSchema),
  confidence: ConfidenceInfoSchema,
  /** Keyed the way `typeDefinitionKey` builds a key out of a ref. */
  definitions: z.record(z.string(), TypeShapeSchema).optional(),
  /** What this unit reads out of the values it was given, once each. */
  inputReads: z
    .array(z.object({ input: z.string(), path: z.array(z.string()) }))
    .optional(),
  /**
   * Set when the summary describes a method running on a subclass that
   * inherits it, and the method does something else there than on the
   * class it is written in. `location` is still where the method is
   * written, and the export path starts with the subclass.
   */
  receiverClass: ClassPlaceSchema.optional(),
  /**
   * Set on the copy `withConstructions` makes of a summary for one
   * construction of its receiver, and never in a summary file. The copy's
   * containers are the ones that construction gives.
   */
  receiverConstruction: z.string().optional(),
  /**
   * Set when what the unit raises rejects the promise it returns, which
   * only a caller that awaits it catches. Composition takes it off.
   */
  rejects: z.literal(true).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const BehavioralSummaryArraySchema = z.array(BehavioralSummarySchema);

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

export const FindingSideSchema = z.object({
  summary: z.string(),
  transitionId: z.string().optional(),
  /**
   * Every transition on this side that gives the finding, when more than
   * one does, such as two filters that each send one status.
   * `transitionId` is the first of them.
   */
  transitionIds: z.array(z.string()).optional(),
  /**
   * The field this side declares or uses, as its own code addresses it,
   * when the finding is about one field. A finding between two
   * declarations has no transition, and this is what a rule picks it
   * out by.
   */
  field: z.string().optional(),
  /**
   * What has to be true of a request for the outcomes this side cites,
   * when the wrapper that adds them is registered under a condition. It
   * is written as the code writes it: `signed_in? && !(admin?)`.
   */
  onlyWhen: z.string().optional(),
  location: SourceLocationSchema,
});

export const FindingSuppressionSchema = z.object({
  /** The .sussignore rule's own explanation. */
  reason: z.string(),
  /**
   * "mark" still shows the finding but drops it from the exit code.
   * "downgrade" drops the severity one level and still counts it there.
   * "hide" keeps it out of both, and survives only in the JSON output.
   */
  effect: z.enum(["mark", "downgrade", "hide"]),
  /** The severity before a downgrade. Present only for "downgrade". */
  originalSeverity: FindingSeveritySchema.optional(),
});

/**
 * How sure the run is of a finding. It is low when something the finding
 * rests on went unread, such as a value suss could not evaluate or a side
 * it read only in part. It never changes the severity, and a reader
 * filters by it.
 */
export const FindingConfidenceSchema = z.object({
  level: z.enum(["high", "low"]),
  /** Why it is low, each a sentence a reader can check against the code. Empty when high. */
  reasons: z.array(z.string()),
});

export const FindingCauseKindSchema = z.enum([
  /** A provider outcome written in one place, such as a middleware, which every route it runs on shares. */
  "outcome",
  /** A client helper whose handling every call through it shares. */
  "handling",
  /** One difference between the shape the code gives and the shape a contract declares. */
  "shape",
  /** A store with several fields that no query in the run reads. */
  "store",
]);

/**
 * One fact that explains a finding. Two findings share a cause when one
 * fact explains both, and a report prints them once.
 */
export const FindingCauseSchema = z.object({
  kind: FindingCauseKindSchema,
  /** Equal on two findings exactly when one fact explains both. A `.sussignore` rule's `cause` matches it. */
  key: z.string(),
  /** The fact, in a few words. */
  description: z.string(),
  /** Where the fact is written, when one place in the code or a contract writes it. */
  location: z
    .object({
      file: z.string(),
      line: z.number().optional(),
      name: z.string().optional(),
    })
    .optional(),
});

export const FindingMissingSchema = z.enum([
  "nothing",
  "declaration",
  "action",
]);

export const FindingSchema = z.object({
  kind: FindingKindSchema,
  boundary: BoundaryBindingSchema,
  provider: FindingSideSchema,
  consumer: FindingSideSchema,
  description: z.string(),
  severity: FindingSeveritySchema,
  /** What the finding says is missing from the code, set by the pass that makes it and stripped when `checkAll` settles confidence. */
  missing: FindingMissingSchema.optional(),
  /** Absent on a finding a pass made before `checkAll` settled it, which counts as high. */
  confidence: FindingConfidenceSchema.optional(),
  /** What explains the finding, when the run knows. A finding can have more than one cause. */
  causes: z.array(FindingCauseSchema).optional(),
  aspect: BoundaryAspectSchema.optional(),
  /**
   * Every summary that contributed, when identical findings were
   * collapsed into one. They are providers, unless the finding judged
   * one provider against several contract documents that describe the
   * same operation, and then they are the documents on the consumer side.
   */
  sources: z.array(z.string()).optional(),
  /** For a call to a missing route: the service it goes to, its route count, and the routes closest to the call. */
  target: z
    .object({
      service: z.string(),
      routes: z.number(),
      nearby: z.array(z.string()),
    })
    .optional(),
  suppressed: FindingSuppressionSchema.optional(),
});

// ---------------------------------------------------------------------------
// Diff
// ---------------------------------------------------------------------------

export const SummaryDiffSchema = z.object({
  addedTransitions: z.array(TransitionSchema),
  removedTransitions: z.array(TransitionSchema),
  changedTransitions: z.array(
    z.object({ before: TransitionSchema, after: TransitionSchema }),
  ),
});
