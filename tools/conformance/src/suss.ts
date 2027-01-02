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

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { readSummaryFile } from "@suss/behavioral-ir/files";

import type { BehavioralSummary, Finding } from "@suss/behavioral-ir";
import type { LanguageRunner } from "./languages.js";

const SUSS_BIN = path.resolve(
  import.meta.dirname,
  "../../../packages/cli/dist/bin.js",
);

const SUSS_TIMEOUT_MS = 120_000;

/**
 * Passing both heap flags on `node` skips `bin.js`'s `startWithEnoughHeap`
 * re-exec, avoiding a second cold Node boot on every CLI invocation while
 * keeping `--max-semi-space-size` small for concurrent fixture runs.
 */
const CONFORMANCE_NODE_FLAGS = [
  "--max-old-space-size=4096",
  "--max-semi-space-size=64",
];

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
  const result = spawnSync(
    process.execPath,
    [...CONFORMANCE_NODE_FLAGS, SUSS_BIN, ...args],
    {
      cwd,
      env: { ...process.env, ...env },
      encoding: "utf8",
      timeout: SUSS_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function runSussAsync(
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = {},
): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [...CONFORMANCE_NODE_FLAGS, SUSS_BIN, ...args],
      {
        cwd,
        env: { ...process.env, ...env },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, SUSS_TIMEOUT_MS);

    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        status: timedOut ? null : code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

/** Runs `suss` asynchronously, checks exit status, and returns combined output. */
export async function runSussOutputAsync(
  cwd: string,
  args: readonly string[],
  expected: readonly number[] = [0],
  env: NodeJS.ProcessEnv = {},
): Promise<string> {
  const run = await runSussAsync(args, cwd, env);
  if (run.status === null || !expected.includes(run.status)) {
    throw new Error(
      `suss ${args.join(" ")} exited with ${run.status}:\n${run.stderr}${run.stdout}`,
    );
  }
  return run.stdout + run.stderr;
}

/** Runs `fn` over `items` with at most `limit` in flight, preserving order. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await fn(items[index] as T, index);
      }
    }),
  );
  return results;
}

function failed(what: string, args: readonly string[], run: Run): Error {
  return new Error(
    `suss ${args.join(" ")} exited ${run.status} while ${what}.\n${run.stderr}${run.stdout}`,
  );
}

function extractArgs(
  copy: string,
  runner: LanguageRunner,
  file: string,
): string[] {
  return [
    "extract",
    "--dir",
    copy,
    "--lang",
    runner.lang,
    ...runner.packs.flatMap((pack) => ["-f", pack]),
    "-o",
    file,
    "--no-cache",
    ...(runner.allowEmpty === true ? ["--allow-empty"] : []),
  ];
}

function parseExtract(
  copy: string,
  args: readonly string[],
  file: string,
  run: Run,
): BehavioralSummary[] {
  if (run.status !== 0) {
    throw failed(`extracting ${copy}`, args, run);
  }
  return readSummaryFile(file);
}

/** Extracts the whole copy into `<out>/summaries.json` and reads it back. */
export function extractCopy(
  copy: string,
  runner: LanguageRunner,
  out: string,
  env?: NodeJS.ProcessEnv,
): BehavioralSummary[] {
  const file = path.join(out, "summaries.json");
  const args = extractArgs(copy, runner, file);
  return parseExtract(copy, args, file, runSuss(args, copy, env));
}

/** Asynchronous form of `extractCopy` for concurrent test runs. */
export async function extractCopyAsync(
  copy: string,
  runner: LanguageRunner,
  out: string,
  env?: NodeJS.ProcessEnv,
): Promise<BehavioralSummary[]> {
  const file = path.join(out, "summaries.json");
  const args = extractArgs(copy, runner, file);
  return parseExtract(copy, args, file, await runSussAsync(args, copy, env));
}

export interface CheckJson {
  findings: Finding[];
  run: Array<{ kind: string; description?: string }>;
  pairs: Array<{ key: string; provider: string; consumer: string }>;
}

// 1 is a finding at the error threshold, which the mismatch client is
// there to cause. 3 is a run with nothing to pair, and `run` says so.
const CHECK_WROTE_JSON = [0, 1, 3];

function parseCheck(dir: string, args: readonly string[], run: Run): CheckJson {
  if (run.status === null || !CHECK_WROTE_JSON.includes(run.status)) {
    throw failed(`checking ${dir}`, args, run);
  }
  return JSON.parse(run.stdout) as CheckJson;
}

/** `check --dir` over the summaries extract wrote. */
export function checkSummaries(dir: string): CheckJson {
  const args = ["check", "--dir", dir, "--json"];
  return parseCheck(dir, args, runSuss(args, dir));
}

/** Asynchronous form of `checkSummaries` for concurrent test runs. */
export async function checkSummariesAsync(dir: string): Promise<CheckJson> {
  const args = ["check", "--dir", dir, "--json"];
  return parseCheck(dir, args, await runSussAsync(args, dir));
}

/** `check` over the summaries extract wrote and an OpenAPI document, in a folder below `out`. */
export async function checkWithContractAsync(
  out: string,
  document: unknown,
): Promise<CheckJson> {
  const dir = path.join(out, "contract");
  const source = path.join(out, "openapi.json");
  fs.mkdirSync(dir);
  fs.writeFileSync(source, JSON.stringify(document));
  fs.copyFileSync(
    path.join(out, "summaries.json"),
    path.join(dir, "summaries.json"),
  );
  const args = [
    "contract",
    "--from",
    "openapi",
    source,
    "-o",
    path.join(dir, "openapi.json"),
  ];
  const run = await runSussAsync(args, out);
  if (run.status !== 0) {
    throw failed(`reading ${source}`, args, run);
  }
  return checkSummariesAsync(dir);
}

export interface AskJson {
  question: string;
  found: boolean;
  items: Array<{ unit?: string; file?: string; boundary?: string }>;
  caveats: string[];
}

function askArgs(question: string, dir: string): string[] {
  return ["ask", question, "--dir", dir, "--json"];
}

function parseAsk(
  question: string,
  args: readonly string[],
  run: Run,
): AskJson {
  if (run.status !== 0 && run.status !== 1) {
    throw failed(`asking "${question}"`, args, run);
  }
  return JSON.parse(run.stdout) as AskJson;
}

/** One question over the same summaries. A question whose subject is not in them comes back with `found: false`. */
export function askQuestion(question: string, dir: string): AskJson {
  const args = askArgs(question, dir);
  return parseAsk(question, args, runSuss(args, dir));
}

/** Asynchronous form of `askQuestion` for concurrent test runs. */
export async function askQuestionAsync(
  question: string,
  dir: string,
): Promise<AskJson> {
  const args = askArgs(question, dir);
  return parseAsk(question, args, await runSussAsync(args, dir));
}

/** A directory for one copy's run, removed by `removeRunDirectory`. */
export function runDirectory(root: string, label: string): string {
  fs.mkdirSync(root, { recursive: true });
  return fs.mkdtempSync(path.join(root, `${label}-`));
}

export function removeRunDirectory(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}
