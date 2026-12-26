/**
 * What the missing-route integration tests share: a copy of a fixture
 * that a test may edit, the commands that read each side of the
 * boundary into one summaries folder, and the missing-route findings a
 * check over that folder reports. Each language's test differs only in
 * the fixtures and the commands it runs.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, expect } from "vitest";

import { quietly } from "./quietly.js";

import type { Finding } from "@suss/behavioral-ir";
import type { CheckAllResult } from "@suss/checker";

const repoRoot = path.resolve(__dirname, "../../../..");

/** A command that writes summaries to `out`, run in `cwd`, or in the app when it has none. */
export interface SummaryCommand {
  cwd?: string;
  argv: (out: string) => string[];
}

/**
 * Returns a function that copies a fixture into a temporary folder for
 * the calling test file. The folder is removed after that file's tests.
 */
export function fixtureCopier(
  prefix: string,
): (fixture: string, label: string) => string {
  let root = "";
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  return (fixture, label) => {
    const at = path.join(root, label);
    fs.cpSync(path.join(repoRoot, "fixtures", fixture), at, {
      recursive: true,
    });
    return at;
  };
}

/** Rewrites the first `from` in a copied file, failing when the fixture no longer has it. */
export function edit(file: string, from: string, to: string): void {
  const text = fs.readFileSync(file, "utf-8");
  expect(text).toContain(from);
  fs.writeFileSync(file, text.replace(from, to));
}

/** Runs one command where it belongs, with any more arguments, and returns its exit code. */
export async function exitCodeOf(
  app: string,
  command: SummaryCommand,
  out: string,
  ...more: string[]
): Promise<number> {
  const before = process.cwd();
  process.chdir(command.cwd ?? app);
  try {
    return await quietly([...command.argv(out), ...more]);
  } finally {
    process.chdir(before);
  }
}

interface MissingRouteReport {
  findings: Finding[];
  /** The lines of the report's "Not read" list. */
  notRead: string[];
}

/** The parts of `check --json` these tests read. */
interface CheckReport {
  findings: Finding[];
  unread: Array<{ line: string }>;
  unchecked: CheckAllResult["unchecked"];
}

/** Runs each command into one summaries folder and returns the missing-route findings. */
export async function missingRoutes(
  app: string,
  commands: SummaryCommand[],
): Promise<Finding[]> {
  return (await missingRouteReport(app, commands)).findings;
}

/** `missingRoutes`, with what the report says suss didn't read. */
export async function missingRouteReport(
  app: string,
  commands: SummaryCommand[],
): Promise<MissingRouteReport> {
  const { findings, unread } = await checkReport(app, commands);
  return {
    findings: findings.filter((f) => f.kind === "restMethodOnUnknownPath"),
    notRead: unread.map(({ line }) => line),
  };
}

/** Runs each command into one summaries folder and returns what `check` says about them. */
export async function checkReport(
  app: string,
  commands: SummaryCommand[],
): Promise<CheckReport> {
  const summaries = path.join(app, ".summaries");
  fs.mkdirSync(summaries, { recursive: true });
  for (const [at, command] of commands.entries()) {
    expect(
      await exitCodeOf(app, command, path.join(summaries, `${at}.json`)),
    ).toBe(0);
  }
  const written = path.join(app, "check.json");
  await quietly([
    "check",
    "--dir",
    summaries,
    "--json",
    "--fail-on",
    "none",
    "--allow-empty",
    "-o",
    written,
  ]);
  return JSON.parse(fs.readFileSync(written, "utf-8")) as CheckReport;
}

/** Three methods a GET route doesn't list. Most frameworks respond to the first two at its path anyway. */
export const OTHER_METHODS = ["HEAD", "OPTIONS", "DELETE"];

/** TypeScript that calls `url` once with each method, from `sendHEAD`, `sendOPTIONS` and so on. */
export function callsWith(url: string, methods: readonly string[]): string {
  return methods
    .map(
      (method) => `
export async function send${method}(id: string) {
  const res = await fetch(\`${url}\`, { method: "${method}" });
  return res.ok;
}
`,
    )
    .join("");
}

export function typescript(...packs: string[]) {
  return (out: string) => [
    "extract",
    "-p",
    "tsconfig.json",
    ...packs.flatMap((pack) => ["-f", pack]),
    "--no-cache",
    "-o",
    out,
  ];
}

export function python(...packs: string[]) {
  return (out: string) => [
    "extract",
    "--lang",
    "python",
    "--dir",
    ".",
    ...packs.flatMap((pack) => ["-f", pack]),
    "--no-cache",
    "-o",
    out,
  ];
}

export function contract(from: string, file: string) {
  return (out: string) => ["contract", "--from", from, file, "-o", out];
}

/** Reads the shop's FastAPI app, and the sync job whose Lambda deployment sets the shop's address. */
export function fastapiAndLambda(app: string): SummaryCommand[] {
  const sync = path.join(app, "sync");
  return [
    { cwd: path.join(app, "shop"), argv: python("fastapi") },
    { cwd: sync, argv: python("httpx", "aws-lambda-python") },
    { cwd: sync, argv: contract("serverless", "serverless.yml") },
  ];
}

/** Reads the shop's Rails app, and the storefront Worker whose deployment sets the shop's address. */
export function railsAndWorker(
  app: string,
  ...packs: string[]
): SummaryCommand[] {
  const config = path.join(app, "suss.rails.json");
  fs.writeFileSync(
    config,
    JSON.stringify({
      root: path.join(app, "app"),
      routesFile: path.join(app, "config", "routes.rb"),
    }),
  );
  const web = path.join(app, "web");
  return [
    {
      argv: (out) => [
        "extract",
        "--lang",
        "ruby",
        "--dir",
        app,
        ...[`rails=${config}`, ...packs].flatMap((pack) => ["-f", pack]),
        "--no-cache",
        "-o",
        out,
      ],
    },
    { cwd: web, argv: typescript("fetch") },
    { cwd: web, argv: contract("wrangler", "wrangler.toml") },
  ];
}
