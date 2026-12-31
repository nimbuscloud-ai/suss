// A pack that cannot read anything without an option says so in the pack
// health block, in the incompleteness note, and in `check --json`.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { packSides } from "@suss/ir-core";

import { partsBeside } from "./__fixtures__/unreadNote.js";
import { checkDir } from "./check.js";
import {
  builtinDeclarations,
  extract,
  incompletenessPathFor,
  languageOfPack,
} from "./extract.js";
import { parseLanguage } from "./language.js";

import type { PackDeclaration } from "@suss/ir-core";
import type { Language } from "./language.js";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);
const railsApp = path.join(repoRoot, "fixtures", "ruby-rails");

/**
 * A project of each language, with source that comes out empty when no
 * pack runs. The Go one is a package without a `main` or a variable set
 * by a call, because suss reads what a Go program runs as it starts
 * whichever packs there are.
 */
const PROJECT_OF: Record<Language, string> = {
  typescript: path.join(repoRoot, "fixtures", "express-helpers"),
  python: path.join(repoRoot, "fixtures", "python-webapp"),
  ruby: path.join(repoRoot, "fixtures", "ruby-graphql"),
  go: path.join(repoRoot, "fixtures", "go-orders", "billing"),
  rust: path.join(repoRoot, "fixtures", "rust-orders"),
};

let scratch: string;
let previousExitCode: typeof process.exitCode;

beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), "suss-pack-config-"));
  previousExitCode = process.exitCode;
  process.exitCode = undefined;
});

afterEach(() => {
  process.exitCode = previousExitCode;
  fs.rmSync(scratch, { recursive: true, force: true });
});

async function stderrOf(run: () => Promise<unknown>): Promise<string> {
  const original = process.stderr.write.bind(process.stderr);
  let written = "";
  process.stderr.write = ((chunk: string) => {
    written += chunk;
    return true;
  }) as typeof process.stderr.write;
  try {
    await run();
  } finally {
    process.stderr.write = original;
  }
  return written;
}

/** The ones the CLI runs, since no run reports on any other pack. */
async function packsThatNeedConfig(): Promise<
  Array<{ name: string; language: Language; option: string }>
> {
  const found = [];
  for (const { name, declares } of await builtinDeclarations()) {
    const configuration = declares.configuration;
    const language = parseLanguage(languageOfPack(name));
    if (configuration?.required === true && language !== null) {
      found.push({
        name,
        language,
        option: Object.keys(configuration.example)[0] as string,
      });
    }
  }
  return found;
}

describe("a pack that needs an option the run did not give", () => {
  it("is one of graphql-ruby and the packs that have to know the database", async () => {
    const names = (await packsThatNeedConfig()).map((pack) => pack.name);
    expect(names.sort()).toEqual([
      "activerecord",
      "database-sql",
      "graphql-ruby",
      "sqlalchemy",
      "sqlmodel",
    ]);
  });

  it("is reported by every pack that declares its config required", async () => {
    for (const pack of await packsThatNeedConfig()) {
      process.exitCode = undefined;

      const stderr = await stderrOf(() =>
        extract({
          dir: PROJECT_OF[pack.language],
          lang: pack.language,
          frameworks: [pack.name],
          noCache: true,
          output: path.join(scratch, `${pack.name}.json`),
        }),
      );

      const line = stderr
        .split("\n")
        .find((one) => /^\s+no-config\s/.test(one));
      expect(line, pack.name).toContain(pack.name);
      expect(line, pack.name).toContain(
        `doesn't read anything until ${pack.option} is set, for example {"${pack.option}":`,
      );
      expect(process.exitCode, pack.name).toBe(1);
    }
  });

  it("leaves the run to the other packs, and still prints the line", async () => {
    const output = path.join(scratch, "rails.json");

    const stderr = await stderrOf(() =>
      extract({
        dir: railsApp,
        lang: "ruby",
        frameworks: ["rails", "graphql-ruby"],
        noCache: true,
        output,
      }),
    );

    expect(stderr).toMatch(
      /no-config\s+graphql-ruby\s+doesn't read anything until root/,
    );
    expect(process.exitCode).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(output, "utf8")).length).toBeGreaterThan(
      0,
    );
  });

  it("goes into the note beside the summaries, and out of it once fixed", async () => {
    const output = path.join(scratch, "ruby.json");
    const options = {
      dir: railsApp,
      lang: "ruby" as const,
      noCache: true,
      output,
    };

    await stderrOf(() =>
      extract({ ...options, frameworks: ["rails", "graphql-ruby"] }),
    );
    const graphqlRuby = (await builtinDeclarations()).find(
      (one) => one.name === "graphql-ruby",
    )?.declares as PackDeclaration;
    expect(partsBeside(output, "packNeedsConfig")).toEqual([
      {
        kind: "packNeedsConfig",
        directory: ".",
        language: "ruby",
        sides: packSides(graphqlRuby),
        pack: "graphql-ruby",
        option: "root",
        example: '{"root":"app/graphql"}',
      },
    ]);

    await stderrOf(() => extract({ ...options, frameworks: ["rails"] }));
    expect(fs.existsSync(incompletenessPathFor(output))).toBe(false);
  });

  it("appears in check --json as a warning that does not fail a run that paired", async () => {
    const dir = path.join(scratch, "summaries");
    const report = path.join(scratch, "report.json");
    fs.mkdirSync(dir);
    await stderrOf(() =>
      extract({
        dir: railsApp,
        lang: "ruby",
        frameworks: ["rails", "graphql-ruby"],
        noCache: true,
        output: path.join(dir, "code.json"),
      }),
    );

    const result = await (async () => {
      let checked: ReturnType<typeof checkDir> | undefined;
      await stderrOf(async () => {
        checked = checkDir({
          dir,
          json: true,
          allowEmpty: true,
          output: report,
        });
      });
      return checked as ReturnType<typeof checkDir>;
    })();

    const { run } = JSON.parse(fs.readFileSync(report, "utf8")) as {
      run: Array<{ kind: string; severity: string; description: string }>;
    };
    const finding = run.find((one) => one.kind === "packNeedsConfig");
    expect(finding?.severity).toBe("warning");
    expect(finding?.description).toContain("graphql-ruby");
    expect(finding?.description).toContain('{"root":"app/graphql"}');
    expect(result.hasErrors).toBe(false);
  });

  it("still refuses a pack written for another language", async () => {
    await expect(
      extract({
        dir: PROJECT_OF.python,
        lang: "python",
        frameworks: ["graphql-ruby"],
        noCache: true,
      }),
    ).rejects.toThrow(/reads Ruby/);
  });

  it("reads required pack config from the project when config/database.yml settles it", async () => {
    const appDir = path.join(scratch, "rails-with-db");
    const output = path.join(scratch, "with-db.json");
    fs.mkdirSync(path.join(appDir, "config"), { recursive: true });
    fs.mkdirSync(path.join(appDir, "app", "models"), { recursive: true });
    fs.mkdirSync(path.join(appDir, "app", "controllers"), { recursive: true });
    fs.writeFileSync(
      path.join(appDir, "config", "database.yml"),
      "development:\n  adapter: postgresql\n",
    );
    fs.writeFileSync(
      path.join(appDir, "config", "routes.rb"),
      'Rails.application.routes.draw do\n  delete "/accounts/:id", to: "accounts#destroy"\nend\n',
    );
    fs.writeFileSync(
      path.join(appDir, "app", "models", "account.rb"),
      "class Account < ActiveRecord::Base\nend\n",
    );
    fs.writeFileSync(
      path.join(appDir, "app", "controllers", "accounts_controller.rb"),
      "class AccountsController < ActionController::API\n  def destroy\n    Account.find(params[:id])\n    head :ok\n  end\nend\n",
    );

    const stderr = await stderrOf(() =>
      extract({
        dir: appDir,
        lang: "ruby",
        frameworks: ["rails", "activerecord"],
        noCache: true,
        output,
      }),
    );

    expect(stderr).not.toContain("no-config");
    expect(fs.existsSync(incompletenessPathFor(output))).toBe(false);
    const summaries = JSON.parse(fs.readFileSync(output, "utf8")) as Array<{
      kind: string;
      transitions: Array<{ output: { statusCode?: { value?: number } } }>;
    }>;
    const handler = summaries.find((one) => one.kind === "handler");
    const statuses = (handler?.transitions ?? [])
      .map((one) => one.output.statusCode?.value)
      .filter((code): code is number => code !== undefined);
    expect(statuses).toEqual([200, 404]);
  });
});
