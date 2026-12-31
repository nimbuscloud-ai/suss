/**
 * The interface a boundary protocol implements.
 *
 * Each protocol (REST, message-bus, one side of GraphQL) is one module
 * in this directory. Its schema lists the identity fields, and its
 * behavior defines how those fields key and agree. The two are defined
 * together, so neither can be added without the other.
 *
 * The definitions ship with ir-core and not with the packs, because a
 * published summary has to mean the same thing to a reader who never
 * installed the pack that wrote it. A pack that needs a new protocol
 * adds a module here. Each protocol also maps its fields to
 * OpenTelemetry attributes in `semconv`, as the package README explains.
 */

import type { z } from "zod";
import type { Reference } from "../boundaryName.js";
import type { Deployment } from "../deployment.js";
import type { Relation } from "../relation.js";
import type { MatchResult } from "../typeShapeMatch.js";

/** One identity field written as an OpenTelemetry attribute. */
export interface SemconvAttribute {
  /** The attribute name, as the semantic conventions spell it. */
  name: string;
  /**
   * Values suss writes when the source gave none. A span never has
   * them, so the projection leaves the attribute out instead of writing
   * a value that could never match.
   */
  placeholderValues?: readonly string[];
}

/**
 * Which identity fields the semantic conventions have an attribute
 * for. A field is absent when the conventions have no attribute for it,
 * or when suss writes its own value there instead of the one a span gets.
 */
export type SemconvMapping<S extends { name: string }> = {
  readonly [K in Exclude<keyof S, "name">]?: SemconvAttribute;
};

/**
 * How one protocol keys its boundaries and pairs them up. Each protocol
 * implements this in its own module, and every rule for how its
 * boundaries key or agree is defined there.
 */
export interface BoundaryBehavior<S extends { name: string }> {
  /** Null when the source never gave the boundary a name. */
  identityKey(semantics: S): string | null;

  /**
   * The bucket the pairing pass groups by. Defaults to `identityKey`.
   * Define it where one side can know more than its counterpart, and put
   * only the shared part in the bucket: a `"*"` REST route has to meet
   * consumers that each specify one method, so REST buckets by path
   * alone. Whatever the bucket leaves out, `sidesAgree` has to compare.
   */
  pairingKey?(semantics: S): string | null;

  /**
   * Compares the fields `pairingKey` left out of the bucket. When a
   * protocol does not define it, every pair in a bucket agrees.
   */
  sidesAgree?(a: S, b: S): boolean;

  /**
   * For a consumer when suss couldn't read what `sidesAgree` compares,
   * such as a REST call's method: the semantics that agree with every
   * provider in its bucket, so what the providers there serve decides
   * whether it pairs. Null for any other consumer.
   */
  unreadAgreement?(semantics: S): S | null;

  /** What `sidesAgree` compares on a provider, as a reader writes it, such as a REST route's method. */
  agreementLabel?(semantics: S): string | null;

  /**
   * For a boundary whose name has a prefix nobody could read: the rest
   * of the name, and the semantics with no name at all, when the rest
   * alone would pair with the callers of other boundaries. A REST path
   * of parameters, `/:id`, is one. Null when the rest says enough. A
   * protocol whose names take no prefix leaves this undefined.
   */
  withoutOpenName?(
    semantics: S,
  ): { readonly rest: string; readonly semantics: S } | null;

  /**
   * The key two providers of one operation share, such as a handler and
   * the spec that documents it. Defaults to `identityKey`. Leave out
   * what two sources can spell differently without serving different
   * requests: REST drops parameter names, so `{id}` meets `:pk`.
   */
  operationKey?(semantics: S): string | null;

  /** Whether this boundary's bucket can meet buckets with other keys. */
  spansBuckets?(semantics: S): boolean;

  /** Whether this boundary is a catch-all pattern that accepts every path. */
  isCatchAll?(semantics: S): boolean;

  /** Whether two buckets describe at least one boundary in common. */
  bucketsMeet?(
    a: S,
    b: S,
    options?: { readonly literalMeetsParameter?: boolean },
  ): boolean;

  /**
   * How well a provider fits what a consumer states, compared
   * lexicographically. When a consumer meets more than one provider
   * bucket, it reaches the one ranked highest, and a tie is reported
   * instead of paired. Null when the two meet only by a guess the
   * consumer gives no ground for, so they do not pair.
   */
  pairRank?(provider: S, consumer: S): readonly number[] | null;

  /** The label a reader sees for this boundary. Defaults to `identityKey`. */
  displayLabel?(semantics: S): string | null;

  /**
   * The semantics with every filesystem path in it rewritten, for the
   * pass that makes a summary's paths project-relative. A protocol
   * without paths leaves this undefined.
   */
  rewritePaths?(semantics: S, rewrite: (path: string) => string): S;

  /**
   * How a hand-written suppression boundary is normalized. The first
   * protocol whose `claims` returns true normalizes the string, and a
   * string no protocol claims is compared byte for byte. A protocol
   * whose keys compare exactly leaves this undefined.
   */
  ruleBoundary?: {
    claims(raw: string): boolean;
    normalize(raw: string): string;
  };

  /**
   * How a person writes one of these boundaries out in full, the way a
   * report labels it, and which boundaries such a spelling picks out.
   * It picks out only the boundaries `picksOut` accepts, so a longer
   * boundary that shares its words is left out. A protocol that leaves
   * this undefined is matched by the words in the spelling, and a
   * shorter spelling covers more.
   */
  spelledInFull?: {
    claims(raw: string): boolean;
    picksOut(raw: string, semantics: S): boolean;
  };

  /**
   * Whether this boundary serves a request with the given method and
   * path. A protocol whose boundaries have no URL leaves this undefined.
   * Undefined means the question does not apply, and an `"unknown"`
   * result means this declaration cannot settle it.
   */
  servesRequest?(semantics: S, method: string, path: string): MatchResult;

  /**
   * Whether every request this boundary takes falls inside a pattern
   * something else was registered for. Middleware registered for
   * `/v1/*` runs for `/v1/tenants/{id}` and not for `/health`, so
   * composing middleware into a unit checks this first.
   *
   * A protocol whose boundaries no pattern addresses leaves this
   * undefined, and nothing registered with a pattern reaches them.
   */
  withinScope?(semantics: S, scope: string): boolean;

  /**
   * The same boundary with the deployment's values filled into its name.
   *
   * A call written as `fetch(`${process.env.API_BASE}/orders`)` gets
   * part of its boundary from the source and part from whatever runs
   * the code. Both parts are needed before the two sides can be matched
   * as one boundary.
   *
   * `deployment` is already scoped to the unit this boundary belongs
   * to. The protocol looks up the reference in its name through it.
   * Return null to leave the semantics unchanged, when nothing needs
   * filling in or nothing can fill it. A protocol whose names are fixed
   * in the source leaves this undefined.
   */
  groundName?(semantics: S, deployment: Deployment): S | null;

  /**
   * The reference in this boundary's name, when the name is a
   * reference. A caller explaining why two sides did not pair uses it
   * to say which input would settle the name.
   *
   * A protocol that defines `groundName` defines this too, and
   * `groundName` looks up the same reference.
   */
  nameReference?(semantics: S): Reference | null;

  /**
   * The semantics with its name set to `name`. An adapter leaves the
   * name out when it depends on which object the code runs on, and a
   * reader that knows the object fills it in here. A protocol whose
   * names never depend on that leaves this undefined.
   */
  named?(semantics: S, name: string): S;

  /**
   * The semantics with a host the project says it serves left out of
   * the name, or null when the name has none of them. A protocol whose
   * names never carry a host leaves this undefined.
   */
  withoutOwnHost?(semantics: S, ownHosts: ReadonlySet<string>): S | null;

  /**
   * Why a consumer's host leaves which service in the run it reaches
   * unsettled, or null when the host is settled. A protocol whose names
   * never carry a host leaves this undefined.
   */
  unsettledHostReason?(
    written: S,
    grounded: S,
    deployment: Deployment,
    options?: {
      /** Settles `localhost` and a container's service name. Pass it when a route here has the same path. */
      readonly allowLocal?: boolean;
      readonly ownHosts?: ReadonlySet<string>;
    },
  ): string | null;

  /**
   * The concrete host a consumer states or deploys to, lowercased, or
   * null when it states none or leaves part of the host unread.
   */
  statedHost?(semantics: S, deployment: Deployment): string | null;

  /**
   * Whether a literal segment in a consumer's path may meet a parameter
   * in a provider's route: true when the call has no host, or a host
   * known to belong to that service.
   */
  hostAllowsLiteralToMeetParameter?(
    written: S,
    grounded: S,
    deployment: Deployment,
    ownHosts?: ReadonlySet<string>,
  ): boolean;

  /**
   * Whether a provider produces a status and a body that a consumer
   * reads back. It is required, so a new protocol cannot end up in the
   * HTTP-style checks because nobody remembered to exclude it.
   */
  exchangesHttpResponses: boolean;

  /**
   * Whether crossing this boundary leaves the process. A report on what
   * a change means for callers outside the code covers only these. A
   * call between two functions in one project is a boundary too, and a
   * reader has the source diff for it.
   */
  leavesTheProcess: boolean;

  /**
   * Whether this protocol's own pass already reports a boundary that
   * paired with nothing, so the generic unmatched list can leave it out.
   */
  reportsUnpairedItself: boolean;

  /**
   * Whether a finding with the reader on both sides is about one read,
   * with the name read as its field, as an environment variable is. A
   * rule accepts such a finding by the boundary and that name, so it
   * keeps matching when the reader moves to another file.
   */
  findingsAreReadsByName?: boolean;

  /**
   * What a consumer bound to this boundary does there. A client of a
   * route sends a request and reads the response, which is the default.
   * A consumer of a channel only receives, so it reads.
   */
  consumedAs?: readonly Relation[];

  /**
   * Whether a send on this boundary enqueues a background job its pack
   * could not settle, so the summary says what the job does is missing.
   * A protocol that never sends a job leaves this undefined.
   */
  unsettledJob?(semantics: S): boolean;

  /**
   * Whether a boundary with these semantics can pair with anything.
   * Defaults to a non-null pairing key. A protocol whose dedicated
   * pass pairs keyless boundaries overrides it, the way GraphQL
   * operations pair by document rather than by key.
   */
  canPair?(semantics: S): boolean;
}

/**
 * One protocol in full: the schema for its identity fields, and the
 * behavior that keys them. The registry composes these into the
 * `Semantics` union and the runtime lookup.
 */
export interface BoundarySemanticsDefinition<
  Z extends z.ZodType<{ name: string }>,
> {
  name: z.infer<Z>["name"];
  schema: Z;
  behavior: BoundaryBehavior<z.infer<Z>>;
  /**
   * Required even when empty, so adding a protocol means deciding which
   * of its fields are OpenTelemetry attributes.
   */
  semconv: SemconvMapping<z.infer<Z>>;
}

/** Keeps the schema's precise type, so the registry's union does not widen. */
export function defineBoundarySemantics<Z extends z.ZodType<{ name: string }>>(
  definition: BoundarySemanticsDefinition<Z>,
): BoundarySemanticsDefinition<Z> {
  return definition;
}
