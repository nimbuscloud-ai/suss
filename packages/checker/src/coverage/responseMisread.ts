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

import { coverageOnBranch } from "../body/bodyCompatibility.js";
import { narrowShape } from "../body/narrowUnion.js";
import { lowWhereKeysUnsettled } from "../body/unsettledKeys.js";
import { markedLow } from "../confidence.js";
import { unwrapBodyField } from "../contract/declaredContract.js";
import {
  bodyFieldsConsumerTests,
  failureOnlyBodyFields,
} from "./contentDiscrimination.js";
import { branchesToRead } from "./rejoinedPaths.js";
import { makeBoundary, makeSide } from "./responseMatch.js";
import {
  groupBySpan,
  pathAbsent,
  pathNoun,
  type ProviderResponse,
  providerResponses,
  responseReadingFor,
  responsesOnBranch,
  spansIntersect,
} from "./sentResponses.js";

import type {
  BehavioralSummary,
  Finding,
  Transition,
  TypeShape,
} from "@suss/behavioral-ir";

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

/**
 * Every field path a consumer branch reads off the body, leaving out the
 * body accessors and the top-level fields the consumer's guards test.
 */
function readPathsOf(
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
      const atTop = prefix.length === 0;
      if (atTop && (accessors.has(key) || (tested.has(key) && !hasChildren))) {
        continue;
      }

      const next = [...prefix, key];
      if (hasChildren) {
        walk(child, next);
        continue;
      }

      out.push(next);
    }
  };

  walk(shape, []);
  return out;
}

/** A response the same status may arrive with, and its body as the branch's guards narrow it. */
interface Arrival {
  response: ProviderResponse;
  narrowed: TypeShape;
}

/** What reading one field path finds across the responses a status may arrive with. */
type ReadOutcome = "absent" | "inSomeVariants" | null;

function readOutcome(
  arrivals: readonly Arrival[],
  prefix: readonly string[],
  wholePath: boolean,
): ReadOutcome {
  if (arrivals.every((a) => pathAbsent(a.response.body, prefix))) {
    return "absent";
  }

  if (!wholePath) {
    return null;
  }

  const coverage = arrivals.map((a) =>
    coverageOnBranch(a.response.body, a.narrowed, prefix),
  );
  return coverage.some((c) => c === "partial") &&
    coverage.every((c) => c === "partial" || c === "nomatch")
    ? "inSomeVariants"
    : null;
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
  const reading = responseReadingFor(consumer);
  const tested = bodyFieldsConsumerTests(consumer);
  const failureOnly = new Set(
    failureOnlyBodyFields(provider).flatMap((entry) => [...entry.fields]),
  );

  for (const ct of branchesToRead(consumer)) {
    const expectedInput = ct.expectedInput;
    if (expectedInput === undefined || expectedInput === null) {
      continue;
    }

    const shape = unwrapBodyField(expectedInput, consumer);
    if (shape.type !== "record") {
      continue;
    }

    const reads = readPathsOf(shape, tested, reading.bodyAccessors);
    if (reads.length === 0) {
      continue;
    }

    const claimed = new Map<string, ProviderResponse[]>();
    for (const group of groupBySpan(responsesOnBranch(ct, responses, reading))) {
      const span = group[0] as ProviderResponse;
      // The absence proof takes in every response the same status may
      // arrive with: a declared 404 and a declared 4XX alike.
      const arrivals: Arrival[] = responses
        .filter((r) => spansIntersect(r, span))
        .map((response) => ({
          response,
          narrowed: narrowShape(
            response.body,
            ct.conditions,
            reading.bodyAccessors,
          ),
        }));
      // A field only a failure body includes marks that case, so reading
      // it says nothing about the 2xx. The coverage README explains.
      const success = span.min >= 200 && span.max < 300;
      const claims = success
        ? reads.filter((path) => !failureOnly.has(path[0] as string))
        : reads;

      for (const readPath of claims) {
        for (let len = 1; len <= readPath.length; len++) {
          const prefix = readPath.slice(0, len);
          const outcome = readOutcome(
            arrivals,
            prefix,
            len === readPath.length,
          );
          if (outcome === null) {
            continue;
          }

          const dotted = prefix.join(".");
          const already = claimed.get(dotted) ?? [];
          if (already.some((prior) => spansIntersect(prior, span))) {
            break;
          }

          claimed.set(dotted, [...already, span]);
          const finding: Finding = {
            kind: "misreadProviderResponse",
            aspect: "read",
            boundary,
            provider: makeSide(provider, span.transitionId),
            consumer: makeSide(consumer, ct.id),
            // The path runs on a response the provider sends and reads a
            // value that is not there, so this is an error (#471).
            description:
              outcome === "absent"
                ? describeMisread(
                    ct,
                    dotted,
                    span.label,
                    carrierOf(responses, span, prefix),
                  )
                : `${pathNoun(ct)} reads "${dotted}", which only some variants of the ${span.label} body the provider sends include.`,
            severity: "error",
          };
          const cited = arrivals.map((a) => ({
            transitionId: a.response.transitionId,
            path: prefix.slice(0, -1),
            keys: prefix.slice(-1),
          }));
          findings.push(
            lowWhereKeysUnsettled(
              outcome === "absent"
                ? finding
                : markedLow(
                    finding,
                    `only some variants of the ${span.label} body union have "${dotted}", and suss couldn't tell whether this path narrows to them`,
                  ),
              provider,
              cited,
            ),
          );
          break;
        }
      }
    }
  }

  return findings;
}

/** The label of a response on another status whose body may include `path`. */
function carrierOf(
  responses: readonly ProviderResponse[],
  span: ProviderResponse,
  path: readonly string[],
): string | null {
  return (
    responses.find(
      (r) => !spansIntersect(r, span) && !pathAbsent(r.body, path),
    )?.label ?? null
  );
}
