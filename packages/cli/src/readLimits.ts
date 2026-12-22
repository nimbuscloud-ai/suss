/**
 * How a bare `check`, `map` or `extract --out-dir` runs the reads a
 * project lists: how many at once, how long each may take, and how much
 * heap each may grow to.
 *
 * Each read runs as its own `suss` process, so a read that hangs or runs
 * out of memory is stopped without taking the others with it. A monorepo
 * can list over a hundred reads, and one of them can run for half an
 * hour, so the defaults stop a read after twenty minutes and run up to four
 * at once. Fewer run at once when the machine can't give each of them the
 * heap a large project needs, and the ones that do run share its memory.
 */

import os from "node:os";

import {
  availableMemoryMb,
  heapSizeFor,
  heapSizeIn,
  processesThatFit,
} from "./heapSize.js";
import { UsageError } from "./usageError.js";

export interface ReadLimits {
  /** How many reads run at the same time. */
  jobs: number;
  /** How long one read may run before it is stopped, in milliseconds. Zero means no limit. */
  timeoutMs: number;
  /** The V8 heap one read may grow to, in megabytes. */
  memoryMb: number;
  /** The machine's memory when suss picked `memoryMb` from it. Absent when the user picked the size. */
  machineMb?: number;
}

export const DEFAULT_READ_TIMEOUT_MINUTES = 20;

const MOST_JOBS_BY_DEFAULT = 4;

/**
 * By default, reads run side by side only when each can have this much
 * heap. The largest public apps suss is measured on come close to it.
 */
const HEAP_OF_A_LARGE_READ_MB = 8192;

/** The flags that set the limits, as `parseArgs` takes them. */
export const READ_LIMIT_OPTIONS = {
  jobs: { type: "string" },
  "read-timeout": { type: "string" },
  "read-memory": { type: "string" },
} as const;

export interface ReadLimitFlags {
  jobs?: string | undefined;
  "read-timeout"?: string | undefined;
  "read-memory"?: string | undefined;
}

export const READ_LIMIT_FLAGS = Object.keys(
  READ_LIMIT_OPTIONS,
) as (keyof typeof READ_LIMIT_OPTIONS)[];

interface Machine {
  memoryMb: number;
  cpus: number;
  /** NODE_OPTIONS, whose heap size counts for every read unless `--read-memory` gives one. */
  nodeOptions?: string | undefined;
}

/** The limits the flags ask for, with a default for each flag left off. */
export function readLimitsFrom(
  flags: ReadLimitFlags,
  machine: Machine = thisMachine(),
): ReadLimits {
  const chosenMb = chosenHeapMb(flags, machine);
  const timeoutMinutes =
    flags["read-timeout"] === undefined
      ? DEFAULT_READ_TIMEOUT_MINUTES
      : minutes(flags["read-timeout"]);
  const jobs =
    flags.jobs === undefined
      ? defaultJobs(machine, chosenMb ?? HEAP_OF_A_LARGE_READ_MB)
      : wholeNumber("--jobs", flags.jobs, 1, "reads");
  const timeoutMs = Math.round(timeoutMinutes * 60_000);
  if (chosenMb !== null) {
    return { jobs, timeoutMs, memoryMb: chosenMb };
  }
  return {
    jobs,
    timeoutMs,
    memoryMb: heapSizeFor(machine.memoryMb, jobs),
    machineMb: machine.memoryMb,
  };
}

/** The limits for a project with this many extracts. Fewer than `jobs` leaves each of them a larger share of memory. */
export function limitsForExtracts(
  limits: ReadLimits,
  extracts: number,
): ReadLimits {
  if (limits.machineMb === undefined) {
    return limits;
  }
  const atOnce = Math.max(1, Math.min(limits.jobs, extracts));
  return { ...limits, memoryMb: heapSizeFor(limits.machineMb, atOnce) };
}

/** The heap a read gets with nothing running beside it. A size the user picked stays as it is. */
export function heapForOneRead(limits: ReadLimits): number {
  return limitsForExtracts(limits, 1).memoryMb;
}

function chosenHeapMb(flags: ReadLimitFlags, machine: Machine): number | null {
  if (flags["read-memory"] !== undefined) {
    return wholeNumber("--read-memory", flags["read-memory"], 1, "megabytes");
  }
  return heapSizeIn(machine.nodeOptions);
}

function defaultJobs(machine: Machine, heapMb: number): number {
  const fitInMemory = processesThatFit(machine.memoryMb, heapMb);
  return Math.max(1, Math.min(MOST_JOBS_BY_DEFAULT, machine.cpus, fitInMemory));
}

function thisMachine(): Machine {
  return {
    memoryMb: availableMemoryMb(),
    cpus: os.availableParallelism(),
    nodeOptions: process.env.NODE_OPTIONS,
  };
}

function wholeNumber(
  flag: string,
  text: string,
  least: number,
  unit: string,
): number {
  const value = Number(text);
  if (!Number.isInteger(value) || value < least) {
    throw new UsageError(
      `${flag} takes a whole number of ${unit}, ${least} or more. It got "${text}".`,
    );
  }
  return value;
}

function minutes(text: string): number {
  const value = Number(text);
  if (text.trim() === "" || !Number.isFinite(value) || value < 0) {
    throw new UsageError(
      `--read-timeout takes the minutes one read may run, such as 10 or 0.5, and 0 turns the limit off. It got "${text}".`,
    );
  }
  return value;
}

/** A duration as the progress lines print it: 850ms, 4.2s or 12m 5s. */
export function durationText(ms: number): string {
  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }

  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(1)}s`;
  }
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
