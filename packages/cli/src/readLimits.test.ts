import { describe, expect, it } from "vitest";

import {
  durationText,
  limitsForExtracts,
  readLimitsFrom,
} from "./readLimits.js";

const bigMachine = { memoryMb: 65_536, cpus: 12 };

describe("the limits a project's reads run under", () => {
  it("runs four reads at once for twenty minutes each, sharing three quarters of memory", () => {
    expect(readLimitsFrom({}, bigMachine)).toEqual({
      jobs: 4,
      timeoutMs: 1_200_000,
      memoryMb: 11_264,
      machineMb: 65_536,
    });
  });

  it.each([
    [8, 1, 5120, 5120],
    [16, 1, 11_264, 11_264],
    [24, 2, 16_384, 8192],
    [32, 2, 16_384, 11_264],
    [64, 3, 16_384, 15_360],
  ])(
    "on a %d GB machine, runs three reads %d at a time, and gives one read %d MB and each of three %d MB",
    (gigabytes, atOnce, oneMb, threeMb) => {
      const limits = readLimitsFrom(
        {},
        { memoryMb: gigabytes * 1024, cpus: 12 },
      );
      expect(Math.min(3, limits.jobs)).toBe(atOnce);
      expect(limitsForExtracts(limits, 1).memoryMb).toBe(oneMb);
      expect(limitsForExtracts(limits, 3).memoryMb).toBe(threeMb);
    },
  );

  it("splits memory between as many reads as --jobs asks for", () => {
    expect(readLimitsFrom({ jobs: "8" }, bigMachine).memoryMb).toBe(5120);
  });

  it("gives every read the heap NODE_OPTIONS sets, and fits the count to it", () => {
    const machine = {
      memoryMb: 32_768,
      cpus: 12,
      nodeOptions: "--max-old-space-size=12288",
    };
    const limits = readLimitsFrom({}, machine);

    expect(limits).toEqual({ jobs: 1, timeoutMs: 1_200_000, memoryMb: 12_288 });
    expect(limitsForExtracts(limits, 1).memoryMb).toBe(12_288);
    expect(readLimitsFrom({ "read-memory": "2048" }, machine).memoryMb).toBe(
      2048,
    );
  });

  it("keeps the user's --jobs on a small machine by giving each read less", () => {
    const limits = readLimitsFrom(
      { jobs: "4" },
      { memoryMb: 16_384, cpus: 12 },
    );
    expect(limits).toMatchObject({ jobs: 4, memoryMb: 2457 });
    expect(limitsForExtracts(limits, 1).memoryMb).toBe(11_264);
  });

  it("runs no more at once than the machine has cores", () => {
    expect(readLimitsFrom({}, { memoryMb: 65_536, cpus: 2 }).jobs).toBe(2);
  });

  it("fits more reads in memory when each is given a smaller heap", () => {
    expect(
      readLimitsFrom({ "read-memory": "2048" }, { memoryMb: 16_384, cpus: 12 }),
    ).toMatchObject({ jobs: 4, memoryMb: 2048 });
  });

  it("takes each flag as given", () => {
    expect(
      readLimitsFrom(
        { jobs: "8", "read-timeout": "0.5", "read-memory": "4096" },
        bigMachine,
      ),
    ).toEqual({ jobs: 8, timeoutMs: 30_000, memoryMb: 4096 });
  });

  it("turns the time limit off at 0", () => {
    expect(readLimitsFrom({ "read-timeout": "0" }, bigMachine).timeoutMs).toBe(
      0,
    );
  });

  it.each([
    [{ jobs: "0" }, "--jobs takes a whole number of reads"],
    [{ jobs: "two" }, "--jobs takes a whole number of reads"],
    [{ "read-memory": "1.5" }, "--read-memory takes a whole number"],
    [{ "read-timeout": "-1" }, "--read-timeout takes the minutes"],
    [{ "read-timeout": "" }, "--read-timeout takes the minutes"],
  ])("refuses %o", (flags, message) => {
    expect(() => readLimitsFrom(flags, bigMachine)).toThrow(message);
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
