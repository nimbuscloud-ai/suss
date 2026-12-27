/**
 * Runs `suss extract` on a generated project at N = 1, N, and 4N, checks
 * that each run found the expected summaries, and compares how processor
 * time grows from N to 4N after subtracting N = 1.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { readSummaryFile } from "@suss/behavioral-ir/files";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type {
  ExpectedCounts,
  Files,
  GrowthResult,
  KnownSlow,
  Pattern,
  RunTiming,
} from "./types.js";

/** Going from N to 4N may take at most this multiple of processor time. */
export const FACTOR_LIMIT = 8;

/** Ratio between the large and small program sizes. */
export const GROWTH_MULTIPLIER = 4;

/** Default per-run time limit in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 35_000;

/**
 * Denominator floor in milliseconds for `(t(4N) - t(1)) / (t(N) - t(1))`.
 * Prevents small-sample noise when `t(N) - t(1)` is a few milliseconds while
 * still failing any 4N jump larger than `FACTOR_LIMIT * MIN_DENOMINATOR_MS`.
 */
export const MIN_DENOMINATOR_MS = 50;

/** Heap flags passed to Node so `bin.js` never re-execs as a second process. */
const CHILD_NODE_FLAGS = [
  "--max-old-space-size=2048",
  "--max-semi-space-size=128",
];

const PRELOAD_URL = pathToFileURL(
  path.resolve(import.meta.dirname, "../measurePreload.mjs"),
).href;

export const DEFAULT_SUSS_BIN = path.resolve(
  import.meta.dirname,
  "../../../packages/cli/dist/bin.js",
);

export interface MeasureOptions {
  /** Path to `packages/cli/dist/bin.js`. Defaults to `SUSS_GROWTH_BIN` or `DEFAULT_SUSS_BIN`. */
  readonly bin?: string;
  /** Per-run time limit in milliseconds. Defaults to `SUSS_GROWTH_TIMEOUT_MS` or `DEFAULT_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  /** Allowed 4N/N growth factor. Defaults to `FACTOR_LIMIT`. */
  readonly factorLimit?: number;
  /** Denominator floor in milliseconds. Defaults to `MIN_DENOMINATOR_MS`. */
  readonly minDenominatorMs?: number;
}

export function resolveBin(explicit?: string): string {
  return path.resolve(
    explicit ?? process.env.SUSS_GROWTH_BIN ?? DEFAULT_SUSS_BIN,
  );
}

export function resolveTimeoutMs(explicit?: number): number {
  if (explicit !== undefined) {
    return explicit;
  }
  const fromEnv = Number(process.env.SUSS_GROWTH_TIMEOUT_MS ?? "");
  return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : DEFAULT_TIMEOUT_MS;
}

export function writeFiles(root: string, files: Files): void {
  for (const [relativePath, content] of Object.entries(files)) {
    const full = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

/** The environment variables that a summary reads, without the reads that have no name. */
function variablesRead({ transitions }: BehavioralSummary): string[] {
  return transitions
    .flatMap(({ effects }) => effects)
    .flatMap((effect) =>
      effect.type === "interaction" &&
      effect.interaction.class === "config-read" &&
      effect.interaction.name !== null
        ? [effect.interaction.name]
        : [],
    );
}

/** Counts routes, clients, middleware, handler transitions, and variables in extracted summaries. */
export function countSummaries(
  summaries: readonly BehavioralSummary[],
): Required<ExpectedCounts> {
  let handlers = 0;
  let routes = 0;
  let clients = 0;
  let clientsWithPath = 0;
  let middleware = 0;
  let handlerTransitions = 0;

  for (const summary of summaries) {
    const semantics = summary.identity.boundaryBinding?.semantics;
    if (summary.kind === "handler" && semantics?.name === "rest") {
      handlers += 1;
      if (semantics.path !== null && semantics.path !== "") {
        routes += 1;
        handlerTransitions += summary.transitions.length;
      }
    }
    if (summary.kind === "client" && semantics?.name === "rest") {
      clients += 1;
      if (semantics.path !== null && semantics.path !== "") {
        clientsWithPath += 1;
      }
    }
    if (summary.kind === "middleware") {
      middleware += 1;
    }
  }

  return {
    handlers,
    routes,
    clients,
    clientsWithPath,
    middleware,
    handlerTransitions,
    variables: new Set(summaries.flatMap(variablesRead)).size,
  };
}

const COUNT_KEYS: readonly (keyof ExpectedCounts)[] = [
  "handlers",
  "routes",
  "clients",
  "clientsWithPath",
  "middleware",
  "handlerTransitions",
  "variables",
];

/** Compares expected summary counts with actual counts, returning a message on mismatch. */
export function checkExpectations(
  expected: ExpectedCounts,
  actual: Required<ExpectedCounts>,
): string | null {
  const problems: string[] = [];
  for (const key of COUNT_KEYS) {
    const want = expected[key];
    if (want !== undefined && actual[key] !== want) {
      problems.push(`${key}: expected ${want}, got ${actual[key]}`);
    }
  }
  return problems.length > 0 ? problems.join("; ") : null;
}

interface CpuRecord {
  readonly userUs: number;
  readonly systemUs: number;
}

function readCpuMs(cpuFile: string): number | null {
  if (!fs.existsSync(cpuFile)) {
    return null;
  }
  try {
    const data = JSON.parse(fs.readFileSync(cpuFile, "utf8")) as CpuRecord;
    return (data.userUs + data.systemUs) / 1000;
  } catch {
    return null;
  }
}

function verifyOutputCounts(
  outFile: string,
  expected: ExpectedCounts,
): string | null {
  if (!fs.existsSync(outFile)) {
    return "no summaries file written";
  }
  const actual = countSummaries(readSummaryFile(outFile));
  return checkExpectations(expected, actual);
}

/** Runs `suss extract` once for a single size `n` and records child CPU time. */
export async function runExtractOnce(
  pattern: Pattern,
  n: number,
  options: MeasureOptions = {},
): Promise<RunTiming> {
  const bin = resolveBin(options.bin);
  const timeoutMs = resolveTimeoutMs(options.timeoutMs);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-growth-"));
  const projectDir = path.join(workDir, "project");
  const outFile = path.join(workDir, "summaries.json");
  const cpuFile = path.join(workDir, "cpu.json");

  try {
    fs.mkdirSync(projectDir, { recursive: true });
    writeFiles(projectDir, pattern.generate(n));

    const args = [
      ...CHILD_NODE_FLAGS,
      "--import",
      PRELOAD_URL,
      bin,
      "extract",
      "--dir",
      projectDir,
      "--lang",
      pattern.language,
      ...pattern.packs.flatMap((pack) => ["-f", pack]),
      "--no-cache",
      "-o",
      outFile,
    ];

    const started = performance.now();
    const res = await new Promise<{
      exitCode: number | null;
      signal: NodeJS.Signals | null;
      timedOut: boolean;
      stderr: string;
    }>((resolve, reject) => {
      const child = spawn(process.execPath, args, {
        cwd: projectDir,
        env: { ...process.env, SUSS_GROWTH_CPU_FILE: cpuFile },
        stdio: ["ignore", "ignore", "pipe"],
      });
      const chunks: Buffer[] = [];
      child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));

      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, timeoutMs);

      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        resolve({
          exitCode: code,
          signal,
          timedOut,
          stderr: Buffer.concat(chunks).toString("utf8").trim().slice(-1000),
        });
      });
    });
    const wallMs = performance.now() - started;

    const timedOut =
      res.timedOut || res.signal === "SIGKILL" || res.signal === "SIGTERM";
    const mismatch =
      !timedOut && res.exitCode === 0
        ? verifyOutputCounts(outFile, pattern.expects(n))
        : null;

    return {
      n,
      cpuMs: timedOut ? null : readCpuMs(cpuFile),
      wallMs,
      timedOut,
      exitCode: res.exitCode,
      stderr: res.stderr,
      mismatch,
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function timeoutDetail(
  pattern: Pick<Pattern, "baseN">,
  one: RunTiming,
  small: RunTiming | null,
  run: RunTiming,
): string {
  const prefix: string[] = [];
  if (one.cpuMs !== null) {
    prefix.push(`N=1 ${Math.round(one.cpuMs)}ms`);
  }
  if (small !== null && small.cpuMs !== null) {
    const delta =
      one.cpuMs === null
        ? ""
        : ` (delta ${Math.round(small.cpuMs - one.cpuMs)}ms)`;
    prefix.push(`N=${pattern.baseN} ${Math.round(small.cpuMs)}ms${delta}`);
  }
  const reached = `N=${run.n} reached the time limit (${Math.round(run.wallMs)} ms wall)`;
  return prefix.length > 0 ? `${prefix.join(", ")}, ${reached}` : reached;
}

/** Classifies a pattern from its N = 1, N, and 4N timings. */
export function computeGrowth(
  pattern: Pick<Pattern, "id" | "language" | "baseN">,
  one: RunTiming,
  small: RunTiming | null,
  large: RunTiming | null,
  options: Pick<MeasureOptions, "factorLimit" | "minDenominatorMs"> = {},
): GrowthResult {
  const factorLimit = options.factorLimit ?? FACTOR_LIMIT;
  const minDenominatorMs = options.minDenominatorMs ?? MIN_DENOMINATOR_MS;

  for (const run of [one, small, large]) {
    if (run === null) {
      continue;
    }
    if (run.timedOut) {
      return {
        patternId: pattern.id,
        language: pattern.language,
        baseN: pattern.baseN,
        one,
        small,
        large,
        deltaSmallMs:
          one.cpuMs !== null && small?.cpuMs != null
            ? small.cpuMs - one.cpuMs
            : null,
        deltaLargeMs: null,
        factor: null,
        status: "timeout",
        detail: timeoutDetail(pattern, one, small, run),
      };
    }
    if (run.exitCode !== 0 || run.cpuMs === null) {
      return {
        patternId: pattern.id,
        language: pattern.language,
        baseN: pattern.baseN,
        one,
        small,
        large,
        deltaSmallMs: null,
        deltaLargeMs: null,
        factor: null,
        status: "error",
        detail: `N=${run.n} exited ${String(run.exitCode)}${run.stderr ? `: ${run.stderr}` : ""}`,
      };
    }
    if (run.mismatch !== null) {
      return {
        patternId: pattern.id,
        language: pattern.language,
        baseN: pattern.baseN,
        one,
        small,
        large,
        deltaSmallMs: null,
        deltaLargeMs: null,
        factor: null,
        status: "error",
        detail: `N=${run.n} summary mismatch (${run.mismatch})`,
      };
    }
  }

  if (
    one.cpuMs === null ||
    small === null ||
    small.cpuMs === null ||
    large === null ||
    large.cpuMs === null
  ) {
    return {
      patternId: pattern.id,
      language: pattern.language,
      baseN: pattern.baseN,
      one,
      small,
      large,
      deltaSmallMs: null,
      deltaLargeMs: null,
      factor: null,
      status: "error",
      detail: "missing timing data",
    };
  }

  const deltaSmallMs = small.cpuMs - one.cpuMs;
  const deltaLargeMs = large.cpuMs - one.cpuMs;
  const factor =
    Math.max(0, deltaLargeMs) / Math.max(deltaSmallMs, minDenominatorMs);
  const status = factor > factorLimit ? "slow" : "fast";
  const detail =
    `N=1 ${Math.round(one.cpuMs)}ms, N=${pattern.baseN} ${Math.round(small.cpuMs)}ms ` +
    `(delta ${Math.round(deltaSmallMs)}ms), N=${pattern.baseN * GROWTH_MULTIPLIER} ` +
    `${Math.round(large.cpuMs)}ms (delta ${Math.round(deltaLargeMs)}ms), factor ${factor.toFixed(2)}x`;

  return {
    patternId: pattern.id,
    language: pattern.language,
    baseN: pattern.baseN,
    one,
    small,
    large,
    deltaSmallMs,
    deltaLargeMs,
    factor,
    status,
    detail,
  };
}

function runFailed(run: RunTiming): boolean {
  return (
    run.timedOut ||
    run.exitCode !== 0 ||
    run.cpuMs === null ||
    run.mismatch !== null
  );
}

/** Measures N = 1, N, and 4N for one pattern, stopping early on timeout or error. */
export async function measurePattern(
  pattern: Pattern,
  options: MeasureOptions = {},
): Promise<GrowthResult> {
  const one = await runExtractOnce(pattern, 1, options);
  if (runFailed(one)) {
    return computeGrowth(pattern, one, null, null, options);
  }
  const small = await runExtractOnce(pattern, pattern.baseN, options);
  if (runFailed(small)) {
    return computeGrowth(pattern, one, small, null, options);
  }
  const large = await runExtractOnce(
    pattern,
    pattern.baseN * GROWTH_MULTIPLIER,
    options,
  );
  return computeGrowth(pattern, one, small, large, options);
}

/**
 * Measures one pattern and repeats once only when the outcome unexpectedly
 * crosses the slow/fast boundary without timing out, reducing noise on CI.
 */
export async function checkPattern(
  pattern: Pattern,
  known: KnownSlow | undefined,
  options: MeasureOptions = {},
): Promise<GrowthResult> {
  const first = await measurePattern(pattern, options);
  const unexpectedlySlow = known === undefined && first.status === "slow";
  const unexpectedlyFast = known !== undefined && first.status === "fast";
  if (unexpectedlySlow || unexpectedlyFast) {
    return measurePattern(pattern, options);
  }
  return first;
}
