/**
 * The status a framework's own error handler sends for a throw no handler
 * of the app catches, read off the fields the thrown value sets. Express
 * sends `err.status`, else `err.statusCode`, when either is from 400 to
 * 599. NestJS reads neither, so a helper both kinds of route call gets
 * the status from the route's framework, never from the helper.
 */

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { ComposeOptions } from "./composeWrappers.js";

type Fields = Readonly<Record<string, number>>;

/** The first of the fields tried that the thrown value sets to an error status. */
export function statusFromThrownFields(
  tried: readonly string[],
  set: Fields | undefined,
): number | undefined {
  return tried
    .map((field) => set?.[field])
    .find((status) => status !== undefined && status >= 400 && status <= 599);
}

/** The status the framework that recognized this route sends for a throw that sets these fields. */
export function statusSentOn(
  route: BehavioralSummary,
  set: Fields | undefined,
  options: ComposeOptions,
): number | undefined {
  const recognition = route.identity.boundaryBinding?.recognition;
  const tried =
    recognition === undefined
      ? undefined
      : options.thrownStatusFields?.[recognition];
  return tried === undefined ? undefined : statusFromThrownFields(tried, set);
}

/** Whether any framework in the run sends a status for a throw that sets these fields. */
export function anyFrameworkSendsFor(
  set: Fields | undefined,
  options: ComposeOptions,
): boolean {
  return Object.values(options.thrownStatusFields ?? {}).some(
    (tried) => statusFromThrownFields(tried, set) !== undefined,
  );
}
