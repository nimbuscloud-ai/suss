// `suss check --base` over the orders fixture, an Express route and a fetch
// client, committed to git. Each test edits the working tree the way a pull
// request would and asks what the edit introduced.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readSummaryFile } from "@suss/behavioral-ir/files";

import { forgetBaseReads, readBase } from "./checkBase.js";
import { readEntryIndex } from "./projectFile.js";
import { declaredReads, readProjectInto } from "./projectRead.js";
import { runCli } from "./run.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const FIXTURE = path.resolve(__dirname, "../../../fixtures/supervisor-orders");
const GRAPHQL_RUBY_FIXTURE = path.resolve(
  __dirname,
  "../../../fixtures/ruby-graphql",
);

// `test` depends on `build` in turbo.json, so dist/ is present here.
const BIN = path.resolve(__dirname, "../dist/bin.js");

const ADD_409 = {
  file: "src/orders/create.ts",
  from: "  const created = await orders.insert({ sku, quantity });",
  to: [
    "  const open = await orders.findOpen(sku);",
    "  if (open) {",
    '    res.status(409).json({ error: "an open order for this sku exists" });',
    "    return;",
    "  }",
    "  const created = await orders.insert({ sku, quantity });",
  ].join("\n"),
};

const LINES_ABOVE_THE_ROUTE = {
  file: "src/orders/create.ts",
  from: "export const ordersRouter = Router();",
  to: [
    "// Orders are keyed by sku, and a sku has at most one open order.",
    "export function describeOrder(order: { sku: string; quantity: number }) {",
    '  return order.quantity + " x " + order.sku;',
    "}",
    "",
    "export const ordersRouter = Router();",
  ].join("\n"),
};

const HANDLE_409 = {
  file: "web/orders/submitOrder.ts",
  from: "  if (res.status === 400) {",
  to: [
    "  if (res.status === 409) {",
    '    throw new Error("an open order for this sku already exists");',
    "  }",
    "  if (res.status === 400) {",
  ].join("\n"),
};

// A Lambda function in a SAM template, reading a variable the template
// does not declare.
const PING_FUNCTION = (codeUri: string) =>
  [
    "  PingFunction:",
    "    Type: AWS::Serverless::Function",
    "    Properties:",
    "      Runtime: nodejs20.x",
    `      CodeUri: ${codeUri}`,
    "      Handler: src/ping.handler",
    "      Environment:",
    "        Variables:",
    "          PING_TABLE: pings",
    "",
  ].join("\n");

const SAM_HEADER =
  'AWSTemplateFormatVersion: "2010-09-09"\nTransform: AWS::Serverless-2016-10-31\n\nResources:\n';

const PING_SERVICE: Record<string, string> = {
  "package.json": '{ "name": "ping-service", "private": true }\n',
  "tsconfig.json":
    '{ "compilerOptions": { "strict": true, "noEmit": true, "types": [] }, "include": ["src/**/*.ts"] }\n',
  "suss.json": JSON.stringify({
    version: 1,
    read: [
      {
        kind: "extract",
        language: "typescript",
        project: "tsconfig.json",
        packs: ["aws-lambda", "node"],
      },
      { kind: "contract", from: "cloudformation", file: "template.yaml" },
    ],
  }),
  "src/ping.ts": [
    "export async function handler() {",
    "  return {",
    "    statusCode: 200,",
    '    body: (process.env.PING_TABLE ?? "pings") + " " + process.env.PING_REGION,',
    "  };",
    "}",
    "",
  ].join("\n"),
  "template.yaml": SAM_HEADER + PING_FUNCTION("./"),
};

const RAILS_APP: Record<string, string> = {
  Gemfile: 'source "https://rubygems.org"\ngem "rails"\n',
  "config/routes.rb": [
    "Rails.application.routes.draw do",
    '  post "/refunds", to: "refunds#create"',
    "end",
    "",
  ].join("\n"),
  "app/controllers/application_controller.rb": [
    "class ApplicationController < ActionController::Base",
    "  before_action :set_tenant",
    "",
    "  private",
    "",
    "  def set_tenant",
    '    @tenant = request.headers["X-Tenant"]',
    "  end",
    "end",
    "",
  ].join("\n"),
  "app/controllers/refunds_controller.rb": [
    "class RefundsController < ApplicationController",
    "  def create",
    "    render json: { id: params[:id] }, status: :accepted",
    "  end",
    "end",
    "",
  ].join("\n"),
};

/** The files `suss init --write` leaves for a pack that reads a config file, uncommitted. */
function initFilesFor(pack: string, options: object): Record<string, string> {
  return {
    "suss.json": JSON.stringify({
      version: 1,
      read: [
        {
          kind: "extract",
          language: "ruby",
          packs: [`${pack}=suss.${pack}.json`],
        },
      ],
    }),
    [`suss.${pack}.json`]: JSON.stringify(options),
  };
}

const PING_IN_A_NESTED_STACK: Record<string, string> = {
  "template.yaml": `${SAM_HEADER}  ApiStack:\n    Type: AWS::Serverless::Application\n    Properties:\n      Location: stacks/api.yaml\n`,
  "stacks/api.yaml": SAM_HEADER + PING_FUNCTION("../"),
};

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
}

let work: string;
let project: string;
let startedIn: string;

beforeEach(() => {
  startedIn = process.cwd();
  work = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-base-test-")),
  );
  project = path.join(work, "orders-app");
  fs.cpSync(FIXTURE, project, {
    recursive: true,
    filter: (source) => !source.split(path.sep).includes(".suss"),
  });
  fs.writeFileSync(path.join(project, ".gitignore"), "node_modules\n.suss\n");
  git("init", "--quiet");
});

afterEach(() => {
  process.chdir(startedIn);
  fs.rmSync(work, { recursive: true, force: true });
});

function git(...args: string[]): string {
  return gitAt(project, ...args);
}

function gitAt(cwd: string, ...args: string[]): string {
  return execFileSync(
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
    { cwd, encoding: "utf8" },
  );
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}

function commit(message: string): void {
  git("add", "-A");
  git("commit", "--quiet", "-m", message);
}

/** A repository of its own beside the orders app, with everything in it committed. */
function committedApp(app: string): string {
  gitAt(app, "init", "--quiet");
  gitAt(app, "add", "-A");
  gitAt(app, "commit", "--quiet", "-m", "base");
  return app;
}

function edit(change: { file: string; from: string; to: string }): void {
  const file = path.join(project, change.file);
  const before = fs.readFileSync(file, "utf8");
  expect(before).toContain(change.from);
  fs.writeFileSync(file, before.replace(change.from, change.to));
}

async function quietly(
  args: string[],
  cwd = project,
): Promise<{ exit: number; stdout: string; stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const writeOut = process.stdout.write.bind(process.stdout);
  const writeErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string) => {
    out.push(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string) => {
    err.push(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    process.chdir(cwd);
    const exit = await runCli(args);
    return { exit, stdout: out.join(""), stderr: err.join("") };
  } finally {
    process.stdout.write = writeOut;
    process.stderr.write = writeErr;
  }
}

/** `suss check` from the built binary in its own process, so two can run at once. */
function builtCheck(
  args: string[],
  cacheRoot: string,
): Promise<{ exit: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, [BIN, "check", ...args], {
    cwd: project,
    env: { ...process.env, SUSS_CACHE_DIR: cacheRoot },
  });
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
  return new Promise((resolve) => {
    child.on("close", (exit) =>
      resolve({
        exit,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      }),
    );
  });
}

/**
 * What the base read writes for `app`, and what a read of the checkout
 * with the same reads writes. The copy of the base is in no repository,
 * so the repository each summary records is left out of both.
 */
async function baseAndWorkingSummaries(
  app: string,
): Promise<{ base: BehavioralSummary[]; working: BehavioralSummary[] }> {
  forgetBaseReads();
  const base = await readBase(app, "HEAD");
  const working = path.join(work, "working-summaries");
  await readProjectInto(app, working, await declaredReads(app), {
    quiet: true,
  });
  return { base: summariesIn(base.summaryDir), working: summariesIn(working) };
}

function summariesIn(dir: string): BehavioralSummary[] {
  return fs
    .readdirSync(dir)
    .filter((name) => readEntryIndex(name) !== null)
    .sort()
    .flatMap((name) => readSummaryFile(path.join(dir, name)))
    .map((summary) => {
      const location = { ...summary.location };
      delete location.repository;
      return { ...summary, location };
    });
}

async function againstBase(ref = "HEAD", extra: string[] = []) {
  const run = await quietly(["check", "--base", ref, "--json", ...extra]);
  return { exit: run.exit, report: JSON.parse(run.stdout) };
}

describe("check --base", () => {
  it("reports the finding an edit introduced, with the file and line on both sides", async () => {
    commit("base");
    edit(ADD_409);

    const { exit, report } = await againstBase();

    expect(exit).toBe(0);
    expect(report.base).toEqual({
      ref: "HEAD",
      commit: git("rev-parse", "HEAD").trim(),
      branchPoint: true,
    });
    expect(report.changedFiles).toEqual(["src/orders/create.ts"]);
    expect(report.findings).toHaveLength(1);
    const [finding] = report.findings;
    expect(finding.kind).toBe("unhandledProviderCase");
    expect(finding.touchedByChange).toEqual(["provider", "boundary"]);
    expect(finding.provider.location.file).toBe("src/orders/create.ts");
    expect(finding.consumer.location.file).toBe("web/orders/submitOrder.ts");
    expect(report.resolved).toEqual([]);
    expect(report.addedElsewhere).toEqual([]);
  });

  it("does not report a finding as new when lines were added above it", async () => {
    edit(ADD_409);
    commit("base with the 409");
    edit(LINES_ABOVE_THE_ROUTE);

    const { report } = await againstBase();

    expect(report.changedFiles).toEqual(["src/orders/create.ts"]);
    expect(report.findings).toEqual([]);
    expect(report.resolved).toEqual([]);
    expect(report.addedElsewhere).toEqual([]);
  });

  it("lists a finding the change fixed as resolved, in one line with both sides", async () => {
    edit(ADD_409);
    commit("base with the 409");
    edit(HANDLE_409);

    const run = await quietly(["check", "--base", "HEAD"]);

    expect(run.exit).toBe(0);
    expect(run.stdout).toContain("1 file changed:");
    expect(run.stdout).toContain("0 new findings, 1 resolved.");
    expect(run.stdout).toMatch(
      /^ {2}unhandledProviderCase at POST \/orders: Provider produces status 409 but no consumer branch handles it \(src\/orders\/create\.ts:\d+ and web\/orders\/submitOrder\.ts:\d+\)$/m,
    );
  });

  it("compares with the commit the branch left the ref at", async () => {
    commit("base");
    git("branch", "trunk");
    git("checkout", "--quiet", "-b", "feature");
    edit(ADD_409);
    commit("add a 409");
    git("checkout", "--quiet", "trunk");
    edit(HANDLE_409);
    commit("the trunk moved on");
    git("checkout", "--quiet", "feature");

    const { report } = await againstBase("trunk");

    expect(report.base.commit).toBe(
      git("merge-base", "trunk", "feature").trim(),
    );
    expect(report.changedFiles).toEqual(["src/orders/create.ts"]);
    expect(report.findings.map((f: { kind: string }) => f.kind)).toEqual([
      "unhandledProviderCase",
    ]);
  });

  it("counts an untracked file as changed, and leaves the checkout as it was", async () => {
    commit("base");
    fs.writeFileSync(
      path.join(project, "src", "orders", "notes.ts"),
      "export const NOTE = 1;\n",
    );
    const status = git("status", "--porcelain");
    const worktrees = git("worktree", "list");

    const { report } = await againstBase();

    expect(report.changedFiles).toEqual(["src/orders/notes.ts"]);
    expect(git("status", "--porcelain")).toBe(status);
    expect(git("worktree", "list")).toBe(worktrees);
  });

  it("gives a contract's units the path they have in the checkout", async () => {
    fs.mkdirSync(path.join(project, "prisma"));
    fs.writeFileSync(
      path.join(project, "prisma", "schema.prisma"),
      [
        'datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}',
        "model Order {\n  id String @id\n  sku String\n  quantity Int\n}",
      ].join("\n\n"),
    );
    const config = JSON.parse(
      fs.readFileSync(path.join(project, "suss.json"), "utf8"),
    );
    fs.writeFileSync(
      path.join(project, "wrangler.jsonc"),
      JSON.stringify({
        name: "orders",
        main: "src/orders/create.ts",
        vars: { REGION: "eu" },
      }),
    );
    // Both readers record their file's path, which has to read the same in the copy.
    config.read.push(
      { kind: "contract", from: "prisma", file: "prisma/schema.prisma" },
      { kind: "contract", from: "wrangler", file: "wrangler.jsonc" },
    );
    fs.writeFileSync(path.join(project, "suss.json"), JSON.stringify(config));
    commit("base with a contract");
    edit(ADD_409);

    const { report } = await againstBase();

    const units = report.changedBoundaries.flatMap(
      (boundary: { units: string[] }) => boundary.units,
    );
    expect(units).toEqual(["src/orders/create.ts::post"]);
    expect(report.resolved).toEqual([]);
    expect(report.resolvedElsewhere).toEqual([]);
  });

  it("skips a read whose folder the base did not have", async () => {
    commit("base");
    fs.mkdirSync(path.join(project, "jobs"));
    fs.writeFileSync(
      path.join(project, "jobs", "sweep.ts"),
      'export async function sweep() {\n  await fetch("/orders");\n}\n',
    );
    const config = JSON.parse(
      fs.readFileSync(path.join(project, "suss.json"), "utf8"),
    );
    config.read.push({
      kind: "extract",
      language: "typescript",
      dir: "jobs",
      packs: ["fetch"],
    });
    fs.writeFileSync(path.join(project, "suss.json"), JSON.stringify(config));

    const run = await quietly(["check", "--base", "HEAD", "--json"]);

    expect(run.stderr).toContain("skipped, since jobs did not exist at HEAD");
    expect(JSON.parse(run.stdout).changedFiles).toEqual(["jobs/sweep.ts"]);
  });

  it("counts everything as new when the project folder is new in the change", async () => {
    fs.rmSync(path.join(project, ".git"), { recursive: true, force: true });
    fs.writeFileSync(path.join(work, "README.md"), "Apps live here.\n");
    gitAt(work, "init", "--quiet");
    gitAt(work, "add", "README.md");
    gitAt(work, "commit", "--quiet", "-m", "base without the app");
    edit(ADD_409);

    const run = await quietly(["check", "--base", "HEAD", "--json"]);

    expect(run.stderr).not.toContain("has no JSON files");
    expect(run.stderr).toContain(
      "so everything in the working tree counts as new",
    );
    const report = JSON.parse(run.stdout);
    expect(report.changedFiles).toContain("src/orders/create.ts");
    expect(report.findings.map((f: { kind: string }) => f.kind)).toContain(
      "unhandledProviderCase",
    );
    expect(report.resolved).toEqual([]);
  });

  it("lists the units that changed when nothing paired", async () => {
    fs.rmSync(path.join(project, "web"), { recursive: true, force: true });
    commit("base with no client");
    edit(ADD_409);

    const run = await quietly(["check", "--base", "HEAD"]);

    expect(run.stdout).toContain(
      "suss didn't pair any boundaries, so these are the units that changed:",
    );
    expect(run.stdout).toMatch(/\+ responds 409 .*when/);
    expect(run.stdout).toContain("nothingPaired");
  });

  it("reads the base with the working tree's suss.json and pack configs, and counts neither as changed", async () => {
    edit({
      file: "web/orders/submitOrder.ts",
      from: 'fetch("/orders"',
      to: 'fetch("https://orders.acme.dev/orders"',
    });
    const config = JSON.parse(
      fs.readFileSync(path.join(project, "suss.json"), "utf8"),
    );
    fs.rmSync(path.join(project, "suss.json"));
    commit("base before suss init");
    config.hosts = ["orders.acme.dev"];
    config.read[0].packs = config.read[0].packs.map((pack: string) =>
      pack === "express" ? "express=suss.express.json" : pack,
    );
    fs.writeFileSync(path.join(project, "suss.json"), JSON.stringify(config));
    fs.writeFileSync(path.join(project, "suss.express.json"), "{}\n");

    const run = await quietly(["check", "--base", "HEAD", "--json"]);

    expect(run.exit, run.stderr).toBe(0);
    const report = JSON.parse(run.stdout);
    expect(report.changedFiles).toEqual([]);
    expect(report.changedBoundaries).toEqual([]);
    expect(report.findings).toEqual([]);
    expect(report.resolved).toEqual([]);
  });

  it("reads the base with a pack config that is not committed yet", async () => {
    commit("base");
    const config = JSON.parse(
      fs.readFileSync(path.join(project, "suss.json"), "utf8"),
    );
    config.read[0].packs = config.read[0].packs.map((pack: string) =>
      pack === "express" ? "express=config/suss.express.json" : pack,
    );
    fs.writeFileSync(path.join(project, "suss.json"), JSON.stringify(config));
    fs.mkdirSync(path.join(project, "config"));
    fs.writeFileSync(path.join(project, "config", "suss.express.json"), "{}\n");
    edit(ADD_409);

    const run = await quietly(["check", "--base", "HEAD", "--json"]);

    expect(run.exit, run.stderr).toBe(0);
    expect(run.stderr).not.toContain("No pack config");
    const report = JSON.parse(run.stdout);
    expect(report.changedFiles).toEqual(["src/orders/create.ts"]);
    expect(report.findings.map((f: { kind: string }) => f.kind)).toEqual([
      "unhandledProviderCase",
    ]);
    expect(report.resolved).toEqual([]);
  });

  it("copies its files over a link in the base, and never through one", async () => {
    const config = JSON.parse(
      fs.readFileSync(path.join(project, "suss.json"), "utf8"),
    );
    const outside = path.join(work, "outside");
    writeFiles(outside, {
      "notes.txt": "mine",
      "config/suss.express.json": "mine",
      "cache/notes.txt": "mine",
    });
    fs.rmSync(path.join(project, "suss.json"));
    const links = {
      "suss.json": "notes.txt",
      config: "config",
      ".suss": "",
    };
    for (const [name, to] of Object.entries(links)) {
      fs.symlinkSync(path.join(outside, to), path.join(project, name));
    }
    git("add", "-A", "--force", ".suss", "suss.json", "config");
    commit("base with links");
    for (const name of Object.keys(links)) {
      fs.rmSync(path.join(project, name));
    }
    config.read[0].packs = config.read[0].packs.map((pack: string) =>
      pack === "express" ? "express=config/suss.express.json" : pack,
    );
    writeFiles(project, {
      "suss.json": JSON.stringify(config),
      "config/suss.express.json": "{}\n",
    });
    edit(ADD_409);

    const run = await quietly(["check", "--base", "HEAD", "--json"]);

    expect(run.exit, run.stderr).toBe(0);
    expect(
      JSON.parse(run.stdout).findings.map((f: { kind: string }) => f.kind),
    ).toEqual(["unhandledProviderCase"]);
    expect(
      (fs.readdirSync(outside, { recursive: true }) as string[]).sort(),
    ).toEqual([
      "cache",
      path.join("cache", "notes.txt"),
      "config",
      path.join("config", "suss.express.json"),
      "notes.txt",
    ]);
    for (const file of ["notes.txt", "config/suss.express.json"]) {
      expect(fs.readFileSync(path.join(outside, file), "utf8")).toBe("mine");
    }
    expect(run.stderr).toContain(
      `Left ${path.join("config", "suss.express.json")} out of the temporary folder, because config there is a link that leads out of the repository.`,
    );
  });

  it("reads a base that has a file where the pack config's folder is now", async () => {
    writeFiles(project, { config: "mine" });
    commit("base with a file");
    fs.rmSync(path.join(project, "config"));
    const config = JSON.parse(
      fs.readFileSync(path.join(project, "suss.json"), "utf8"),
    );
    config.read[0].packs = config.read[0].packs.map((pack: string) =>
      pack === "express" ? "express=config/suss.express.json" : pack,
    );
    writeFiles(project, {
      "suss.json": JSON.stringify(config),
      "config/suss.express.json": "{}\n",
    });
    edit(ADD_409);

    const run = await quietly(["check", "--base", "HEAD", "--json"]);

    expect(run.exit, run.stderr).toBe(0);
    expect(
      JSON.parse(run.stdout).findings.map((f: { kind: string }) => f.kind),
    ).toEqual(["unhandledProviderCase"]);
    expect(run.stderr).toContain(
      "because config there can't be opened as a folder (not a directory).",
    );
  });

  it("reads an unchanged base the way it reads the checkout when an uncommitted Rails config gives a root", async () => {
    const app = path.join(work, "refunds-app");
    writeFiles(app, RAILS_APP);
    committedApp(app);
    writeFiles(app, initFilesFor("rails", { root: "app" }));

    const { base, working } = await baseAndWorkingSummaries(app);
    const run = await quietly(["check", "--base", "HEAD", "--json"], app);

    expect(base).toEqual(working);
    expect(JSON.parse(run.stdout).changedFiles).toEqual([]);
    expect(JSON.parse(run.stdout).changedBoundaries).toEqual([]);
  });

  it("reports the one status a branch changed when an uncommitted Rails config gives a root", async () => {
    const app = path.join(work, "refunds-app");
    writeFiles(app, RAILS_APP);
    committedApp(app);
    writeFiles(app, {
      ...initFilesFor("rails", { root: "app" }),
      "app/controllers/refunds_controller.rb": RAILS_APP[
        "app/controllers/refunds_controller.rb"
      ].replace("status: :accepted", "status: :created"),
    });

    const run = await quietly(["check", "--base", "HEAD", "--json"], app);

    const report = JSON.parse(run.stdout);
    expect(report.changedFiles).toEqual([
      "app/controllers/refunds_controller.rb",
    ]);
    expect(
      report.changedBoundaries.map((boundary: { key: string }) => boundary.key),
    ).toEqual([expect.stringContaining("/refunds")]);
  });

  it("reads an unchanged base the way it reads the checkout when an uncommitted graphql-ruby config gives a root", async () => {
    const app = path.join(work, "campaigns-app");
    fs.cpSync(GRAPHQL_RUBY_FIXTURE, app, { recursive: true });
    committedApp(app);
    writeFiles(app, initFilesFor("graphql-ruby", { root: "app/graphql" }));

    const { base, working } = await baseAndWorkingSummaries(app);
    const run = await quietly(["check", "--base", "HEAD", "--json"], app);

    expect(base).toEqual(working);
    expect(JSON.parse(run.stdout).changedFiles).toEqual([]);
    expect(JSON.parse(run.stdout).changedBoundaries).toEqual([]);
  });

  it("counts a new TypeScript source file as changed, and a summaries file or a note as not", async () => {
    commit("base");
    writeFiles(project, {
      "summaries/typescript.json": "[]\n",
      "notes.md": "Refunds come next.\n",
      "src/orders/refunds.ts": "export const REFUNDS_OPEN = true;\n",
    });

    const { report } = await againstBase();

    expect(report.changedFiles).toEqual(["src/orders/refunds.ts"]);
  });

  it("counts a new Ruby source file as changed, and a summaries file as not", async () => {
    const app = path.join(work, "refunds-app");
    writeFiles(app, {
      ...RAILS_APP,
      ...initFilesFor("rails", { root: "app" }),
    });
    committedApp(app);
    writeFiles(app, {
      "summaries/ruby.json": "[]\n",
      "app/services/refund_ledger.rb":
        "class RefundLedger\n  def total\n    0\n  end\nend\n",
    });

    const run = await quietly(["check", "--base", "HEAD", "--json"], app);

    expect(JSON.parse(run.stdout).changedFiles).toEqual([
      "app/services/refund_ledger.rb",
    ]);
  });

  it("reads the project --dir names, at the base its own repository gives", async () => {
    commit("base");
    edit(ADD_409);
    fs.writeFileSync(path.join(work, "notes.md"), "Unrelated.\n");
    gitAt(work, "init", "--quiet");
    gitAt(work, "add", "notes.md");
    gitAt(work, "commit", "--quiet", "-m", "an unrelated history");

    const run = await quietly(
      ["check", "--dir", "orders-app", "--base", "HEAD", "--json"],
      work,
    );

    expect(run.exit, run.stderr).toBe(0);
    const report = JSON.parse(run.stdout);
    expect(report.base.commit).toBe(git("rev-parse", "HEAD").trim());
    expect(report.changedFiles).toEqual(["src/orders/create.ts"]);
    expect(report.findings.map((f: { kind: string }) => f.kind)).toEqual([
      "unhandledProviderCase",
    ]);
  });

  it("reads a folder of the same repository that the project lists, without a word about the cache", async () => {
    const config = JSON.parse(
      fs.readFileSync(path.join(project, "suss.json"), "utf8"),
    );
    config.read[0].dir = "../..";
    config.read[0].project = "../../tsconfig.json";
    const api = path.join(project, "services", "api");
    writeFiles(api, { "suss.json": JSON.stringify(config) });
    commit("base");
    edit(ADD_409);

    const run = await quietly(["check", "--base", "HEAD", "--json"], api);

    expect(run.exit, run.stderr).toBe(0);
    expect(
      JSON.parse(run.stdout).findings.map((f: { kind: string }) => f.kind),
    ).toEqual(["unhandledProviderCase"]);
    expect(run.stderr).not.toContain("extraction cache off");
  });

  it("refuses a project --dir names that is not in a git repository", async () => {
    fs.rmSync(path.join(project, ".git"), { recursive: true, force: true });

    const run = await quietly(
      ["check", "--dir", "orders-app", "--base", "HEAD"],
      work,
    );

    expect(run.exit).toBe(1);
    expect(run.stderr).toContain(`${project} is not inside a git repository`);
  });

  it("refuses a folder of summaries from another repository", async () => {
    commit("base");
    const summaries = path.join(project, ".suss", "after");
    await quietly(["extract", "--out-dir", summaries]);
    const elsewhere = path.join(work, "elsewhere");
    fs.mkdirSync(elsewhere);
    gitAt(elsewhere, "init", "--quiet");

    const run = await quietly(
      ["check", "--dir", summaries, "--base", "HEAD"],
      elsewhere,
    );

    expect(run.exit).toBe(1);
    expect(run.stderr).toContain(
      "is a folder of summaries in the git repository",
    );
  });

  it("does not report a finding as new and resolved when its function moved into a nested stack", async () => {
    const service = path.join(work, "ping-service");
    writeFiles(service, PING_SERVICE);
    gitAt(service, "init", "--quiet");
    gitAt(service, "add", "-A");
    gitAt(service, "commit", "--quiet", "-m", "one stack");
    writeFiles(service, PING_IN_A_NESTED_STACK);

    const run = await quietly(["check", "--base", "HEAD", "--json"], service);
    const whole = await quietly(["check", "--json"], service);

    expect(
      JSON.parse(whole.stdout).findings.map((f: { kind: string }) => f.kind),
    ).toContain("boundaryFieldUnknown");
    const report = JSON.parse(run.stdout);
    expect(report.changedFiles).toEqual(["template.yaml"]);
    expect(report.findings).toEqual([]);
    expect(report.resolved).toEqual([]);
    expect(report.addedElsewhere).toEqual([]);
    expect(report.resolvedElsewhere).toEqual([]);
  });

  it("compares with the ref itself when the two histories share no commit", async () => {
    commit("base");
    const branch = git("rev-parse", "--abbrev-ref", "HEAD").trim();
    git("checkout", "--quiet", "--orphan", "elsewhere");
    commit("unrelated");
    git("checkout", "--quiet", branch);

    const run = await quietly(["check", "--base", "elsewhere", "--json"]);

    expect(run.stderr).toContain(
      "git could not find where HEAD left elsewhere",
    );
    expect(JSON.parse(run.stdout).base).toEqual({
      ref: "elsewhere",
      commit: git("rev-parse", "elsewhere").trim(),
      branchPoint: false,
    });
  });

  it("reads the base for a caller whose working directory is outside the checkout", async () => {
    commit("base");
    edit(ADD_409);
    process.chdir(work);

    const base = await readBase(project, "HEAD");

    expect(base.changedFiles).toEqual(["src/orders/create.ts"]);
    expect(fs.readdirSync(base.summaryDir)).toEqual(["0-extract.json"]);
  });

  it("keeps one cache for a base commit when SUSS_CACHE_DIR moves the cache", async () => {
    commit("base");
    edit(ADD_409);
    const cacheRoot = path.join(work, "cache-root");
    const before = process.env.SUSS_CACHE_DIR;
    process.env.SUSS_CACHE_DIR = cacheRoot;
    try {
      await againstBase();
      const afterFirst = fs.readdirSync(path.join(cacheRoot, "cache")).sort();
      forgetBaseReads();
      const second = await againstBase();
      const afterSecond = fs.readdirSync(path.join(cacheRoot, "cache")).sort();

      // One folder for the working tree and one for the base commit.
      expect(afterFirst).toHaveLength(2);
      expect(afterSecond).toEqual(afterFirst);
      expect(second.report.findings).toHaveLength(1);
    } finally {
      restoreEnv("SUSS_CACHE_DIR", before);
    }
  });

  it("gives two processes reading one base at once the same findings", async () => {
    commit("base");
    edit(ADD_409);
    const cacheRoot = path.join(work, "cache-root");

    const [first, second] = await Promise.all([
      builtCheck(["--base", "HEAD", "--json"], cacheRoot),
      builtCheck(["--base", "HEAD", "--json"], cacheRoot),
    ]);

    expect(first.exit, first.stderr).toBe(0);
    expect(second.exit, second.stderr).toBe(0);
    const identities = (run: { stdout: string }) =>
      JSON.parse(run.stdout).findings.map(
        (f: { identity: string }) => f.identity,
      );
    expect(identities(first)).toHaveLength(1);
    expect(identities(second)).toEqual(identities(first));
    expect(fs.readdirSync(path.join(cacheRoot, "cache"))).toHaveLength(2);
  });

  it("reads a base once per process, and again when its folder is gone", async () => {
    commit("base");
    forgetBaseReads();

    const [first, alongside] = await Promise.all([
      readBase(project, "HEAD"),
      readBase(project, "HEAD"),
    ]);
    const again = await readBase(project, "HEAD");
    fs.rmSync(first.summaryDir, { recursive: true, force: true });
    const reread = await readBase(project, "HEAD");

    expect(alongside.summaryDir).toBe(first.summaryDir);
    expect(again.summaryDir).toBe(first.summaryDir);
    expect(reread.summaryDir).not.toBe(first.summaryDir);
    expect(fs.readdirSync(reread.summaryDir)).toEqual(["0-extract.json"]);
  });

  it("stops when a read fails at the base, since its units would all look new", async () => {
    fs.writeFileSync(path.join(project, "openapi.yaml"), "paths: [unclosed\n");
    const config = JSON.parse(
      fs.readFileSync(path.join(project, "suss.json"), "utf8"),
    );
    config.read.push({
      kind: "contract",
      from: "openapi",
      file: "openapi.yaml",
    });
    fs.writeFileSync(path.join(project, "suss.json"), JSON.stringify(config));
    commit("base with a broken spec");
    fs.writeFileSync(
      path.join(project, "openapi.yaml"),
      "openapi: 3.0.0\ninfo: { title: orders, version: '1' }\npaths: {}\n",
    );

    const run = await quietly(["check", "--base", "HEAD"]);

    expect(run.exit).toBe(1);
    expect(run.stderr).toContain(
      "Reading HEAD failed, and every unit those reads cover would look new",
    );
  });

  it("says when nothing in the project matched a pack", async () => {
    fs.writeFileSync(
      path.join(project, "suss.json"),
      JSON.stringify({ version: 1, read: [] }),
    );
    commit("base");

    const run = await quietly(["check", "--base", "HEAD"]);

    expect(run.exit).toBe(1);
    expect(run.stderr).toContain("There is nothing to read at HEAD");
  });

  it("refuses --at, --intent and a pair of files, which do not cover one change", async () => {
    commit("base");

    const withAt = await quietly(["check", "--base", "HEAD", "--at", "src"]);
    const withIntent = await quietly([
      "check",
      "--base",
      "HEAD",
      "--intent",
      "intent",
    ]);
    const withFiles = await quietly([
      "check",
      "a.json",
      "b.json",
      "--base",
      "HEAD",
    ]);

    expect(withAt.stderr).toContain("cannot run together");
    expect(withIntent.stderr).toContain("--intent scores the code");
    expect(withFiles.stderr).toContain(
      "give them --dir or leave out the files",
    );
  });

  it("does not fail on a finding the base already had", async () => {
    edit(ADD_409);
    commit("base with the 409");
    edit(LINES_ABOVE_THE_ROUTE);

    const { exit } = await againstBase("HEAD", ["--fail-on", "warning"]);

    expect(exit).toBe(0);
  });

  it("says what to fetch when git does not know the ref", async () => {
    commit("base");

    const run = await quietly(["check", "--base", "origin/nowhere"]);

    expect(run.exit).toBe(1);
    expect(run.stderr).toContain("git does not know origin/nowhere");
  });

  it("refuses --since and --changed-files, which it takes the place of", async () => {
    commit("base");

    const withSince = await quietly([
      "check",
      "--base",
      "HEAD",
      "--since",
      work,
    ]);
    const withList = await quietly([
      "check",
      "--base",
      "HEAD",
      "--changed-files",
      path.join(work, "changed.txt"),
    ]);

    expect(withSince.exit).toBe(1);
    expect(withSince.stderr).toContain("takes the place of --since");
    expect(withList.exit).toBe(1);
    expect(withList.stderr).toContain("takes the place of --changed-files");
  });

  it("says to compare two folders with --since outside a git repository", async () => {
    fs.rmSync(path.join(project, ".git"), { recursive: true, force: true });

    const run = await quietly(["check", "--base", "main"]);

    expect(run.exit).toBe(1);
    expect(run.stderr).toContain("is not inside a git repository");
  });
});
