/** Shared types for runnable stored-function and receiver caller programs. */

import type { CommonField, StoredLanguage, StoredWay } from "../storedWays.js";

export interface TargetSpec {
  /** Key recorded in CALL_LOG by the runtime oracle. */
  readonly logName: string;
  /** Short label used in gap messages when a program checks several targets. */
  readonly label?: string;
  /** File suffix (e.g. `gold.ts` or `app/gold.py`) to locate a method summary unambiguously. */
  readonly fileSuffix?: string;
  /** Function or method name to ask suss about when no file-qualified summary is found. */
  readonly askName: string;
  /** True when `indirect` must not be attributed to this target. */
  readonly decoy?: true;
}

export type NoteMode = "none" | "required" | "forbidden";

export interface StoredProgram {
  readonly lang: StoredLanguage;
  readonly way: StoredWay;
  readonly seed: number;
  /** Source files read by suss and written to disk for execution. */
  readonly files: Readonly<Record<string, string>>;
  /** Extra files written only during execution (never passed to suss), such as unread package stubs. */
  readonly runnerFiles?: Readonly<Record<string, string>>;
  /** Runner script written only during execution (never passed to suss). */
  readonly runnerFile: string;
  readonly runnerSource: string;
  /** Targets to ask suss about and compare against runtime CALL_LOG. */
  readonly targets: readonly TargetSpec[];
  /** Entry function names discovered by the entry pack. */
  readonly entryCallers: readonly string[];
  /** Expected runtime caller set per target `logName` (sanity-checked when running the oracle). */
  readonly expectedRuntime: Readonly<Record<string, readonly string[]>>;
  /** Caller name allowed on a decoy target when an unreadable lookup may over-approximate. */
  readonly allowDecoyCaller?: string;
  /** How to grade incompleteness caveats on non-decoy targets. */
  readonly noteMode: NoteMode;
}

export interface StoredBuildContext {
  readonly rng: () => number;
  readonly field: CommonField;
}

export interface StoredSnippet {
  readonly files?: Readonly<Record<string, string>>;
  readonly runnerFiles?: Readonly<Record<string, string>>;
  readonly imports?: string;
  readonly setup?: string;
  /** Override for `directCaller` body (defaults to calling `targetHit`). */
  readonly directBody?: string;
  /** Optional second direct caller (`directSecond`) for multi-target receiver tests. */
  readonly directSecondBody?: string;
  /** Override for `decoyDirectCaller` body (defaults to calling `decoyTarget`). */
  readonly decoyDirectBody?: string;
  /** Optional parameter signature for `indirectCaller` (e.g. `flag: boolean`). */
  readonly indirectParams?: string;
  /** Arguments passed to `indirectCaller` across one or more runtime calls. */
  readonly indirectCalls?: readonly string[];
  readonly body: string;
  /** Override targets when testing class methods instead of `targetHit`/`decoyTarget`. */
  readonly targets?: readonly TargetSpec[];
  /** Override expected runtime callers per target `logName`. */
  readonly expectedRuntime?: Readonly<Record<string, readonly string[]>>;
  readonly allowDecoyCaller?: string;
  readonly noteMode?: NoteMode;
}

export type StoredWayTable = Partial<
  Record<StoredWay, (ctx: StoredBuildContext) => StoredSnippet>
>;
