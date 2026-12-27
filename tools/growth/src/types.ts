/** Languages whose extractors the growth suite measures. */
export type LanguageName = "typescript" | "python" | "ruby" | "go";

/** Relative file path to source text for one generated project. */
export type Files = Readonly<Record<string, string>>;

/** Summary counts a pattern's extraction output must match at size N. */
export interface ExpectedCounts {
  /** REST route handler summaries, also those whose path suss couldn't read. */
  readonly handlers?: number;
  /** REST route handler summaries with a non-empty path. */
  readonly routes?: number;
  /** REST client summaries. */
  readonly clients?: number;
  /** REST client summaries with a resolved path. */
  readonly clientsWithPath?: number;
  /** Middleware summaries. */
  readonly middleware?: number;
  /** Total transitions across REST route handlers. */
  readonly handlerTransitions?: number;
  /** Different environment variables that some summary reads. */
  readonly variables?: number;
}

/** One repeatable code pattern whose extraction cost should grow with N. */
export interface Pattern {
  /** Stable identifier: `<family>/<language>`. */
  readonly id: string;
  /** Short name of the pattern family across languages. */
  readonly family: string;
  readonly language: LanguageName;
  /** Plain description of what scales with N. */
  readonly description: string;
  /** Packs passed to `suss extract -f` so the pattern is exercised. */
  readonly packs: readonly string[];
  /** Base size N; the suite compares N with 4N after subtracting N = 1. */
  readonly baseN: number;
  readonly generate: (n: number) => Files;
  /** Counts the extracted summaries must match at size N. */
  readonly expects: (n: number) => ExpectedCounts;
}

/** Processor and wall time of one `suss extract` child process. */
export interface RunTiming {
  readonly n: number;
  /** Total child user + system CPU time in milliseconds, or null when not recorded. */
  readonly cpuMs: number | null;
  readonly wallMs: number;
  readonly timedOut: boolean;
  readonly exitCode: number | null;
  readonly stderr: string;
  /** Summary-count mismatch message when extraction found the wrong counts, or null. */
  readonly mismatch: string | null;
}

export type GrowthStatus = "fast" | "slow" | "timeout" | "error";

export interface GrowthResult {
  readonly patternId: string;
  readonly language: LanguageName;
  readonly baseN: number;
  readonly one: RunTiming;
  readonly small: RunTiming | null;
  readonly large: RunTiming | null;
  /** `small.cpuMs - one.cpuMs` in milliseconds, when both finished. */
  readonly deltaSmallMs: number | null;
  /** `large.cpuMs - one.cpuMs` in milliseconds, when both finished. */
  readonly deltaLargeMs: number | null;
  /** Growth factor from N to 4N after subtracting N = 1. */
  readonly factor: number | null;
  readonly status: GrowthStatus;
  readonly detail: string;
}

/** One entry in `knownSlow.ts` for a pattern that currently grows too fast. */
export interface KnownSlow {
  /** Measured 4N/N factor on main, or `"timeout"` when 4N hit the time limit. */
  readonly factor: number | "timeout";
  /** What makes this pattern grow faster than the program. */
  readonly cause: string;
}
