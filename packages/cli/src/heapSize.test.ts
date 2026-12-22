import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import {
  availableMemoryMb,
  flagsToRelaunchWith,
  heapSizeFor,
  heapSizeIn,
  heapSizeWasChosen,
  MOST_HEAP_MB,
  processesThatFit,
  youngGenerationFlag,
} from "./heapSize.js";

describe("heapSizeWasChosen", () => {
  it("sees a heap size in NODE_OPTIONS, spelled either way", () => {
    expect(heapSizeWasChosen("--max-old-space-size=2048", [])).toBe(true);
    expect(heapSizeWasChosen("--inspect --max_old_space_size=2048", [])).toBe(
      true,
    );
  });

  it("sees a heap size passed to node directly", () => {
    expect(heapSizeWasChosen(undefined, ["--max-old-space-size=2048"])).toBe(
      true,
    );
  });

  it("ignores other options", () => {
    expect(heapSizeWasChosen("--enable-source-maps", ["--cpu-prof"])).toBe(
      false,
    );
    expect(heapSizeWasChosen(undefined, [])).toBe(false);
  });
});

describe("heapSizeIn", () => {
  it.each([
    ["--max-old-space-size=2048", 2048],
    ["--inspect --max_old_space_size=2048", 2048],
    ["--max-old-space-size=2048 --max-old-space-size=4096", 4096],
    ["--max-old-space-size=0", null],
    ["--enable-source-maps", null],
    [undefined, null],
  ])("reads %o as %o", (nodeOptions, size) => {
    expect(heapSizeIn(nodeOptions)).toBe(size);
  });
});

describe("heapSizeFor", () => {
  it.each([
    [2, 1228],
    [8, 5120],
    [16, 11_264],
    [24, 16_384],
    [32, 16_384],
    [64, 16_384],
  ])("gives one process on a %d GB machine %d MB", (gigabytes, heapMb) => {
    expect(heapSizeFor(gigabytes * 1024)).toBe(heapMb);
  });

  it("splits the same memory between processes running at once", () => {
    expect(heapSizeFor(32_768, 2)).toBe(11_264);
    expect(heapSizeFor(65_536, 3)).toBe(15_360);
  });

  it.each([1, 2, 3, 4])(
    "keeps %d processes and what they use beside the heap within three quarters of memory",
    (processes) => {
      for (const gigabytes of [2, 7, 8, 16, 24, 32, 64, 256]) {
        const memoryMb = gigabytes * 1024;
        const heapMb = heapSizeFor(memoryMb, processes);
        const youngMb =
          3 * Number(youngGenerationFlag(heapMb).replace(/\D+/, ""));
        expect(processes * (heapMb + youngMb)).toBeLessThan(memoryMb * 0.75);
      }
    },
  );
});

describe("processesThatFit", () => {
  it.each([
    [8, 0],
    [16, 1],
    [24, 2],
    [32, 2],
    [64, 5],
  ])("fits 8 GB heaps on a %d GB machine %d at a time", (gigabytes, fit) => {
    expect(processesThatFit(gigabytes * 1024, 8192)).toBe(fit);
  });
});

describe("youngGenerationFlag", () => {
  it("uses the preferred size for a large heap", () => {
    expect(youngGenerationFlag(MOST_HEAP_MB)).toBe("--max-semi-space-size=256");
  });

  it("keeps to a sixteenth of a small heap", () => {
    expect(youngGenerationFlag(1024)).toBe("--max-semi-space-size=64");
  });
});

describe("flagsToRelaunchWith", () => {
  const unset = {
    nodeOptions: undefined,
    execArgv: [],
    heapLimitMb: 4144,
    memoryMb: 32768,
  };
  const young = youngGenerationFlag(MOST_HEAP_MB);

  it("relaunches with both when nobody chose either", () => {
    expect(flagsToRelaunchWith(unset)).toEqual([
      `--max-old-space-size=${MOST_HEAP_MB}`,
      young,
    ]);
  });

  it("leaves a size from NODE_OPTIONS alone, and sizes the young generation to it", () => {
    expect(
      flagsToRelaunchWith({
        ...unset,
        nodeOptions: "--max-old-space-size=1024",
        heapLimitMb: 1072,
      }),
    ).toEqual([youngGenerationFlag(1072)]);
  });

  it("leaves a size passed to node alone", () => {
    expect(
      flagsToRelaunchWith({
        ...unset,
        execArgv: ["--max-old-space-size=1024"],
        heapLimitMb: 1072,
      }),
    ).toEqual([youngGenerationFlag(1072)]);
  });

  it("leaves a young generation passed to node alone", () => {
    expect(
      flagsToRelaunchWith({
        ...unset,
        execArgv: ["--max-old-space-size=1024", "--max_semi_space_size=32"],
      }),
    ).toEqual([]);
  });

  it("asks only for the young generation when the default heap is already as large", () => {
    expect(flagsToRelaunchWith({ ...unset, heapLimitMb: 17_000 })).toEqual([
      youngGenerationFlag(17_000),
    ]);
  });
});

describe("availableMemoryMb", () => {
  it("is no more than the machine has", () => {
    const machineMb = Math.floor(os.totalmem() / (1024 * 1024));
    const available = availableMemoryMb();
    expect(available).toBeGreaterThan(0);
    expect(available).toBeLessThanOrEqual(machineMb);
  });
});

// These run the built module in a fresh node, since relaunching the test
// process itself is not something a test can do.
describe("startWithEnoughHeap in a fresh process", () => {
  const dist = path.resolve(__dirname, "../dist/heapSize.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-heap-size-"));
  const script = path.join(dir, "report.mjs");
  fs.writeFileSync(
    script,
    [
      'import v8 from "node:v8";',
      `import { startWithEnoughHeap } from ${JSON.stringify(pathToFileURL(dist).href)};`,
      "startWithEnoughHeap(() => {",
      "  const limitMb = Math.floor(v8.getHeapStatistics().heap_size_limit / 1048576);",
      "  process.stdout.write(JSON.stringify({ limitMb, args: process.argv.slice(2) }));",
      "  process.exitCode = Number(process.argv[2]);",
      "});",
    ].join("\n"),
  );

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function run(nodeOptions: string | undefined, args: string[]) {
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    if (nodeOptions !== undefined) {
      env.NODE_OPTIONS = nodeOptions;
    }
    const result = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env,
      timeout: 60_000,
    });
    return {
      status: result.status,
      stderr: result.stderr,
      report: JSON.parse(result.stdout) as { limitMb: number; args: string[] },
    };
  }

  it("runs with the larger heap, and keeps the arguments and exit code", () => {
    const { status, stderr, report } = run(undefined, ["3", "--flag", "x y"]);
    expect(stderr).toBe("");
    expect(status).toBe(3);
    expect(report.args).toEqual(["3", "--flag", "x y"]);
    expect(report.limitMb).toBeGreaterThanOrEqual(
      heapSizeFor(availableMemoryMb()),
    );
  });

  it("keeps the heap size NODE_OPTIONS sets", () => {
    const { status, report } = run("--max-old-space-size=512", ["0"]);
    expect(status).toBe(0);
    expect(report.limitMb).toBeLessThan(1024);
  });
});
