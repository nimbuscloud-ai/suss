/**
 * How a bare `check`, `map` or `extract --out-dir` runs the reads a
 * project lists: how many at once, how long each may take, and how much
 * heap each may grow to.
 *
 * Each read runs as its own `suss` process, so a read that hangs or runs
 * out of memory is stopped without taking the others with it. A monorepo
 * can list over a hundred reads, and one of them can run for half an
 * hour, so the defaults stop a read after twenty minutes and run up to four
 * at once. Fewer run at once when the machine can't give each of them
 * enough heap, and a project with a large read needs more for each. The
 * reads that run together share the machine's memory.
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

// Size doesn't predict how much memory a read needs, but it does set the
// largest apart: of 33 measured, all that peaked above 6 GB loaded at least
// 13 MB of source. This is lower than that to leave a margin.
const LARGE_SOURCE_MB = 8;

/** Reads run side by side only when each can have this much heap. */
const HEAP_WITH_A_LARGE_READ_MB = 8192;
const HEAP_WITHOUT_ONE_MB = 6144;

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

/** What the user asked for, before suss knows how large the project's reads are. */
export interface ReadLimitChoices {
  timeoutMs: number;
  /** How many reads to run at once. Null leaves it to suss. */
  jobs: number | null;
  /** The heap each read may grow to, in megabytes. Null leaves it to suss. */
  memoryMb: number | null;
  machine: Machine;
}

/** What the flags and NODE_OPTIONS ask for. A flag with a bad value throws. */
export function readLimitChoices(
  flags: ReadLimitFlags,
  machine: Machine = thisMachine(),
): ReadLimitChoices {
  const timeoutMinutes =
    flags["read-timeout"] === undefined
      ? DEFAULT_READ_TIMEOUT_MINUTES
      : minutes(flags["read-timeout"]);
  return {
    timeoutMs: Math.round(timeoutMinutes * 60_000),
    jobs:
      flags.jobs === undefined
        ? null
        : wholeNumber("--jobs", flags.jobs, 1, "reads"),
    memoryMb: chosenHeapMb(flags, machine),
    machine,
  };
}

/** The limits a project's reads run under, given the megabytes of source each extract loads. */
export function limitsForReads(
  choices: ReadLimitChoices,
  sourceMb: readonly number[],
): ReadLimits {
  const { timeoutMs, machine } = choices;
  if (choices.memoryMb !== null) {
    const { memoryMb } = choices;
    const jobs = choices.jobs ?? jobsWithHeap(machine, memoryMb);
    return { jobs, timeoutMs, memoryMb };
  }
  return {
    ...shareOfMemory(sourceMb, machine, choices.jobs),
    timeoutMs,
    machineMb: machine.memoryMb,
  };
}

/**
 * How many reads run at once and the heap each gets, from the megabytes
 * of source each one loads and the machine's memory. `chosenJobs` is the
 * user's own number, when they gave one.
 */
export function shareOfMemory(
  sourceMb: readonly number[],
  machine: Machine,
  chosenJobs: number | null = null,
): { jobs: number; memoryMb: number } {
  const needsMb = sourceMb.some((mb) => mb >= LARGE_SOURCE_MB)
    ? HEAP_WITH_A_LARGE_READ_MB
    : HEAP_WITHOUT_ONE_MB;
  const jobs = chosenJobs ?? jobsWithHeap(machine, needsMb);
  // Fewer reads than jobs leaves each of them a larger share.
  const atOnce = Math.max(1, Math.min(jobs, sourceMb.length));
  return { jobs, memoryMb: heapSizeFor(machine.memoryMb, atOnce) };
}

/** The heap a read gets with nothing running beside it. A size the user picked stays as it is. */
export function heapForOneRead(limits: ReadLimits): number {
  return limits.machineMb === undefined
    ? limits.memoryMb
    : heapSizeFor(limits.machineMb);
}

function chosenHeapMb(flags: ReadLimitFlags, machine: Machine): number | null {
  if (flags["read-memory"] !== undefined) {
    return wholeNumber("--read-memory", flags["read-memory"], 1, "megabytes");
  }
  return heapSizeIn(machine.nodeOptions);
}

/** How many reads run at once by default, when each needs this much heap. */
function jobsWithHeap(machine: Machine, heapMb: number): number {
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
