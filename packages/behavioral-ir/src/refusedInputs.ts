/**
 * Which parts of a request made the framework refuse it before the code
 * ran, as `metadata.refusedInputs` on the transition for what it sends or
 * throws then. axum's 400 for `Path<u32>` has `["pathParams"]`.
 *
 * Each entry is the role an input has. `unread` says that something suss
 * couldn't read may cause it too, so a reader never takes the list for
 * complete when it isn't. A transition without the list says nothing
 * about the request, as for a status the code itself sends.
 */

import { z } from "zod";

import type { Transition } from "./index.js";

/** The entry for whatever suss couldn't read that may cause the refusal too. */
export const UNREAD_INPUT = "unread";

export const RefusedInputsSchema = z.array(z.string());

/** The parts that cause one refusal or the other, or undefined when one of the two says nothing about the request. */
export function eitherInputs(
  one: readonly string[] | undefined,
  other: readonly string[] | undefined,
): string[] | undefined {
  return one === undefined || other === undefined
    ? undefined
    : [...new Set([...one, ...other])];
}

/** The transition with the parts of the request that cause it, or as it was when there are none to add. */
export function refusedFor(
  transition: Transition,
  refusedInputs: readonly string[] | undefined,
): Transition {
  return refusedInputs === undefined
    ? transition
    : { ...transition, metadata: { ...transition.metadata, refusedInputs } };
}

/** The parts of the request that cause this transition, or undefined when it says nothing about them. */
export function readRefusedInputs(
  transition: Transition,
): string[] | undefined {
  const written = transition.metadata?.refusedInputs;
  // Most transitions have none, and zod builds an error for each value it can't parse.
  return written === undefined
    ? undefined
    : RefusedInputsSchema.safeParse(written).data;
}
