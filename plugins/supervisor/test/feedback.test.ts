/**
 * The report links the plugin shows when suss fails: read from what
 * `suss feedback --json` prints, and added to the messages for a hook
 * that broke, a session suss could not read, and an MCP server that
 * would not start.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { feedbackCommand } from "@suss/cli";

import { runHook } from "../demo/play.mjs";
import { askForReports, unreadProjectOffer } from "../scripts/feedback.mjs";
import { FAKE_REPORTS, installFakeSuss } from "./fakeSuss.js";

import type { SussRun } from "../scripts/types.js";

const SCRIPTS = path.resolve(__dirname, "../scripts");
const SESSION = "feedback-test";

let project: string;

beforeEach(() => {
  project = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-feedback-")),
  );
});

afterEach(() => {
  runHook(hookEvent("session-end", { reason: "other" }), project, {});
  fs.rmSync(project, { recursive: true, force: true });
});

function hookEvent(hook: string, extra: Record<string, unknown> = {}) {
  return {
    hook,
    input: { session_id: SESSION, cwd: project, ...extra },
  };
}

/** Runs the CLI's own `suss feedback` in this process, as the plugin's run would. */
async function cliFeedback(args: string[]): Promise<SussRun> {
  const printed: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string) => {
    printed.push(chunk);
    return true;
  }) as typeof process.stdout.write;
  try {
    const code = await feedbackCommand(args.slice(1));
    return { code, stdout: printed.join(""), stderr: "" };
  } finally {
    process.stdout.write = write;
  }
}

describe("the report links the plugin asks suss for", () => {
  it("reads what the CLI's `suss feedback --json` prints", async () => {
    const asked: string[][] = [];
    const reports = await askForReports((args) => {
      asked.push(args);
      return cliFeedback(args);
    });

    expect(asked).toEqual([["feedback", "--json"]]);
    expect(reports?.crash.link).toContain("template=crash.yml");
    expect(reports?.crash.offer).toContain("This looks like a bug in suss.");
    expect(reports?.["support-request"].search).toBe(
      "https://github.com/nimbuscloud-ai/suss/discussions/categories/ideas",
    );
    expect(reports?.slow?.offer).toContain("template=slow_run.yml");
  });

  it("gives none when suss has no feedback command or prints something else", async () => {
    const said =
      (stdout: string, code = 0) =>
      async () => ({
        code,
        stdout,
        stderr: "",
      });
    expect(await askForReports(said("", 1))).toBeNull();
    expect(await askForReports(said("{}"))).toBeNull();
    expect(await askForReports(said("not json"))).toBeNull();
  });

  it("offers both the crash report and the Ideas search for a project suss read nothing in", () => {
    expect(unreadProjectOffer(null, {})).toBe("");
    expect(unreadProjectOffer(FAKE_REPORTS, {}).split("\n")).toEqual([
      "",
      `If suss crashed, report it. Nothing is posted until you submit the form: ${FAKE_REPORTS.crash.link}`,
      `If suss has no pack for this project's framework, search the Ideas category for a request and vote for it, or start one: ${FAKE_REPORTS["support-request"].search}`,
    ]);
  });

  it("offers the slow run report for a read stopped at its time limit, when suss has one", () => {
    const { slow, ...beforeSlow } = FAKE_REPORTS;

    expect(unreadProjectOffer(FAKE_REPORTS, { late: true })).toBe(
      `\n${slow.offer}`,
    );
    expect(unreadProjectOffer(beforeSlow, { late: true })).toBe(
      unreadProjectOffer(beforeSlow, {}),
    );
  });
});

describe("a session suss cannot read", () => {
  it("tells the developer once, with the links to report it", () => {
    installFakeSuss(project, { extractFails: true });

    const start = runHook(
      hookEvent("session-start", { hook_event_name: "SessionStart" }),
      project,
      {},
    );

    const message = String(start.output?.systemMessage);
    expect(message).toContain(
      "suss could not read this project, so it is not checking edits in this session.",
    );
    expect(message).toContain(FAKE_REPORTS.crash.link);
    expect(message).toContain(
      FAKE_REPORTS["support-request"].search ?? "a search",
    );
  });

  it("still tells the developer when suss has no feedback command", () => {
    installFakeSuss(project, { extractFails: true, feedbackMissing: true });

    const start = runHook(
      hookEvent("session-start", { hook_event_name: "SessionStart" }),
      project,
      {},
    );

    const message = String(start.output?.systemMessage);
    expect(message).toContain("suss could not read this project");
    expect(message).not.toContain("github.com");
  });
});

describe("a hook that breaks", () => {
  it("prints the error and the crash report link on stderr, and nothing on stdout", () => {
    installFakeSuss(project, {});

    const broken = runHook(hookEvent("no-such-event"), project, {});

    expect(broken.status).toBe(0);
    expect(broken.stdout).toBe("");
    expect(broken.stderr.split("\n")).toEqual([
      expect.stringMatching(
        /^suss no-such-event hook: there is no "no-such-event" hook\./,
      ),
      FAKE_REPORTS.crash.offer,
      "",
    ]);
  });
});

describe("the MCP launcher", () => {
  it("prints the crash report link when the server cannot start at all", () => {
    installFakeSuss(project, {});
    // A plugin root with no suss beside it, and no npx on the path, so
    // the server cannot start. The project's own CLI still runs.
    const pluginRoot = fs.mkdtempSync(path.join(os.tmpdir(), "suss-plugin-"));
    try {
      const run = spawnSync(process.execPath, [path.join(SCRIPTS, "mcp.mjs")], {
        cwd: project,
        encoding: "utf8",
        env: { ...process.env, PATH: "", CLAUDE_PLUGIN_ROOT: pluginRoot },
      });

      expect(run.status).toBe(1);
      expect(run.stderr.split("\n")).toEqual([
        expect.stringMatching(/^\[suss\] could not start the MCP server: /),
        FAKE_REPORTS.crash.offer,
        "",
      ]);
    } finally {
      fs.rmSync(pluginRoot, { recursive: true, force: true });
    }
  });
});
