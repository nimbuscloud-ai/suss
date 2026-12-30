/**
 * How many rows a group of questions may keep before it closes.
 *
 * Closing pays off when most of the rows came from questions nobody asks
 * any more. When one question needs as many rows as a group may keep, the
 * group closes after it, and the next question derives the same rows
 * again. A run then does the same work once per question. So a group has
 * room for several questions as large as the largest one so far, as long
 * as that fits in the heap that is still free. When memory is short, a
 * group closes sooner: the run is slower, and it doesn't run out of memory.
 */

import v8 from "node:v8";

/** How many rows a group may have while enough heap is free for them. */
export const GROUP_ROWS = 500_000;

/**
 * How many questions as large as the largest one fit in a group. After a
 * closing the next question may derive that many rows again, which is a
 * quarter of what the group had.
 */
const LARGEST_QUESTIONS_IN_A_GROUP = 4;

/**
 * What a row takes with its index entries and its note. Measured at about
 * 660 bytes live on a 3.5-million-row group, plus transient overhead.
 */
export const BYTES_PER_ROW = 800;

/** The share of the free heap that the rows of one group may take. */
export const SHARE_OF_FREE = 1 / 5;

/** The most this process may use, which V8 fixes when it starts. */
const HEAP_BYTES = v8.getHeapStatistics().heap_size_limit;

/**
 * Heap left before V8's limit. `heapUsed` includes uncollected garbage,
 * which makes this conservative: an early close costs a little time and
 * never memory, without forcing a collection.
 */
function freeHeapBytes(): number {
  return Math.max(0, HEAP_BYTES - process.memoryUsage().heapUsed);
}

/** The limit for a group when the largest question so far needed this many rows. */
export function groupLimit(
  largestQuestion: number,
  freeBytes: number = freeHeapBytes(),
): number {
  const fits = Math.floor(
    (Math.max(0, freeBytes) * SHARE_OF_FREE) / BYTES_PER_ROW,
  );
  const room = largestQuestion * LARGEST_QUESTIONS_IN_A_GROUP;
  return Math.min(Math.max(GROUP_ROWS, room), fits);
}
