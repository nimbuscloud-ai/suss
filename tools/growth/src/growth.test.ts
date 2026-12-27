/**
 * Checks that `suss extract` processor time grows near-linearly across
 * repeatable code patterns in TypeScript, Python, Ruby, and Go.
 *
 * For each pattern, compares N and 4N after subtracting N = 1, verifies each
 * run extracted the expected summaries, and fails if processor time grows
 * past 8x or reaches the time limit. Known slow patterns live in
 * `knownSlow.ts`; an entry that becomes fast fails the test so it is removed.
 */

import fs from "node:fs";

import { describe, expect, it } from "vitest";

import { KNOWN_SLOW } from "./knownSlow.js";
import {
  checkExpectations,
  checkPattern,
  computeGrowth,
  FACTOR_LIMIT,
  resolveBin,
} from "./measure.js";
import { PATTERNS } from "./patterns/index.js";

import type { RunTiming } from "./types.js";

function timing(
  n: number,
  cpuMs: number | null,
  options: { timedOut?: boolean; mismatch?: string | null } = {},
): RunTiming {
  const timedOut = options.timedOut ?? false;
  return {
    n,
    cpuMs,
    wallMs: cpuMs ?? 35_000,
    timedOut,
    exitCode: timedOut ? null : 0,
    stderr: "",
    mismatch: options.mismatch ?? null,
  };
}

describe("growth measurement math", () => {
  const sample = {
    id: "sample/typescript",
    language: "typescript" as const,
    baseN: 10,
  };

  it("treats linear 4x growth after subtracting N=1 as fast", () => {
    const result = computeGrowth(
      sample,
      timing(1, 300),
      timing(10, 400),
      timing(40, 700),
    );
    expect(result.status).toBe("fast");
    expect(result.deltaSmallMs).toBe(100);
    expect(result.deltaLargeMs).toBe(400);
    expect(result.factor).toBeCloseTo(4, 5);
  });

  it("flags quadratic 16x growth as slow", () => {
    const result = computeGrowth(
      sample,
      timing(1, 300),
      timing(10, 400),
      timing(40, 1900),
    );
    expect(result.status).toBe("slow");
    expect(result.factor).toBeCloseTo(16, 5);
  });

  it("uses the denominator floor to avoid small-sample jitter", () => {
    const quiet = computeGrowth(
      sample,
      timing(1, 300),
      timing(10, 302),
      timing(40, 360),
    );
    expect(quiet.status).toBe("fast");
    expect(quiet.factor).toBeCloseTo(60 / 50, 5);

    const blowup = computeGrowth(
      sample,
      timing(1, 300),
      timing(10, 302),
      timing(40, 800),
    );
    expect(blowup.status).toBe("slow");
    expect(blowup.factor).toBeCloseTo(500 / 50, 5);
  });

  it("counts reaching the time limit as a timeout failure with prior timings", () => {
    const result = computeGrowth(
      sample,
      timing(1, 300),
      timing(10, 500),
      timing(40, null, { timedOut: true }),
    );
    expect(result.status).toBe("timeout");
    expect(result.factor).toBeNull();
    expect(result.detail).toContain("N=1 300ms");
    expect(result.detail).toContain("N=10 500ms");
    expect(result.detail).toContain("N=40 reached the time limit");
  });

  it("counts a non-zero exit code as an error", () => {
    const failed: RunTiming = {
      n: 10,
      cpuMs: 200,
      wallMs: 250,
      timedOut: false,
      exitCode: 1,
      stderr: "boom",
      mismatch: null,
    };
    const result = computeGrowth(sample, timing(1, 300), failed, null);
    expect(result.status).toBe("error");
    expect(result.detail).toContain("exited 1");
  });

  it("counts a summary-count mismatch as an error with both numbers", () => {
    const mismatch = checkExpectations(
      { routes: 5, clients: 2 },
      {
        handlers: 0,
        routes: 0,
        clients: 2,
        clientsWithPath: 2,
        middleware: 0,
        handlerTransitions: 0,
        variables: 0,
      },
    );
    expect(mismatch).toBe("routes: expected 5, got 0");

    const result = computeGrowth(
      sample,
      timing(1, 300),
      timing(10, 400, { mismatch }),
      null,
    );
    expect(result.status).toBe("error");
    expect(result.detail).toContain("routes: expected 5, got 0");
  });
});

describe("pattern generators", () => {
  it("gives every pattern a unique id, non-empty files, and expectations at N=1 and N=4", () => {
    const ids = new Set(PATTERNS.map((pattern) => pattern.id));
    expect(ids.size).toBe(PATTERNS.length);
    for (const pattern of PATTERNS) {
      const one = pattern.generate(1);
      const four = pattern.generate(4);
      expect(Object.keys(one).length, `${pattern.id} N=1`).toBeGreaterThan(0);
      expect(Object.keys(four).length, `${pattern.id} N=4`).toBeGreaterThan(0);
      expect(
        Object.keys(pattern.expects(4)).length,
        `${pattern.id} expects`,
      ).toBeGreaterThan(0);
    }
  });

  it("lists only existing pattern ids in KNOWN_SLOW", () => {
    const ids = new Set(PATTERNS.map((pattern) => pattern.id));
    for (const id of Object.keys(KNOWN_SLOW)) {
      expect(ids.has(id), `unknown KNOWN_SLOW entry: ${id}`).toBe(true);
    }
  });
});

describe("extraction growth across patterns", () => {
  const bin = resolveBin();
  const hasBin = fs.existsSync(bin);

  it("has a built CLI binary to measure", () => {
    expect(
      hasBin,
      `Missing built CLI at ${bin}. Run \`npm run build\` first.`,
    ).toBe(true);
  });

  const runCase = hasBin ? it.concurrent : it.skip;

  for (const pattern of PATTERNS) {
    const known = KNOWN_SLOW[pattern.id];

    runCase(pattern.id, async () => {
      const result = await checkPattern(pattern, known);

      expect(result.status, `${pattern.id}: ${result.detail}`).not.toBe(
        "error",
      );

      if (known !== undefined) {
        expect(
          result.status === "slow" || result.status === "timeout",
          `${pattern.id} is in KNOWN_SLOW (recorded ${String(known.factor)}, cause: ${known.cause}) but is now fast (${result.detail}). Remove it from src/knownSlow.ts.`,
        ).toBe(true);
        return;
      }

      expect(
        result.status,
        `${pattern.id} grew past ${FACTOR_LIMIT}x for 4x size: ${result.detail}`,
      ).toBe("fast");
    });
  }
});
