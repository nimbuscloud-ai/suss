/**
 * Compares response bodies across a boundary. For each consumer branch
 * that reads fields off the body, the provider responses with the same
 * status are checked for every field the consumer reads.
 */

import { copesWithout, isOptionalShape, neededKeys } from "@suss/behavioral-ir";
import { ownValue } from "@suss/ir-core";

import {
  bodyAccessorsFor,
  statusAccessorsFor,
  unwrapBodyField,
} from "../contract/declaredContract.js";
import { lowWhereNeverSent } from "../contract/partlyRead.js";
import { failureOnlyBodyFields } from "../coverage/contentDiscrimination.js";
import { branchesToRead } from "../coverage/rejoinedPaths.js";
import {
  consumerExpectedStatuses,
  extractResponseStatus,
  extractResponseStatusRange,
  isSuccessStatus,
  makeBoundary,
  makeSide,
} from "../coverage/responseMatch.js";
import { narrowShape } from "./narrowUnion.js";
import { flatVariants, withoutNull, withoutVariants } from "./unionVariants.js";
import { type KeysAt, lowWhereKeysUnsettled } from "./unsettledKeys.js";

import type {
  BehavioralSummary,
  Finding,
  Transition,
  TypeShape,
} from "@suss/behavioral-ir";
import type { MatchResult } from "../match.js";

/**
 * How a provider shape covers one read path:
 * - "match": every non-null variant has it (or a dictionary covers it)
 * - "nomatch": every non-null variant provably lacks it
 * - "partial": at least one non-null variant lacks it and another has or may have it
 * - "unknown": no variant provably lacks it, and at least one is opaque or has spreads
 */
export type PathCoverage = "match" | "nomatch" | "partial" | "unknown";

/** Field coverage of a consumer shape against a provider shape. */
export interface ConsumerFieldCoverage {
  result: MatchResult;
  /** Fields absent from every non-null variant of the provider shape. */
  missingEverywhere: string[];
  /** Fields absent from at least one non-null variant while another has or may have them. */
  missingInSome: string[];
}

function combineUnionPathStatuses(
  statuses: readonly PathCoverage[],
): PathCoverage {
  if (statuses.every((s) => s === "match")) {
    return "match";
  }

  if (statuses.every((s) => s === "nomatch")) {
    return "nomatch";
  }

  if (statuses.some((s) => s === "partial" || s === "nomatch")) {
    return "partial";
  }

  return "unknown";
}

/**
 * How `body` covers `path` on a branch whose guards narrow it to
 * `narrowed`. The guards don't say whether a read came before them, so
 * narrowing only clears a field some variants lack. A field no variant
 * has stays missing, and one the narrowed variants lack is still only
 * missing from some.
 */
export function coverageOnBranch(
  body: TypeShape,
  narrowed: TypeShape,
  path: readonly string[],
): PathCoverage {
  const whole = readPathStatus(body, path);
  if (whole !== "partial") {
    return whole;
  }

  const within = readPathStatus(narrowed, path);
  return within === "match" || within === "unknown" ? within : "partial";
}

/** Whether `provider` covers the field at `path` across every non-null variant. */
export function readPathStatus(
  provider: TypeShape,
  path: readonly string[],
): PathCoverage {
  if (path.length === 0) {
    return "match";
  }

  // A field that may be left out or null has the object's fields whenever
  // it has any. Optionality and null dereferences are reported separately.
  const present = withoutNull(unwrapOptional(provider));

  if (present.type === "unknown" || present.type === "ref") {
    return "unknown";
  }

  if (present.type === "dictionary") {
    return "match";
  }

  if (present.type === "union") {
    return combineUnionPathStatuses(
      flatVariants(present).map((variant) => readPathStatus(variant, path)),
    );
  }

  if (present.type === "record") {
    const [head, ...rest] = path;
    const providerProp = ownValue(present.properties, head as string);
    if (providerProp === undefined) {
      return present.spreads && present.spreads.length > 0
        ? "unknown"
        : "nomatch";
    }

    return readPathStatus(providerProp, rest);
  }

  if (path[0] === "length" && hasLength(present)) {
    return readPathStatus({ type: "integer" }, path.slice(1));
  }

  return "nomatch";
}

/** A string or an array has a `length` without the provider declaring one. */
function hasLength(shape: TypeShape): boolean {
  return (
    shape.type === "text" ||
    shape.type === "array" ||
    (shape.type === "literal" && typeof shape.value === "string")
  );
}

/**
 * Compare every field path `consumer` reads against `provider`, splitting
 * missing fields into those no variant has and those only some variants
 * have. `narrowed` is the provider shape the branch's guards leave, which
 * can clear a field only some variants have.
 */
export function analyzeConsumerFields(
  provider: TypeShape,
  consumer: TypeShape,
  narrowed: TypeShape = provider,
): ConsumerFieldCoverage {
  if (consumer.type === "unknown" || copesWithout(consumer)) {
    return { result: "match", missingEverywhere: [], missingInSome: [] };
  }

  if (consumer.type !== "record") {
    // Field tracking records consumer reads as a record, so this is not expected.
    return { result: "unknown", missingEverywhere: [], missingInSome: [] };
  }

  const missingEverywhere: string[] = [];
  const missingInSome: string[] = [];
  let sawUnknown = false;
  const coverageOf = (path: readonly string[]): PathCoverage =>
    coverageOnBranch(provider, narrowed, path);

  const walk = (node: TypeShape, prefix: readonly string[]): void => {
    if (node.type === "unknown") {
      return;
    }

    if (node.type !== "record") {
      sawUnknown = true;
      return;
    }

    for (const [key = "", ...others] of neededKeys(node)) {
      const nextPath = [...prefix, key];
      const dotted = nextPath.join(".");
      if (others.length > 0) {
        const paths = [key, ...others].map((one) => [...prefix, one]);
        if (paths.every((one) => coverageOf(one) === "nomatch")) {
          missingEverywhere.push(...paths.map((one) => one.join(".")));
        }
        continue;
      }

      const child = node.properties[key] as TypeShape;
      const status = coverageOf(nextPath);

      if (status === "nomatch") {
        missingEverywhere.push(dotted);
        continue;
      }

      if (child.type === "record" && Object.keys(child.properties).length > 0) {
        walk(child, nextPath);
        continue;
      }

      if (child.type !== "unknown" && child.type !== "record") {
        sawUnknown = true;
        continue;
      }

      if (status === "partial") {
        missingInSome.push(dotted);
        continue;
      }

      if (status === "unknown") {
        sawUnknown = true;
      }
    }
  };

  walk(consumer, []);
  return {
    result: fieldsResult(missingEverywhere, missingInSome, sawUnknown),
    missingEverywhere,
    missingInSome,
  };
}

function fieldsResult(
  missingEverywhere: readonly string[],
  missingInSome: readonly string[],
  sawUnknown: boolean,
): MatchResult {
  if (missingEverywhere.length > 0 || missingInSome.length > 0) {
    return "nomatch";
  }

  return sawUnknown ? "unknown" : "match";
}

/**
 * The paths where the consumer reads a field the provider declares as
 * optional (`union<T, undefined>`).
 *
 * Field presence still matches for these, but the consumer depends on a
 * value the provider may leave out.
 */
export function findOptionalAccesses(
  provider: TypeShape,
  consumer: TypeShape,
  prefix: string[] = [],
): string[][] {
  if (consumer.type !== "record") {
    return [];
  }

  const present = withoutNull(provider);
  if (present.type === "union") {
    const seen = new Set<string>();
    const out: string[][] = [];
    for (const variant of flatVariants(present)) {
      for (const path of findOptionalAccesses(variant, consumer, prefix)) {
        const key = path.join("\0");
        if (!seen.has(key)) {
          seen.add(key);
          out.push(path);
        }
      }
    }

    return out;
  }

  if (present.type !== "record") {
    return [];
  }

  const out: string[][] = [];
  for (const key of Object.keys(consumer.properties)) {
    const providerProp = present.properties[key];
    if (providerProp === undefined) {
      continue;
    }

    if (
      isOptionalShape(providerProp) &&
      !copesWithout(consumer.properties[key])
    ) {
      out.push([...prefix, key]);
    }

    const inner = unwrapOptional(providerProp);
    out.push(
      ...findOptionalAccesses(inner, consumer.properties[key], [
        ...prefix,
        key,
      ]),
    );
  }

  return out;
}

/** The last key of a path `findOptionalAccesses` gives, in the record the rest of the path leads to. */
function keyAt(transitionId: string, path: readonly string[]): KeysAt {
  return {
    transitionId,
    path: path.slice(0, -1),
    keys: path.slice(-1),
  };
}

function unwrapOptional(shape: TypeShape): TypeShape {
  return withoutVariants(shape, (variant) => variant.type === "undefined");
}

/**
 * The consumer's expected shape with `drop` taken off the top level.
 * Two kinds of field are dropped: a field the provider returns only on
 * a failure, which tells the consumer which case came back, and the
 * accessor the client reads the body through, which belongs to the
 * response object and not the body.
 */
function withoutFields(shape: TypeShape, drop: ReadonlySet<string>): TypeShape {
  if (shape.type !== "record" || drop.size === 0) {
    return shape;
  }
  const properties = Object.fromEntries(
    Object.entries(shape.properties).filter(([key]) => !drop.has(key)),
  );
  return { ...shape, properties };
}

/**
 * The label a finding uses for a success response ("200", or "2XX" for
 * a declared range), or null when the transition is not a success
 * response.
 */
function successResponseLabel(pt: Transition): string | null {
  const status = extractResponseStatus(pt);
  if (status !== null) {
    return isSuccessStatus(status) ? String(status) : null;
  }
  const range = extractResponseStatusRange(pt);
  if (range !== null && range.min >= 200 && range.max < 300) {
    return range.spec;
  }
  return null;
}

export function checkBodyCompatibility(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
): Finding[] {
  const findings: Finding[] = [];
  const boundary = makeBoundary(provider, consumer);
  const statusAccessors = statusAccessorsFor(consumer);
  const bodyAccessors = new Set(bodyAccessorsFor(consumer));
  const notAClaimAbout200 = new Set([
    ...failureOnlyBodyFields(provider).flatMap((entry) => [...entry.fields]),
    ...bodyAccessors,
  ]);

  for (const ct of branchesToRead(consumer)) {
    const expectedInput = ct.expectedInput;
    if (expectedInput === undefined || expectedInput === null) {
      continue;
    }

    const consumerStatuses = consumerExpectedStatuses(ct, statusAccessors);

    for (const status of consumerStatuses) {
      // A range transition ("4XX") is the declared response for every
      // member, so a branch on 404 is compared against its body.
      const matchingProviderTransitions = provider.transitions.filter((pt) => {
        const providerStatus = extractResponseStatus(pt);
        if (providerStatus !== null) {
          return providerStatus === status;
        }
        const range = extractResponseStatusRange(pt);
        return range !== null && status >= range.min && status <= range.max;
      });

      for (const pt of matchingProviderTransitions) {
        if (pt.output.type !== "response") {
          continue;
        }
        const providerBody = pt.output.body;
        if (providerBody === null) {
          continue;
        }

        const consumerBodyShape = unwrapBodyField(expectedInput, consumer);
        const narrowedBody = narrowShape(
          providerBody,
          ct.conditions,
          bodyAccessors,
        );

        const { result } = analyzeConsumerFields(
          providerBody,
          consumerBodyShape,
          narrowedBody,
        );

        // checkResponseMisread reports a read of a field the body lacks, so
        // this check reports only what it could not compare.
        if (result === "unknown") {
          findings.push({
            kind: "lowConfidence",
            boundary,
            provider: makeSide(provider, pt.id),
            consumer: makeSide(consumer, ct.id),
            description: `The provider's body on status ${status} could not be fully compared with what the consumer reads`,
            severity: "info",
          });
        }

        for (const path of findOptionalAccesses(
          narrowedBody,
          consumerBodyShape,
        )) {
          findings.push(
            lowWhereKeysUnsettled(
              {
                kind: "consumerContractViolation",
                boundary,
                provider: makeSide(provider, pt.id),
                consumer: makeSide(consumer, ct.id),
                description: `Consumer reads "${path.join(".")}" on status ${status}, but the provider declares it optional`,
                severity: "info",
                missing: "nothing",
              },
              provider,
              [keyAt(pt.id, path)],
            ),
          );
        }
      }
    }

    if (consumerStatuses.length === 0 && ct.isDefault) {
      for (const pt of provider.transitions) {
        const successLabel = successResponseLabel(pt);
        if (successLabel === null) {
          continue;
        }
        if (pt.output.type !== "response" || pt.output.body === null) {
          continue;
        }
        const consumerBodyShape = withoutFields(
          unwrapBodyField(expectedInput, consumer),
          notAClaimAbout200,
        );
        const narrowedBody = narrowShape(
          pt.output.body,
          ct.conditions,
          bodyAccessors,
        );
        for (const path of findOptionalAccesses(
          narrowedBody,
          consumerBodyShape,
        )) {
          findings.push(
            lowWhereKeysUnsettled(
              {
                kind: "consumerContractViolation",
                boundary,
                provider: makeSide(provider, pt.id),
                consumer: makeSide(consumer, ct.id),
                description: `Consumer reads "${path.join(".")}" on default branch (status ${successLabel}), but the provider declares it optional`,
                severity: "info",
                missing: "nothing",
              },
              provider,
              [keyAt(pt.id, path)],
            ),
          );
        }
      }
    }
  }

  return lowWhereNeverSent(findings, provider);
}
