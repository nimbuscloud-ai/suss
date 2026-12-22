import { describe, expect, it } from "vitest";

import { UsageError } from "../usageError.js";
import { feedbackCommand } from "./feedbackCommand.js";

import type { Feedback, FeedbackKind } from "./feedbackFor.js";

async function run(args: string[]): Promise<{ code: number; stdout: string }> {
  const printed: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string) => {
    printed.push(chunk);
    return true;
  }) as typeof process.stdout.write;
  try {
    const code = await feedbackCommand(args);
    return { code, stdout: printed.join("") };
  } finally {
    process.stdout.write = write;
  }
}

describe("suss feedback <kind>", () => {
  it("prints that nothing was posted, the link and what it fills, then the draft", async () => {
    const { code, stdout } = await run([
      "wrong-finding",
      "--finding-kind",
      "boundaryFieldUnknown",
      "--severity",
      "warning",
    ]);

    expect(code).toBe(0);
    const lines = stdout.split("\n");
    expect(lines[0]).toMatch(
      /^Nothing has been posted\. To report this, open the form below\. It opens with only these filled in, and none of them come from your code: title "Wrong finding: boundaryFieldUnknown \(warning\)", Finding kind boundaryFieldUnknown, Severity warning, suss version \d+\.\d+\.\d+, Node version \d+, Operating system \w+\.$/,
    );
    expect(lines[2]).toMatch(
      /^ {2}https:\/\/github\.com\/nimbuscloud-ai\/suss\/issues\/new\?template=wrong_finding\.yml&/,
    );
    expect(stdout).toContain(
      "Paste the rest into the fields of the same name. Parts of this draft can come from your code or your machine. Remove anything you do not want public before you paste it.",
    );
    expect(stdout).toContain(
      "Title: Wrong finding: boundaryFieldUnknown (warning)",
    );
    expect(lines.filter((line) => line.startsWith("## "))).toEqual([
      "## The finding",
      "## Why it is wrong",
      "## Reproduction",
    ]);
  });

  it("prints the search before the form for a support request", async () => {
    const { stdout } = await run(["support-request", "--library", "fastapi"]);

    expect(stdout.split("\n").slice(0, 7)).toEqual([
      "Nothing has been posted. First search the Ideas category, and if someone has asked already, vote for that request:",
      "",
      "  https://github.com/nimbuscloud-ai/suss/discussions?discussions_q=category%3AIdeas+fastapi",
      "",
      expect.stringMatching(
        /^If nobody has, start a request with the form below\. It opens with only these filled in, and none of them come from your code: title "Read fastapi", Library or framework fastapi, Language Python, suss version /,
      ),
      "",
      expect.stringMatching(
        /^ {2}https:\/\/github\.com\/nimbuscloud-ai\/suss\/discussions\/new\?category=ideas&title=Read\+fastapi&library=fastapi&language=Python&version=/,
      ),
    ]);
  });

  it("prints the report as JSON with --json", async () => {
    const { stdout } = await run(["crash", "--json"]);
    const report = JSON.parse(stdout) as Feedback;

    expect(report.kind).toBe("crash");
    expect(report.posted).toBe(false);
    expect(report.link).toContain("template=crash.yml");
    expect(report.offer).toContain(report.link);
    expect(report.sections.map((s) => s.id)).toEqual([
      "command",
      "error",
      "reproduction",
    ]);
  });
});

describe("suss feedback", () => {
  it("lists the five kinds with a link each", async () => {
    const { code, stdout } = await run([]);

    expect(code).toBe(0);
    const lines = stdout.split("\n");
    expect(lines[0]).toBe(
      "Five ways to report a problem with suss. Nothing is posted until you submit the form.",
    );
    expect(lines.filter((line) => /^[a-z]/.test(line))).toEqual([
      "wrong-finding    a finding that is wrong",
      "missed-bug       a bug suss did not report",
      "support-request  a library, framework or file format suss has no pack for",
      "crash            suss stopped with an error",
      "slow             a run that takes too long",
    ]);
    expect(stdout).toContain(
      "  search first: https://github.com/nimbuscloud-ai/suss/discussions/categories/ideas",
    );
    expect(stdout).toContain(
      "  then: https://github.com/nimbuscloud-ai/suss/discussions/new?category=ideas",
    );
    expect(lines.at(-2)).toBe(
      "Run `suss feedback <kind>` for a draft of the report to paste into the form.",
    );
  });

  it("gives every kind by name with --json, which the Action and the plugin read", async () => {
    const { stdout } = await run(["--json"]);
    const reports = JSON.parse(stdout) as Record<FeedbackKind, Feedback>;

    expect(Object.keys(reports)).toEqual([
      "wrong-finding",
      "missed-bug",
      "support-request",
      "crash",
      "slow",
    ]);
    expect(reports["missed-bug"].link).toContain("template=missed_bug.yml");
  });

  it("refuses a kind it does not have, and a second kind", async () => {
    await expect(run(["praise"])).rejects.toThrow(
      new UsageError(
        'There is no "praise" kind of feedback. suss feedback takes wrong-finding, missed-bug, support-request, crash, slow.',
      ),
    );
    await expect(run(["crash", "wrong-finding"])).rejects.toThrow(
      "suss feedback takes one kind, and got 2. Try: suss feedback wrong-finding",
    );
  });
});
