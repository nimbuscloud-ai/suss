/** Shared types for runnable stored-function caller programs. */

import type { CommonField, StoredLanguage, StoredWay } from "../storedWays.js";

export interface StoredProgram {
  readonly lang: StoredLanguage;
  readonly way: StoredWay;
  readonly seed: number;
  /** Source files read by suss and written to disk for execution. */
  readonly files: Readonly<Record<string, string>>;
  /** Runner script written only during execution (never passed to suss). */
  readonly runnerFile: string;
  readonly runnerSource: string;
  /** Target function names to ask suss about. */
  readonly targetHit: string;
  readonly decoyTarget: string;
  /** Caller function names as they appear in runtime logs and suss summaries. */
  readonly callers: {
    readonly direct: string;
    readonly indirect: string;
    readonly noise: string;
    readonly decoyDirect: string;
  };
}

export interface StoredBuildContext {
  readonly rng: () => number;
  readonly field: CommonField;
}

export interface StoredSnippet {
  readonly files?: Readonly<Record<string, string>>;
  readonly imports?: string;
  readonly setup?: string;
  readonly body: string;
}

export type StoredWayTable = Partial<
  Record<StoredWay, (ctx: StoredBuildContext) => StoredSnippet>
>;
