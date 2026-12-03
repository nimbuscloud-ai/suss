/**
 * A provider's responses without the null variants a document leaves
 * unstated.
 *
 * An OpenAPI 3.0 document can't say whether a field written as a bare
 * `$ref` may be null, and its reader marks the null it adds there
 * `unstated`. A consumer reads the provider's response as the actual
 * side, where an unstated null asks nothing of it. The checks that walk
 * a body field by field would take the variant for a body that may be
 * null and stop seeing its fields, so they get the responses without it.
 * Comparing a handler with its own document keeps every unstated null,
 * because there the document is the declared side, where the variant
 * accepts a null.
 */

import { readHttpMetadata } from "@suss/behavioral-ir";
import { withChildShapes } from "@suss/ir-core";

import type {
  BehavioralSummary,
  HttpDeclaredContract,
  TypeShape,
} from "@suss/behavioral-ir";

export function isUnstatedNull(shape: TypeShape): boolean {
  return shape.type === "null" && shape.unstated === true;
}

/** The shape with every unstated null taken out, at any depth. */
export function withoutUnstatedNull(shape: TypeShape): TypeShape {
  const inner = withChildShapes(shape, withoutUnstatedNull);
  if (inner.type !== "union") {
    return inner;
  }
  const variants = inner.variants.filter((v) => !isUnstatedNull(v));
  if (variants.length === 0 || variants.length === inner.variants.length) {
    return inner;
  }
  return variants.length === 1
    ? (variants[0] as TypeShape)
    : { ...inner, variants };
}

/** The summary with the unstated nulls taken out of its responses and its declared contract. */
export function responsesWithoutUnstatedNull(
  summary: BehavioralSummary,
): BehavioralSummary {
  const http = readHttpMetadata(summary);
  const contract = http?.declaredContract;
  return {
    ...summary,
    transitions: summary.transitions.map((transition) =>
      transition.output.type === "response" && transition.output.body !== null
        ? {
            ...transition,
            output: {
              ...transition.output,
              body: withoutUnstatedNull(transition.output.body),
            },
          }
        : transition,
    ),
    ...(http === undefined || contract === undefined
      ? {}
      : {
          metadata: {
            ...summary.metadata,
            http: {
              ...http,
              declaredContract: contractWithoutUnstatedNull(contract),
            },
          },
        }),
  };
}

function contractWithoutUnstatedNull(
  contract: HttpDeclaredContract,
): HttpDeclaredContract {
  return {
    ...contract,
    responses: contract.responses.map(entryWithoutUnstatedNull),
    ...(contract.responseRanges === undefined
      ? {}
      : {
          responseRanges: contract.responseRanges.map(entryWithoutUnstatedNull),
        }),
    ...(contract.defaultResponse === undefined
      ? {}
      : {
          defaultResponse: entryWithoutUnstatedNull(contract.defaultResponse),
        }),
  };
}

function entryWithoutUnstatedNull<
  Entry extends { body?: TypeShape | null | undefined },
>(entry: Entry): Entry {
  if (entry.body === undefined || entry.body === null) {
    return entry;
  }
  return { ...entry, body: withoutUnstatedNull(entry.body) };
}
