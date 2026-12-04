/**
 * A provider's responses without the null variants a document leaves
 * unstated.
 *
 * An OpenAPI 3.0 document can't say whether a field written as a bare
 * `$ref` may be null, and its reader marks the null it adds there
 * `unstated`. A consumer reads the provider's response as the actual
 * side, where an unstated null asks nothing of it. The checks on a
 * consumer get the responses without it, which keeps any of them from
 * taking the variant for a claim that the value may be null.
 * Comparing a handler with its own document keeps every unstated null,
 * because there the document is the declared side, where the variant
 * accepts a null.
 */

import { readHttpMetadata } from "@suss/behavioral-ir";
import { withChildShapes } from "@suss/ir-core";

import { withoutVariants } from "./body/unionVariants.js";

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
  return withoutVariants(
    withChildShapes(shape, withoutUnstatedNull),
    isUnstatedNull,
  );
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
