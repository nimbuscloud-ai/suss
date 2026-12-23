/**
 * Whether a condition tests the status of a response, read the same way
 * by the adapter that records a caller's branches and by the checker that
 * compares them with what a provider sends.
 *
 * Each client's pack lists the members a caller reads the status from:
 * `res.status` and `res.ok` for fetch, `resp.status_code` for requests,
 * `resp.status` for Faraday. A test reads a status when one of the values
 * it compares or checks ends in one of those members. A pack that lists
 * none gets the ones fetch uses.
 */

import type { Derivation, Predicate, ValueRef } from "./index.js";

/** The members a status is read from when the client's pack lists none. */
export const DEFAULT_STATUS_ACCESSORS: readonly string[] = [
  "status",
  "statusCode",
];

/** The members that say a request succeeded when the client's pack lists none. */
export const DEFAULT_SUCCESS_ACCESSORS: readonly string[] = ["ok"];

/** A new predicate kind without an entry here fails the build (decision 8). */
type PredicateRefs = {
  [K in Predicate["type"]]: (p: Extract<Predicate, { type: K }>) => ValueRef[];
};

const REFS_OF: PredicateRefs = {
  nullCheck: (p) => [p.subject],
  truthinessCheck: (p) => [p.subject],
  typeCheck: (p) => [p.subject],
  propertyExists: (p) => [p.subject],
  comparison: (p) => [p.left, p.right],
  call: (p) => p.args,
  compound: (p) => p.operands.flatMap(predicateRefs),
  negation: (p) => predicateRefs(p.operand),
  opaque: () => [],
};

/** Every value a condition compares or checks, through `and`, `or` and `not`. */
export function predicateRefs(p: Predicate): ValueRef[] {
  return (REFS_OF[p.type] as (q: Predicate) => ValueRef[])(p);
}

type RefReplacers = {
  [K in Predicate["type"]]: (
    p: Extract<Predicate, { type: K }>,
    replace: (ref: ValueRef) => ValueRef,
  ) => Predicate;
};

const REPLACE_REFS: RefReplacers = {
  nullCheck: (p, replace) => ({ ...p, subject: replace(p.subject) }),
  truthinessCheck: (p, replace) => ({ ...p, subject: replace(p.subject) }),
  typeCheck: (p, replace) => ({ ...p, subject: replace(p.subject) }),
  propertyExists: (p, replace) => ({ ...p, subject: replace(p.subject) }),
  comparison: (p, replace) => ({
    ...p,
    left: replace(p.left),
    right: replace(p.right),
  }),
  call: (p, replace) => ({ ...p, args: p.args.map(replace) }),
  compound: (p, replace) => ({
    ...p,
    operands: p.operands.map((operand) =>
      replacePredicateRefs(operand, replace),
    ),
  }),
  negation: (p, replace) => ({
    ...p,
    operand: replacePredicateRefs(p.operand, replace),
  }),
  opaque: (p) => p,
};

/**
 * The same condition with each value it compares or checks passed
 * through `replace`, which is how a helper's test on its parameter
 * becomes a test on the value its caller passed.
 */
export function replacePredicateRefs(
  p: Predicate,
  replace: (ref: ValueRef) => ValueRef,
): Predicate {
  return (
    REPLACE_REFS[p.type] as (
      q: Predicate,
      r: (ref: ValueRef) => ValueRef,
    ) => Predicate
  )(p, replace);
}

/** The members a body is read through when the client's pack lists none. */
export const DEFAULT_BODY_ACCESSORS: readonly string[] = ["body"];

/**
 * The members a caller reads a status from, and the members it reads the
 * body through. A status member read off the body, as in
 * `(await res.json()).status`, is a field the provider wrote, so it never
 * counts as the HTTP status.
 */
export interface StatusMembers {
  readonly members: ReadonlySet<string>;
  readonly body: ReadonlySet<string>;
}

/**
 * Every member `v` reads, from the value it starts at to the last one.
 * A dependency's name spells the members after its first segment, as
 * `res.json` does for the body of `res`.
 */
function membersRead(v: ValueRef): readonly string[] {
  if (v.type === "dependency") {
    return [...v.name.split(".").slice(1), ...v.accessChain];
  }
  if (v.type === "input") {
    return v.path;
  }
  if (v.type !== "derived") {
    return [];
  }
  const before = membersRead(v.from);
  const step = DERIVATION_MEMBER[v.derivation.type](v.derivation as never);
  return step === null ? before : [...before, step];
}

/** A new derivation kind without an entry here fails the build (decision 8). */
const DERIVATION_MEMBER: {
  [K in Derivation["type"]]: (
    d: Extract<Derivation, { type: K }>,
  ) => string | null;
} = {
  propertyAccess: (d) => d.property,
  destructured: (d) => d.field,
  methodCall: (d) => d.method,
  indexAccess: (d) => String(d.index),
  awaited: () => null,
};

/**
 * Whether `v` reads one of the status members off the response itself.
 * The last member read has to be a status member, read off a property, a
 * destructured name or a member chain, and no member before it may be
 * one the body is read through. A destructured name counts as a read of
 * the field it was taken from, so `const { status } = await call()` makes
 * a later `status === 404` a read of `status`.
 */
export function refEndsInMember(v: ValueRef, reads: StatusMembers): boolean {
  const lastIsMember =
    v.type === "derived"
      ? v.derivation.type === "propertyAccess" ||
        v.derivation.type === "destructured"
      : v.type === "input" || v.type === "dependency";
  const members = membersRead(v);
  const last = members[members.length - 1];
  if (!lastIsMember || last === undefined || !reads.members.has(last)) {
    return false;
  }
  return !members.slice(0, -1).some((member) => reads.body.has(member));
}

/** Whether `v` reads through one of the members the body is read through, as `res.json` does. */
export function readsThroughBody(v: ValueRef, reads: StatusMembers): boolean {
  return membersRead(v).some((member) => reads.body.has(member));
}

/** The list a pack gave, or the default when it gave none. */
function named(
  given: readonly string[] | undefined,
  fallback: readonly string[],
): readonly string[] {
  return given === undefined || given.length === 0 ? fallback : given;
}

/** The members a caller reads a status or a success flag from, and the body through, with the defaults for a list the pack left out. */
export function statusMembersOf(accessors: {
  statusAccessors?: readonly string[] | undefined;
  successAccessors?: readonly string[] | undefined;
  bodyAccessors?: readonly string[] | undefined;
}): StatusMembers {
  return {
    members: new Set([
      ...named(accessors.statusAccessors, DEFAULT_STATUS_ACCESSORS),
      ...named(accessors.successAccessors, DEFAULT_SUCCESS_ACCESSORS),
    ]),
    body: new Set(named(accessors.bodyAccessors, DEFAULT_BODY_ACCESSORS)),
  };
}

/** The first and last status of a range, both included. */
export type StatusBounds = readonly [min: number, max: number];

/** The statuses a response can have, so a bound at either end says nothing. */
const ANY_STATUS: StatusBounds = [100, 599];

/** The test that `status` is in the range, as the comparisons a program would write. */
export function statusWithin(
  status: ValueRef,
  [min, max]: StatusBounds,
): Predicate {
  const bound = (op: "eq" | "gte" | "lte", value: number): Predicate => ({
    type: "comparison",
    left: status,
    op,
    right: { type: "literal", value },
  });
  if (min === max) {
    return bound("eq", min);
  }
  const bounds = [
    ...(min > ANY_STATUS[0] ? [bound("gte", min)] : []),
    ...(max < ANY_STATUS[1] ? [bound("lte", max)] : []),
  ];
  const [only] = bounds;
  return bounds.length === 1 && only !== undefined
    ? only
    : { type: "compound", op: "and", operands: bounds };
}

/**
 * The same condition with each check of a member that stands for a range
 * of statuses, `r.is_error`, written as a test of the status itself, so
 * every reader of a status test reads it too.
 */
export function statusRangesTested(
  p: Predicate,
  ranges: Readonly<Record<string, StatusBounds>>,
  statusMember: string,
): Predicate {
  if (p.type === "compound") {
    return {
      ...p,
      operands: p.operands.map((operand) =>
        statusRangesTested(operand, ranges, statusMember),
      ),
    };
  }
  if (p.type === "negation") {
    return {
      ...p,
      operand: statusRangesTested(p.operand, ranges, statusMember),
    };
  }
  if (p.type !== "truthinessCheck") {
    return p;
  }
  const read = lastMemberOf(p.subject);
  const range =
    read === null || !Object.hasOwn(ranges, read.member)
      ? undefined
      : ranges[read.member];
  if (read === null || range === undefined) {
    return p;
  }
  const within = statusWithin(read.withMember(statusMember), range);
  return p.negated ? { type: "negation", operand: within } : within;
}

/** The last member `v` reads, and the same value reading another member in its place. */
function lastMemberOf(
  v: ValueRef,
): { member: string; withMember: (member: string) => ValueRef } | null {
  if (v.type === "dependency" || v.type === "input") {
    const chain = v.type === "dependency" ? v.accessChain : v.path;
    const member = chain.at(-1);
    return member === undefined
      ? null
      : {
          member,
          withMember: (other) => {
            const replaced = [...chain.slice(0, -1), other];
            return v.type === "dependency"
              ? { ...v, accessChain: replaced }
              : { ...v, path: replaced };
          },
        };
  }
  if (v.type === "derived" && v.derivation.type === "propertyAccess") {
    return {
      member: v.derivation.property,
      withMember: (property) => ({
        ...v,
        derivation: { type: "propertyAccess", property },
      }),
    };
  }
  return null;
}

/** Whether a condition reads one of these status members off the response. */
export function testsStatus(p: Predicate, reads: StatusMembers): boolean {
  return predicateRefs(p).some((ref) => refEndsInMember(ref, reads));
}
