/**
 * Which `.sussignore` each form of `suss check` applies.
 *
 * The project is the orders fixture in git, with a 409 its client doesn't
 * handle, and a rule at the project root that accepts it. The summaries
 * are always outside the project, as they are when a bare check reads it
 * into a temporary folder. That folder is inside another project here,
 * whose own rules a search from the wrong place would find.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { quietly } from "./__fixtures__/quietly.js";
import { checkDir } from "./check.js";
import { CHECK_EXIT_CODES } from "./checkOutcome.js";
import { UsageError } from "./usageError.js";

import type { Finding } from "@suss/behavioral-ir";
import type { IntentFinding } from "@suss/checker-intent";

const FIXTURE = path.resolve(__dirname, "../../../fixtures/supervisor-orders");
const ROUTE = "src/orders/create.ts";
const INSERT = "  const created = await orders.insert({ sku, quantity });";
const REFUSE_A_SECOND_ORDER = [
  "  if (await orders.findOpen(sku)) {",
  '    res.status(409).json({ error: "open" });',
  "    return;",
  "  }",
  INSERT,
].join("\n");

let work: string;
let project: string;
let outside: { before: string; after: string };
let intentDocs: string;

function rules(reason: string, effect = "mark"): string {
  return [
    "version: 1",
    "rules:",
    "  - kind: unhandledProviderCase",
    '    boundary: "POST /orders"',
    `    effect: ${effect}`,
    `    reason: ${reason}`,
    "",
  ].join("\n");
}

function writeIgnore(dir: string, text: string): string {
  const file = path.join(dir, ".sussignore.yml");
  fs.writeFileSync(file, text);
  return file;
}

function git(...args: string[]): void {
  execFileSync(
    "git",
    [
      "-c",
      "user.email=suss@example.com",
      "-c",
      "user.name=suss",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: project },
  );
}

function copyFixtureTo(dir: string): void {
  fs.cpSync(FIXTURE, dir, {
    recursive: true,
    filter: (source) => !source.split(path.sep).includes(".suss"),
  });
}

function addTheConflict(dir: string): void {
  const file = path.join(dir, ROUTE);
  const text = fs.readFileSync(file, "utf8");
  expect(text).toContain(INSERT);
  fs.writeFileSync(file, text.replace(INSERT, REFUSE_A_SECOND_ORDER));
}

async function inDirectory<T>(dir: string, run: () => Promise<T>): Promise<T> {
  const before = process.cwd();
  process.chdir(dir);
  try {
    return await run();
  } finally {
    process.chdir(before);
  }
}

interface Report {
  findings: Finding[];
  resolved?: Finding[];
  resolvedElsewhere?: Finding[];
  intent?: { findings: IntentFinding[] };
}

/** Runs `suss check` failing on a warning, which is what the 409 is. */
async function check(
  args: string[],
  cwd = project,
): Promise<{ exit: number; report: Report }> {
  const file = path.join(work, "report.json");
  const exit = await inDirectory(cwd, () =>
    quietly(["check", ...args, "--fail-on", "warning", "--json", "-o", file]),
  );
  return { exit, report: JSON.parse(fs.readFileSync(file, "utf8")) };
}

function reasonsIn(report: Report): Array<string | undefined> {
  return report.findings.map((finding) => finding.suppressed?.reason);
}

beforeAll(async () => {
  work = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-sussignore-")),
  );
  const temporary = path.join(work, "temporary");
  fs.mkdirSync(temporary);
  fs.writeFileSync(path.join(temporary, "package.json"), "{}");
  writeIgnore(temporary, rules("above the temporary folder"));
  vi.stubEnv("TMPDIR", temporary);

  project = path.join(work, "orders-app");
  copyFixtureTo(project);
  fs.writeFileSync(path.join(project, ".gitignore"), "node_modules\n.suss\n");
  git("init", "--quiet");
  git("add", "-A");
  git("commit", "--quiet", "-m", "base");

  outside = {
    before: path.join(work, "summaries", "before"),
    after: path.join(work, "summaries", "after"),
  };
  const extractTo = (dir: string) =>
    quietly(["extract", "--out-dir", dir, "--dir", project]);
  expect(await extractTo(outside.before)).toBe(0);
  addTheConflict(project);
  expect(await extractTo(outside.after)).toBe(0);

  intentDocs = path.join(work, "intent");
  fs.mkdirSync(intentDocs);
  fs.writeFileSync(
    path.join(intentDocs, "create-order.intent.yaml"),
    [
      "kind: boundary",
      "name: create-order",
      "purpose: Take an order for a sku.",
      "audience: the web app",
      "source: author",
      "boundary: { transport: http, semantics: rest, method: POST, path: /orders }",
      "transitions:",
      ...[201, 400, 409].map(
        (status) =>
          `  - { id: "${status}", when: the order is read, response: { status: ${status} } }`,
      ),
      "",
    ].join("\n"),
  );
});

afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(work, { recursive: true, force: true });
});

beforeEach(() => {
  writeIgnore(project, rules("the project accepts it"));
});

describe("the .sussignore a check applies", () => {
  const runs: Record<string, () => { args: string[]; cwd?: string }> = {
    "a bare check": () => ({ args: [] }),
    "check --at with no --dir": () => ({ args: ["--at", "POST /orders"] }),
    "check --intent with no --dir": () => ({ args: ["--intent", intentDocs] }),
    "check --base": () => ({ args: ["--base", "HEAD"] }),
    "check --base on a project --dir gives, run from another folder": () => ({
      args: ["--base", "HEAD", "--dir", project],
      cwd: work,
    }),
    "check --base on summaries outside the project": () => ({
      args: ["--base", "HEAD", "--dir", outside.after],
    }),
    "check --since with no --dir": () => ({
      args: ["--since", outside.before],
    }),
    "check --dir outside the project": () => ({
      args: ["--dir", outside.after],
    }),
    "check --dir and --since outside the project": () => ({
      args: ["--dir", outside.after, "--since", outside.before],
    }),
    "check --dir and --at outside the project": () => ({
      args: ["--dir", outside.after, "--at", "POST /orders"],
    }),
  };

  it.each(Object.entries(runs))("is the project's for %s", async (_, run) => {
    const { args, cwd } = run();
    const { exit, report } = await check(args, cwd);

    expect(reasonsIn(report)).toEqual(["the project accepts it"]);
    expect(exit).toBe(0);
  });

  it("is the project's for a bare check in a subfolder", async () => {
    const repository = path.join(work, "monorepo");
    const service = path.join(repository, "services", "orders");
    copyFixtureTo(service);
    addTheConflict(service);
    fs.renameSync(
      path.join(service, "package.json"),
      path.join(repository, "package.json"),
    );
    writeIgnore(repository, rules("the repository accepts it"));

    const { exit, report } = await check([], service);

    expect(reasonsIn(report)).toEqual(["the repository accepts it"]);
    expect(exit).toBe(0);
  });

  it("applies to intent findings in a bare check", async () => {
    const docs = path.join(work, "intent-with-a-gap");
    fs.cpSync(intentDocs, docs, { recursive: true });
    const doc = path.join(docs, "create-order.intent.yaml");
    fs.appendFileSync(
      doc,
      '  - { id: "410", when: the sku is retired, response: { status: 410 } }\n',
    );
    const unaccepted = await check(["--intent", docs]);
    const [gap] = unaccepted.report.intent?.findings ?? [];
    expect(unaccepted.exit).toBe(1);

    fs.appendFileSync(
      path.join(project, ".sussignore.yml"),
      `  - { kind: ${gap?.kind}, boundary: "POST /orders", reason: planned }\n`,
    );
    const accepted = await check(["--intent", docs]);

    expect(accepted.report.intent?.findings[0]?.suppressed).toBeDefined();
    expect(accepted.exit).toBe(0);
  });

  it("covers the base too, so a hidden finding doesn't look resolved", async () => {
    git("commit", "--quiet", "-m", "conflict", "--", ROUTE);
    try {
      writeIgnore(project, rules("hidden", "hide"));
      const { report } = await check(["--base", "HEAD"]);

      expect(report.findings).toEqual([]);
      expect(report.resolved).toEqual([]);
      expect(report.resolvedElsewhere).toEqual([]);
    } finally {
      git("reset", "--quiet", "HEAD~1");
    }
  });

  it("covers an earlier folder that has a .sussignore of its own", async () => {
    const after = path.join(project, ".suss", "after");
    fs.cpSync(outside.after, after, { recursive: true });
    const earlier = path.join(work, "earlier");
    fs.cpSync(outside.after, earlier, { recursive: true });
    writeIgnore(earlier, rules("hidden", "hide"));

    const { report } = await check(["--dir", after, "--since", earlier]);

    expect(report.findings).toEqual([]);
  });

  it("is the one beside the summaries when --dir has one", async () => {
    const summaries = path.join(work, "summaries-with-rules");
    fs.cpSync(outside.after, summaries, { recursive: true });
    writeIgnore(summaries, rules("beside the summaries"));

    const { report } = await check(["--dir", summaries]);

    expect(reasonsIn(report)).toEqual(["beside the summaries"]);
  });

  it("is only the project's when the caller gives the project", () => {
    const summaries = path.join(work, "summaries-of-a-server");
    fs.cpSync(outside.after, summaries, { recursive: true });
    writeIgnore(summaries, rules("beside the summaries"));

    const report = checkDir({
      dir: summaries,
      projectRoot: project,
      json: true,
      output: path.join(work, "report.json"),
    });

    expect(reasonsIn(report)).toEqual(["the project accepts it"]);
  });

  it("is the one --sussignore gives, in a bare check", async () => {
    const own = path.join(work, "own-rules.yml");
    fs.writeFileSync(own, rules("from the flag"));

    const { report } = await check(["--sussignore", own]);

    expect(reasonsIn(report)).toEqual(["from the flag"]);
  });

  it("is none with --no-suppressions, in a bare check", async () => {
    const { exit, report } = await check(["--no-suppressions"]);

    expect(reasonsIn(report)).toEqual([undefined]);
    expect(exit).toBe(1);
  });

  it("stops a bare check when it has an invalid rule, without a stack trace", async () => {
    writeIgnore(project, rules("typo").replace("unhandled", "unhandeld"));

    await expect(inDirectory(project, () => quietly(["check"]))).resolves.toBe(
      1,
    );
    expect(() =>
      checkDir({ dir: outside.after, projectRoot: project }),
    ).toThrow(UsageError);
  });

  it("isn't read when no pack matches the project", async () => {
    const empty = path.join(work, "empty");
    fs.mkdirSync(empty);
    fs.writeFileSync(path.join(empty, "tool.js"), "module.exports = 1;\n");
    writeIgnore(empty, "rules: not a list\n");

    const { exit } = await check([], empty);

    expect(exit).toBe(CHECK_EXIT_CODES.noPackMatched);
  });

  it("is the project's for a map whose cache is outside the project", async () => {
    writeIgnore(project, rules("hidden", "hide"));
    const file = path.join(work, "map.json");
    const cache = path.join(work, "cache");

    const exit = await inDirectory(project, () =>
      quietly(["map", "--cache-dir", cache, "--json", "-o", file]),
    );

    expect(exit).toBe(0);
    const { check: counted } = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(counted.counts.total).toBe(0);
  });
});
