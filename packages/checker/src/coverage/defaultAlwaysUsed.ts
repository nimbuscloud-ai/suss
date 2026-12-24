/**
 * A field the consumer reads with a default, which no response includes:
 *
 *   const { items = [] } = await res.json();   // the route sends { results }
 *
 * The code works, so this isn't an error. It also shows an empty list
 * whatever the route sends, which is what happens when the provider
 * renames a field. The warning is only for a path that runs on a success,
 * since one function that reads `body.message ?? "failed"` usually serves
 * many routes, and some of them send no message.
 */

import { fieldsWithDefault } from "@suss/behavioral-ir";

import { lowWhereKeysUnsettled } from "../body/unsettledKeys.js";
import { allMarkedLow, neverSentReason } from "../contract/partlyRead.js";
import { makeBoundary, makeSide } from "./responseMatch.js";
import {
  pathAbsent,
  pathNoun,
  type ProviderResponse,
} from "./sentResponses.js";

import type {
  BehavioralSummary,
  Finding,
  Transition,
  TypeShape,
} from "@suss/behavioral-ir";

/** What one consumer path reads off the body, and the successes it runs on. */
export interface SuccessRead {
  ct: Transition;
  reads: TypeShape;
  /** The success the finding cites. */
  success: ProviderResponse;
  successes: readonly ProviderResponse[];
  /** The fields the path can't do without, which the misread check reports. */
  needed: readonly (readonly string[])[];
  /** Whether a top-level field tells the consumer which response it got, or isn't part of the body. */
  notAFieldRead: (name: string) => boolean;
}

export function defaultsAlwaysUsed(
  { ct, reads, success, successes, needed, notAFieldRead }: SuccessRead,
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
): Finding[] {
  const neverSent = fieldsWithDefault(reads).filter(
    (paths) =>
      !paths.some(
        (path) =>
          notAFieldRead(path[0] ?? "") ||
          needed.some(
            (other) => isInside(path, other) || isInside(other, path),
          ),
      ) && sentByNone(provider, paths),
  );
  const findings = withoutFieldsOfThose(neverSent).map((paths) =>
    lowWhereKeysUnsettled(
      {
        kind: "misreadProviderResponse",
        aspect: "read",
        boundary: makeBoundary(provider, consumer),
        provider: makeSide(provider, success.transitionId),
        consumer: makeSide(consumer, ct.id),
        description: describeDefault(ct, paths),
        severity: "warning",
      },
      provider,
      provider.transitions.flatMap(({ id }) =>
        paths.map((path) => ({
          transitionId: id,
          path: path.slice(0, -1),
          keys: path.slice(-1),
        })),
      ),
    ),
  );
  return allMarkedLow(
    findings,
    neverSentReason(
      provider,
      successes.map(({ transitionId }) => transitionId),
    ),
  );
}

function describeDefault(
  ct: Transition,
  paths: readonly (readonly string[])[],
): string {
  const quoted = paths.map((path) => `"${path.join(".")}"`).join(" or ");
  const one = paths.length === 1 ? "it" : "any of them";
  return `${pathNoun(ct)} reads ${quoted} with a default to fall back on, but no response the provider sends includes ${one}, so the default is always used.`;
}

/** Whether every body the provider sends provably lacks every one of the fields. */
function sentByNone(
  provider: BehavioralSummary,
  paths: readonly (readonly string[])[],
): boolean {
  return provider.transitions.every(
    ({ output }) =>
      output.type !== "response" ||
      output.body === null ||
      paths.every((path) => pathAbsent(output.body as TypeShape, path)),
  );
}

/** Python's `body.get("page", {}).get("total", 0)` has a default for both, and only `page` is worth a warning. */
function withoutFieldsOfThose(
  choices: readonly (readonly (readonly string[])[])[],
): (readonly (readonly string[])[])[] {
  return choices.filter(
    (paths) =>
      !choices.some((outer) =>
        paths.every((path) =>
          outer.some(
            (object) => object.length < path.length && isInside(path, object),
          ),
        ),
      ),
  );
}

/** Whether `path` leads to `object` or to something inside it. */
function isInside(path: readonly string[], object: readonly string[]): boolean {
  return object.every((step, i) => step === path[i]);
}
