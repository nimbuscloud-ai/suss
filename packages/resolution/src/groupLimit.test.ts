import v8 from "node:v8";

import { describe, expect, it } from "vitest";

import { GROUP_ROWS, groupLimit } from "./groupLimit.js";

const GB = 1024 ** 3;

describe("groupLimit", () => {
  it.each([0, 1_000, GROUP_ROWS / 4])(
    "is the usual limit while the largest question needs %i rows",
    (largest) => {
      expect(groupLimit(largest, 8 * GB)).toBe(GROUP_ROWS);
    },
  );

  it("has room for several questions as large as the largest one", () => {
    expect(groupLimit(450_000, 8 * GB)).toBe(1_800_000);
    expect(groupLimit(600_000, 8 * GB)).toBe(2_400_000);
  });

  it("stays within its share of the heap, however large a question is", () => {
    const most = groupLimit(Number.MAX_SAFE_INTEGER, 8 * GB);

    expect(most * 400).toBeLessThanOrEqual(GB);
    expect(groupLimit(10_000_000, 8 * GB)).toBe(most);
    expect(groupLimit(10_000_000, 2 * GB)).toBeLessThan(most / 3);
  });

  it("stays within its share of a heap too small for the usual limit", () => {
    for (const heap of [GB / 4, GB / 2, GB]) {
      for (const largest of [0, 1_000, 10_000_000]) {
        expect(groupLimit(largest, heap)).toBeLessThan(GROUP_ROWS);
        expect(groupLimit(largest, heap) * 400).toBeLessThanOrEqual(heap / 8);
      }
    }
  });

  it("keeps the usual limit once a heap has room for it", () => {
    expect(groupLimit(0, 2 * GB)).toBe(GROUP_ROWS);
  });

  it("asks this process for its heap when nobody says how large it is", () => {
    const heap = v8.getHeapStatistics().heap_size_limit;
    expect(groupLimit(Number.MAX_SAFE_INTEGER)).toBe(
      groupLimit(Number.MAX_SAFE_INTEGER, heap),
    );
  });
});
