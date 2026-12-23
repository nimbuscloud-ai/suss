// Where the cache goes when a project has suss read a folder outside its
// repository. These run the built binary, because an adapter that runs
// from source keeps no cache.

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const BIN = path.resolve(__dirname, "../dist/bin.js");

const TYPESCRIPT_APP: Record<string, string> = {
  "package.json":
    '{ "name": "orders", "version": "1.0.0", "dependencies": { "express": "^4.0.0" } }',
  "tsconfig.json":
    '{ "compilerOptions": { "module": "nodenext", "strict": true }, "include": ["src"] }',
  "src/app.ts": [
    'import express from "express";',
    "const app = express();",
    'app.get("/orders/:id", (req, res) => {',
    "  res.json({ id: req.params.id });",
    "});",
    "",
  ].join("\n"),
};

const PYTHON_APP: Record<string, string> = {
  "requirements.txt": "fastapi\n",
  "main.py": [
    "from fastapi import FastAPI",
    "",
    "app = FastAPI()",
    "",
    '@app.get("/orders/{id}")',
    "def read(id: str):",
    '    return {"id": id}',
    "",
  ].join("\n"),
};

const RUBY_APP: Record<string, string> = {
  Gemfile: 'source "https://rubygems.org"\ngem "rails"\n',
  "config/routes.rb":
    'Rails.application.routes.draw do\n  get "/orders", to: "orders#index"\nend\n',
  "app/controllers/orders_controller.rb":
    "class OrdersController < ApplicationController\n  def index\n    render json: []\n  end\nend\n",
};

let work: string;
let repo: string;
let sibling: string;

beforeEach(() => {
  work = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-outside-")),
  );
  repo = path.join(work, "repo");
  sibling = path.join(work, "sibling");
  fs.mkdirSync(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo });
});

afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
}

function reads(...entries: object[]): Record<string, string> {
  return {
    "suss.json": JSON.stringify({
      version: 1,
      read: entries.map((entry) => ({ kind: "extract", ...entry })),
    }),
  };
}

const TYPESCRIPT = { language: "typescript", packs: ["express"] };
const PYTHON = { language: "python", packs: ["fastapi"] };

function suss(cwd: string, ...args: string[]): string {
  const run = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, SUSS_NO_UPDATE_NOTICE: "1", SUSS_CACHE_DIR: "" },
  });
  expect(run.status, run.stderr).toBe(0);
  return run.stderr;
}

/** The folders under the test's own that have cache entries in them. */
function cachesMade(): string[] {
  const entries = fs.readdirSync(work, { recursive: true }) as string[];
  const caches = entries
    .filter((entry) => path.basename(entry).startsWith("key-"))
    .map((entry) => path.dirname(entry).split(path.sep).join("/"));
  return [...new Set(caches)].sort();
}

const IN_THE_REPO = expect.stringMatching(
  /^repo\/\.suss\/cache\/[0-9a-f]{16}$/,
);

const CACHE_OFF = "extraction cache off";

describe("a folder outside the repository that the project lists", () => {
  const listed = [
    {
      what: "a TypeScript folder",
      app: TYPESCRIPT_APP,
      entry: {
        ...TYPESCRIPT,
        dir: "../sibling",
        project: "../sibling/tsconfig.json",
      },
    },
    {
      what: "a Python folder",
      app: PYTHON_APP,
      entry: { ...PYTHON, dir: "../sibling" },
    },
    {
      what: "a Ruby folder",
      app: RUBY_APP,
      entry: { language: "ruby", packs: ["rails"], dir: "../sibling" },
    },
  ];

  it.each(listed)(
    "keeps its cache in the project: $what",
    ({ app, entry }) => {
      writeFiles(sibling, app);
      writeFiles(repo, reads(entry));

      const said = suss(repo, "extract", "--out-dir", "out");

      expect(cachesMade()).toEqual([IN_THE_REPO]);
      expect(fs.existsSync(path.join(sibling, ".suss"))).toBe(false);
      expect(said).not.toContain(CACHE_OFF);
    },
    60_000,
  );

  it("keeps its cache in the project when a workspace file lists it", () => {
    writeFiles(sibling, TYPESCRIPT_APP);
    writeFiles(repo, {
      "package.json": '{ "name": "root", "private": true }',
      "pnpm-workspace.yaml": 'packages:\n  - "../sibling"\n',
    });

    suss(repo, "extract", "--out-dir", "out");

    expect(cachesMade()).toEqual([IN_THE_REPO]);
  }, 60_000);

  it("keeps its cache in the project when only the tsconfig is behind a link", () => {
    writeFiles(sibling, TYPESCRIPT_APP);
    fs.symlinkSync("../sibling", path.join(repo, "api"));
    writeFiles(repo, reads({ ...TYPESCRIPT, project: "api/tsconfig.json" }));

    suss(repo, "extract", "--out-dir", "out");

    expect(cachesMade()).toEqual([IN_THE_REPO]);
  }, 60_000);

  it("keeps its cache in the project when a single read of it runs in this process", () => {
    writeFiles(sibling, TYPESCRIPT_APP);
    writeFiles(
      repo,
      reads({ ...TYPESCRIPT, project: "../sibling/tsconfig.json" }),
    );

    suss(repo, "extract", "--lang", "typescript", "-o", "out.json");

    expect(cachesMade()).toEqual([IN_THE_REPO]);
  }, 60_000);

  it("reads it from that cache the next time, beside the project's own", () => {
    writeFiles(sibling, PYTHON_APP);
    writeFiles(repo, {
      ...PYTHON_APP,
      ...reads(PYTHON, { ...PYTHON, dir: "../sibling" }),
    });
    suss(repo, "extract", "--out-dir", "first");
    const stored = storedFiles();

    const said = suss(repo, "extract", "--out-dir", "second");

    expect(cachesMade()).toEqual(["repo/.suss/cache", IN_THE_REPO]);
    expect(storedFiles()).toEqual(stored);
    expect(said).not.toContain(CACHE_OFF);
  }, 60_000);

  /** Every file in the cache with the time it was written. */
  function storedFiles(): string[] {
    const cache = path.join(repo, ".suss", "cache");
    return (fs.readdirSync(cache, { recursive: true }) as string[])
      .filter((file) => fs.statSync(path.join(cache, file)).isFile())
      .map((file) => `${file} ${fs.statSync(path.join(cache, file)).mtimeMs}`)
      .sort();
  }

  it("goes without a cache when the project has no place for one, and says so in extract and check", () => {
    writeFiles(sibling, PYTHON_APP);
    writeFiles(repo, reads({ ...PYTHON, dir: "../sibling" }));
    const elsewhere = path.join(work, "elsewhere");
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.join(repo, ".suss"));

    for (const command of [
      ["extract", "--out-dir", "out"],
      ["check", "--allow-empty"],
    ]) {
      const said = suss(repo, ...command);

      expect(said.split(CACHE_OFF), said).toHaveLength(2);
      expect(said).toContain(
        `${CACHE_OFF}: ${path.join(repo, ".suss")} is a link that leads out of the repository. Pass --cache-dir <path>`,
      );
    }
    expect(cachesMade()).toEqual([]);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  }, 60_000);
});

describe("a project whose .suss is a link out of the repository", () => {
  it("says in check that the cache is off, once for all its reads", () => {
    writeFiles(repo, {
      ...PYTHON_APP,
      ...RUBY_APP,
      ...reads(PYTHON, { language: "ruby", packs: ["rails"] }),
    });
    fs.mkdirSync(sibling);
    fs.symlinkSync(sibling, path.join(repo, ".suss"));

    const said = suss(repo, "check", "--allow-empty");

    expect(said.split(CACHE_OFF), said).toHaveLength(2);
    expect(fs.readdirSync(sibling)).toEqual([]);
  }, 60_000);
});

describe("a folder in the same repository", () => {
  it("keeps its cache in that folder", () => {
    writeFiles(path.join(repo, "shared"), TYPESCRIPT_APP);
    writeFiles(
      path.join(repo, "apps", "api"),
      reads({
        ...TYPESCRIPT,
        dir: "../../shared",
        project: "../../shared/tsconfig.json",
      }),
    );

    suss(path.join(repo, "apps", "api"), "extract", "--out-dir", "out");

    expect(cachesMade()).toEqual(["repo/shared/.suss/cache"]);
  }, 60_000);
});

describe("a folder the user typed", () => {
  it("keeps its cache in that folder when it's outside the repository", () => {
    writeFiles(sibling, PYTHON_APP);

    const said = suss(
      repo,
      ...["extract", "--dir", "../sibling", "-f", "fastapi", "-o", "out.json"],
    );

    expect(cachesMade()).toEqual(["sibling/.suss/cache"]);
    expect(said).not.toContain(CACHE_OFF);
  }, 60_000);

  it("goes without a cache through a link out of the repository, and says so", () => {
    writeFiles(sibling, PYTHON_APP);
    const link = path.join(repo, "api");
    fs.symlinkSync("../sibling", link);

    const said = suss(
      repo,
      ...["extract", "--dir", "api", "-f", "fastapi", "-o", "out.json"],
    );

    expect(said).toContain(
      `${CACHE_OFF}: ${link} is a link that leads out of the repository. Pass --cache-dir <path>`,
    );
    expect(cachesMade()).toEqual([]);
    expect(fs.existsSync(path.join(sibling, ".suss"))).toBe(false);
  }, 60_000);
});
