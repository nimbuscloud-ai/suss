/**
 * Conformance test for Ruby `exit(Runner.new.run)`, where the return value of
 * a method on a newly constructed object supplies the process exit code.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { extractCopyAsync, removeRunDirectory, runDirectory } from "./suss.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

interface ExitCodeBug {
  readonly case: string;
  readonly language: "ruby";
  readonly verdict: "missing" | "wrong";
  readonly detail: string;
}

const FIXTURE_ROOT = path.resolve(
  import.meta.dirname,
  "../helpers/exit-with-a-new-object",
);

function readExitCodeBugs(): readonly ExitCodeBug[] {
  const file = path.join(FIXTURE_ROOT, "bugs.json");
  if (!fs.existsSync(file)) {
    return [];
  }
  return (JSON.parse(fs.readFileSync(file, "utf8")) as { bugs: ExitCodeBug[] })
    .bugs;
}

function runRubyExitStatus(script: string, args: readonly string[]): number {
  const run = spawnSync("ruby", [script, ...args], {
    encoding: "utf8",
    timeout: 30_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (run.error !== undefined) {
    throw run.error;
  }
  if (run.status === null) {
    throw new Error(`ruby ${script} exited without a status code`);
  }
  return run.status;
}

function findSummary(
  summaries: readonly BehavioralSummary[],
  names: readonly string[],
): BehavioralSummary | undefined {
  return summaries.find((summary) =>
    names.some(
      (name) =>
        summary.identity.name === name ||
        summary.identity.name.endsWith(`::${name}`),
    ),
  );
}

function exitCodeFromOf(
  summary: BehavioralSummary | undefined,
): string | undefined {
  const processMeta = summary?.metadata?.process;
  if (
    processMeta === null ||
    typeof processMeta !== "object" ||
    !("exitCodeFrom" in processMeta)
  ) {
    return undefined;
  }
  const value = (processMeta as { exitCodeFrom?: unknown }).exitCodeFrom;
  return typeof value === "string" ? value : undefined;
}

describe("exit-with-a-new-object (Ruby)", () => {
  const bugs = readExitCodeBugs();
  const bugMap = new Map(
    bugs.map((entry) => [`${entry.case}/${entry.language}`, entry]),
  );

  it("marks exit(main(ARGV)) with exitCodeFrom return", async () => {
    const dir = path.join(FIXTURE_ROOT, "control");
    const script = path.join(dir, "main.rb");
    expect(runRubyExitStatus(script, [])).toBe(0);
    expect(runRubyExitStatus(script, ["--fail"])).toBe(2);

    const out = runDirectory(
      path.join(os.tmpdir(), "suss-conformance-exit-code"),
      "control-ruby",
    );
    try {
      const summaries = await extractCopyAsync(
        dir,
        { lang: "ruby", packs: ["faraday"] },
        out,
      );
      const mainSummary = findSummary(summaries, ["main"]);
      expect(exitCodeFromOf(mainSummary)).toBe("return");
    } finally {
      removeRunDirectory(out);
    }
  });

  it("grades exit(Runner.new.run) against Ruby runtime exit codes", async () => {
    const dir = path.join(FIXTURE_ROOT, "ruby");
    const script = path.join(dir, "main.rb");
    expect(runRubyExitStatus(script, [])).toBe(0);
    expect(runRubyExitStatus(script, ["--fail"])).toBe(2);

    const out = runDirectory(
      path.join(os.tmpdir(), "suss-conformance-exit-code"),
      "new-object-ruby",
    );
    try {
      const summaries = await extractCopyAsync(
        dir,
        { lang: "ruby", packs: ["faraday"] },
        out,
      );
      const runSummary = findSummary(summaries, ["Runner#run", "run"]);
      const exitCodeFrom = exitCodeFromOf(runSummary);

      let verdict: "right" | "missing" | "wrong";
      let detail: string;
      if (runSummary === undefined) {
        verdict = "missing";
        detail = `Runner#run summary missing (found: ${summaries.map((s) => s.identity.name).join(", ") || "none"})`;
      } else if (exitCodeFrom === "return") {
        verdict = "right";
        detail = 'Runner#run has exitCodeFrom "return"';
      } else if (exitCodeFrom === undefined) {
        verdict = "missing";
        detail = 'Runner#run missing metadata.process.exitCodeFrom "return"';
      } else {
        verdict = "wrong";
        detail = `Runner#run has exitCodeFrom "${exitCodeFrom}" instead of "return"`;
      }

      const known = bugMap.get("exit-with-a-new-object/ruby");
      if (known !== undefined) {
        expect(
          verdict,
          `exit-with-a-new-object/ruby is listed in bugs.json as "${known.verdict}" (${known.detail}), got "${verdict}" (${detail}). If fixed, remove it from helpers/exit-with-a-new-object/bugs.json.`,
        ).toBe(known.verdict);
        expect(
          detail,
          `exit-with-a-new-object/ruby changed detail in bugs.json: expected "${known.detail}", got "${detail}".`,
        ).toBe(known.detail);
        return;
      }

      expect(
        verdict,
        `exit-with-a-new-object/ruby failed: ${verdict} (${detail})`,
      ).toBe("right");
    } finally {
      removeRunDirectory(out);
    }
  });
});
