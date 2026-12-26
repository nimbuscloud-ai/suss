/**
 * A Rust run that finds its last result in the cache. A run from source
 * always declines to cache, so `./version.js` is mocked to let `cacheDir`
 * through.
 */

import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./version.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./version.js")>();
  return {
    ...actual,
    adapterStamp: {
      ...actual.adapterStamp,
      declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
    },
  };
});

import { CARGO_TOML, lines, rustFixture } from "./__fixtures__/rustProject.js";
import { WEB_PACK } from "./__fixtures__/webWords.js";
import { extractRustProject } from "./extractProject.js";
import { discoverRustProject, withoutTestFiles } from "./project.js";

import type { RustFixture } from "./__fixtures__/rustProject.js";
import type { ExtractRustOptions } from "./extractProject.js";

const FILES = {
  "Cargo.toml": `${CARGO_TOML}\n[dependencies]\naxum = "0.8"\n`,
  "src/main.rs": lines(
    "use axum::{Router, http::StatusCode, routing::get};",
    "mod store;",
    "async fn list() -> StatusCode {",
    "    if store::empty() { return StatusCode::NOT_FOUND; }",
    "    StatusCode::OK",
    "}",
    'fn app() -> Router { Router::new().route("/users", get(list)) }',
  ),
  "src/store.rs": lines("pub fn empty() -> bool { false }"),
};

let project: RustFixture;

beforeEach(async () => {
  project = await rustFixture(FILES);
});

afterEach(() => {
  project.remove();
});

function write(relative: string, text: string): void {
  const file = path.join(project.root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** Moves a file's time without changing its text, as a checkout of another branch and back does. */
function touch(relative: string): void {
  const later = new Date(Date.now() + 60_000);
  fs.utimesSync(path.join(project.root, relative), later, later);
}

/** One run with the cache on, what the cache decided, and whether the run read the project. */
async function run(options: Partial<ExtractRustOptions> = {}) {
  const decided: string[] = [];
  let read = false;
  const result = await extractRustProject({
    project: discoverRustProject(project.root),
    packs: [WEB_PACK],
    cacheDir: path.join(project.root, ".suss", "cache"),
    onCacheDiagnostic: ({ kind }) => decided.push(kind),
    onExtractionReport: () => {
      read = true;
    },
    ...options,
  });
  return { ...result, decided, read };
}

describe("a Rust run with a cache", () => {
  it("gives the last run's result back when nothing changed", async () => {
    const first = await run();
    const second = await run();
    expect(first.decided).toEqual(["miss"]);
    expect(second.decided).toEqual(["hit"]);
    expect(second.read).toBe(false);
    expect(second.summaries).toEqual(first.summaries);
    expect(second.unread).toEqual(first.unread);
    expect(first.summaries.length).toBeGreaterThan(0);
  });

  it("gives it back when only a file's time moved, and compares times alone after that", async () => {
    const first = await run();
    touch("src/main.rs");
    const touched = await run();
    expect(touched.read).toBe(false);
    expect(touched.summaries).toEqual(first.summaries);
    expect((await run()).decided).toEqual(["hit"]);
  });

  it("reads the project again after an edit, also in a file with no route", async () => {
    await run();
    write(
      "src/store.rs",
      lines(
        "pub fn empty() -> bool { check() }",
        "fn check() -> bool { true }",
      ),
    );
    const edited = await run();
    expect(edited.read).toBe(true);
    const uncached = await run({ cacheDir: null });
    expect(edited.summaries).toEqual(uncached.summaries);
  });

  it("reads it again when a file joins or leaves", async () => {
    await run();
    write("src/extra.rs", "fn extra() {}\n");
    expect((await run()).read).toBe(true);
    fs.rmSync(path.join(project.root, "src/extra.rs"));
    expect((await run()).read).toBe(true);
  });

  it("reads it again when a Cargo.toml or the Cargo.lock changes", async () => {
    await run();
    write("Cargo.toml", `${FILES["Cargo.toml"]}anyhow = "1"\n`);
    expect((await run()).read).toBe(true);
    const locked = (version: string) =>
      lines("[[package]]", 'name = "axum"', `version = "${version}"`);
    write("Cargo.lock", locked("0.8.1"));
    expect((await run()).read).toBe(true);
    write("Cargo.lock", locked("0.8.4"));
    expect((await run()).read).toBe(true);
    expect((await run()).read).toBe(false);
  });

  it("reads it again with another pack version or another way to handle gaps", async () => {
    await run();
    const packs = [{ ...WEB_PACK, version: "2" }];
    expect((await run({ packs })).read).toBe(true);
    expect((await run({ gapHandling: "strict" })).read).toBe(true);
    expect((await run()).read).toBe(false);
  });

  it("reads it again every time while there is a file it can't read", async () => {
    write("Cargo.toml", `${FILES["Cargo.toml"]}[lib]\npath = "src/gone.rs"\n`);
    const first = await run();
    const second = await run();
    expect(first.unreadFiles).toHaveLength(1);
    expect(second.read).toBe(true);
    expect(second.unreadFiles).toEqual(first.unreadFiles);
  });

  it("reads it again every time when a module is in a file the run was told to leave out", async () => {
    write("tests/users.rs", "pub fn fixture() {}\n");
    write(
      "src/store.rs",
      lines(
        '#[path = "../tests/users.rs"]',
        "mod users;",
        FILES["src/store.rs"],
      ),
    );
    const left = () => ({
      project: withoutTestFiles(discoverRustProject(project.root)),
    });
    await run(left());
    expect((await run(left())).read).toBe(true);
  });
});
