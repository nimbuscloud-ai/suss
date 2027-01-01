/**
 * The typed namespaces inside a summary's metadata bag.
 *
 * A namespace is data two parties share: a contract reader writes it,
 * and a checker or renderer reads it back. Both import the schema from
 * here, so renaming a field is a compile error at both ends. Without
 * the shared schema, a renamed key would make findings disappear with
 * no error anywhere.
 *
 * Reading validates one field at a time. A field that does not parse
 * is dropped and its siblings still come through, so an artifact
 * written before a namespace changed still yields the fields that parse.
 */

import { z } from "zod";

import { TypeShapeSchema } from "@suss/ir-core";

import { CaughtClassesSchema } from "./caughtBy.js";
import { LibraryOutcomesSchema } from "./libraryWrapper.js";
import { RefusedInputsSchema } from "./refusedInputs.js";
import { PredicateSchema } from "./schemas.js";

import type { BehavioralSummary, Transition } from "./index.js";

const strictCopies = new WeakMap<z.ZodObject, z.ZodObject>();

/**
 * The strict form of a namespace's schema, built once. zod compiles each
 * schema it builds, and a writer can run once per transition per route.
 */
function strictly<T extends z.ZodObject>(schema: T): ReturnType<T["strict"]> {
  const known = strictCopies.get(schema);
  if (known !== undefined) {
    return known as ReturnType<T["strict"]>;
  }
  const strict = schema.strict();
  strictCopies.set(schema, strict);
  return strict as ReturnType<T["strict"]>;
}

/** How one broker reads the wildcards in a channel that a handler subscribes to. */
const WildcardRuleSchema = z.object({
  /** What separates two words of a channel. When it's empty, each character is a word. */
  separator: z.string(),
  /**
   * Each wildcard and what it matches: one `word`, the `rest` of the
   * channel with at least one word in it, or `anything`, which is any
   * number of words and can be none. It has to be a whole word itself.
   */
  matches: z.record(z.string(), z.enum(["word", "rest", "anything"])),
  /**
   * The first word of a subscription that several handlers share. It and
   * the group's name after it aren't part of the channel.
   */
  sharedPrefix: z.string().optional(),
});

/**
 * What the message-bus contract reader records beside a summary's
 * binding: the queue a consumer drains, the rule or subscription and
 * bus a consumer came from, how far a filter pattern reduced, and which
 * S3 events and target a bucket notification points at. A handler found
 * in code has only `wildcards`.
 */
export const MessageBusMetadataSchema = z.object({
  /** CFN logical id of the queue a subject-channelled consumer drains. */
  queue: z.string().optional(),
  /** Subject routed into the drained queue, when a rule routes one. */
  subject: z.string().optional(),
  /** The event bus a rule or subscription belongs to. */
  eventBus: z.string().optional(),
  /** DetailType a rule matches, when it reduces to exactly one. */
  detailType: z.string().optional(),
  /** Label of the rule a consumer summary came from. */
  rule: z.string().optional(),
  /** Label of the SNS subscription a consumer summary came from: the standalone AWS::SNS::Subscription's logical id, a synthesized label for an inline entry, or the SAM event name. */
  subscription: z.string().optional(),
  /** Label of the S3 bucket notification a consumer summary came from: a synthesized index into LambdaConfigurations/QueueConfigurations/TopicConfigurations, or the SAM event name. */
  notification: z.string().optional(),
  /** S3 event types a bucket notification matches, e.g. ["s3:ObjectCreated:*"]. A LambdaConfiguration/QueueConfiguration/TopicConfiguration's Event gives one; SAM's Events on a Type: S3 event source can list several. */
  events: z.array(z.string()).optional(),
  /** CFN logical id of the SNS topic an S3 TopicConfiguration notifies, recorded on its own bucket-channelled consumer since an SNS topic isn't a deployableUnit. */
  topic: z.string().optional(),
  /** SAM event name the subscription was declared under. */
  eventName: z.string().optional(),
  /**
   * How far an EventPattern, an SNS FilterPolicy, or an S3 notification
   * Filter reduced; see the CFN reader. "pattern" is an EventBridge rule
   * with no literal detail-type list, which `eventPattern` matches.
   */
  patternResolution: z
    .enum(["exact", "pattern", "schedule", "unresolvable"])
    .optional(),
  /**
   * What an EventBridge rule's EventPattern says about source and
   * detail-type. A field left out matches every value. A field written
   * as something other than a list of strings, such as a prefix filter,
   * is listed in `unsettled`, and a send can only possibly match it.
   */
  eventPattern: z
    .object({
      detailTypes: z.array(z.string()).optional(),
      sources: z.array(z.string()).optional(),
      unsettled: z.array(z.enum(["detail-type", "source"])).optional(),
      /**
       * The pattern also filters on a field a send does not state, such
       * as `detail`, so a send can only possibly match it.
       */
      filtersOtherFields: z.boolean().optional(),
      /**
       * A source starts with `aws.`, which only AWS services can send,
       * so events reach the rule with nothing in code sending them.
       */
      emittedByAws: z.boolean().optional(),
    })
    .optional(),
  /**
   * How to read the wildcards in this handler's channel. Only a handler
   * whose channel has one records it. With `transportUnknown`, the rules
   * are those of every broker the project may use, and a send that one of
   * them matches can only possibly reach the handler.
   */
  wildcards: z
    .object({
      rules: z.array(WildcardRuleSchema),
      transportUnknown: z.boolean().optional(),
    })
    .optional(),
  /**
   * Set on a summary the template declares to move messages from one
   * resource to another, such as a queue's redrive policy or a rule's
   * queue target. Its send effect says where the messages go, and its
   * binding, when it has one, is the channel it takes them from.
   */
  wiring: z
    .enum([
      "redrive",
      "deadLetter",
      "destination",
      "ruleTarget",
      "subscription",
      "notification",
      "pipe",
      "schedule",
      "alarm",
    ])
    .optional(),
  /** Present when unresolvable: what stopped the reduction. */
  unresolvableReason: z.string().optional(),
  /**
   * Whether a scheduled rule deploys switched on, when the manifest
   * says. A rule deployed disabled invokes nothing until someone turns
   * it on, so a consumer with `false` here is wired but idle. Absent
   * means the manifest did not say, and the platform default is on.
   */
  enabled: z.boolean().optional(),
  /**
   * "aws_sqs" when an SNS subscription delivers through a queue instead
   * of invoking the function directly, as SAM's SqsSubscription does.
   * The `queue` field then gives the queue, or "<sam-managed>" for the
   * one SAM creates outside the template.
   */
  deliveredThrough: z.literal("aws_sqs").optional(),
  /** Whether a declared queue is FIFO. */
  fifoQueue: z.boolean().optional(),
  /** Whether a declared SNS topic is FIFO. */
  fifoTopic: z.boolean().optional(),
  /** Physical QueueName, TopicName, or BucketName when the template sets one. */
  physicalName: z.string().optional(),
});

export type MessageBusMetadata = z.infer<typeof MessageBusMetadataSchema>;

/**
 * A metadata bag with the message-bus namespace set. Writes are
 * strict: a field the schema does not declare throws here, next to its
 * cause. Reads stay lenient so older artifacts keep reading.
 */
export function withMessageBusMetadata(
  metadata: Record<string, unknown> | undefined,
  value: MessageBusMetadata,
): Record<string, unknown> {
  return {
    ...(metadata ?? {}),
    messageBus: strictly(MessageBusMetadataSchema).parse(value),
  };
}

/**
 * The fields of the namespace that parse, or undefined when the entry
 * is absent or is not an object. Validating one field at a time means
 * a single bad field never takes its siblings down with it.
 */
function readNamespace<Shape extends z.ZodRawShape>(
  schema: z.ZodObject<Shape>,
  raw: unknown,
): z.infer<z.ZodObject<Shape>> | undefined {
  if (typeof raw !== "object" || raw === null) {
    return undefined;
  }
  const entries = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(schema.shape)) {
    const parsed = (field as z.ZodTypeAny).safeParse(entries[key]);
    if (parsed.success && parsed.data !== undefined) {
      out[key] = parsed.data;
    }
  }
  return out as z.infer<z.ZodObject<Shape>>;
}

/** The summary's message-bus namespace, or undefined when absent or not an object. */
export function readMessageBusMetadata(
  summary: BehavioralSummary,
): MessageBusMetadata | undefined {
  return readNamespace(MessageBusMetadataSchema, summary.metadata?.messageBus);
}

export const MountMetadataSchema = z.object({
  /**
   * How many mounts serve the declaration this boundary came from.
   * Every sibling records the same count, so a reader counting
   * declarations divides by it and a reader counting routes does not.
   */
  siblings: z.number(),
  /** The mount prefix this boundary took, which tells the siblings apart. */
  prefix: z.string(),
});

export type MountMetadata = z.infer<typeof MountMetadataSchema>;

/**
 * One route declaration served under several mounts emits one boundary
 * per mount, and each records this so nothing reads the siblings as
 * separate declarations.
 */
export function withMountMetadata(
  metadata: Record<string, unknown> | undefined,
  value: MountMetadata,
): Record<string, unknown> {
  return {
    ...(metadata ?? {}),
    mount: strictly(MountMetadataSchema).parse(value),
  };
}

export function readMountMetadata(
  summary: BehavioralSummary,
): MountMetadata | undefined {
  return readNamespace(MountMetadataSchema, summary.metadata?.mount);
}

const UnreadWrapperSchema = z.object({
  /** What the code calls it, `requireKey`. */
  callee: z.string(),
  /** What the framework calls one, "guard". */
  kind: z.string(),
  /** When it runs. `inside` is for one that the unit's own code hands the request to. */
  runs: z.enum(["before", "around", "onThrow", "inside"]),
  /** Why it may send more than its summary has, for one suss read in part. */
  because: z.string().optional(),
});

const WrapperReferenceSchema = z.object({
  /** The file the wrapper is declared in, where its own summary is. */
  file: z.string(),
  /** The name that summary goes by in that file. */
  name: z.string(),
  /**
   * The line that summary starts on, set when the name alone does not
   * pick it out of the file. An inline function passed at its
   * registration is named after the registering method, and one file
   * can register several.
   */
  line: z.number().optional(),
  /**
   * True when the framework invokes the wrapper only for a request that
   * ended by throwing, which is how an error handler is called.
   */
  onThrow: z.boolean().optional(),
  /** For an error handler, the exception classes it is registered for. */
  ...CaughtClassesSchema.shape,
  /**
   * For an error handler registered for a status, the status, and the
   * field of the error the framework compares it with. The handler gets
   * the errors of the classes in `catches` that have it, and is tried
   * before the handlers registered for a class.
   */
  catchesStatus: z
    .object({ status: z.number().int(), field: z.string() })
    .optional(),
  /**
   * For an error handler, true when the framework hands an exception to
   * the handler registered for the class nearest it in its ancestry, as
   * Starlette and Flask do. Otherwise the route's handlers are tried in
   * the order it lists them.
   */
  picksNearestClass: z.literal(true).optional(),
  /**
   * For a wrapper the framework runs outside its error handling, as
   * Starlette runs middleware, the classes whose error handlers still get
   * what the wrapper raises. No other handler gets it, and the framework
   * doesn't send the status it has for the exception.
   */
  outsideErrorHandlers: z.object({ exceptFor: z.array(z.string()) }).optional(),
  /**
   * The path pattern the registration narrowed the wrapper to, if any,
   * under whatever prefix its router was mounted at, so it reads in the
   * same terms as the paths of the routes it covers.
   */
  scope: z.string().optional(),
  /**
   * Why the wrapper may not run for this unit, when it may not: a router
   * mounted in two places where only one of them registers it. The
   * outcomes it adds are low confidence with this reason, and so is what
   * an error handler sends for its throw.
   */
  mayNotRun: z.string().optional(),
  /**
   * True when `file` is the project's and suss couldn't follow it to the
   * function the framework runs, so nothing says what the wrapper sends.
   */
  unresolved: z.literal(true).optional(),
  /**
   * What the registration tests on each request before it runs the
   * wrapper. All of them have to be true, and then the wrapper runs for
   * certain. Composition puts them in front of the conditions of each
   * outcome the wrapper adds. A test the unit's own registration settles
   * isn't listed, and a wrapper it rules out isn't one of the unit's.
   */
  conditions: z.array(PredicateSchema).optional(),
  /**
   * What a library's own wrapper sends, from its pack. The run has no
   * summary for one, so without this its outcomes are unread.
   */
  library: LibraryOutcomesSchema.optional(),
  /**
   * The parts of the request whose values go through the wrapper, for
   * one that runs on a handler's parameters. What it refuses, it refuses
   * because of one of them.
   */
  checkedInputs: RefusedInputsSchema.optional(),
  /** Set when suss couldn't read all that the wrapper does. The unit then has a gap for it. */
  unread: UnreadWrapperSchema.optional(),
});

/**
 * What one helper tests on a path of a unit that passed its response to
 * it. `conditions` repeats the tests, since composition and a pairing
 * can add to a path's own list or take from it, and a place in it moves.
 */
const HelperTestsSchema = z.object({
  from: WrapperReferenceSchema,
  conditions: z.array(PredicateSchema),
});

export type HelperTests = z.infer<typeof HelperTestsSchema>;

export const WrapperMetadataSchema = z.object({
  /** Every wrapper registered on the routable this unit was registered on. Set on a summary. */
  applied: z.array(WrapperReferenceSchema).optional(),
  /**
   * Set on a transition whose conditions include tests that a helper
   * makes. A condition the unit tests as well isn't listed.
   */
  tested: z.array(HelperTestsSchema).optional(),
  /**
   * Set on a transition that composition added: the wrapper whose body
   * produced this outcome. A transition from the unit's own body has
   * none, which is how a reader tells the two apart.
   */
  from: WrapperReferenceSchema.optional(),
  /**
   * Set when the run could not tell whether a handler catches the throw
   * first, so the outcome may never happen. Beside `from` it is the error
   * handler that sent this outcome; without `from` it is a handler
   * written around the raise or the call that leads to it.
   */
  catchUncertain: z.boolean().optional(),
  /**
   * Set on a throw that an error handler on the route surely catches.
   * The caller gets that handler's response, which composition added
   * beside the throw, and never the throw itself. Also set on a throw of
   * what a catch caught, where composition already added what the calls
   * in its `try` raise, each at its call.
   */
  caught: z.boolean().optional(),
  /**
   * Set on a summary whose throws leave it as a rejected promise, where
   * the framework may not hand a rejection to the error handlers, as
   * Express 4 does not for an async route, or where a wrapper the function
   * is passed through may catch it first. With "no" its throws stay
   * throws, and with "maybe" they compose as they would otherwise. What
   * comes of them is low confidence with the reason either way.
   */
  rejections: z
    .object({ reachHandlers: z.enum(["no", "maybe"]), reason: z.string() })
    .optional(),
  /**
   * Set on a throw that a `catch` passes to the framework's continuation,
   * `next(err)`, rather than throwing. It reaches the error handlers
   * whatever the framework does with a rejection.
   */
  handedOn: z.literal(true).optional(),
  /**
   * Set on an outcome of a function that runs in front of many routes,
   * when the function tests the request's path before it: that test, as
   * the source writes it. On any one route the outcome may never happen,
   * so composition adds it there at low confidence.
   */
  testsRequestPath: z.string().optional(),
});

export type WrapperMetadata = z.infer<typeof WrapperMetadataSchema>;

export type RejectionReach = NonNullable<WrapperMetadata["rejections"]>;

/** One wrapper as the unit it runs around refers to it. */
export type WrapperReference = z.infer<typeof WrapperReferenceSchema>;

/** What suss knows of a wrapper it couldn't read all of. */
export type UnreadWrapper = z.infer<typeof UnreadWrapperSchema>;

/**
 * A handler's wire behavior includes more than its own body.
 * Middleware, error handlers and validation hooks produce responses for
 * it without appearing in it, so a unit records which ones run around
 * it, and each outcome one of them contributed records which one.
 *
 * An `applied` entry points at the wrapper's own summary, as
 * `sourceDocument` points at a schema. The wrapper's behavior is in
 * that summary's transitions.
 */
export function withWrapperMetadata(
  metadata: Record<string, unknown> | undefined,
  value: WrapperMetadata,
): Record<string, unknown> {
  return {
    ...(metadata ?? {}),
    wrappers: strictly(WrapperMetadataSchema).parse(value),
  };
}

/**
 * The metadata with the list of wrappers around a unit replaced, and
 * everything else the unit records about its wrappers, such as what
 * becomes of its rejections, kept.
 */
export function withAppliedWrappers(
  metadata: Record<string, unknown> | undefined,
  applied: WrapperReference[],
): Record<string, unknown> {
  return withWrapperMetadata(metadata, {
    ...readNamespace(WrapperMetadataSchema, metadata?.wrappers),
    applied,
  });
}

/**
 * The wrappers namespace on a summary or one of its transitions.
 * `applied` is set on the summary and `from` on the transition, and
 * both have a `metadata` bag of the same kind, so one reader covers
 * both.
 */
export function readWrapperMetadata(
  carrier: BehavioralSummary | Transition,
): WrapperMetadata | undefined {
  return readNamespace(WrapperMetadataSchema, carrier.metadata?.wrappers);
}

const EnvVarSourceSchema = z.enum(["template", "globals", "platform"]);

/**
 * Where a variable in a runtime's environment comes from: the
 * resource's own Environment block, a SAM Globals section the whole
 * document shares, or the platform the runtime runs on.
 */
export type EnvVarSource = z.infer<typeof EnvVarSourceSchema>;

/**
 * What the runtime-config contract reader records beside a summary's
 * binding: every environment variable the deployed process sees, where
 * each one came from, and which CFN resource an env var's value
 * resolves to when the template wires it to one.
 */
export const RuntimeContractMetadataSchema = z.object({
  /** Every env var the process sees, including ones the platform injects. */
  envVars: z.array(z.string()).optional(),
  /**
   * Per-var provenance: the resource's own Environment block
   * ("template"), a SAM Globals section every function in the document
   * inherits ("globals"), or the platform the runtime runs on
   * ("platform"). The pairing checker uses this so a platform-injected
   * var never fires an unused warning, and so a document-level default
   * is judged once for the document rather than function by function.
   * When this map is absent, every var is treated as declared by the
   * resource.
   */
  envVarSources: z.record(z.string(), EnvVarSourceSchema).optional(),
  /**
   * The CFN logical id an env var's value resolves to, when the
   * template sets it with a Ref or GetAtt. Bridges an env-var-named
   * channel (what code reads) to the resource-named channel (what a
   * provider summary declares), so cross-resource pairing can chain
   * through it.
   */
  envVarTargets: z
    .record(
      z.string(),
      z.object({ kind: z.literal("ref"), logicalId: z.string() }),
    )
    .optional(),
  /**
   * What an env var is set to, for the vars the manifest writes out as
   * plain text. A storage access whose container is the variable rather
   * than the name (`TableName: env.EDITION_TABLE`) reaches the table
   * through this, so it pairs with whatever declares that table. Absent
   * for a value the manifest does not state, a secret above all.
   */
  envVarValues: z.record(z.string(), z.string()).optional(),
  /**
   * Language runtime the manifest declares for the unit, verbatim:
   * a SAM `Runtime` or a serverless.yml `runtime`, e.g. "nodejs20.x"
   * or "python3.12". Absent when the manifest does not say.
   */
  runtime: z.string().optional(),
  /**
   * The function has Lambda layers, whose code suss doesn't read. A
   * layer can read any variable the function gets, so the pairing
   * checker lowers the confidence of an unused one.
   */
  hasLayers: z.boolean().optional(),
  /**
   * The function the platform calls, verbatim: a Lambda `handler`, a
   * Cloud Functions `entry_point`. `codeScope.entry` is the file this
   * resolves to. This field keeps what the configuration wrote, which is
   * all a reader can be shown when nothing resolved.
   */
  entryPoint: z.string().optional(),
  /**
   * The image a container unit runs, verbatim. A container states no
   * handler, so this is the only thing the deployment says about which
   * code it is, and an image built elsewhere leaves the unit with no
   * code in this repository at all.
   */
  image: z.string().optional(),
});

export type RuntimeContractMetadata = z.infer<
  typeof RuntimeContractMetadataSchema
>;

/**
 * A metadata bag with the runtime-contract namespace set. Writes are
 * strict: a field the schema does not declare throws here, next to its
 * cause. Reads stay lenient so older artifacts keep reading.
 */
export function withRuntimeContractMetadata(
  metadata: Record<string, unknown> | undefined,
  value: RuntimeContractMetadata,
): Record<string, unknown> {
  return {
    ...(metadata ?? {}),
    runtimeContract: strictly(RuntimeContractMetadataSchema).parse(value),
  };
}

/** The summary's runtime-contract namespace, or undefined when absent or not an object. */
export function readRuntimeContractMetadata(
  summary: BehavioralSummary,
): RuntimeContractMetadata | undefined {
  return readNamespace(
    RuntimeContractMetadataSchema,
    summary.metadata?.runtimeContract,
  );
}

/**
 * The variables a runtime's template sets, each with the logical id of
 * the parameter or resource its value comes from, when the template
 * wires it to one. The ones the platform sets are left out, since no
 * edit to the template changes them.
 */
export function declaredEnvVars(
  summary: BehavioralSummary,
): Map<string, string | undefined> {
  const contract = readRuntimeContractMetadata(summary);
  const sources = contract?.envVarSources ?? {};
  const targets = contract?.envVarTargets ?? {};
  return new Map(
    (contract?.envVars ?? [])
      .filter((name) => sources[name] !== "platform")
      .map((name) => [name, targets[name]?.logicalId]),
  );
}

/**
 * One condition a listener rule's (or a listener's own default action's)
 * match tests: a CFN condition `Field` (`path-pattern`, `host-header`,
 * `http-request-method`, `http-header`, `query-string`, `source-ip`, or
 * null when the template gives none) and the values it lists, ORed
 * within the field. `evaluated` is true only for `path-pattern` and
 * `host-header` in v0; every other field is still recorded as data,
 * without ever being treated as admitting a request, so a later
 * matching pass has something to widen into rather than a silent gap.
 */
const RoutingMatchConditionSchema = z.object({
  field: z.string().nullable(),
  values: z.array(z.string()),
  evaluated: z.boolean(),
});

/**
 * A non-forward action's response. A fixed-response action gives a
 * status, a content type and a body. Other non-forward actions, such as
 * a redirect, still produce a record, with `type` set to the action's
 * CFN type string and no other fields, since v0 does not read them.
 * `type` is null when the template declares no action at all.
 */
const RoutingResponseSchema = z.object({
  type: z.string().nullable(),
  statusCode: z.number().optional(),
  contentType: z.string().optional(),
  body: z.string().optional(),
});

/**
 * A reference the template makes that the CFN reader could not resolve
 * to a declared resource of the expected kind: the value as written (or
 * its JSON when it is not a plain string), and why resolution stopped.
 * It is recorded instead of dropped, so an edge with nothing behind it
 * is reported as a fact about the template.
 */
const UnresolvedRoutingRefSchema = z.object({
  reference: z.string(),
  reason: z.string(),
});

/**
 * What the ALB flow contract reader records beside a summary's
 * identity: one routing edge per summary. `edge` gives the kind:
 *
 *   routesTo   a listener rule or forward default action, and the
 *              target group its match forwards to.
 *   answers    a non-forward action, and the response a matched path
 *              (or an unmatched one, for a listener default) gets.
 *   fronts     a target group, and the resource that backs it.
 *   belongsTo  a listener, and the load balancer it belongs to. A
 *              `fronts` edge can end at another balancer (an NLB in
 *              front of an ALB), and a walk continues into that
 *              balancer's listeners through this edge.
 */
export const RoutingMetadataSchema = z.object({
  edge: z.enum(["routesTo", "answers", "fronts", "belongsTo"]),
  /** routesTo / answers: CFN logical id of the listener the match belongs to. belongsTo: the listener this record describes. */
  router: z.string().nullable().optional(),
  unresolvedRouter: UnresolvedRoutingRefSchema.optional(),
  /**
   * routesTo: CFN logical id of the forwarded-to target group. fronts:
   * CFN logical id of the target group this record describes (always
   * resolved, since it is the resource the reader is walking).
   */
  target: z.string().nullable().optional(),
  unresolvedTarget: UnresolvedRoutingRefSchema.optional(),
  /**
   * routesTo / answers: identifies the match record this edge belongs
   * to, a rule's own logical id, or `${listenerId}#default` for a
   * listener's own action. Several routesTo rows share one matchId when
   * a weighted forward action lists more than one target group.
   */
  matchId: z.string().optional(),
  /** routesTo / answers: the rule's Priority. Absent for a listener's own default action, which CFN gives no priority. */
  priority: z.number().optional(),
  /** routesTo / answers: every condition field the rule declares. Empty when the rule (or the listener default) declares none. */
  conditions: z.array(RoutingMatchConditionSchema).optional(),
  /**
   * routesTo / answers: the condition language the match's conditions
   * are written in ("alb"), so a reachability pass can pass the record
   * to the matcher for that language. The languages disagree in corners
   * (an ALB `*` crosses `/`, and Express changed its own rules across
   * majors), so no matcher may evaluate a record outside its language.
   * A match whose language has no matcher is reachable-unknown, and is
   * never admitted or refused.
   */
  matchLanguage: z.string().optional(),
  /** routesTo: this target's share of a weighted ForwardConfig, when the action lists more than one target group. */
  weight: z.number().optional(),
  /** answers: the non-forward action's own response. */
  response: RoutingResponseSchema.optional(),
  /**
   * fronts: the resource backing the target group, an ECS container's
   * or a Lambda function's `instanceName`, or another load balancer's
   * logical id when a target group fronts one directly (an NLB in
   * front of an ALB). belongsTo: the load balancer the listener
   * belongs to. Written the same way the resource's own summary
   * identifies it, so a later join finds it by string equality.
   */
  resource: z.string().nullable().optional(),
  unresolvedResource: UnresolvedRoutingRefSchema.optional(),
});

export type RoutingMetadata = z.infer<typeof RoutingMetadataSchema>;

/**
 * A metadata bag with the routing namespace set. Writes are strict: a
 * field the schema does not declare throws here, next to its cause.
 * Reads stay lenient so older artifacts keep reading.
 */
export function withRoutingMetadata(
  metadata: Record<string, unknown> | undefined,
  value: RoutingMetadata,
): Record<string, unknown> {
  return {
    ...(metadata ?? {}),
    routing: strictly(RoutingMetadataSchema).parse(value),
  };
}

/** The summary's routing namespace, or undefined when absent or not an object. */
export function readRoutingMetadata(
  summary: BehavioralSummary,
): RoutingMetadata | undefined {
  return readNamespace(RoutingMetadataSchema, summary.metadata?.routing);
}

const GraphqlContractProvenanceSchema = z.enum(["derived", "independent"]);

/**
 * "derived": the contract and this summary's transitions come from the
 * same source (an SDL field driving both), so comparing them against
 * each other would be tautological. "independent": a separate
 * statement, such as a server-side framework's own type declarations
 * against an SDL, which is useful to compare.
 */
export type GraphqlContractProvenance = z.infer<
  typeof GraphqlContractProvenanceSchema
>;

/**
 * A resolver field's declared shape, as one source states it: a return
 * type, its arguments, and the error types it may throw. Two sources
 * that describe the same `Type.field` boundary each have one of these,
 * and the checker compares them.
 */
const GraphqlDeclaredContractSchema = z.object({
  /** Declared return shape for this resolver field. */
  returnType: TypeShapeSchema,
  /**
   * Declared arguments. Order matters when contract sources disagree,
   * since some frameworks make argument order part of the resolver's
   * identity (NestJS decorators) though GraphQL args have names.
   */
  args: z.array(
    z.object({
      name: z.string(),
      type: TypeShapeSchema,
      required: z.boolean(),
    }),
  ),
  /**
   * Error variants the resolver may throw. Most contracts do not list
   * these, so absent means the source does not say whether there are
   * any.
   */
  errorTypes: z.array(z.string()).optional(),
  /**
   * Defaults to "independent" when a source does not say. A spurious
   * agreement finding is cheaper to investigate than a missed one.
   */
  provenance: GraphqlContractProvenanceSchema.default("independent"),
  /** Framework / source tag the producing pack records. */
  framework: z.string().optional(),
});

export type GraphqlDeclaredContract = z.infer<
  typeof GraphqlDeclaredContractSchema
>;

/**
 * What a GraphQL contract reader records beside a summary's binding:
 * which root field a resolver or operation is for, the contract another
 * source can compare against, the operation document a consumer sent
 * (or the schema SDL behind a resolver), and how much of it the reader
 * could resolve.
 */
export const GraphqlMetadataSchema = z.object({
  /** Root type a resolver's field hangs off. */
  rootType: z.enum(["Query", "Mutation", "Subscription"]).optional(),
  /** Field name on the root type. */
  fieldName: z.string().optional(),
  /**
   * Declared contract for this resolver field, derived from an SDL or a
   * framework's own type declarations. `checkGraphqlContractAgreement`
   * pairs it against any other source declaring a contract for the
   * same boundary.
   */
  declaredContract: GraphqlDeclaredContractSchema.optional(),
  /**
   * The schema SDL, on the summary that represents the schema document
   * and not on each resolver the document declares. The checker's
   * pairing pass finds it from a resolver through the document label
   * they share, and walks the consumer operation's nested selections
   * against the resolver's return type.
   *
   * A reader that has no document summary to put it on may still write
   * it beside a resolver, and the pairing pass reads that too.
   */
  schemaSdl: z.string().optional(),
  /**
   * Raw operation document text a consumer sent: a `.graphql` file's
   * contents, or the inner text of a `gql`-tagged template. Absent
   * when the document body wasn't statically readable.
   */
  document: z.string().optional(),
  /**
   * Fragment spreads a document reader could not resolve against its
   * read set. Their selections are missing from `document`, left as
   * an unexpanded spread so the document still parses.
   */
  unresolvedFragments: z.array(z.string()).optional(),
  /**
   * Spreads whose name the project defines more than once, with
   * different bodies. A document a build step assembles takes the
   * definition of a spread from elsewhere in the project, and with two
   * candidates the reader cannot say which one the build picks, so it
   * uses neither. Written beside `unresolvedFragments`, which lists
   * them too.
   */
  ambiguousFragments: z.array(z.string()).optional(),
  /**
   * Whether the project's client constructions install a fragment
   * registry, the one runtime mechanism that can supply a definition
   * for a spread the shipped document lacks. "absent" means every
   * construction was read and none installs one, so a dangling spread
   * throws when the query runs. "configured" means at least one does.
   * "unknown" means a construction could not be read, or none was
   * found. Written only beside `unresolvedFragments`, the gap it
   * settles.
   */
  fragmentRegistry: z.enum(["configured", "absent", "unknown"]).optional(),
  /**
   * Set when a consumer's document reference was recognized, such as an
   * imported `TypedDocumentNode`, but its body could not be read
   * statically. The boundary is still recorded, and this field says why
   * the body could not be read.
   */
  unresolvedDocument: z
    .object({ reference: z.string(), reason: z.string() })
    .optional(),
  /**
   * The client a consumer operation goes through, read from the
   * project's client construction. `uri` when the construction wrote
   * a string literal; `uriRef` is the written expression (an env var
   * read, a config access) when the value is computed, a symbolic
   * reference a config binding can ground later. Absent when the
   * project constructs no client the packs describe, or more than one
   * distinct client and the operation cannot be attributed to one.
   */
  client: z
    .object({
      uri: z.string().nullable(),
      uriRef: z.string().nullable(),
      /**
       * The provider workspace this client is bound to, from the
       * pack's per-project config. The pairing pass keeps only the
       * matched resolvers from this workspace when it is set.
       */
      workspace: z.string().optional(),
      /** True when the operation's own call passes this client. */
      chosenAtCall: z.boolean().optional(),
    })
    .optional(),
  /** Why suss could not tell which service the operation's client talks to; the pairing pass leaves it unpaired. */
  unresolvedClient: z
    .object({
      reference: z.string(),
      reason: z.string(),
      /** Set when the project asked for such operations to pair with every match instead. */
      pairWithAll: z.boolean().optional(),
    })
    .optional(),
});

export type GraphqlMetadata = z.infer<typeof GraphqlMetadataSchema>;

/**
 * A metadata bag with the graphql namespace set. Writes are strict: a
 * field the schema does not declare throws here, next to its cause.
 * Reads stay lenient so older artifacts keep reading.
 */
export function withGraphqlMetadata(
  metadata: Record<string, unknown> | undefined,
  value: GraphqlMetadata,
): Record<string, unknown> {
  return {
    ...(metadata ?? {}),
    graphql: strictly(GraphqlMetadataSchema).parse(value),
  };
}

/** The summary's graphql namespace, or undefined when absent or not an object. */
export function readGraphqlMetadata(
  summary: BehavioralSummary,
): GraphqlMetadata | undefined {
  return readNamespace(GraphqlMetadataSchema, summary.metadata?.graphql);
}

/**
 * The document a summary was read out of.
 *
 * One document declares many boundaries and states things all of them
 * rely on: a GraphQL schema's type definitions, an OpenAPI document's
 * `components.schemas`. Those belong to the document, so a reader puts
 * them on a summary that represents the document and gives every
 * summary from that document the same label. A checker that needs them
 * goes from a boundary to its document and reads them once.
 *
 * The label is the one the reader records on `location.file`, so
 * `parseDocumentLabel` reads it the same way in both places.
 */
export const SourceDocumentMetadataSchema = z.object({
  label: z.string(),
  /**
   * The package below the top of the repository that the document is in.
   * Absent at the top, in a folder no package contains, and for a
   * document fetched from a URL.
   */
  service: z
    .object({
      /** The package's folder, measured from the folder the label is. */
      folder: z.string(),
      /** What the package's code summaries give as their workspace, when its language has one. */
      workspace: z.string().optional(),
    })
    .optional(),
});

export type SourceDocumentMetadata = z.infer<
  typeof SourceDocumentMetadataSchema
>;

/** A metadata bag saying which document its summary was read out of. */
export function withSourceDocumentMetadata(
  metadata: Record<string, unknown> | undefined,
  value: SourceDocumentMetadata,
): Record<string, unknown> {
  return {
    ...(metadata ?? {}),
    sourceDocument: strictly(SourceDocumentMetadataSchema).parse(value),
  };
}

/** The document namespace, or undefined when absent or not an object. */
export function readSourceDocumentMetadata(
  summary: BehavioralSummary,
): SourceDocumentMetadata | undefined {
  const read = readNamespace(
    SourceDocumentMetadataSchema,
    summary.metadata?.sourceDocument,
  );
  return read?.label === undefined ? undefined : read;
}

const HttpContractProvenanceSchema = z.enum(["derived", "independent"]);

/**
 * "derived": the contract comes from the same source that drives this
 * summary's `transitions[]`. An OpenAPI stub's contract and its
 * transitions both come from the same operation's `responses` block,
 * so comparing them against each other is tautological.
 * "independent": a separate statement, such as CFN `MethodResponses`
 * against an integration-derived transition, or a ts-rest router
 * declaration against its handler, which is useful to compare.
 *
 * Defaults to "independent" when a writer does not say. A spurious
 * finding someone can look into is better than a missed one.
 */
export type HttpContractProvenance = z.infer<
  typeof HttpContractProvenanceSchema
>;

/**
 * A declared response contract for one HTTP boundary: the status codes
 * a source promises and, where the source states it, each one's body
 * shape. Two sources that describe the same boundary each have one of
 * these, and the checker compares them.
 */
const HttpDeclaredContractSchema = z.object({
  /** Framework / source tag the producing pack records. */
  framework: z.string().optional(),
  responses: z.array(
    z.object({
      statusCode: z.number(),
      /** Response body shape, when the source declares one. */
      body: TypeShapeSchema.nullish(),
    }),
  ),
  /**
   * Responses a source declares by class rather than by one code, the
   * way OpenAPI writes "4XX". Such an entry promises some status
   * between `min` and `max`, without saying which, so a consumer branch
   * on any member agrees with the contract.
   */
  responseRanges: z
    .array(
      z.object({
        min: z.number(),
        max: z.number(),
        /** The spelling in the source ("2XX", "4xx"), for messages. */
        spec: z.string(),
        body: TypeShapeSchema.nullish(),
      }),
    )
    .optional(),
  /**
   * A catch-all response for every status the entries above leave out,
   * the way OpenAPI writes `default`. Its presence means no consumer
   * status is undeclared.
   */
  defaultResponse: z.object({ body: TypeShapeSchema.nullish() }).optional(),
  /** Concrete hosts the contract document lists under `servers` or Swagger 2.0 `host`, lowercased. */
  servers: z.array(z.string()).optional(),
  provenance: HttpContractProvenanceSchema.default("independent"),
});

export type HttpDeclaredContract = z.infer<typeof HttpDeclaredContractSchema>;

/**
 * A pointer from a declared route to the code that implements it, such
 * as a SAM Lambda proxy integration's `Handler`. The fields are generic
 * to any manifest, so a checker can later match the declared route to
 * the extracted handler summary with the same REST binding.
 */
const HttpHandlerPointerSchema = z.object({
  /** Raw handler reference, e.g. "src/handlers/confirmToken.handler". */
  handler: z.string(),
  /** Module-path portion (before the final dot). */
  modulePath: z.string(),
  /** Name of the exported symbol the handler refers to. */
  exportName: z.string(),
  /** Base directory the module path resolves against (SAM CodeUri). */
  codeUri: z.string().optional(),
  /** Logical id of the function resource that declared the handler. */
  functionLogicalId: z.string().optional(),
});

/**
 * Where a handler that several routes share reads which of them the
 * request matched, as a Lambda with several events does. Each place is
 * the parameter's role and the path below it.
 */
const RequestRouteReadsSchema = z.object({
  /** The route's method and path in one text, `POST /orders/{id}`. */
  key: z.array(z.array(z.string())).optional(),
  /** The route's path as it is declared, `/orders/{id}`. */
  template: z.array(z.array(z.string())).optional(),
  /** The path the request used, `/orders/7`, which may have a stage in front of it. */
  path: z.array(z.array(z.string())).optional(),
});

export type RequestRouteReads = z.infer<typeof RequestRouteReadsSchema>;

/**
 * What an HTTP contract reader records beside a summary's binding: the
 * declared response contract, the accessors a consumer's response
 * wrapper uses to reach the body and the status code, a pointer to the
 * code that implements a declared route, and the status-code range a
 * range response ("2XX", "4XX", and so on) covers.
 *
 * Every field but `statusRange` lives on a summary's own metadata.
 * `statusRange` lives on the transition it describes instead. A range
 * belongs to one response, not to the boundary as a whole, and the IR's
 * `statusCode` field only records a literal value or nothing at all.
 */
export const HttpMetadataSchema = z.object({
  /**
   * The contract this summary's own transitions should be checked
   * against, or, for a summary a contract reader produces with no
   * handler body behind it, the contract itself.
   * `checkContractConsistency` and `checkContractAgreement` pair it
   * against another source describing the same boundary.
   */
  declaredContract: HttpDeclaredContractSchema.optional(),
  /**
   * Names of pack-declared response properties whose semantics is
   * `body`: `["data"]` for axios, `["body","json","text"]` for fetch.
   * Lets the checker unwrap a consumer's expected shape without knowing
   * each pack. Falls back to `["body"]` when absent.
   */
  bodyAccessors: z.array(z.string()).optional(),
  /**
   * Names of pack-declared response properties whose semantics is
   * `statusCode`: fetch and axios both use `status`. Falls back to
   * `["status", "statusCode"]` when absent.
   */
  statusAccessors: z.array(z.string()).optional(),
  /**
   * Names of pack-declared response properties whose semantics is
   * `statusRange`: `["ok"]` for fetch, and nothing for axios, which has
   * no success flag. A consumer guarding on one of these handles the
   * whole 2xx class rather than one status. Falls back to `["ok"]` when
   * absent.
   */
  successAccessors: z.array(z.string()).optional(),
  /**
   * How the consumer's client hands back a response the server refused.
   * `"response"` is fetch, where the caller reads the status. `"exception"`
   * is axios and ky, where every non-2xx reaches the caller through a
   * `catch` and no status guard can be written. Falls back to
   * `"response"` when absent.
   */
  failureDelivery: z.enum(["response", "exception"]).optional(),
  /**
   * True when the client's failure rule could not be reduced to always
   * returning or always throwing, such as axios with
   * `validateStatus: (s) => s < 500`. Kept as a separate optional flag
   * beside `failureDelivery: "exception"` so older readers that only
   * recognize `"response" | "exception"` keep `"exception"` instead of
   * dropping the field and falling back to `"response"`.
   */
  failureDeliveryUncertain: z.boolean().optional(),
  /**
   * What the consumer's client does with a redirect. `"followed"` is
   * fetch and axios, where the caller only sees the response at the end
   * of the chain. `"response"` is httpx and Faraday, where the 3xx comes
   * back to the caller. Falls back to `"response"` when absent.
   */
  redirectDelivery: z.enum(["followed", "response"]).optional(),
  /**
   * True when part of the client's URL comes from a value that did not
   * read and the binding's path does not show it. Either the URL took a
   * fallback's default over that value, as
   * `${process.env.API_URL ?? ""}/orders` does, or the client was built
   * on a base URL suss left out of the path, as
   * `axios.create({ baseURL: process.env.API_URL })` is. The deployment
   * may send the call somewhere else.
   */
  urlPartUnread: z.boolean().optional(),
  /**
   * True when the route's path may be missing a prefix, or have the
   * wrong one. The summary's confidence is low then, and its reason says
   * why. A call that ends in this path may be a call to this route.
   */
  pathUncertain: z.boolean().optional(),
  /**
   * Set when suss couldn't read a part of the path, with why. `fits`
   * lists the paths the whole one fits, with `{path*}` where the part is
   * missing: `/admin/{path*}` for a route on a router at `/admin`, and
   * `/{path*}/orders` for one whose prefix is missing. Without `fits` the
   * route may be at any path. A route with an unread value in its path
   * keeps the path, `/v{version}/orders`, and `fits` has the ones it may
   * have when that value contains a slash. So does a client with an
   * environment variable in its path.
   */
  unreadPath: z
    .object({ why: z.string(), fits: z.array(z.string()).optional() })
    .optional(),
  /**
   * True when a path of this client returns the response its request
   * produced, as it came back, so its caller and not this unit handles
   * the status. A generated SDK function, `return client.get({ url })`,
   * is one. Absent says nothing, since the checker still reads the
   * returned type's name for a summary written without it.
   */
  handsResponseToCaller: z.boolean().optional(),
  /**
   * Statuses the handler's own code lists as responses it may send,
   * whether or not a path read here produces them: FastAPI's
   * `responses=` on the route, its router, or a mount above it. A
   * document generated from the same code lists them for that reason
   * alone, so the document check does not ask a path to produce them.
   */
  declaredStatuses: z.array(z.number()).optional(),
  /** Where a handler reads which method the request used, each as the parameter's role and the path below it. */
  requestMethod: z.array(z.array(z.string())).optional(),
  /** What a handler reads to ask whether the request used one method, as Rails' `request.post?` does. */
  requestMethodTests: z
    .array(z.object({ path: z.array(z.string()), method: z.string() }))
    .optional(),
  /**
   * Every comparison of a response body field with a fixed value, in a branch
   * condition or outside one, as in `setAvailable(data.status === "available")`.
   */
  valueTests: z
    .array(
      z.object({
        path: z.array(z.string()),
        op: z.enum(["eq", "neq"]),
        value: z.union([z.string(), z.number(), z.boolean()]),
      }),
    )
    .optional(),
  /** Where a handler that several routes share reads which of them the request matched. */
  requestRoute: RequestRouteReadsSchema.optional(),
  /**
   * The methods besides its own that reach this route's handler. A GET
   * route in Express, Next.js, Flask and Rails also serves HEAD.
   */
  alsoServes: z.array(z.string()).optional(),
  /**
   * The methods the framework responds to itself at this route's path,
   * without calling the handler. Flask responds to OPTIONS with the
   * methods it allows there.
   */
  answeredFor: z.array(z.string()).optional(),
  /** Code that implements this declared route, when the manifest says which. */
  implementingHandler: HttpHandlerPointerSchema.optional(),
  /**
   * Where this route sits in its router's registration order, when the
   * framework matches routes in the order they were registered rather than
   * by specificity. Two routes with the same `router` run on one stack,
   * smaller `at` first.
   */
  routeOrder: z.object({ router: z.string(), at: z.number() }).optional(),
  /** The range spec ("2XX", "5xx", and so on) this transition's response covers. */
  statusRange: z
    .object({ min: z.number(), max: z.number(), spec: z.string() })
    .optional(),
});

export type HttpMetadata = z.infer<typeof HttpMetadataSchema>;

/**
 * A metadata bag with the http namespace set. Writes are strict: a
 * field the schema does not declare throws here, next to its cause.
 * Reads stay lenient so older artifacts keep reading.
 */
export function withHttpMetadata(
  metadata: Record<string, unknown> | undefined,
  value: HttpMetadata,
): Record<string, unknown> {
  return {
    ...(metadata ?? {}),
    http: strictly(HttpMetadataSchema).parse(value),
  };
}

/**
 * The http namespace on a summary or one of its transitions, or
 * undefined when absent or not an object. Most fields are set on a
 * summary, and `statusRange` on the transition it describes. Both have
 * a `metadata` bag of the same kind, so one reader covers both.
 */
export function readHttpMetadata(
  carrier: BehavioralSummary | Transition,
): HttpMetadata | undefined {
  return readNamespace(HttpMetadataSchema, carrier.metadata?.http);
}

/** How a gRPC method streams: one message each way, or a stream from the server, the client or both. */
export const RpcStreamingSchema = z.enum(["unary", "server", "client", "bidi"]);

export type RpcStreaming = z.infer<typeof RpcStreamingSchema>;

/**
 * How a library spells a field the `.proto` declares as `unit_price`.
 * `declared` keeps it, as Python and Ruby do. `protobufjsCamel` is
 * proto-loader's default, `unitPrice` with a name like `line_2` kept.
 * `lowerCamel` is what protobuf-es, Connect-ES and ts-proto write.
 * `jsonName` is the field's `json_name`, `getters` is google-protobuf's
 * `getUnitPrice()`, and `go` is `UnitPrice`.
 */
export const RpcFieldSpellingSchema = z.enum([
  "declared",
  "protobufjsCamel",
  "lowerCamel",
  "jsonName",
  "getters",
  "go",
]);

export type RpcFieldSpelling = z.infer<typeof RpcFieldSpellingSchema>;

/** The request and reply a `.proto` declares for one method. */
const RpcDeclaredContractSchema = z.object({
  /** `derived` when the summary's transitions come from the same declaration, as a `.proto` method's do. */
  provenance: z.enum(["derived", "independent"]),
  /** The request message's full name, `shop.v1.AddItemRequest`. */
  request: z.string(),
  /** The reply message's full name. */
  reply: z.string(),
  /** A `.proto` does not say which status codes a method returns, so no code branch is dead against it. */
  statuses: z.enum(["unstated"]),
});

/** One field of a message, with the facts a `TypeShape` has no place for. */
const RpcMessageFieldSchema = z.object({
  /** The field's number. The wire sends the number and never the name. */
  number: z.number().int().positive(),
  /**
   * What the field contains, which says where a read below it stops
   * being a field read. `unresolved` when the import that declares its
   * type was not found.
   */
  kind: z.enum(["scalar", "bytes", "enum", "message", "map", "unresolved"]),
  /** The scalar type, `int64`, or the full name of the enum or message. Absent when unresolved. */
  type: z.string().optional(),
  repeated: z.boolean(),
  /** Whether a field left unset can be told from one set to its default. `required` is a proto2 required field. */
  presence: z.enum(["implicit", "explicit", "required"]),
  /** The name the message's JSON form uses, when the `.proto` sets `json_name`. */
  jsonName: z.string().optional(),
  /** The oneof the field is in, when it is in one. */
  oneof: z.string().optional(),
});

const RpcMessageSchema = z.object({
  /** Each field, by the name the `.proto` declares it under. */
  fields: z.record(z.string(), RpcMessageFieldSchema),
});

/** A place in the code, by file and line. */
const RpcSiteSchema = z.object({
  file: z.string(),
  line: z.number().int(),
});

/**
 * What an rpc summary records that its binding leaves out. A `.proto`
 * method has its streaming kind and its declared contract, and one
 * summary per `.proto` file has the facts of every message the file
 * declares. A server or a client has the streaming kind when its stub
 * says it, and how its library spells a field. A handler also has the
 * registration it came from.
 */
export const RpcMetadataSchema = z.object({
  streaming: RpcStreamingSchema.optional(),
  declaredContract: RpcDeclaredContractSchema.optional(),
  /** Every message a `.proto` file declares, by full name, on the one summary the reader writes for the file. */
  messages: z.record(z.string(), RpcMessageSchema).optional(),
  /** The spellings the unit's library could be using. One entry when the source states which. */
  fieldSpelling: z.array(RpcFieldSpellingSchema).optional(),
  /** Where the source states the spelling, and what it says: `keepCase: true` on a `loadSync` call. */
  readFrom: RpcSiteSchema.extend({ stated: z.string() }).optional(),
  /** The `.proto` a proto-loader client loads at run time, which says which copy of a message it uses. */
  loadedFrom: z.string().optional(),
  /**
   * The registration a handler came from: where the server registers the
   * service, `shop.v1.CartService` or `CartService` when the code never
   * says the package, and whether every member it hands over was read.
   * A method missing from a registration not read in full may still be
   * served.
   */
  registration: z
    .object({
      site: RpcSiteSchema,
      service: z.string(),
      readInFull: z.boolean(),
    })
    .optional(),
  /**
   * How the reply leaves the unit before it is read in full there:
   * returned, passed to a promise's `resolve`, or passed to a call suss
   * does not follow.
   */
  replyHandedOn: z.array(z.enum(["return", "resolve", "argument"])).optional(),
});

export type RpcMetadata = z.infer<typeof RpcMetadataSchema>;

/**
 * A metadata bag with the rpc namespace set. Writes are strict: a field
 * the schema does not declare throws here, next to its cause.
 */
export function withRpcMetadata(
  metadata: Record<string, unknown> | undefined,
  value: RpcMetadata,
): Record<string, unknown> {
  return {
    ...(metadata ?? {}),
    rpc: strictly(RpcMetadataSchema).parse(value),
  };
}

const RequestSectionSpellingSchema = z.object({
  /**
   * Where the section is read: the handler parameter's role first, or
   * the word a handler reads the request by when it is handed none.
   */
  path: z.array(z.string()),
  /**
   * False when a read under that path never says which field it
   * wanted, so the section can only be compared whole.
   */
  saysWhichField: z.boolean(),
});

export type RequestSectionSpelling = z.infer<
  typeof RequestSectionSpellingSchema
>;

/**
 * How a REST handler spells each part of the request, as the pack that
 * recognized the handler says. `readSetOf` gives a read as the
 * parameter's role and then the property path, and these are the same
 * words: Express reads a header at `request.headers`, Lambda at
 * `event.headers`. The intent pass rewrites a read from this spelling
 * into the one an author writes under `receives`.
 *
 * A section left out is one the framework has no path for. A section
 * with `saysWhichField: false` is one whose reads never say which field
 * they wanted: Lambda hands the body over as a string the handler
 * parses, and Hono puts the header name in a call argument, which no
 * read records.
 */
export const RequestSpellingMetadataSchema = z.object({
  headers: RequestSectionSpellingSchema.optional(),
  query: RequestSectionSpellingSchema.optional(),
  params: RequestSectionSpellingSchema.optional(),
  body: RequestSectionSpellingSchema.optional(),
});

export type RequestSpellingMetadata = z.infer<
  typeof RequestSpellingMetadataSchema
>;

/**
 * A metadata bag with the request-spelling namespace set. Writes are
 * strict: a field the schema does not declare throws here, next to its
 * cause. Reads stay lenient so older artifacts keep reading.
 */
export function withRequestSpellingMetadata(
  metadata: Record<string, unknown> | undefined,
  value: RequestSpellingMetadata,
): Record<string, unknown> {
  return {
    ...(metadata ?? {}),
    requestSpelling: strictly(RequestSpellingMetadataSchema).parse(value),
  };
}

/** The summary's request-spelling namespace, or undefined when absent or not an object. */
export function readRequestSpellingMetadata(
  summary: BehavioralSummary,
): RequestSpellingMetadata | undefined {
  return readNamespace(
    RequestSpellingMetadataSchema,
    summary.metadata?.requestSpelling,
  );
}

/**
 * A key of a body that suss couldn't settle, and why. The record has
 * the key as suss read it, such as a model's attribute name where an
 * alias generator the project wrote decides the key the library uses.
 * `about` says what is in doubt: the key's name, whether it's sent, or
 * the type of its value. A finding that a body leaves a key out rests
 * on every key of the body whose name is in doubt, since any of them
 * may be that key under another name.
 */
const UnsettledKeySchema = z.object({
  /** The definition the key is in. Unset for a body the summary writes out, which has no definition. */
  definition: z.string().optional(),
  /** The key as the record has it. Unset when the reason covers every key of the record. */
  key: z.string().optional(),
  about: z.enum(["name", "sent", "value"]),
  reason: z.string(),
});

export type UnsettledKey = z.infer<typeof UnsettledKeySchema>;

const UnsettledKeysSchema = z.array(UnsettledKeySchema);

export type UnsettledKeys = z.infer<typeof UnsettledKeysSchema>;

/** Every key of the summary's bodies that suss couldn't settle, or none when the list is absent or doesn't parse. */
export function readUnsettledKeys(summary: BehavioralSummary): UnsettledKeys {
  const parsed = UnsettledKeysSchema.safeParse(summary.metadata?.unsettledKeys);
  return parsed.success ? parsed.data : [];
}

export const LibraryEnvReadsSchema = z.object({
  /** Module-specifier prefix of the library that does the reading. */
  module: z.string(),
  prefixes: z.array(z.string()).optional(),
  names: z.array(z.string()).optional(),
});

export type LibraryEnvReads = z.infer<typeof LibraryEnvReadsSchema>;

/**
 * Env vars a library reads from inside node_modules, declared by the
 * pack that covers the library and stamped on a marker summary at
 * extract time. The runtime-config pairing consults these before
 * calling a declared variable unused, since the reading code is never
 * walked.
 */
export function readLibraryEnvReads(
  summary: BehavioralSummary,
): LibraryEnvReads | undefined {
  return readNamespace(
    LibraryEnvReadsSchema,
    summary.metadata?.libraryEnvReads,
  );
}

/**
 * One thing besides a route that serves requests: a rewrite or a
 * redirect in the framework's config, middleware that runs in front of
 * the routes, a proxy or another app mounted at a prefix, a package the
 * app is handed something from, a static file, or a page. `path` is the
 * requests it serves, written as a route path, and `pattern` is the same
 * as a regular expression over the request path, for a framework whose
 * syntax a route path cannot express. With neither, suss could not read
 * which requests it serves, so it may be any of them.
 */
const ServedBesideEntrySchema = z.object({
  /**
   * `config` is a key or an object of the framework's config file that
   * suss couldn't read, which can rewrite, redirect and move routes. A
   * `wrapper` is a function the config goes through, with its name in
   * `written`. What it adds isn't known, so it only lowers confidence.
   */
  by: z.enum([
    "rewrite",
    "redirect",
    "middleware",
    "proxy",
    "mount",
    "package",
    "static",
    "page",
    "config",
    "wrapper",
    "unread",
  ]),
  path: z.string().optional(),
  pattern: z.string().optional(),
  /** The methods it serves, when not every one, such as GET for a page. */
  methods: z.array(z.string()).optional(),
  file: z.string(),
  line: z.number(),
  /** What the source writes, such as the rewrite's `source`. */
  written: z.string().optional(),
  /** Set when an app or a router goes into code here that suss couldn't follow, so any number of routes may be added in there. */
  routerUnread: z.boolean().optional(),
  /**
   * Why it may not serve a request it covers, such as a condition on the
   * request's host. A call only this can serve is reported at low
   * confidence with this reason.
   */
  mayNotServe: z.string().optional(),
  /**
   * Why suss couldn't read the path the source writes, in whole or in
   * part. `path` or `pattern` then allows any text for the part that went
   * unread, and with neither it may be any path. A call that fits may
   * still be for something else.
   */
  unreadPath: z.object({ why: z.string() }).optional(),
});

export type ServedBesideEntry = z.infer<typeof ServedBesideEntrySchema>;

export const ServedBesideMetadataSchema = z.object({
  /** The pack whose routes these sit beside. */
  pack: z.string(),
  entries: z.array(ServedBesideEntrySchema),
});

export type ServedBesideMetadata = z.infer<typeof ServedBesideMetadataSchema>;

/**
 * Each statement with its validated form. Every route of a pack has the
 * same statement, with an entry for each page and file the app serves, so
 * validating it for each route costs routes times entries.
 */
const validatedStatements = new WeakMap<object, ServedBesideMetadata>();

function rememberValidated(
  value: object,
  validated: ServedBesideMetadata,
): ServedBesideMetadata {
  validatedStatements.set(value, validated);
  validatedStatements.set(validated, validated);
  return validated;
}

/**
 * What a framework pack read that serves requests beside its routes,
 * stamped on every route the pack recognized in a run. An empty list
 * still says the pack looked, and a route with no statement comes from
 * a pack that states nothing. Routes that are given the same statement
 * share one object, so nobody may change it.
 */
export function withServedBesideMetadata(
  metadata: Record<string, unknown> | undefined,
  value: ServedBesideMetadata,
): Record<string, unknown> {
  return {
    ...(metadata ?? {}),
    servedBeside:
      validatedStatements.get(value) ??
      rememberValidated(
        value,
        strictly(ServedBesideMetadataSchema).parse(value),
      ),
  };
}

/** The summary's served-beside namespace, or undefined when absent. */
export function readServedBesideMetadata(
  summary: BehavioralSummary,
): ServedBesideMetadata | undefined {
  const raw = summary.metadata?.servedBeside;
  if (typeof raw !== "object" || raw === null) {
    return undefined;
  }

  const known = validatedStatements.get(raw);
  if (known !== undefined) {
    return known;
  }

  const read = readNamespace(ServedBesideMetadataSchema, raw);
  return read?.pack === undefined || read.entries === undefined
    ? undefined
    : rememberValidated(raw, read as ServedBesideMetadata);
}

const ModuleImportsSchema = z.array(z.string());

/**
 * The project files a summary's own file imports directly, or
 * undefined when the extractor recorded none. Paths are relative to
 * the same root as `location.file`. A checker working from summaries
 * alone rebuilds the module graph from these, which is how a runtime's
 * scope becomes its handler entry's import closure.
 */
export function readModuleImports(
  summary: BehavioralSummary,
): string[] | undefined {
  const parsed = ModuleImportsSchema.safeParse(summary.metadata?.moduleImports);
  return parsed.success ? parsed.data : undefined;
}

export const StorageContractMetadataSchema = z.object({
  /**
   * Whether the fields below are every field an item has.
   * `"exhaustive"` is a SQL schema, `"partial"` a store that declares
   * its keys and lets the rest vary, `"none"` a blob or a string. Only
   * an exhaustive contract can call a field it does not declare
   * unknown, so a contract that says nothing here makes no such claim.
   * Summaries written before this field get `"exhaustive"` on the way in.
   */
  fieldSet: z.enum(["exhaustive", "partial", "none"]).optional(),
  /**
   * What picks one item out of the container: the fields a caller has
   * to supply, in the order the store keys on them, or a convention
   * the key itself follows (an S3 prefix, a Redis key pattern).
   */
  identifies: z
    .union([
      z.object({ kind: z.literal("keyFields"), fields: z.array(z.string()) }),
      z.object({ kind: z.literal("keyConvention"), pattern: z.string() }),
    ])
    .optional(),
  /** What the store declares an item has, whatever it calls them. */
  fields: z
    .array(
      z.object({
        /** What the code addresses the field by. */
        name: z.string(),
        /**
         * The column the database stores it under, when that differs
         * from `name`: a Prisma field's `@map`, or the string a Drizzle
         * builder is given. Two declarations of one table are compared
         * on this, and accesses are still checked against `name`.
         */
        column: z.string().optional(),
        type: z.string().optional(),
        nullable: z.boolean().optional(),
        primary: z.boolean().optional(),
        unique: z.boolean().optional(),
        /**
         * Whether the database fills the column when an insert leaves
         * it out. A default the application computes, such as Prisma's
         * `cuid()`, is not one. `false` means the reader looked and
         * found none, and absent means the reader does not read
         * defaults, so only two stated values are compared.
         */
        default: z.boolean().optional(),
        /** The table a foreign key on this column points at. */
        foreignKey: z.string().optional(),
        /**
         * Set when the boundary serves this field without storing it:
         * a Prisma relation, which is read through its foreign key, or
         * a count the client works out. Nothing writes one, so the
         * unused and write-only checks leave it alone.
         */
        derived: z.boolean().optional(),
        /**
         * The columns of THIS container that a write through this
         * relation sets. A Prisma relation declaring
         * `@relation(fields: [authorId])` has the foreign key on this
         * side, so connecting a row to it sets `authorId` here. Absent
         * when the key is on the other side or in a join table, where
         * such a write does not change a column of this container.
         */
        relationKey: z.array(z.string()).optional(),
        /**
         * The container of the implicit join table this relation
         * writes through, when Prisma manages the many-to-many itself
         * rather than through a model either side declares. A
         * `connect`, `disconnect` or `set` through this field changes
         * a row of that container instead of a column here or on the
         * model this field points at.
         */
        joinContainer: z.string().optional(),
      }),
    )
    .optional(),
  indexes: z
    .array(z.object({ fields: z.array(z.string()), unique: z.boolean() }))
    .optional(),
  /** The physical SQL name when a model maps to a table spelled differently. */
  physicalTable: z.string().optional(),
  /**
   * Where the declaration's columns come from, which decides the side
   * that speaks for the database when two declarations of one table
   * disagree. `"dump"` was written out of the database itself, such as
   * Rails' `db/schema.rb`. `"migrations"` is a schema whose own
   * migrations make the table, with `prisma/migrations` or
   * `alembic/versions` beside it. Absent is a declaration the code is
   * written against and nothing more is known.
   */
  origin: z.enum(["dump", "migrations"]).optional(),
  /**
   * Set when the project says this declaration speaks for the database,
   * which outranks `origin`.
   */
  source: z.boolean().optional(),
});

export type StorageContractMetadata = z.infer<
  typeof StorageContractMetadataSchema
>;

/** The fields and indexes a schema declares for one container. */
export function readStorageContractMetadata(
  summary: BehavioralSummary,
): StorageContractMetadata | undefined {
  return readNamespace(
    StorageContractMetadataSchema,
    summary.metadata?.storageContract,
  );
}

/**
 * What one measurement of a metric is. `"number"` is a single value per
 * point, which is what a comparison against a threshold needs.
 * `"histogram"` is buckets, which have no one value, so something has
 * to reduce it before anything can compare it.
 *
 * `"histogram"` is the OpenTelemetry metrics data model's word for the
 * bucketed point kind. Cloud Monitoring calls the same thing
 * DISTRIBUTION, and the pack that reads it translates.
 */
export const MetricValueShapeSchema = z.enum(["number", "histogram"]);

export type MetricValueShape = z.infer<typeof MetricValueShapeSchema>;

/**
 * What one measurement covers: `"gauge"` is the value at a point,
 * `"delta"` the change across the interval before it, and
 * `"cumulative"` the total since the series started.
 *
 * `"delta"` and `"cumulative"` are OpenTelemetry's aggregation
 * temporalities. OpenTelemetry gives an instantaneous measurement no
 * temporality and calls its point kind a gauge instead, and Cloud
 * Monitoring's metric kind spells all three outright: GAUGE, DELTA,
 * CUMULATIVE.
 */
export const MetricAccumulationSchema = z.enum([
  "gauge",
  "delta",
  "cumulative",
]);

export type MetricAccumulation = z.infer<typeof MetricAccumulationSchema>;

export const MetricContractMetadataSchema = z.object({
  /** What one measurement is, when the declaring side says. */
  values: MetricValueShapeSchema.optional(),
  /** What one measurement covers, when the declaring side says. */
  accumulates: MetricAccumulationSchema.optional(),
});

export type MetricContractMetadata = z.infer<
  typeof MetricContractMetadataSchema
>;

/** What the side declaring a metric says its measurements are. */
export function readMetricContractMetadata(
  summary: BehavioralSummary,
): MetricContractMetadata | undefined {
  return readNamespace(
    MetricContractMetadataSchema,
    summary.metadata?.metricContract,
  );
}

export const MetricReadingMetadataSchema = z.object({
  /** What the reading compares the series against, when it compares. */
  comparesTo: MetricValueShapeSchema.optional(),
  /** What the reading turns each window into first, when it states one. */
  reducesTo: MetricValueShapeSchema.optional(),
  /**
   * The setting this kind of reading states a reduction in, and what
   * each value of it leaves behind. A reader that knows the monitoring
   * system fills these in, so a finding can say which setting to change
   * without the checker knowing the system.
   */
  reduction: z
    .object({
      setting: z.string(),
      leaves: z.record(z.string(), MetricValueShapeSchema),
    })
    .optional(),
});

export type MetricReadingMetadata = z.infer<typeof MetricReadingMetadataSchema>;

/** What the side reading a metric needs from it. */
export function readMetricReadingMetadata(
  summary: BehavioralSummary,
): MetricReadingMetadata | undefined {
  return readNamespace(
    MetricReadingMetadataSchema,
    summary.metadata?.metricReading,
  );
}

export const CodeScopeMetadataSchema = z.object({
  kind: z.enum(["codeUri", "unknown"]),
  path: z.string().optional(),
  /** The file the runtime enters, without an extension. */
  entry: z.string().optional(),
  /**
   * The function in `entry` the platform calls, written the way that
   * file's language writes it: `handler`, or `Billing::Handler.process`
   * for a Ruby class method. It lets a reader find the handler's own
   * summary when no pack stamped a deployable unit on it.
   */
  entryExport: z.string().optional(),
  /**
   * The project `path` and `entry` are measured from, by the name its
   * code summaries give as their workspace. Absent, they are compared
   * with code in any project.
   */
  workspace: z.string().optional(),
});

export type CodeScopeMetadata = z.infer<typeof CodeScopeMetadataSchema>;

/** Which code a deployable unit runs, or undefined when the summary has no code scope. */
export function readCodeScopeMetadata(
  summary: BehavioralSummary,
): CodeScopeMetadata | undefined {
  return readNamespace(CodeScopeMetadataSchema, summary.metadata?.codeScope);
}

/**
 * The summary with its code scope said to be measured from the project
 * called `workspace`. A summary whose scope gives no path or entry, or
 * that has no scope, comes back as it was.
 */
export function withCodeScopeWorkspace(
  summary: BehavioralSummary,
  workspace: string | null,
): BehavioralSummary {
  const scope = readCodeScopeMetadata(summary);
  if (
    workspace === null ||
    scope === undefined ||
    (scope.path === undefined && scope.entry === undefined)
  ) {
    return summary;
  }
  return {
    ...summary,
    metadata: { ...summary.metadata, codeScope: { ...scope, workspace } },
  };
}

/**
 * What the adapter records about how a unit's result reaches the
 * process. `exitCodeFrom: "return"` says the value the unit returns
 * ends up as the exit code, through however many callers pass it up.
 * The unit's outputs stay `return`, so the summary still says what the
 * code says, and a check of an exit code reads this beside them.
 */
export const ProcessMetadataSchema = z.object({
  exitCodeFrom: z.literal("return").optional(),
});

export type ProcessMetadata = z.infer<typeof ProcessMetadataSchema>;

/** How the unit's result reaches the process, or undefined when nothing says. */
export function readProcessMetadata(
  summary: BehavioralSummary,
): ProcessMetadata | undefined {
  return readNamespace(ProcessMetadataSchema, summary.metadata?.process);
}

export const ReactMetadataSchema = z.object({
  kind: z.string().optional(),
  deps: z.array(z.string()).nullable().optional(),
  /** The component whose body spawned this sub-unit. */
  component: z.string().optional(),
  /** Which spawn it was in that body, counting from zero. */
  index: z.number().optional(),
});

export type ReactMetadata = z.infer<typeof ReactMetadataSchema>;

/** What the React pack recorded about a sub-unit, an effect and its deps. */
export function readReactMetadata(
  summary: BehavioralSummary,
): ReactMetadata | undefined {
  return readNamespace(ReactMetadataSchema, summary.metadata?.react);
}

/**
 * One thing a test replaces before it runs. `module` is the file the
 * mocked specifier resolves to, or the specifier as written when it is
 * a package name. `name` is the member a spy replaces. `written` is
 * the call as the test wrote it, which a finding quotes.
 */
const TestMockSchema = z.object({
  module: z.string().optional(),
  name: z.string().optional(),
  written: z.string(),
});

export type TestMock = z.infer<typeof TestMockSchema>;

export const TestMetadataSchema = z.object({
  /** Set when the case or a suite around it is marked to be skipped, such as skip or todo in vitest. */
  skipped: z.boolean().optional(),
  mocks: z.array(TestMockSchema).optional(),
  /**
   * The title as written, when it is not a string the adapter could
   * read, such as a pattern `it.each` fills in for each row.
   */
  unresolvedTitle: z.string().optional(),
});

export type TestMetadata = z.infer<typeof TestMetadataSchema>;

/** A metadata bag with the test namespace set. A field the schema does not declare throws here. */
export function withTestMetadata(
  metadata: Record<string, unknown> | undefined,
  value: TestMetadata,
): Record<string, unknown> {
  return {
    ...(metadata ?? {}),
    test: TestMetadataSchema.strict().parse(value),
  };
}

/** What a test pack recorded about a test unit, or undefined on any other unit. */
export function readTestMetadata(
  summary: BehavioralSummary,
): TestMetadata | undefined {
  return readNamespace(TestMetadataSchema, summary.metadata?.test);
}

export const StorybookMetadataSchema = z.object({
  story: z.string().optional(),
  component: z.string().optional(),
  /**
   * Where the component is declared, by workspace and path, as an extract
   * spells it. Absent when the story's import could not be followed.
   */
  componentModule: z
    .object({
      workspace: z.string().optional(),
      file: z.string(),
      name: z.string(),
    })
    .optional(),
  /** The module specifier the story imports the component from. */
  componentImport: z.string().optional(),
  args: z.record(z.string(), z.string()).optional(),
  /**
   * The story's or its meta's `decorators` and `render`, which receive the
   * args before the component and which the reader does not follow.
   */
  argReaders: z.array(z.enum(["decorators", "render"])).optional(),
  /**
   * The props the story's `render` function passes the component as
   * attributes or JSX children of its own, besides the args it spreads in. Absent when
   * there is no render function or the reader could not tell what it
   * passes.
   */
  renderProps: z.array(z.string()).optional(),
  provenance: z.string().optional(),
});

export type StorybookMetadata = z.infer<typeof StorybookMetadataSchema>;

/** The story a summary describes, and the component it is written for. */
export function readStorybookMetadata(
  summary: BehavioralSummary,
): StorybookMetadata | undefined {
  const component = summary.metadata?.component;
  if (typeof component !== "object" || component === null) {
    return undefined;
  }
  return readNamespace(
    StorybookMetadataSchema,
    (component as { storybook?: unknown }).storybook,
  );
}
