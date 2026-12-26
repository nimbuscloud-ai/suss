/**
 * A Go run that finds its last result in the cache. A run from source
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

import { goFixture } from "./__fixtures__/goProject.js";
import { NET_HTTP } from "./__fixtures__/responseUnits.js";
import { MUX } from "./__fixtures__/routePacks.js";
import { extractGoProject } from "./extractProject.js";
import { discoverGoProject } from "./project.js";

import type { GoFixture } from "./__fixtures__/goProject.js";
import type { ExtractGoOptions, GoProjectPack } from "./extractProject.js";

const SERVE_MUX: GoProjectPack = { ...MUX, ...NET_HTTP };

const FILES = {
  "go.mod": "module example.com/app\n\ngo 1.22\n",
  "main.go": `package main

import (
	"net/http"

	"example.com/app/store"
)

func list(w http.ResponseWriter, r *http.Request) {
	if store.Empty() {
		w.WriteHeader(404)
		return
	}
	w.WriteHeader(200)
}

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /users", list)
	http.ListenAndServe(":8080", mux)
}
`,
  "store/store.go": `package store

func Empty() bool { return false }
`,
};

let project: GoFixture;

beforeEach(async () => {
  project = await goFixture(FILES);
});

afterEach(() => {
  project.remove();
});

function write(relative: string, text: string): void {
  fs.writeFileSync(path.join(project.root, relative), text);
}

/** Moves a file's time without changing its text, as a checkout of another branch and back does. */
function touch(relative: string): void {
  const later = new Date(Date.now() + 60_000);
  fs.utimesSync(path.join(project.root, relative), later, later);
}

/** One run with the cache on, what the cache decided, and whether the run read the project. */
async function run(options: Partial<ExtractGoOptions> = {}) {
  const decided: string[] = [];
  let read = false;
  const result = await extractGoProject({
    project: discoverGoProject(project.root),
    packs: [SERVE_MUX],
    cacheDir: path.join(project.root, ".suss", "cache"),
    onCacheDiagnostic: ({ kind }) => decided.push(kind),
    onExtractionReport: () => {
      read = true;
    },
    ...options,
  });
  return { ...result, decided, read };
}

describe("a Go run with a cache", () => {
  it("gives the last run's result back when nothing changed", async () => {
    const first = await run();
    const second = await run();
    expect(first.decided).toEqual(["miss"]);
    expect(second.decided).toEqual(["hit"]);
    expect(second.read).toBe(false);
    expect(second.summaries).toEqual(first.summaries);
    expect(second.unread).toEqual(first.unread);
    expect(first.summaries.length).toBeGreaterThan(2);
  });

  it("gives it back when only a file's time moved, and compares times alone after that", async () => {
    const first = await run();
    touch("main.go");
    const touched = await run();
    expect(touched.read).toBe(false);
    expect(touched.summaries).toEqual(first.summaries);
    expect((await run()).decided).toEqual(["hit"]);
  });

  it("reads the project again after an edit, also in a file with no route", async () => {
    await run();
    write(
      "store/store.go",
      `package store

func Empty() bool { return check() }

func check() bool { return true }
`,
    );
    const edited = await run();
    expect(edited.read).toBe(true);
    const names = edited.summaries.map(({ identity }) => identity.name);
    expect(names).toContain("check");
    const uncached = await run({ cacheDir: null });
    expect(edited.summaries).toEqual(uncached.summaries);
  });

  it("reads it again when a file joins or leaves, or go.mod changes", async () => {
    await run();
    write(
      "extra.go",
      "package main\n\nfunc init() { extra() }\n\nfunc extra() {}\n",
    );
    const joined = await run();
    expect(joined.read).toBe(true);
    fs.rmSync(path.join(project.root, "extra.go"));
    expect((await run()).read).toBe(true);
    write("go.mod", "module example.com/other\n\ngo 1.22\n");
    const moved = await run();
    expect(moved.read).toBe(true);
    const uncached = await run({ cacheDir: null });
    expect(moved.summaries).toEqual(uncached.summaries);
  });

  it("reads it again with another pack version or another way to handle gaps", async () => {
    await run();
    const packs = [{ ...SERVE_MUX, version: "2" }];
    expect((await run({ packs })).read).toBe(true);
    expect((await run({ gapHandling: "strict" })).read).toBe(true);
    expect((await run()).read).toBe(false);
  });

  it("reads it again every time while there is a file it can't read", async () => {
    write("store/empty.go", "// draft\n");
    const first = await run();
    const second = await run();
    expect(first.unreadFiles).toHaveLength(1);
    expect(second.read).toBe(true);
    expect(second.unreadFiles).toEqual(first.unreadFiles);
  });
});
