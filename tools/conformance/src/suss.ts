/**
 * Runs the built `suss` binary over a copy, the way a person runs it.
 * Every step goes through the CLI rather than a library call, so the
 * suite fails when the command a person types misbehaves, and each
 * language's run starts in a fresh process.
 *
 * `check --json` and `ask --json` are the outputs AGENTS.md lists as
 * safe to parse, and the summaries file is versioned, so the suite reads
 * nothing a person is not also told to read.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { readSummaryFile } from "@suss/behavioral-ir/files";

import type { BehavioralSummary, Finding } from "@suss/behavioral-ir";
import type { LanguageRunner } from "./languages.js";

const SUSS_BIN = path.resolve(
  import.meta.dirname,
  "../../../packages/cli/dist/bin.js",
);

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runSuss(
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = {},
): Run {
  const result = spawnSync(process.execPath, [SUSS_BIN, ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function failed(what: string, args: readonly string[], run: Run): Error {
  return new Error(
    `suss ${args.join(" ")} exited ${run.status} while ${what}.\n${run.stderr}${run.stdout}`,
  );
}

/** Extracts the whole copy into `<out>/summaries.json` and reads it back. */
export function extractCopy(
  copy: string,
  runner: LanguageRunner,
  out: string,
  env?: NodeJS.ProcessEnv,
): BehavioralSummary[] {
  const file = path.join(out, "summaries.json");
  const args = [
    "extract",
    "--dir",
    copy,
    "--lang",
    runner.lang,
    ...runner.packs.flatMap((pack) => ["-f", pack]),
    "-o",
    file,
    "--no-cache",
  ];
  const run = runSuss(args, copy, env);
  if (run.status !== 0) {
    throw failed(`extracting ${copy}`, args, run);
  }
  return readSummaryFile(file);
}

export interface CheckJson {
  findings: Finding[];
  run: Array<{ kind: string; description?: string }>;
}

// 1 is a finding at the error threshold, which the mismatch client is
// there to cause. 3 is a run with nothing to pair, and `run` says so.
const CHECK_WROTE_JSON = [0, 1, 3];

/** `check --dir` over the summaries extract wrote. */
export function checkSummaries(dir: string): CheckJson {
  const args = ["check", "--dir", dir, "--json"];
  const run = runSuss(args, dir);
  if (run.status === null || !CHECK_WROTE_JSON.includes(run.status)) {
    throw failed(`checking ${dir}`, args, run);
  }
  return JSON.parse(run.stdout) as CheckJson;
}

export interface AskJson {
  question: string;
  found: boolean;
  items: Array<{ unit?: string; file?: string; boundary?: string }>;
  caveats: string[];
}

/** One question over the same summaries. A question whose subject is not in them comes back with `found: false`. */
export function askQuestion(question: string, dir: string): AskJson {
  const args = ["ask", question, "--dir", dir, "--json"];
  const run = runSuss(args, dir);
  if (run.status !== 0 && run.status !== 1) {
    throw failed(`asking "${question}"`, args, run);
  }
  return JSON.parse(run.stdout) as AskJson;
}

/** A directory for one copy's run, removed by `removeRunDirectory`. */
export function runDirectory(root: string, label: string): string {
  fs.mkdirSync(root, { recursive: true });
  return fs.mkdtempSync(path.join(root, `${label}-`));
}

export function removeRunDirectory(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}
