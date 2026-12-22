/**
 * What happens to a read that ran out of memory: whether it gets a second
 * try by itself, and what the report says when it doesn't, or when that
 * fails too.
 *
 * The two causes need opposite advice. A read that reached its heap limit
 * may finish with a larger one. A read the system killed was using memory
 * the machine didn't have, so a larger heap would make that worse.
 */

import { availableMemoryMb, largestHeapThatFits } from "./heapSize.js";
import { heapForOneRead } from "./readLimits.js";

import type { ChildReadEnd } from "./readInChild.js";
import type { ReadLimits } from "./readLimits.js";

type OutOfMemoryCause = Extract<ChildReadEnd, { kind: "outOfMemory" }>["cause"];

/** A second try at a heap limit costs a whole read, so the limit has to be this much larger. */
const WORTHWHILE_GAIN = 1.25;

const LIMITS_FOR_A_SECOND_TRY: Record<
  OutOfMemoryCause,
  (limits: ReadLimits) => ReadLimits | null
> = {
  heap: (limits) => {
    const alone = heapForOneRead(limits);
    return alone < limits.memoryMb * WORTHWHILE_GAIN
      ? null
      : { ...limits, memoryMb: alone };
  },
  killed: (limits) => limits,
};

/** The limits for a second try by itself, for a read that had others running beside it. Null when that wouldn't help. */
export function limitsForSecondTry(
  cause: OutOfMemoryCause,
  limits: ReadLimits,
): ReadLimits | null {
  return LIMITS_FOR_A_SECOND_TRY[cause](limits);
}

/** What the report says about a read that ran out of memory and gets no further try. */
export const OUT_OF_MEMORY: Record<
  OutOfMemoryCause,
  (limits: ReadLimits) => { reason: string; remedy: string }
> = {
  heap: (limits) => ({
    reason: `ran out of its ${limits.memoryMb} MB heap`,
    remedy: moreHeap(limits),
  }),
  killed: () => ({
    reason:
      "was stopped by SIGKILL, probably because the machine ran out of memory",
    remedy:
      "Close other programs, or give the machine or container more memory.",
  }),
};

function moreHeap(limits: ReadLimits): string {
  const fits = largestHeapThatFits(limits.machineMb ?? availableMemoryMb());
  if (fits <= limits.memoryMb) {
    return "That is as much as this machine has room for, so the read needs a machine or container with more memory.";
  }
  const alone = limits.jobs > 1 ? " with --jobs 1" : "";
  return `Pass --read-memory ${fits}${alone}, the most this machine has room for.`;
}
