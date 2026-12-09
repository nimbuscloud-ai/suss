/**
 * Would this consumer path misread a response the provider sends?
 *
 * A path that reads a field off the response body, on a response whose
 * body does not include that field, gets undefined back and no error
 * says so. That is the outcome this check reports, and it fires only
 * when nothing on the path tells that response apart from one whose
 * body includes the field. The README beside this file says what
 * counts as telling responses apart and why each rule is so narrow.
 *
 * The provider's responses are its extracted transitions; in a pair
 * against an OpenAPI or ts-rest document those are the declared
 * responses.
 */

import { readPathStatus } from "../body/bodyCompatibility.js";
import {
  analyzeConditionReads,
  containerAllowsStatedNull,
  narrowShape,
  transitionsForDefaultCheck,
} from "../body/narrowUnion.js";
import { lowWhereKeysUnsettled } from "../body/unsettledKeys.js";
import { markedLow } from "../confidence.js";
import {
  bodyAccessorsFor,
  statusAccessorsFor,
  successAccessorsFor,
  unwrapBodyField,
} from "../contract/declaredContract.js";
import {
  bodyFieldsConsumerTests,
  failureOnlyBodyFields,
  falsyBodyField,
  fieldIsFalsy,
} from "./contentDiscrimination.js";
import {
  extractResponseStatus,
  extractResponseStatusRange,
  makeBoundary,
  makeSide,
  type StatusAccessors,
} from "./responseMatch.js";
import { branchRunsOnStatus, isStatusPredicate } from "./statusRanges.js";

import type {
  BehavioralSummary,
  Finding,
  Predicate,
  Transition,
  TypeShape,
  ValueRef,
} from "@suss/behavioral-ir";

/**
 * One response with a body. A literal status spans `[status, status]`,
 * "4XX" spans its whole class, and `label` is what a finding prints.
 */
interface ProviderResponse {
  min: number;
  max: number;
  label: string;
  body: TypeShape;
  transitionId: string;
}

function providerResponses(provider: BehavioralSummary): ProviderResponse[] {
  const out: ProviderResponse[] = [];
  for (const t of provider.transitions) {
    if (t.output.type !== "response" || t.output.body === null) {
      continue;
    }
    const status = extractResponseStatus(t);
    if (status !== null) {
      out.push({
        min: status,
        max: status,
        label: String(status),
        body: t.output.body,
        transitionId: t.id,
      });
      continue;
    }
    const range = extractResponseStatusRange(t);
    if (range !== null) {
      out.push({
        min: range.min,
        max: range.max,
        label: range.spec,
        body: t.output.body,
        transitionId: t.id,
      });
    }
  }
  return out;
}

/** Whether some status falls in both spans. */
function spansIntersect(
  a: { min: number; max: number },
  b: { min: number; max: number },
): boolean {
  return a.min <= b.max && a.max >= b.min;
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
  const visit = (p: Predicate): void => {
    if (p.type === "truthinessCheck" && !p.negated) {
      const field = outermostField(p.subject);
      if (field !== null && !skip.has(field)) {
        out.add(field);
      }
      return;
    }
    if (p.type === "comparison" && p.op === "eq") {
      for (const side of [p.left, p.right]) {
        const field = outermostField(side);
        if (field !== null && !skip.has(field)) {
          out.add(field);
        }
      }
      return;
    }
    if (p.type === "compound" && p.op === "and") {
      for (const operand of p.operands) {
        visit(operand);
      }
    }
  };
  for (const condition of conditions) {
    visit(condition);
  }
  return out;
}

/** Whether a body may include `path`. A shape suss cannot see into may. */
function carriesPath(body: TypeShape, path: readonly string[]): boolean {
  return readPathStatus(body, path) !== "nomatch";
}

/** Whether the branch runs on any status the response's span admits. */
function branchAdmitsResponse(
  ct: Transition,
  r: ProviderResponse,
  statusAccessors: StatusAccessors,
  successAccessors: StatusAccessors,
): boolean {
  for (let status = r.min; status <= r.max; status++) {
    if (branchRunsOnStatus(ct, status, statusAccessors, successAccessors)) {
      return true;
    }
  }

  return false;
}

/** Whether `ct` has no status guard and handles `r` through a falsy body-field test (`!data.exists`). */
function handlesNullableByFalsyGuard(
  ct: Transition,
  r: ProviderResponse,
  statusAccessors: StatusAccessors,
  successAccessors: StatusAccessors,
  accessors: ReadonlySet<string>,
): boolean {
  if (
    ct.conditions.some((pred) =>
      isStatusPredicate(pred, statusAccessors, successAccessors),
    )
  ) {
    return false;
  }

  return ct.conditions.some((pred) => {
    const field = falsyBodyField(pred, accessors);
    return field !== null && fieldIsFalsy(r.body, field);
  });
}

function pathNoun(ct: Transition): string {
  return ct.isDefault
    ? "The consumer's fall-through path"
    : "This consumer branch";
}

function describeMisread(
  ct: Transition,
  field: string,
  label: string,
  carrier: string | null,
): string {
  const opening = `${pathNoun(ct)} reads "${field}", but the ${label} body the provider sends does not include it`;
  if (carrier === null) {
    return `${opening}, and neither does any other response.`;
  }

  return `${opening}, and nothing on the path tells the ${label} apart from the ${carrier} whose body does include it.`;
}

function describePartialUnion(
  ct: Transition,
  field: string,
  label: string,
): string {
  return `${pathNoun(ct)} reads "${field}", which only some variants of the ${label} body the provider sends include.`;
}

const FIELDS_LISTED = 3;

function listedFields(fields: readonly string[]): string {
  const quoted = fields.slice(0, FIELDS_LISTED).map((f) => `"${f}"`);
  const rest = fields.length - quoted.length;
  if (rest > 0) {
    return `${quoted.join(", ")} and ${rest} more`;
  }

  return quoted.join(", ");
}

function describeNullableDeref(
  ct: Transition,
  containerPath: readonly string[],
  fields: readonly string[],
  label: string,
): { description: string; reason: string } {
  if (containerPath.length === 0) {
    return {
      description: `${pathNoun(ct)} reads ${listedFields(fields)} off the ${label} body, which the provider allows to be null.`,
      reason: `suss couldn't tell whether this path checks that the ${label} body isn't null first`,
    };
  }

  const container = containerPath.join(".");
  const qualified = fields.map((field) => `${container}.${field}`);
  return {
    description: `${pathNoun(ct)} reads ${listedFields(qualified)} off "${container}" in the ${label} body, which the provider allows to be null.`,
    reason: `suss couldn't tell whether this path checks that "${container}" isn't null first`,
  };
}

/**
 * Every field path a consumer branch reads off the body, excluding top-level
 * body accessors and top-level leaf fields that the consumer's guards test.
 */
function collectReadPaths(
  shape: Extract<TypeShape, { type: "record" }>,
  tested: ReadonlySet<string>,
  accessors: ReadonlySet<string>,
): string[][] {
  const out: string[][] = [];
  const walk = (
    node: Extract<TypeShape, { type: "record" }>,
    prefix: readonly string[],
  ): void => {
    for (const [key, child] of Object.entries(node.properties)) {
      const hasChildren =
        child.type === "record" && Object.keys(child.properties).length > 0;
      if (prefix.length === 0) {
        if (accessors.has(key)) {
          continue;
        }

        if (tested.has(key) && !hasChildren) {
          continue;
        }
      }

      const next = [...prefix, key];
      if (hasChildren) {
        walk(child, next);
      } else {
        out.push(next);
      }
    }
  };

  walk(shape, []);
  return out;
}

interface ContainerDeref {
  containerPath: string[];
  fields: string[];
}

/**
 * Every container path whose properties `ct` reads, either through
 * `expectedInput` or through an unguarded body-field test in `ct.conditions`.
 */
function collectContainerDerefs(
  shape: TypeShape | null,
  accessors: ReadonlySet<string>,
  guardSkip: ReadonlySet<string>,
  shortCircuitGuarded: ReadonlySet<string>,
  unguarded: readonly string[][],
): ContainerDeref[] {
  const byContainer = new Map<
    string,
    { containerPath: string[]; fields: Set<string> }
  >();

  const record = (containerPath: readonly string[], field: string): void => {
    const id = containerPath.join("\0");
    const entry = byContainer.get(id) ?? {
      containerPath: [...containerPath],
      fields: new Set<string>(),
    };
    entry.fields.add(field);
    byContainer.set(id, entry);
  };

  if (shape !== null && shape.type === "record") {
    const walk = (
      node: Extract<TypeShape, { type: "record" }>,
      containerPath: readonly string[],
    ): void => {
      const containerId = containerPath.join("\0");
      for (const [key, child] of Object.entries(node.properties)) {
        if (containerPath.length === 0 && accessors.has(key)) {
          continue;
        }

        const hasChildren =
          child.type === "record" && Object.keys(child.properties).length > 0;
        if (shortCircuitGuarded.has(`${containerId}\0${key}`) && !hasChildren) {
          continue;
        }

        record(containerPath, key);
        if (hasChildren) {
          walk(child, [...containerPath, key]);
        }
      }
    };

    walk(shape, []);
  }

  for (const full of unguarded) {
    const containerPath = full.slice(0, -1);
    const field = full[full.length - 1] as string;
    if (containerPath.length === 0 && guardSkip.has(field)) {
      continue;
    }

    record(containerPath, field);
  }

  return [...byContainer.values()].map(({ containerPath, fields }) => ({
    containerPath,
    fields: [...fields],
  }));
}

function groupBySpan(list: readonly ProviderResponse[]): ProviderResponse[][] {
  const bySpan = new Map<string, ProviderResponse[]>();
  for (const r of list) {
    const key = `${r.min}:${r.max}`;
    bySpan.set(key, [...(bySpan.get(key) ?? []), r]);
  }

  // Narrowest span first, so an arrival is claimed once, under the
  // most specific label ("404" before "4XX").
  return [...bySpan.values()].sort(
    (a, b) => a[0].max - a[0].min - (b[0].max - b[0].min),
  );
}

export function checkResponseMisread(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
): Finding[] {
  const responses = providerResponses(provider);
  if (responses.length === 0) {
    return [];
  }

  const findings: Finding[] = [];
  const boundary = makeBoundary(provider, consumer);
  const statusAccessors = statusAccessorsFor(consumer);
  const successAccessors = successAccessorsFor(consumer);
  const accessors = new Set(bodyAccessorsFor(consumer));
  const tested = bodyFieldsConsumerTests(consumer);
  const failureOnly = new Set(
    failureOnlyBodyFields(provider).flatMap((entry) => [...entry.fields]),
  );
  const guardSkip = new Set([
    ...statusAccessors.members,
    ...successAccessors.members,
    ...accessors,
  ]);
  const transitions = transitionsForDefaultCheck(consumer.transitions, (pred) =>
    isStatusPredicate(pred, statusAccessors, successAccessors),
  );

  for (const ct of transitions) {
    const shape =
      ct.expectedInput !== undefined && ct.expectedInput !== null
        ? unwrapBodyField(ct.expectedInput, consumer)
        : null;
    const { shortCircuitGuarded, unguarded } = analyzeConditionReads(
      ct.conditions,
      accessors,
    );
    const readPaths =
      shape !== null && shape.type === "record"
        ? collectReadPaths(shape, tested, accessors)
        : [];
    const derefs = collectContainerDerefs(
      shape,
      accessors,
      guardSkip,
      shortCircuitGuarded,
      unguarded,
    );
    if (readPaths.length === 0 && derefs.length === 0) {
      continue;
    }

    const required = requiredBodyFields(ct.conditions, guardSkip);
    const admitted = responses.filter(
      (r) =>
        branchAdmitsResponse(ct, r, statusAccessors, successAccessors) &&
        [...required].every((field) => carriesPath(r.body, [field])),
    );

    const groups = groupBySpan(admitted);
    const claimed = new Map<string, ProviderResponse[]>();
    const claimedNull = new Map<string, ProviderResponse[]>();

    for (const group of groups) {
      const span = group[0];
      // The absence proof takes in every response the same status may
      // arrive with: a declared 404 and a declared 4XX alike.
      const arrivals = responses.filter((r) => spansIntersect(r, span));
      const narrowedArrivals = arrivals.map((r) => ({
        ...r,
        narrowed: narrowShape(r.body, ct.conditions, accessors),
      }));
      // A field only a failure body includes marks that case, so reading
      // it says nothing about the 2xx. The coverage README explains.
      const success = span.min >= 200 && span.max < 300;
      const claims = success
        ? readPaths.filter((path) => !failureOnly.has(path[0] as string))
        : readPaths;

      for (const readPath of claims) {
        for (let len = 1; len <= readPath.length; len++) {
          const prefix = readPath.slice(0, len);
          const dotted = prefix.join(".");
          const statuses = narrowedArrivals.map((r) =>
            readPathStatus(r.narrowed, prefix),
          );
          const allMissing = statuses.every((s) => s === "nomatch");
          const partialUnion =
            len === readPath.length &&
            statuses.some((s) => s === "partial") &&
            statuses.every((s) => s === "partial" || s === "nomatch");

          if (!allMissing && !partialUnion) {
            continue;
          }

          const already = claimed.get(dotted) ?? [];
          if (already.some((prior) => spansIntersect(prior, span))) {
            break;
          }

          claimed.set(dotted, [...already, span]);
          const cited = arrivals.map((r) => ({
            transitionId: r.transitionId,
            path: prefix.slice(0, -1),
            keys: prefix.slice(-1),
          }));

          if (allMissing) {
            const carrier =
              responses.find(
                (r) => !spansIntersect(r, span) && carriesPath(r.body, prefix),
              )?.label ?? null;
            const finding: Finding = {
              kind: "misreadProviderResponse",
              aspect: "read",
              boundary,
              provider: makeSide(provider, group[0].transitionId),
              consumer: makeSide(consumer, ct.id),
              // The path runs on a response the provider sends and reads a
              // value that is not there, so this is an error (#471).
              description: describeMisread(ct, dotted, span.label, carrier),
              severity: "error",
            };
            findings.push(lowWhereKeysUnsettled(finding, provider, cited));
            break;
          }

          const finding: Finding = markedLow(
            {
              kind: "misreadProviderResponse",
              aspect: "read",
              boundary,
              provider: makeSide(provider, group[0].transitionId),
              consumer: makeSide(consumer, ct.id),
              description: describePartialUnion(ct, dotted, span.label),
              severity: "error",
            },
            `only some variants of the ${span.label} body union have "${dotted}", and suss couldn't tell whether this path narrows to them`,
          );
          findings.push(lowWhereKeysUnsettled(finding, provider, cited));
          break;
        }
      }

      for (const { containerPath, fields } of derefs) {
        const relevant =
          success && containerPath.length === 0
            ? fields.filter((field) => !failureOnly.has(field))
            : fields;
        if (relevant.length === 0) {
          continue;
        }

        const nullable = group.find((r) =>
          containerAllowsStatedNull(
            narrowShape(r.body, ct.conditions, accessors),
            containerPath,
          ),
        );
        if (nullable === undefined) {
          continue;
        }

        const key = containerPath.join(".");
        const already = claimedNull.get(key) ?? [];
        if (already.some((prior) => spansIntersect(prior, span))) {
          continue;
        }

        claimedNull.set(key, [...already, span]);
        const { description, reason } = describeNullableDeref(
          ct,
          containerPath,
          relevant,
          span.label,
        );
        const finding = markedLow(
          {
            kind: "misreadProviderResponse",
            aspect: "read",
            boundary,
            provider: makeSide(provider, nullable.transitionId),
            consumer: makeSide(consumer, ct.id),
            description,
            severity: "error",
          },
          reason,
        );
        findings.push(
          containerPath.length === 0
            ? finding
            : lowWhereKeysUnsettled(finding, provider, [
                {
                  transitionId: nullable.transitionId,
                  path: containerPath.slice(0, -1),
                  keys: containerPath.slice(-1),
                },
              ]),
        );
      }
    }

    // A falsy-field guard (`!data.exists`) handles a failure response whose
    // body may be null, and evaluating `data.exists` throws on the null body.
    if (unguarded.length > 0) {
      const falsyHandled = responses.filter(
        (r) =>
          !admitted.includes(r) &&
          handlesNullableByFalsyGuard(
            ct,
            r,
            statusAccessors,
            successAccessors,
            accessors,
          ),
      );
      const rootConditionFields = [
        ...new Set(
          unguarded
            .filter((p) => p.length === 1 && !guardSkip.has(p[0] as string))
            .map((p) => p[0] as string),
        ),
      ];
      if (rootConditionFields.length > 0) {
        for (const group of groupBySpan(falsyHandled)) {
          const span = group[0];
          const nullable = group.find((r) =>
            containerAllowsStatedNull(
              narrowShape(r.body, ct.conditions, accessors),
              [],
            ),
          );
          if (nullable === undefined) {
            continue;
          }

          const already = claimedNull.get("") ?? [];
          if (already.some((prior) => spansIntersect(prior, span))) {
            continue;
          }

          claimedNull.set("", [...already, span]);
          const { description, reason } = describeNullableDeref(
            ct,
            [],
            rootConditionFields,
            span.label,
          );
          findings.push(
            markedLow(
              {
                kind: "misreadProviderResponse",
                aspect: "read",
                boundary,
                provider: makeSide(provider, nullable.transitionId),
                consumer: makeSide(consumer, ct.id),
                description,
                severity: "error",
              },
              reason,
            ),
          );
        }
      }
    }
  }

  return findings;
}
