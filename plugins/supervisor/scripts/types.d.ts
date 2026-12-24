// The shapes the hook scripts pass around. Types only: the scripts run as
// plain JavaScript, and nothing here exists at runtime.

import type { Finding, RunFinding } from "@suss/behavioral-ir";
import type { ChangedBoundary } from "@suss/checker";
import type { AcceptingRule, GroupMark, IntentCheckResult } from "@suss/cli";

export type { ChangedBoundary, RunFinding };

/** A finding as `suss check --since --json` writes it. */
export type SinceFinding = Finding & {
  identity: string;
  boundaryKey: string;
  atChangedBoundary: boolean;
  rule?: AcceptingRule;
  /** Present when one cause explains this finding and others, which the report prints once. */
  group?: GroupMark;
};

/** The parts of the `suss check --since --json` report the hooks read. */
export interface SinceReport {
  since: string;
  findings: SinceFinding[];
  resolved: SinceFinding[];
  changedBoundaries: ChangedBoundary[];
  run: RunFinding[];
}

/** One line of the edit queue. A stop queues a line too, with `tool: "Stop"`. */
export interface EditRequest {
  at: string;
  tool: string;
  file?: string;
}

export interface SnapshotMeta {
  /** How many lines of the edit queue these summaries reflect. */
  edits: number;
  at: string;
  /** When the baseline was taken: at session start, or at a stop that passed. */
  from?: "start" | "stop";
  /** Edits queued while the first read ran, which it may already include. */
  editsDuringRead?: number;
}

/** What the worker found after reading one or more queued edits. */
export interface EditResult {
  /** The queue position this result brings the worker up to. */
  covers: number;
  changed: ChangedBoundary[];
  /** New findings the edit's answer passes on to the agent now. */
  blocking: SinceFinding[];
  resolved: SinceFinding[];
  /** Sentences about the run itself, such as a read that failed. */
  notes: string[];
}

export interface StopRecord {
  /** Identities of the findings a Stop hook has already blocked on. */
  blocked: string[];
  /** Kinds of run findings a Stop report has already mentioned. */
  runReported: string[];
  /** The change list's entries and unasked changes a stop has blocked on, until the list is archived. */
  intentBlocked: string[];
}

/** What a stop report says, before it is put into words. */
export interface StopReport {
  since: string;
  diffs: string[];
  intent?: IntentVerdicts | null;
  /** Whether the change list is why the stop is blocked. */
  intentBlocking?: boolean;
  /** Where the change list is, for the agent to edit. */
  changeList?: string;
  added: SinceFinding[];
  resolved: SinceFinding[];
  blocking: SinceFinding[];
  run: RunFinding[];
  caveats: string[];
}

/** What `suss intent check --json` writes. */
export type IntentCheck = IntentCheckResult & { version: number; text: string };

/**
 * What the Stop hook knows about the change list: its verdicts, why the
 * list itself could not be read, or why suss could not check it.
 */
export type IntentVerdicts =
  | { kind: "checked"; check: IntentCheck }
  | { kind: "unreadable"; why: string }
  | { kind: "failed"; why: string };

/** How long each hook waits before it leaves the work to a later hook. */
export interface Budgets {
  startMs: number;
  editMs: number;
  stopMs: number;
  /** How long each comparison a stop runs may take. */
  compareMs: number;
  /** How long a whole stop may take, the wait and every comparison together. */
  stopHookMs: number;
}

export interface HookContext {
  projectDir: string;
  pluginRoot: string;
  budgets: Budgets;
}

/** One way to run suss: the executable, the arguments before suss's own, and where it came from. */
export interface SussCommand {
  command: string;
  prefix: string[];
  from: "project" | "plugin" | "npx";
  version: string | null;
  shell: boolean;
  /** Where it has to start, when that isn't the project. */
  cwd?: string;
  /** Variables it needs beside the ones the hook has. */
  env?: Record<string, string>;
  /** One line that says why the project's copy doesn't run, when the project has a recent one. */
  leftOut?: string;
}

/** What git said about the project's copy of a package. */
export interface GitAnswer {
  /** The folders git was asked about, and the state of its index then. */
  askedAt: string;
  /** Why the plugin doesn't run that copy, or null when somebody installed it. */
  reason: string | null;
}

/** Where an answer from git is kept between two runs of the plugin. */
export interface GitMemory {
  gitAnswer(): GitAnswer | null;
  setGitAnswer(answer: GitAnswer): void;
}

/** What finding suss reads from a session and writes to it. */
export interface SussMemory extends GitMemory {
  setLeftOut(line: string): void;
}

export interface SussRun {
  code: number | null;
  stdout: string;
  stderr: string;
  /** Set when the process could not start or was killed at its deadline. */
  failure?: string;
  /** Whether it ran out of time. */
  late?: boolean;
}
