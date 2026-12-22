/**
 * Gives a suss process more V8 heap than Node picks by default.
 *
 * Node stops near 4 GB even on a large machine. Extracting a large
 * project can peak above that and die with "JavaScript heap out of
 * memory", so the `suss` and `suss-mcp` executables call
 * `startWithEnoughHeap` before loading anything else. When nobody chose a
 * heap size, the process starts itself again with `--max-old-space-size`,
 * sized from the machine's memory.
 *
 * A size in NODE_OPTIONS wins, here and in the reads `check` and `map`
 * start. One passed straight to node wins for this process only. The
 * reads can't tell it from the flag this module adds.
 */

import { spawn } from "node:child_process";
import os from "node:os";
import v8 from "node:v8";

/**
 * The largest heap suss picks for itself. V8 collects less often in a
 * larger heap, so past this a small project would only use more memory.
 */
export const MOST_HEAP_MB = 16_384;

/**
 * Every suss process a command runs at once stays under this share of
 * memory between them. Past it a machine swaps, and a container is killed
 * with no message where V8 would have stopped with a heap error.
 */
const SHARE_OF_MEMORY = 0.75;

/**
 * What a process uses on top of its heap limit: three semi-spaces of the
 * young generation, 768 MB at the size below, and Node itself.
 */
const BESIDE_THE_HEAP_MB = 1024;

/** The same on a small machine, as a share of what the process may use. */
const BESIDE_THE_HEAP_SHARE = 0.2;

/**
 * V8's young generation, where new objects start. At Node's default of
 * 16 MB, a 1.4 million line frontend spent 204 of its 450 seconds in
 * young collections. At 256 MB it spent 32 and peaked no higher.
 */
const PREFERRED_YOUNG_GENERATION_MB = 256;

const HEAP_SIZE_FLAG = /--max[-_]old[-_]space[-_]size/;
const YOUNG_GENERATION_FLAG = /--max[-_]semi[-_]space[-_]size/;

const MB = 1024 * 1024;

export interface HeapFacts {
  /** NODE_OPTIONS as the process received it. */
  nodeOptions: string | undefined;
  /** Flags passed to node itself, before the script path. */
  execArgv: readonly string[];
  /** The heap limit V8 chose for this process. */
  heapLimitMb: number;
  /** Memory the process may use: the machine's, or a container's limit. */
  memoryMb: number;
}

/** Whether the person running suss already chose a heap size. */
export function heapSizeWasChosen(
  nodeOptions: string | undefined,
  execArgv: readonly string[],
): boolean {
  return flagWasChosen(HEAP_SIZE_FLAG, nodeOptions, execArgv);
}

function flagWasChosen(
  flag: RegExp,
  nodeOptions: string | undefined,
  execArgv: readonly string[],
): boolean {
  if (flag.test(nodeOptions ?? "")) {
    return true;
  }
  return execArgv.some((one) => flag.test(one));
}

/** The heap size in NODE_OPTIONS, or null when it sets none. The last one counts, as it does for node, and 0 leaves the size to V8. */
export function heapSizeIn(nodeOptions: string | undefined): number | null {
  const sizes = [
    ...(nodeOptions ?? "").matchAll(/--max[-_]old[-_]space[-_]size=(\d+)/g),
  ];
  const last = Number(sizes.at(-1)?.[1] ?? 0);
  return last === 0 ? null : last;
}

/** The largest heap each of `processes` can have at once without the machine running out. */
export function largestHeapThatFits(memoryMb: number, processes = 1): number {
  const share = (memoryMb * SHARE_OF_MEMORY) / processes;
  const besideTheHeap = Math.min(
    BESIDE_THE_HEAP_MB,
    share * BESIDE_THE_HEAP_SHARE,
  );
  return Math.floor(share - besideTheHeap);
}

/** The heap size suss gives each of `processes` running at once on a machine with this much memory. */
export function heapSizeFor(memoryMb: number, processes = 1): number {
  return Math.min(MOST_HEAP_MB, largestHeapThatFits(memoryMb, processes));
}

/** How many processes with this heap fit in memory at once. Zero when one doesn't. */
export function processesThatFit(memoryMb: number, heapMb: number): number {
  let processes = 0;
  while (largestHeapThatFits(memoryMb, processes + 1) >= heapMb) {
    processes += 1;
  }
  return processes;
}

/** The young generation for a heap this size, a sixteenth of it at most. */
export function youngGenerationFlag(heapMb: number): string {
  const size = Math.min(PREFERRED_YOUNG_GENERATION_MB, Math.floor(heapMb / 16));
  return `--max-semi-space-size=${size}`;
}

/**
 * The flags to start again with, or none when this process should keep
 * running as it is. A flag the person running suss chose is kept.
 */
export function flagsToRelaunchWith(facts: HeapFacts): string[] {
  const flags: string[] = [];
  const size = heapSizeFor(facts.memoryMb);
  const relaunchedHeap =
    !heapSizeWasChosen(facts.nodeOptions, facts.execArgv) &&
    size > facts.heapLimitMb;
  if (relaunchedHeap) {
    flags.push(`--max-old-space-size=${size}`);
  }
  if (
    !flagWasChosen(YOUNG_GENERATION_FLAG, facts.nodeOptions, facts.execArgv)
  ) {
    flags.push(youngGenerationFlag(relaunchedHeap ? size : facts.heapLimitMb));
  }
  return flags;
}

/** How much memory this process may use, in megabytes. */
export function availableMemoryMb(): number {
  const machine = os.totalmem();
  // Node 20 returns undefined without a limit, later versions return 0, and
  // a cgroup without a limit can report a number larger than the machine.
  const constrained = process.constrainedMemory?.() ?? 0;
  const bytes = constrained > 0 ? Math.min(machine, constrained) : machine;
  return Math.floor(bytes / MB);
}

function factsAboutThisProcess(): HeapFacts {
  return {
    nodeOptions: process.env.NODE_OPTIONS,
    execArgv: process.execArgv,
    heapLimitMb: Math.floor(v8.getHeapStatistics().heap_size_limit / MB),
    memoryMb: availableMemoryMb(),
  };
}

/**
 * Calls `start` in a process with a large enough heap. When this process
 * has to start again, `start` runs there instead and never runs here.
 */
export function startWithEnoughHeap(start: () => unknown): void {
  const flags = flagsToRelaunchWith(factsAboutThisProcess());
  if (flags.length === 0) {
    start();
    return;
  }

  const args = [...process.execArgv, ...flags, ...process.argv.slice(1)];
  replaceThisProcess(args);
  relaunchAsChild(args, start);
}

/**
 * Keeps the process id, so a signal, a timeout or a memory sampler aimed
 * at it reaches the run. Returns only when the platform cannot do this.
 */
function replaceThisProcess(args: string[]): void {
  if (typeof process.execve !== "function") {
    return;
  }
  try {
    process.execve(process.execPath, [process.execPath, ...args]);
  } catch {
    // This process keeps running unchanged, and the child below takes over.
  }
}

const FORWARDED_SIGNALS: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * Runs suss as a child that shares this process's terminal and pipes,
 * passes on the signals sent here, and exits the way the child did.
 */
function relaunchAsChild(args: string[], start: () => unknown): void {
  const child = spawn(process.execPath, args, { stdio: "inherit" });
  const forward = (signal: NodeJS.Signals): void => {
    child.kill(signal);
  };
  const stopForwarding = (): void => {
    for (const signal of FORWARDED_SIGNALS) {
      process.off(signal, forward);
    }
  };
  for (const signal of FORWARDED_SIGNALS) {
    process.on(signal, forward);
  }

  // Node could not start at all, so this process runs suss after all.
  child.on("error", () => {
    stopForwarding();
    start();
  });
  child.on("exit", (code, signal) => {
    stopForwarding();
    if (signal !== null) {
      process.kill(process.pid, signal);
      return;
    }
    process.exitCode = code ?? 1;
  });
}
