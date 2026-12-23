/**
 * The responses a provider sends, and which of them one consumer branch
 * can be reading. The misread check and the nullable read check both ask
 * this for every branch, so they agree on what a branch sees.
 */

import { ownValue } from "@suss/ir-core";

import { flatVariants } from "../body/unionVariants.js";
import {
  bodyAccessorsFor,
  statusAccessorsFor,
  successAccessorsFor,
} from "../contract/declaredContract.js";
import {
  extractResponseStatus,
  extractResponseStatusRange,
  type StatusAccessors,
} from "./responseMatch.js";
import { branchRunsOnStatus } from "./statusRanges.js";

import type {
  BehavioralSummary,
  Predicate,
  Transition,
  TypeShape,
  ValueRef,
} from "@suss/behavioral-ir";

/**
 * One response with a body. A literal status spans `[status, status]`,
 * "4XX" spans its whole class, and `label` is what a finding prints.
 */
export interface ProviderResponse {
  min: number;
  max: number;
  label: string;
  body: TypeShape;
  transitionId: string;
}

function responseSpan(
  t: Transition,
): { min: number; max: number; label: string } | null {
  const status = extractResponseStatus(t);
  if (status !== null) {
    return { min: status, max: status, label: String(status) };
  }

  const range = extractResponseStatusRange(t);
  return range === null
    ? null
    : { min: range.min, max: range.max, label: range.spec };
}

export function providerResponses(
  provider: BehavioralSummary,
): ProviderResponse[] {
  return provider.transitions.flatMap((t) => {
    if (t.output.type !== "response" || t.output.body === null) {
      return [];
    }

    const span = responseSpan(t);
    return span === null
      ? []
      : [{ ...span, body: t.output.body, transitionId: t.id }];
  });
}

/**
 * Whether a body provably has nothing at `path`: every object on the way
 * is a closed record, and each one at the end lacks the field. An array
 * or a scalar has members of its own, such as `length`, so it never
 * proves a field absent.
 */
export function pathAbsent(body: TypeShape, path: readonly string[]): boolean {
  const [head, ...rest] = path;
  if (head === undefined) {
    return false;
  }

  const variants = flatVariants(body).filter(
    (v) => v.type !== "null" && v.type !== "undefined",
  );
  return (
    variants.length > 0 &&
    variants.every((v) => {
      if (v.type !== "record") {
        return false;
      }

      const next = ownValue(v.properties, head);
      if (next === undefined) {
        return (v.spreads?.length ?? 0) === 0;
      }

      return pathAbsent(next, rest);
    })
  );
}

/** Whether some status falls in both spans. */
export function spansIntersect(
  a: { min: number; max: number },
  b: { min: number; max: number },
): boolean {
  return a.min <= b.max && a.max >= b.min;
}

/**
 * Responses grouped by the statuses they cover, narrowest first, so a
 * finding is claimed once under the most specific label ("404" before
 * "4XX").
 */
export function groupBySpan(
  list: readonly ProviderResponse[],
): ProviderResponse[][] {
  const bySpan = new Map<string, ProviderResponse[]>();
  for (const r of list) {
    const key = `${r.min}:${r.max}`;
    bySpan.set(key, [...(bySpan.get(key) ?? []), r]);
  }

  return [...bySpan.values()].sort(
    (a, b) => a[0].max - a[0].min - (b[0].max - b[0].min),
  );
}

export function pathNoun(ct: Transition): string {
  return ct.isDefault
    ? "The consumer's fall-through path"
    : "This consumer branch";
}

/** How one consumer reads a response. */
export interface ResponseReading {
  statusAccessors: StatusAccessors;
  successAccessors: StatusAccessors;
  bodyAccessors: ReadonlySet<string>;
  /** The status, the success flag and the body accessors, none of which is a body field. */
  notBodyFields: ReadonlySet<string>;
}

export function responseReadingFor(
  consumer: BehavioralSummary,
): ResponseReading {
  const statusAccessors = statusAccessorsFor(consumer);
  const successAccessors = successAccessorsFor(consumer);
  const bodyAccessors = new Set(bodyAccessorsFor(consumer));
  return {
    statusAccessors,
    successAccessors,
    bodyAccessors,
    notBodyFields: new Set([
      ...statusAccessors.members,
      ...successAccessors.members,
      ...bodyAccessors,
    ]),
  };
}

/** The property name a reference reads last, or null for anything else. */
function outermostField(ref: ValueRef): string | null {
  if (ref.type === "derived") {
    if (ref.derivation.type === "destructured") {
      return ref.derivation.field;
    }

    if (ref.derivation.type === "propertyAccess") {
      return ref.derivation.property;
    }

    return null;
  }

  if (ref.type === "input") {
    return ref.path[ref.path.length - 1] ?? null;
  }

  if (ref.type === "dependency") {
    return ref.accessChain[ref.accessChain.length - 1] ?? null;
  }

  return null;
}

/**
 * Body fields this branch's guards require to be present for the
 * branch to run at all. `if (!res.ok && res.error)` never runs on a
 * response whose body has no error to be truthy, so that response is
 * not one this branch can misread. Only tests that are always true on
 * the branch count: positive truthiness, an equality, and the operands
 * of an `and`.
 */
function requiredBodyFields(
  conditions: readonly Predicate[],
  skip: ReadonlySet<string>,
): Set<string> {
  const out = new Set<string>();
  const add = (ref: ValueRef): void => {
    const field = outermostField(ref);
    if (field !== null && !skip.has(field)) {
      out.add(field);
    }
  };
  const visit = (p: Predicate): void => {
    if (p.type === "truthinessCheck" && !p.negated) {
      add(p.subject);
      return;
    }

    if (p.type === "comparison" && p.op === "eq") {
      add(p.left);
      add(p.right);
      return;
    }

    if (p.type === "compound" && p.op === "and") {
      p.operands.forEach(visit);
    }
  };
  conditions.forEach(visit);
  return out;
}

/** Whether the branch runs on any status the response's span admits. */
function branchAdmitsResponse(
  ct: Transition,
  r: ProviderResponse,
  reading: ResponseReading,
): boolean {
  for (let status = r.min; status <= r.max; status++) {
    if (
      branchRunsOnStatus(
        ct,
        status,
        reading.statusAccessors,
        reading.successAccessors,
      )
    ) {
      return true;
    }
  }

  return false;
}

/** The responses `ct` runs on whose bodies may have every field its guards require. */
export function responsesOnBranch(
  ct: Transition,
  responses: readonly ProviderResponse[],
  reading: ResponseReading,
): ProviderResponse[] {
  const required = [
    ...requiredBodyFields(ct.conditions, reading.notBodyFields),
  ];
  return responses.filter(
    (r) =>
      branchAdmitsResponse(ct, r, reading) &&
      required.every((field) => !pathAbsent(r.body, [field])),
  );
}
