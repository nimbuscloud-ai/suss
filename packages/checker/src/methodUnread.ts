/**
 * What the checker says about a call whose method suss couldn't read:
 * why every finding on a pair it made from that call is low, and why a
 * call at a path whose routes serve several methods went unjudged.
 */

import type { BehavioralSummary } from "@suss/behavioral-ir";

export const METHOD_UNREAD = "suss could not read the method this call sends";

/** The sentence with the file and line of the call, for a reader checking the code. */
export function methodUnreadAt(consumer: BehavioralSummary): string {
  const { file, range } = consumer.location;
  return `${METHOD_UNREAD} (${file}:${range.start})`;
}
