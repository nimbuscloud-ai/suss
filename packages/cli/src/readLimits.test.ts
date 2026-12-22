import { describe, expect, it } from "vitest";

import {
  durationText,
  heapForOneRead,
  limitsForReads,
  readLimitChoices,
  shareOfMemory,
} from "./readLimits.js";

import type { ReadLimitFlags, ReadLimits } from "./readLimits.js";

const bigMachine = { memoryMb: 65_536, cpus: 12 };

/** Megabytes of source for five reads, without a large one and with one. */
const SMALL = [0.1, 5.5, 1.6, 0.8, 7.9];
const WITH_ONE_LARGE = [0.1, 5.5, 8, 0.8, 7.9];

function limitsFrom(
  flags: ReadLimitFlags,
  machine: { memoryMb: number; cpus: number; nodeOptions?: string },
  sourceMb: readonly number[] = SMALL,
): ReadLimits {
  return limitsForReads(readLimitChoices(flags, machine), sourceMb);
}

describe("how a project's reads share the machine's memory", () => {
  it.each([
    [8, 1, 5120, 1, 5120],
    [16, 1, 11_264, 1, 11_264],
    [24, 2, 8192, 2, 8192],
    [32, 3, 7168, 2, 11_264],
    [64, 4, 11_264, 4, 11_264],
  ])(
    "on a %d GB machine, runs %d at once with %d MB each, or %d with %d MB each when one is large",
    (gigabytes, jobs, memoryMb, jobsWithLarge, memoryMbWithLarge) => {
      const machine = { memoryMb: gigabytes * 1024, cpus: 12 };

      expect(shareOfMemory(SMALL, machine)).toEqual({ jobs, memoryMb });
      expect(shareOfMemory(WITH_ONE_LARGE, machine)).toEqual({
        jobs: jobsWithLarge,
        memoryMb: memoryMbWithLarge,
      });
    },
  );

  it("runs three small reads at once with a little less than 32 GB, as in a container", () => {
    const machine = { memoryMb: 31 * 1024, cpus: 12 };
    expect(shareOfMemory(SMALL, machine)).toEqual({ jobs: 3, memoryMb: 6912 });
  });

  it("gives a project with fewer reads than would fit a larger share for each", () => {
    const machine = { memoryMb: 32_768, cpus: 12 };
    expect(shareOfMemory([1, 1], machine).memoryMb).toBe(11_264);
    expect(shareOfMemory([40], machine).memoryMb).toBe(16_384);
    expect(shareOfMemory([], machine).memoryMb).toBe(16_384);
  });
});

describe("the limits a project's reads run under", () => {
  it("runs four reads at once for twenty minutes each, sharing three quarters of memory", () => {
    expect(limitsFrom({}, bigMachine)).toEqual({
      jobs: 4,
      timeoutMs: 1_200_000,
      memoryMb: 11_264,
      machineMb: 65_536,
    });
  });

  it("splits memory between as many reads as --jobs asks for", () => {
    const eight = [...SMALL, 1, 1, 1];
    expect(limitsFrom({ jobs: "8" }, bigMachine, eight).memoryMb).toBe(5120);
  });

  it("keeps the user's --jobs when a read is large", () => {
    expect(
      limitsFrom({ jobs: "3" }, { memoryMb: 32_768, cpus: 12 }, WITH_ONE_LARGE),
    ).toMatchObject({ jobs: 3, memoryMb: 7168 });
  });

  it("gives every read the heap NODE_OPTIONS sets, and fits the count to it", () => {
    const machine = {
      memoryMb: 32_768,
      cpus: 12,
      nodeOptions: "--max-old-space-size=12288",
    };
    const limits = limitsFrom({}, machine);

    expect(limits).toEqual({ jobs: 1, timeoutMs: 1_200_000, memoryMb: 12_288 });
    expect(heapForOneRead(limits)).toBe(12_288);
    expect(limitsFrom({ "read-memory": "2048" }, machine).memoryMb).toBe(2048);
  });

  it("keeps the user's --jobs on a small machine by giving each read less", () => {
    const limits = limitsFrom({ jobs: "4" }, { memoryMb: 16_384, cpus: 12 });
    expect(limits).toMatchObject({ jobs: 4, memoryMb: 2457 });
    expect(heapForOneRead(limits)).toBe(11_264);
  });

  it("runs no more at once than the machine has cores", () => {
    expect(limitsFrom({}, { memoryMb: 65_536, cpus: 2 }).jobs).toBe(2);
  });

  it("fits more reads in memory when each is given a smaller heap", () => {
    expect(
      limitsFrom({ "read-memory": "2048" }, { memoryMb: 16_384, cpus: 12 }),
    ).toMatchObject({ jobs: 4, memoryMb: 2048 });
  });

  it("takes each flag as given", () => {
    expect(
      limitsFrom(
        { jobs: "8", "read-timeout": "0.5", "read-memory": "4096" },
        bigMachine,
        WITH_ONE_LARGE,
      ),
    ).toEqual({ jobs: 8, timeoutMs: 30_000, memoryMb: 4096 });
  });

  it("turns the time limit off at 0", () => {
    expect(limitsFrom({ "read-timeout": "0" }, bigMachine).timeoutMs).toBe(0);
  });

  it.each([
    [{ jobs: "0" }, "--jobs takes a whole number of reads"],
    [{ jobs: "two" }, "--jobs takes a whole number of reads"],
    [{ "read-memory": "1.5" }, "--read-memory takes a whole number"],
    [{ "read-timeout": "-1" }, "--read-timeout takes the minutes"],
    [{ "read-timeout": "" }, "--read-timeout takes the minutes"],
  ])("refuses %o", (flags, message) => {
    expect(() => readLimitChoices(flags, bigMachine)).toThrow(message);
  });
});

describe("a duration in a progress line", () => {
  it.each([
    [850, "850ms"],
    [4_200, "4.2s"],
    [600_000, "10m 0s"],
    [725_400, "12m 5s"],
  ])("prints %d ms as %s", (ms, text) => {
    expect(durationText(ms)).toBe(text);
  });
});
