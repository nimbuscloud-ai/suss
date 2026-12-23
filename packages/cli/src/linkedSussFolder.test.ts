/**
 * A whole `suss extract` in a project whose `.suss` has a link in it. The
 * folder the link leads to is one these tests made, and each test checks
 * that its files are still there and that no others were added.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CACHE_BUDGET_ENV, CACHE_DIR_ENV } from "@suss/extractor";

import { runCli } from "./run.js";

let work: string;
let project: string;
let outside: string;

beforeEach(() => {
  vi.stubEnv(CACHE_DIR_ENV, "");
  work = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-linked-")),
  );
  project = path.join(work, "project");
  outside = path.join(work, "outside");
  fs.mkdirSync(project);
  fs.writeFileSync(
    path.join(project, "app.py"),
    [
      "from fastapi import FastAPI",
      "",
      "app = FastAPI()",
      "",
      '@app.get("/orders")',
      "def orders():",
      "    return []",
      "",
    ].join("\n"),
  );
  fs.mkdirSync(path.join(outside, "gone"), { recursive: true });
  fs.writeFileSync(path.join(outside, "notes.txt"), "mine");
  fs.writeFileSync(path.join(outside, "gone", "root.txt"), "/not/there");
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(work, { recursive: true, force: true });
});

async function extract(
  ...more: string[]
): Promise<{ exit: number; said: string }> {
  const said: string[] = [];
  const stderr = vi
    .spyOn(process.stderr, "write")
    .mockImplementation((text) => {
      said.push(String(text));
      return true;
    });
  try {
    const exit = await runCli([
      "extract",
      "--dir",
      project,
      "-f",
      "fastapi",
      "-o",
      path.join(work, "summaries.json"),
      ...more,
    ]);
    return { exit, said: said.join("") };
  } finally {
    stderr.mockRestore();
  }
}

function filesOutside(): string[] {
  return (fs.readdirSync(outside, { recursive: true }) as string[]).sort();
}

const THEIR_FILES = ["gone", path.join("gone", "root.txt"), "notes.txt"];

describe("suss extract where its folder is a file", () => {
  it("reads without a cache and says why when that is .suss", async () => {
    const at = path.join(project, ".suss");
    fs.writeFileSync(at, "mine");

    const run = await extract();

    expect(run.exit, run.said).toBe(0);
    expect(run.said).toContain(
      `extraction cache off: ${at} can't be opened as a folder (not a directory). Pass --cache-dir <path>`,
    );
    expect(fs.readFileSync(at, "utf8")).toBe("mine");
  });

  it("reads without a cache when that is on the way to --cache-dir", async () => {
    const at = path.join(outside, "notes.txt");

    const run = await extract("--cache-dir", path.join(at, "cache"));

    expect(run.exit, run.said).toBe(0);
    expect(filesOutside()).toEqual(THEIR_FILES);
  });
});

describe("suss extract with a link in .suss", () => {
  it("reads without a cache when .suss leads out of the project", async () => {
    fs.symlinkSync(outside, path.join(project, ".suss"));

    const run = await extract();

    expect(run.exit, run.said).toBe(0);
    expect(run.said).toContain(
      `extraction cache off: ${path.join(project, ".suss")} is a link that leads out of the repository. Pass --cache-dir <path>`,
    );
    expect(filesOutside()).toEqual(THEIR_FILES);
  });

  it("leaves the folder a cache entry links to alone, past the size the cache may have", async () => {
    vi.stubEnv(CACHE_BUDGET_ENV, "0.000001");
    const linked = path.join(project, ".suss", "cache", "key-0123456789abcdef");
    fs.mkdirSync(linked, { recursive: true });
    fs.symlinkSync(outside, path.join(linked, "checkouts"));

    const run = await extract();

    expect(run.exit, run.said).toBe(0);
    const entries = fs
      .readdirSync(path.dirname(linked))
      .filter((name) => name.startsWith("key-"));
    expect(entries, "the run wrote an entry of its own").toHaveLength(2);
    expect(filesOutside()).toEqual(THEIR_FILES);
    expect(fs.lstatSync(path.join(linked, "checkouts")).isSymbolicLink()).toBe(
      true,
    );
  });
});
