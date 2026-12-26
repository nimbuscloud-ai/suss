/**
 * Which adapters, packs and compilers the built binary loads for each
 * command. Loading all of them takes longer than a small project's whole
 * run, and one import in a file every command shares is enough to bring
 * them all back.
 *
 * Node writes down every script a process ran when NODE_V8_COVERAGE is
 * set, and does the same in the processes that one starts, so one `check`
 * says what the process that plans it loads and what its `extract` loads.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readSummaryFile } from "@suss/behavioral-ir/files";

import { LANGUAGES } from "./language.js";

import type { Language } from "./language.js";

const REPO = path.resolve(__dirname, "../../..");
const BIN = path.join(REPO, "packages/cli/dist/bin.js");
const LIBRARY = path.join(REPO, "packages/cli/dist/index.js");

const COMPILER = "ts-morph";

interface Project {
  fixture: string;
  files: Record<string, string>;
  /** The packs `check` picks for it. */
  packs: string[];
  /** What a process that works out its files loads, besides an adapter. */
  compiler: string[];
}

const PROJECTS: Record<Language, Project> = {
  typescript: {
    fixture: "express-tenant",
    files: {
      "package.json": JSON.stringify({
        name: "orders",
        dependencies: { express: "^4.18.2" },
      }),
      "tsconfig.json": JSON.stringify({ include: ["*.ts"] }),
    },
    packs: ["express", "fetch", "node"],
    compiler: [COMPILER],
  },
  python: {
    fixture: "fastapi-tenant",
    files: {
      "pyproject.toml":
        '[project]\nname = "orders"\ndependencies = ["fastapi"]\n',
    },
    packs: ["fastapi"],
    compiler: [],
  },
  ruby: {
    fixture: "rails-tenant",
    files: {
      Gemfile: 'source "https://rubygems.org"\ngem "rails"\n',
      "Gemfile.lock":
        "GEM\n  remote: https://rubygems.org/\n  specs:\n    rails (7.1.3)\n\nDEPENDENCIES\n  rails\n",
    },
    packs: ["activejob", "activerecord", "net-http", "rails"],
    compiler: [],
  },
  go: {
    fixture: "go-orders",
    files: {},
    packs: ["database-sql", "go-http", "go-net-http"],
    compiler: [],
  },
  rust: {
    fixture: "rust-orders",
    files: {},
    packs: ["axum", "reqwest"],
    compiler: [],
  },
};

/** The two packs come with it because their declarations contain a function, which the build can't write down. */
const DECLARATIONS = ["activerecord", "declarations", "typeorm"].map(packNamed);

let work: string;

beforeEach(() => {
  work = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-loaded-modules-")),
  );
});

afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

describe("what a command loads", () => {
  it.each([["--version"], ["--help"], ["ask"]])(
    "loads no adapter, pack or compiler for %s",
    (command) => {
      expect(loadedByEach([BIN, command], work)).toEqual(new Set());
    },
  );

  it("loads none of them when a program imports the library", () => {
    const script = `import ${JSON.stringify(pathToFileURL(LIBRARY).href)};`;

    expect(
      loadedByEach(["--input-type=module", "--eval", script], work),
    ).toEqual(new Set());
  });

  it.each(LANGUAGES)(
    "loads the %s adapter and the packs a check picks only in the process that reads the project",
    (language) => {
      const { packs, compiler } = PROJECTS[language];
      const root = projectIn(language);

      const loaded = loadedByEach(
        [BIN, "check", "--allow-empty", "--json"],
        root,
      );

      expect(loaded).toEqual(
        new Set([
          [...DECLARATIONS, ...compiler],
          [`@suss/adapter-${language}`, ...packs.map(packNamed), ...compiler],
        ]),
      );
    },
  );

  it("runs a pack from another repository that imports an adapter at the top", () => {
    const root = projectIn("typescript");
    const elsewhere = path.join(work, "acme-pack");
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(
      path.join(REPO, "node_modules"),
      path.join(elsewhere, "node_modules"),
    );
    const pack = path.join(elsewhere, "index.mjs");
    fs.writeFileSync(
      pack,
      `import { ADAPTER_VERSION } from "@suss/adapter-typescript";
import express from "@suss/packs/express";
export default () => ({ ...express(), version: ADAPTER_VERSION });
`,
    );
    const out = path.join(work, "acme.json");

    run([BIN, "extract", "-f", pack, "-o", out], root);

    const routes = readSummaryFile(out).flatMap(({ identity }) => {
      const semantics = identity.boundaryBinding?.semantics;
      return semantics?.name === "rest"
        ? [`${semantics.method} ${semantics.path}`]
        : [];
    });
    expect(routes.sort()).toEqual([
      "GET /invoices/:id",
      "GET /orders",
      "GET /reports/:id",
    ]);
  });
});

function packNamed(name: string): string {
  return `@suss/packs/${name}`;
}

function projectIn(language: Language): string {
  const { fixture, files } = PROJECTS[language];
  const root = path.join(work, fixture);
  fs.cpSync(path.join(REPO, "fixtures", fixture), root, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

function run(
  args: string[],
  cwd: string,
  env: Record<string, string> = {},
): void {
  const result = spawnSync(process.execPath, args, {
    cwd,
    encoding: "utf8",
    timeout: 120_000,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      SUSS_CACHE_DIR: path.join(work, "cache"),
      SUSS_NO_UPDATE_NOTICE: "1",
      ...env,
    },
  });
  expect(result.signal, result.stderr).toBeNull();
}

/** The adapters, packs and compiler that Node and each process it starts run code from. A process that runs code from none of them is left out. */
function loadedByEach(args: string[], cwd: string): Set<string[]> {
  const coverage = fs.mkdtempSync(path.join(work, "coverage-"));
  run(args, cwd, { NODE_V8_COVERAGE: coverage });

  const processes = fs.readdirSync(coverage).map((file) => {
    const text = fs.readFileSync(path.join(coverage, file), "utf8");
    const { result: ran } = JSON.parse(text) as { result: { url: string }[] };
    return ran.map((one) => one.url);
  });
  expect(
    processes.flat().some((url) => url.includes("/packages/cli/dist/")),
  ).toBe(true);
  return new Set(
    processes
      .map((urls) => [...new Set(urls.flatMap(moduleOf))].sort())
      .filter((modules) => modules.length > 0),
  );
}

/** The name a script is imported by, for the modules this test is about. */
function moduleOf(url: string): string[] {
  const adapter = /\/packages\/adapter\/(\w+)\/dist\/index\.js$/.exec(url);
  if (adapter !== null) {
    return [`@suss/adapter-${adapter[1]}`];
  }

  const pack = /\/packages\/packs\/dist\/([\w-]+)\.js$/.exec(url);
  if (pack?.[1] !== undefined && !pack[1].startsWith("chunk-")) {
    return [packNamed(pack[1])];
  }
  return url.includes("/node_modules/ts-morph/") ? [COMPILER] : [];
}
