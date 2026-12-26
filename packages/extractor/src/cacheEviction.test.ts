import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  CACHE_BUDGET_ENV,
  cacheBudget,
  DEFAULT_CACHE_BUDGET,
  entryDirName,
  keepWithinBudget,
} from "./cacheEviction.js";

let cacheDir: string;

beforeEach(() => {
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-eviction-"));
});

afterEach(() => {
  fs.rmSync(cacheDir, { recursive: true, force: true });
});

const KB = 1024;

/** A stored file's id, made from a short label. */
function idOf(label: string): string {
  return label.padEnd(32, "0").replace(/[^0-9a-f]/g, "a");
}

function entry(key: string): string {
  return path.join(cacheDir, `key-${key.padEnd(16, "0")}`);
}

/** Writes a shard of `bytes` bytes into an entry, an hour ago, so no writer still listing it is waited for. */
function shard(entryDir: string, label: string, bytes: number): void {
  const id = idOf(label);
  const dir = path.join(entryDir, "shards", id.slice(0, 2));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.json`);
  fs.writeFileSync(file, "x".repeat(bytes));
  const hourAgo = new Date(Date.now() - 3_600_000);
  fs.utimesSync(file, hourAgo, hourAgo);
}

/** Writes a checkout that lists the given shards, last used `minutesAgo` minutes ago. */
function checkout(
  entryDir: string,
  name: string,
  labels: string[],
  minutesAgo: number,
  root?: string,
): string {
  const dir = path.join(entryDir, "checkouts", name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "manifest.json"), "{}");
  fs.writeFileSync(
    path.join(dir, "stored.json"),
    JSON.stringify(labels.map(idOf)),
  );
  if (root !== undefined) {
    fs.writeFileSync(path.join(dir, "root.txt"), root);
  }
  const at = new Date(Date.now() - minutesAgo * 60_000);
  fs.utimesSync(dir, at, at);
  return dir;
}

const exists = (file: string): boolean => fs.existsSync(file);

describe("keepWithinBudget", () => {
  it("keeps the most recently used checkouts that fit and removes the older ones", async () => {
    const first = entry("a1");
    const second = entry("b2");
    shard(first, "a1", 100 * KB);
    shard(second, "b2", 100 * KB);
    shard(second, "c3", 100 * KB);
    const own = checkout(first, "own", ["a1"], 0);
    const recent = checkout(second, "recent", ["b2"], 5);
    const older = checkout(second, "older", ["c3"], 10);

    await keepWithinBudget(cacheDir, own, 250 * KB);

    expect(exists(own)).toBe(true);
    expect(exists(recent)).toBe(true);
    expect(exists(older)).toBe(false);
    // The shard only the removed checkout listed goes with it.
    expect(exists(path.join(second, "shards", "c3"))).toBe(true);
    expect(fs.readdirSync(path.join(second, "shards", "c3"))).toEqual([]);
  });

  it("counts a shard two checkouts of one entry share once", async () => {
    const one = entry("a1");
    shard(one, "a1", 100 * KB);
    const own = checkout(one, "own", ["a1"], 0);
    const other = checkout(one, "other", ["a1"], 5);

    await keepWithinBudget(cacheDir, own, 150 * KB);

    expect(exists(other)).toBe(true);
  });

  it("keeps the writing checkout when it alone is past the budget", async () => {
    const one = entry("a1");
    shard(one, "a1", 100 * KB);
    const own = checkout(one, "own", ["a1"], 10);

    await keepWithinBudget(cacheDir, own, 1);

    expect(exists(own)).toBe(true);
    expect(fs.readdirSync(path.join(one, "shards", "a1"))).toHaveLength(1);
  });

  it("removes an entry once it has no checkout left", async () => {
    const mine = entry("a1");
    const theirs = entry("b2");
    shard(mine, "a1", 100 * KB);
    shard(theirs, "b2", 100 * KB);
    const own = checkout(mine, "own", ["a1"], 0);
    checkout(theirs, "old", ["b2"], 10);

    await keepWithinBudget(cacheDir, own, 150 * KB);

    expect(exists(theirs)).toBe(false);
  });

  it("removes a checkout whose worktree is gone, within the budget or not", async () => {
    const one = entry("a1");
    shard(one, "a1", KB);
    const own = checkout(one, "own", ["a1"], 0);
    const gone = checkout(one, "gone", ["a1"], 5, path.join(cacheDir, "nope"));
    const here = checkout(one, "here", ["a1"], 5, cacheDir);

    await keepWithinBudget(cacheDir, own, DEFAULT_CACHE_BUDGET);

    expect(exists(gone)).toBe(false);
    expect(exists(here)).toBe(true);
  });

  it("counts an entry an older layout wrote without checkout folders as a whole", async () => {
    const mine = entry("a1");
    shard(mine, "a1", 100 * KB);
    const own = checkout(mine, "own", ["a1"], 0);
    const legacy = entry("b2");
    fs.mkdirSync(legacy);
    fs.writeFileSync(path.join(legacy, "manifest.json"), "x".repeat(100 * KB));

    await keepWithinBudget(cacheDir, own, 150 * KB);

    expect(exists(legacy)).toBe(false);
  });

  it("removes every entry in an older layout, and keeps one in a newer layout", async () => {
    const named = (version: number, key: string) =>
      path.join(cacheDir, entryDirName(version, key.padEnd(16, "0")));
    const own = checkout(named(20, "a1"), "own", [], 0);
    const same = checkout(named(20, "b2"), "same", [], 60);
    const newer = checkout(named(21, "c3"), "newer", [], 60);
    const older = checkout(named(9, "d4"), "older", [], 1);
    const unversioned = checkout(entry("e5"), "unversioned", [], 1);

    await keepWithinBudget(cacheDir, own, DEFAULT_CACHE_BUDGET);

    expect([own, same, newer].map(exists)).toEqual([true, true, true]);
    expect([older, unversioned].map(exists)).toEqual([false, false]);
    expect(exists(named(9, "d4"))).toBe(false);
  });

  it("does nothing when the cache directory is gone", async () => {
    const gone = path.join(cacheDir, "gone");

    await expect(
      keepWithinBudget(gone, path.join(gone, "own"), 1),
    ).resolves.toBeUndefined();
  });

  it("leaves a directory it did not write alone", async () => {
    const mine = entry("a1");
    shard(mine, "a1", 100 * KB);
    const own = checkout(mine, "own", ["a1"], 0);
    const theirs = path.join(cacheDir, "somebody-elses-work");
    fs.mkdirSync(theirs);

    await keepWithinBudget(cacheDir, own, 1);

    expect(exists(theirs)).toBe(true);
  });

  it.skipIf(process.getuid?.() === 0).each(["checkouts", "shards"])(
    "leaves an old entry alone when it can't look into its %s folder",
    async (name) => {
      const own = checkout(entry("a1"), "own", [], 0);
      const theirs = entry("b2");
      const old = checkout(theirs, "old", [], 10, path.join(cacheDir, "nope"));
      const shut = path.join(theirs, name);
      fs.mkdirSync(shut, { recursive: true });
      fs.chmodSync(shut, 0o000);

      await keepWithinBudget(cacheDir, own, 1);

      fs.chmodSync(shut, 0o755);
      expect(exists(old)).toBe(true);
    },
  );

  describe("with a link in the cache", () => {
    let outside: string;

    beforeEach(() => {
      outside = fs.mkdtempSync(path.join(os.tmpdir(), "suss-outside-"));
    });

    afterEach(() => {
      fs.rmSync(outside, { recursive: true, force: true });
    });

    /** Fills the folder a link leads to with everything the cleanup would delete from an entry. */
    function fillLikeTheCache(): string[] {
      shard(outside, "d4", 100 * KB);
      checkout(outside, "gone", ["d4"], 5, path.join(outside, "nope"));
      const id = idOf("d4");
      fs.mkdirSync(path.join(outside, "d4"));
      fs.writeFileSync(path.join(outside, "d4", `${id}.json`), "x");
      fs.writeFileSync(path.join(outside, `${id}.json`), "x");
      fs.writeFileSync(path.join(outside, "root.txt"), "/not/there");
      return filesIn(outside);
    }

    function filesIn(dir: string): string[] {
      return (fs.readdirSync(dir, { recursive: true }) as string[]).sort();
    }

    it.each([
      ["an entry", ""],
      ["an entry's checkouts", "checkouts"],
      ["one checkout", "checkouts/linked"],
      ["an entry's shards", "shards"],
      ["an entry's records", "records"],
      ["one folder of shards", "shards/d4"],
    ])("leaves the link and what is behind it when it is %s", async (_, at) => {
      const files = fillLikeTheCache();
      const mine = entry("a1");
      shard(mine, "a1", 100 * KB);
      const own = checkout(mine, "own", ["a1"], 0);
      const theirs = entry("b2");
      const link = path.join(theirs, at);
      if (at !== "") {
        checkout(theirs, "old", [], 10, path.join(cacheDir, "nope"));
      }
      fs.rmSync(link, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(link), { recursive: true });
      fs.symlinkSync(outside, link);

      await keepWithinBudget(cacheDir, own, 1);

      expect(filesIn(outside)).toEqual(files);
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
      expect(exists(own)).toBe(true);
    });

    it("leaves the writing checkout's own entry alone when that has the link", async () => {
      const files = fillLikeTheCache();
      const mine = entry("a1");
      const own = checkout(mine, "own", ["a1"], 0);
      fs.symlinkSync(outside, path.join(mine, "shards"));

      await keepWithinBudget(cacheDir, own, 1);

      expect(filesIn(outside)).toEqual(files);
      expect(exists(own)).toBe(true);
    });
  });
});

describe("cacheBudget", () => {
  it("reads megabytes from the environment, and the default otherwise", () => {
    expect(cacheBudget({ [CACHE_BUDGET_ENV]: "2" })).toBe(2 * 1024 * KB);
    expect(cacheBudget({ [CACHE_BUDGET_ENV]: "0.5" })).toBe(512 * KB);
    expect(cacheBudget({})).toBe(DEFAULT_CACHE_BUDGET);
    expect(cacheBudget({ [CACHE_BUDGET_ENV]: "lots" })).toBe(
      DEFAULT_CACHE_BUDGET,
    );
    expect(cacheBudget({ [CACHE_BUDGET_ENV]: "0" })).toBe(DEFAULT_CACHE_BUDGET);
  });
});
