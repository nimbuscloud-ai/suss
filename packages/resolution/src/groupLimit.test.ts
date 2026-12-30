import v8 from "node:v8";

import { describe, expect, it } from "vitest";

import {
  BYTES_PER_ROW,
  GROUP_ROWS,
  groupLimit,
  SHARE_OF_FREE,
} from "./groupLimit.js";

const GB = 1024 ** 3;

describe("groupLimit", () => {
  it.each([0, 1_000, GROUP_ROWS / 4])(
    "keeps the usual 500,000 limit when plenty is free and the largest question needs %i rows",
    (largest) => {
      expect(groupLimit(largest, 8 * GB)).toBe(GROUP_ROWS);
    },
  );

  it("grows for large questions when plenty of heap is free", () => {
    expect(groupLimit(450_000, 8 * GB)).toBe(1_800_000);
    expect(groupLimit(600_000, 12 * GB)).toBe(2_400_000);
  });

  it("stays within its share of the free heap, however large a question is", () => {
    const most = groupLimit(Number.MAX_SAFE_INTEGER, 8 * GB);

    expect(most * BYTES_PER_ROW).toBeLessThanOrEqual(8 * GB * SHARE_OF_FREE);
    expect(groupLimit(10_000_000, 8 * GB)).toBe(most);
    expect(groupLimit(10_000_000, 2 * GB)).toBeLessThan(most / 3);
  });

  it("shrinks below 500,000 when little heap is free", () => {
    for (const free of [GB / 4, GB / 2, GB]) {
      for (const largest of [0, 1_000, 10_000_000]) {
        expect(groupLimit(largest, free)).toBeLessThan(GROUP_ROWS);
        expect(groupLimit(largest, free) * BYTES_PER_ROW).toBeLessThanOrEqual(
          free * SHARE_OF_FREE,
        );
      }
    }
  });

  it("returns 0 when no heap is free", () => {
    expect(groupLimit(0, 0)).toBe(0);
    expect(groupLimit(900_000, 0)).toBe(0);
    expect(groupLimit(900_000, -1024)).toBe(0);
  });

  it("never drops below 500,000 once enough heap is free for it", () => {
    expect(groupLimit(0, 2 * GB)).toBe(GROUP_ROWS);
    expect(groupLimit(100_000, 2 * GB)).toBe(GROUP_ROWS);
  });

  it("reads the process's free heap when nobody passes a size", () => {
    const heapLimit = v8.getHeapStatistics().heap_size_limit;
    const before = Math.max(0, heapLimit - process.memoryUsage().heapUsed);
    const actual = groupLimit(Number.MAX_SAFE_INTEGER);
    const after = Math.max(0, heapLimit - process.memoryUsage().heapUsed);
    const low = Math.min(
      groupLimit(Number.MAX_SAFE_INTEGER, before),
      groupLimit(Number.MAX_SAFE_INTEGER, after),
    );
    const high = Math.max(
      groupLimit(Number.MAX_SAFE_INTEGER, before),
      groupLimit(Number.MAX_SAFE_INTEGER, after),
    );
    expect(actual).toBeGreaterThanOrEqual(low - 50_000);
    expect(actual).toBeLessThanOrEqual(high + 50_000);
  });
});
