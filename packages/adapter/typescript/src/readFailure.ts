/**
 * The functions suss threw an error on in this run. The run goes on
 * without part of such a function, and what the run couldn't read lists
 * it, so an empty summary isn't the only sign of the bug.
 */

import { firstLineOfError, machineRanOut } from "@suss/extractor";

import { recordHookThrow } from "./depTracking.js";

import type { UnreadFunction } from "@suss/extractor";

const unread: UnreadFunction[] = [];

export function functionsUnread(): UnreadFunction[] {
  return [...unread];
}

export function forgetFunctionsUnread(): void {
  unread.length = 0;
}

/**
 * Lists a function suss threw on. The files that asked for it are read
 * again by the next run that reads anything, the same as after a pack's
 * hook threw, so that run lists the function too.
 */
export function noteFunctionUnread(
  at: Omit<UnreadFunction, "message">,
  error: unknown,
): void {
  // The cache would keep serving this result long after the machine
  // has room again.
  if (machineRanOut(error)) {
    throw error;
  }
  recordHookThrow();
  unread.push({ ...at, message: firstLineOfError(error) });
}

/** Lists a unit whose body threw, and gives the gap its empty summary has. */
export function reportReadFailure(
  at: Omit<UnreadFunction, "message" | "missing">,
  error: unknown,
): string {
  noteFunctionUnread({ ...at, missing: "body" }, error);
  const message = error instanceof Error ? error.message : String(error);
  return `Reading this unit's body failed with "${message}", so what it does is not described here`;
}
