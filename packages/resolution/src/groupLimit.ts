/**
 * How many rows a group of questions may keep before it closes.
 *
 * Closing pays off when most of the rows came from questions nobody asks
 * any more. When one question needs as many rows as a group may keep, the
 * group closes after it, and the next question derives the same rows
 * again. A run then does the same work once per question. So a group has
 * room for several questions as large as the largest one so far, as long
 * as that fits in the heap. In a heap too small for even the usual limit,
 * such as a CI container with 512 MB, a group closes sooner: the run is
 * slower, and it doesn't run out of memory.
 */

import v8 from "node:v8";

/** How many rows a group may have in any heap with room for them. That's about 0.2 GB. */
export const GROUP_ROWS = 500_000;

/**
 * How many questions as large as the largest one fit in a group. After a
 * closing the next question may derive that many rows again, which is a
 * quarter of what the group had.
 */
const LARGEST_QUESTIONS_IN_A_GROUP = 4;

/**
 * What a row takes with its index entries and its note. It was 263 to 374
 * bytes in groups of 277,000 to 880,000 rows.
 */
const BYTES_PER_ROW = 400;

/** The share of the heap that the rows of one group may take. */
const SHARE_OF_HEAP = 1 / 8;

/** The most this process may use, which V8 fixes when it starts. */
const HEAP_BYTES = v8.getHeapStatistics().heap_size_limit;

/** The limit for a group when the largest question so far needed this many rows. */
export function groupLimit(
  largestQuestion: number,
  heapBytes: number = HEAP_BYTES,
): number {
  const fits = Math.floor((heapBytes * SHARE_OF_HEAP) / BYTES_PER_ROW);
  const room = largestQuestion * LARGEST_QUESTIONS_IN_A_GROUP;
  return Math.min(Math.max(GROUP_ROWS, room), fits);
}
