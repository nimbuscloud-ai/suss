/**
 * Which status codes a consumer branch admits, when the branch guards on a
 * range rather than on one number.
 *
 * A branch is described as a set of status codes. `and` intersects, `or`
 * unions, a negation complements. A predicate that says nothing about the
 * status gives null and stays out of the intersection. Otherwise a consumer
 * with no status check would look like it covers every status.
 *
 * Comparisons against one number stay with `consumerExpectedStatuses`. The
 * README beside this file says why.
 */

import { isCatchEntry } from "@suss/behavioral-ir";

import {
  bodyAccessorsFor,
  failureDeliveryFor,
  statusAccessorsFor,
  successAccessorsFor,
} from "../contract/declaredContract.js";
import {
  extractResponseStatus,
  extractResponseStatusRange,
  hasOpaqueStatus,
  isSuccessStatus,
  refLooksLikeStatus,
  statusesNamedIn,
  type StatusAccessors,
} from "./responseMatch.js";

import type {
  BehavioralSummary,
  Predicate,
  Transition,
  TypeShape,
  ValueRef,
} from "@suss/behavioral-ir";

/** A run of status codes, both ends included. */
export interface StatusRange {
  min: number;
  max: number;
}

/**
 * The status codes a set may draw from. HTTP defines 100 through 599, and
 * complementing a range needs both ends, so a branch guarded on `!res.ok`
 * comes out as 100 to 199 plus 300 to 599 rather than as every integer.
 */
const STATUS_MIN = 100;
const STATUS_MAX = 599;

/** Sorted and non-overlapping, so intersect and complement can walk it once. */
type StatusSet = StatusRange[];

function normalise(ranges: StatusSet): StatusSet {
  const clipped = ranges
    .map((r) => ({
      min: Math.max(r.min, STATUS_MIN),
      max: Math.min(r.max, STATUS_MAX),
    }))
    .filter((r) => r.min <= r.max)
    .sort((a, b) => a.min - b.min);

  const merged: StatusRange[] = [];
  for (const r of clipped) {
    const last = merged[merged.length - 1];
    if (last !== undefined && r.min <= last.max + 1) {
      last.max = Math.max(last.max, r.max);
      continue;
    }
    merged.push({ ...r });
  }
  return merged;
}

function complement(set: StatusSet): StatusSet {
  const out: StatusRange[] = [];
  let cursor = STATUS_MIN;
  for (const r of set) {
    if (r.min > cursor) {
      out.push({ min: cursor, max: r.min - 1 });
    }
    cursor = Math.max(cursor, r.max + 1);
  }
  if (cursor <= STATUS_MAX) {
    out.push({ min: cursor, max: STATUS_MAX });
  }
  return out;
}

function intersect(a: StatusSet, b: StatusSet): StatusSet {
  const out: StatusRange[] = [];
  for (const x of a) {
    for (const y of b) {
      const min = Math.max(x.min, y.min);
      const max = Math.min(x.max, y.max);
      if (min <= max) {
        out.push({ min, max });
      }
    }
  }
  return normalise(out);
}

function union(a: StatusSet, b: StatusSet): StatusSet {
  return normalise([...a, ...b]);
}

function literalNumber(v: ValueRef): number | null {
  return v.type === "literal" && typeof v.value === "number" ? v.value : null;
}

/**
 * What a consumer's pack calls the status and the success flag, plus
 * whether an equality guard on this branch narrows it.
 */
export interface StatusGuards {
  accessors: StatusAccessors;
  successAccessors: StatusAccessors;
  /**
   * True on an arm the consumer wrote. The `else` of
   * `if (res.status === 404)` runs on every status but 404, so
   * complementing the equality gives what that arm covers. On the path
   * left over after a guard with no `else`, the consumer may have
   * written nothing about the other statuses. `isWrittenForFailures`
   * says when it did.
   */
  readsEquality: boolean;
  /**
   * Set to count what `!res.ok || isStale(item)` admits by its first
   * operand. The branch runs on those statuses, and may run on others.
   */
  countsPartOfOr?: true;
}

/** The guards on a fall-through path, which no equality narrows. */
export function fallthroughGuards(
  accessors: StatusAccessors,
  successAccessors: StatusAccessors,
): StatusGuards {
  return { accessors, successAccessors, readsEquality: false };
}

const BOUND_BY_OP: Record<string, (n: number) => StatusRange> = {
  gte: (n) => ({ min: n, max: STATUS_MAX }),
  gt: (n) => ({ min: n + 1, max: STATUS_MAX }),
  lte: (n) => ({ min: STATUS_MIN, max: n }),
  lt: (n) => ({ min: STATUS_MIN, max: n - 1 }),
};

/** Used only on an arm the consumer wrote. See `readsEquality`. */
const EQUALITY_BY_OP: Record<string, (n: number) => StatusSet> = {
  eq: (n) => [{ min: n, max: n }],
  neq: (n) => complement([{ min: n, max: n }]),
};

/**
 * `400 <= status` means `status >= 400`. Equality reads the same both
 * ways round, so it has no entry.
 */
const FLIPPED_OP: Record<string, string> = {
  gte: "lte",
  gt: "lt",
  lte: "gte",
  lt: "gt",
};

function setForOp(
  op: string,
  n: number,
  guards: StatusGuards,
): StatusSet | null {
  const equality = guards.readsEquality ? EQUALITY_BY_OP[op] : undefined;
  if (equality !== undefined) {
    return normalise(equality(n));
  }
  const bound = BOUND_BY_OP[op];
  return bound === undefined ? null : normalise([bound(n)]);
}

function comparisonRange(
  pred: Extract<Predicate, { type: "comparison" }>,
  guards: StatusGuards,
): StatusSet | null {
  if (refLooksLikeStatus(pred.left, guards.accessors)) {
    const n = literalNumber(pred.right);
    return n === null ? null : setForOp(pred.op, n, guards);
  }

  if (refLooksLikeStatus(pred.right, guards.accessors)) {
    const n = literalNumber(pred.left);
    return n === null ? null : setForOp(FLIPPED_OP[pred.op] ?? pred.op, n, guards);
  }

  return null;
}

/**
 * A pack's success flag means the 2xx class. `res.ok` usually reaches the
 * checker already rewritten as a range, but a summary written by hand, or by
 * an adapter that does not rewrite it, still has the flag.
 */
function truthinessRange(
  pred: Extract<Predicate, { type: "truthinessCheck" }>,
  successAccessors: StatusAccessors,
): StatusSet | null {
  if (!refLooksLikeStatus(pred.subject, successAccessors)) {
    return null;
  }
  const twoHundreds: StatusSet = [{ min: 200, max: 299 }];
  return pred.negated ? complement(twoHundreds) : twoHundreds;
}

function compoundRange(
  pred: Extract<Predicate, { type: "compound" }>,
  guards: StatusGuards,
): StatusSet | null {
  const parts = pred.operands.map((op) => statusSetOf(op, guards));
  const known = parts.filter((p): p is StatusSet => p !== null);
  if (known.length === 0) {
    return null;
  }

  if (pred.op === "or") {
    // An operand saying nothing about the status can be true for any status,
    // so the `or` as a whole says nothing either.
    return known.length < parts.length && guards.countsPartOfOr !== true
      ? null
      : known.reduce((acc, p) => union(acc, p));
  }
  return known.reduce((acc, p) => intersect(acc, p));
}

function statusSetOf(pred: Predicate, guards: StatusGuards): StatusSet | null {
  if (pred.type === "comparison") {
    return comparisonRange(pred, guards);
  }
  if (pred.type === "truthinessCheck") {
    return truthinessRange(pred, guards.successAccessors);
  }
  if (pred.type === "compound") {
    return compoundRange(pred, guards);
  }
  if (pred.type === "negation") {
    const inner = statusSetOf(pred.operand, guards);
    return inner === null ? null : complement(inner);
  }
  return null;
}

/**
 * The status codes a consumer branch admits through a range guard, or null
 * when none of its conditions describes a range. Every condition on a branch
 * is true at the same time, so they intersect.
 */
export function branchStatusRanges(
  conditions: readonly Predicate[],
  guards: StatusGuards,
): StatusRange[] | null {
  const known = conditions
    .map((c) => statusSetOf(c, guards))
    .filter((s): s is StatusSet => s !== null);

  if (known.length === 0) {
    return null;
  }
  return known.reduce((acc, s) => intersect(acc, s));
}

function rangesInclude(
  ranges: readonly StatusRange[],
  status: number,
): boolean {
  return ranges.some((r) => status >= r.min && status <= r.max);
}

/** Whether one branch handles `status`, by comparing against it or by a range that includes it. */
export function branchHandlesStatus(
  conditions: readonly Predicate[],
  guards: StatusGuards,
  status: number,
): boolean {
  if (statusesNamedIn(conditions, guards.accessors).includes(status)) {
    return true;
  }
  const ranges = branchStatusRanges(conditions, guards);
  return ranges !== null && rangesInclude(ranges, status);
}

/** How a consumer tests the status of one provider's responses. */
export interface StatusReading {
  statusAccessors: StatusAccessors;
  successAccessors: StatusAccessors;
  bodyAccessors: ReadonlySet<string>;
  /** Every 2xx the provider sends, or null when suss can't list them. */
  successesSent: ReadonlySet<number> | null;
  /**
   * How the client delivers a non-2xx: `"response"` hands it back,
   * `"exception"` sends it only to a `catch`, and `"either"` means a
   * failure may come either way.
   */
  failureDelivery: "response" | "exception" | "either";
}

export function statusReadingOf(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
): StatusReading {
  return {
    statusAccessors: statusAccessorsFor(consumer),
    successAccessors: successAccessorsFor(consumer),
    bodyAccessors: new Set(bodyAccessorsFor(consumer)),
    successesSent: successesSentBy(provider),
    failureDelivery: failureDeliveryFor(consumer),
  };
}

function successesSentBy(
  provider: BehavioralSummary,
): ReadonlySet<number> | null {
  const isUnlisted = provider.transitions.some((t) => {
    const range = extractResponseStatusRange(t);
    return (
      hasOpaqueStatus(t) ||
      (range !== null && range.min < 300 && range.max >= 200)
    );
  });
  const sent = provider.transitions
    .map(extractResponseStatus)
    .filter((status) => status !== null && isSuccessStatus(status));
  return isUnlisted || sent.length === 0 ? null : new Set(sent as number[]);
}

/** The guards a consumer's own branch is read under. */
export function guardsForBranch(
  transition: Transition,
  reading: StatusReading,
): StatusGuards {
  return {
    accessors: reading.statusAccessors,
    successAccessors: reading.successAccessors,
    readsEquality:
      !transition.isDefault || isWrittenForFailures(transition, reading),
  };
}

/** Whether the status alone decides the test. A 200 also gets past `if (res.status !== 404 && isFresh(item))`, when the item is stale. */
function testsOnlyStatus(pred: Predicate, guards: StatusGuards): boolean {
  if (pred.type === "compound") {
    return pred.operands.every((one) => testsOnlyStatus(one, guards));
  }
  return pred.type === "negation"
    ? testsOnlyStatus(pred.operand, guards)
    : statusSetOf(pred, guards) !== null;
}

/** The way past `if (res.status === 200 && isFresh(item))`, which sends a stale item and every failure the same way, as `res.ok && isFresh(item)` does. */
function isPastSuccessGuard(pred: Predicate, guards: StatusGuards): boolean {
  const taken =
    pred.type === "negation" ? statusSetOf(pred.operand, guards) : null;
  return (
    taken !== null &&
    taken.every(({ min, max }) => isSuccessStatus(min) && isSuccessStatus(max))
  );
}

const everyTestRead = ({
  statusAccessors,
  successAccessors,
}: StatusReading): StatusGuards => ({
  accessors: statusAccessors,
  successAccessors,
  readsEquality: true,
});

/** The outputs that are the same whatever came back in the body. */
const FIXED_VALUES: ReadonlySet<TypeShape["type"]> = new Set([
  "null",
  "undefined",
  "literal",
]);

/**
 * Whether a path does anything with the body it got. Reading it and then
 * returning null counts as no: a client often reads the body once, before
 * its first test of the status.
 */
function usesBody(
  { expectedInput, output }: Transition,
  bodyAccessors: ReadonlySet<string>,
): boolean {
  if (expectedInput === undefined || expectedInput === null) {
    return false;
  }

  const read =
    expectedInput.type === "record"
      ? (Object.entries(expectedInput.properties).find(([name]) =>
          bodyAccessors.has(name),
        )?.[1] ?? expectedInput)
      : expectedInput;
  if (read.type === "record") {
    return true;
  }
  return !(
    output.type === "return" &&
    output.value !== null &&
    FIXED_VALUES.has(output.value.type)
  );
}

/**
 * Whether the path left over after a consumer's guards is the one it
 * wrote for a failure. It is when it throws, when the guards took every
 * success the provider sends, or when they took one success and the path
 * then leaves the body alone.
 */
function isWrittenForFailures(
  transition: Transition,
  reading: StatusReading,
): boolean {
  const { conditions, output } = transition;
  if (output.type === "throw") {
    return true;
  }

  const guards = everyTestRead(reading);
  if (
    conditions.some((condition) => isPastSuccessGuard(condition, guards)) &&
    !usesBody(transition, reading.bodyAccessors)
  ) {
    return true;
  }

  const { successesSent } = reading;
  const left = branchStatusRanges(
    conditions.filter(
      (condition) =>
        testsOnlyStatus(condition, guards) ||
        isPastSuccessGuard(condition, guards),
    ),
    guards,
  );
  return (
    left !== null &&
    successesSent !== null &&
    ![...successesSent].some((status) => rangesInclude(left, status))
  );
}

/**
 * Whether a response with `status` can get onto a path at all. Every test
 * of the status on the path has to let it through, whoever the path was
 * written for. A client that throws keeps a failure off every path
 * outside of a `catch`, and when a failure can come either way neither
 * side is known to receive it.
 */
function canArrive(
  { conditions }: Transition,
  status: number,
  reading: StatusReading,
): boolean {
  if (!isSuccessStatus(status)) {
    if (reading.failureDelivery === "either") {
      return false;
    }
    if (
      reading.failureDelivery === "exception" &&
      !conditions.some(isCatchEntry)
    ) {
      return false;
    }
  }

  const guards = everyTestRead(reading);
  return conditions.every((condition) => {
    const admitted = testsOnlyStatus(condition, guards)
      ? statusSetOf(condition, guards)
      : null;
    return admitted === null || rangesInclude(admitted, status);
  });
}

/**
 * Whether a consumer branch runs on `status`, with each status guard read
 * the way round it is written. `branchHandlesStatus` counts a status a
 * guard mentions either way round, which is right for coverage and wrong
 * for a check on what the branch reads. The README beside this file says
 * why a fall-through with no range guard runs on the 2xx class.
 */
export function branchRunsOnStatus(
  ct: Transition,
  status: number,
  reading: StatusReading,
): boolean {
  if (!canArrive(ct, status, reading)) {
    return false;
  }

  const guards = guardsForBranch(ct, reading);
  const inGuards = branchStatusRanges(ct.conditions, guards)?.some(
    (range) => status >= range.min && status <= range.max,
  );
  if (ct.isDefault) {
    return inGuards ?? isSuccessStatus(status);
  }
  return inGuards ?? branchHandlesStatus(ct.conditions, guards, status);
}

/** Whether a single predicate constrains the response status code. */
export function isStatusPredicate(
  pred: Predicate,
  accessors: StatusAccessors,
  successAccessors: StatusAccessors,
): boolean {
  if (statusesNamedIn([pred], accessors).length > 0) {
    return true;
  }

  return (
    branchStatusRanges([pred], {
      accessors,
      successAccessors,
      readsEquality: true,
    }) !== null
  );
}

/**
 * Whether any of the consumer's branches handles `status`. Two checks use
 * this, so they cannot disagree about a consumer and report the same code
 * twice, once as covered and once as not.
 */
export function consumerHandlesStatus(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
): (status: number) => boolean {
  const reading = statusReadingOf(provider, consumer);
  return (status) =>
    consumer.transitions.some((ct) =>
      branchHandlesStatus(
        ct.conditions,
        { ...guardsForBranch(ct, reading), countsPartOfOr: true },
        status,
      ),
    );
}
