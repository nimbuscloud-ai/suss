/**
 * The status a framework's own error handler sends for a throw no handler
 * of the app catches, read off the fields the thrown value sets. Express
 * sends `err.status`, else `err.statusCode`, when either is from 400 to
 * 599, and 500 otherwise. NestJS reads neither, so a helper both kinds of
 * route call gets the status from the route's framework, never from the
 * helper.
 */

import type {
  BehavioralSummary,
  ConfidenceInfo,
  RaisedClass,
  Transition,
  ValueRef,
} from "@suss/behavioral-ir";
import type { ComposeOptions } from "./composeWrappers.js";

type Fields = Readonly<Record<string, number>>;

export type ThrowOutput = Extract<Transition["output"], { type: "throw" }>;

/** The status sent for a throw nothing catches, and why it may be another, where it may. */
export interface UncaughtStatus {
  statusCode: ValueRef;
  doubt?: ConfidenceInfo;
}

/** The status the adapter read beside a throw. When it isn't a number, the framework sends one that suss doesn't know. */
export function statusBesideThrow({
  statusWhenUncaught,
  unreadStatus,
}: Pick<ThrowOutput, "statusWhenUncaught" | "unreadStatus">):
  | ValueRef
  | undefined {
  return statusWhenUncaught === undefined
    ? unreadStatus
    : { type: "literal", value: statusWhenUncaught };
}

/**
 * The status the route's framework sends for a throw no handler catches:
 * the one the adapter read beside the throw, else the one the fields the
 * thrown value sets give, else the framework's fallback. The fallback is
 * low confidence where suss didn't read all of what the value sets.
 */
export function uncaughtStatusOn(
  route: BehavioralSummary,
  output: Pick<ThrowOutput, "statusWhenUncaught" | "unreadStatus">,
  raised: RaisedClass | undefined,
  options: ComposeOptions,
): UncaughtStatus | undefined {
  const beside = statusBesideThrow(output);
  if (beside !== undefined) {
    return { statusCode: beside };
  }
  const fromFields = statusSentOn(route, raised?.statusFields, options);
  if (fromFields !== undefined) {
    return { statusCode: { type: "literal", value: fromFields } };
  }
  const recognition = route.identity.boundaryBinding?.recognition;
  if (recognition === undefined) {
    return undefined;
  }
  const fallback = options.thrownStatusFallbacks?.[recognition];
  if (fallback === undefined) {
    return undefined;
  }
  const statusCode: ValueRef = { type: "literal", value: fallback };
  return valueRead(raised, options.thrownStatusFields?.[recognition] ?? [])
    ? { statusCode }
    : {
        statusCode,
        doubt: {
          source: "inferred_static",
          level: "low",
          reason: `${recognition} sends ${fallback} for an error that sets no status, and suss didn't read all of what is thrown here`,
        },
      };
}

/** Whether suss read every value the raised value can set the tried fields to. */
function valueRead(
  raised: RaisedClass | undefined,
  tried: readonly string[],
): boolean {
  const unread = new Set(raised?.statusUnread ?? []);
  return (
    raised !== undefined &&
    raised.ancestryIncomplete !== true &&
    !unread.has("*") &&
    !tried.some((field) => unread.has(field))
  );
}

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
  return (
    Object.keys(options.thrownStatusFallbacks ?? {}).length > 0 ||
    Object.values(options.thrownStatusFields ?? {}).some(
      (tried) => statusFromThrownFields(tried, set) !== undefined,
    )
  );
}
