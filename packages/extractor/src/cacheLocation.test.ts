import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CACHE_DIR_ENV,
  cachePlaceFor,
  extractionCacheDirFor,
  liveRecordFor,
  mapFolderFor,
  repeatCacheIsOff,
} from "./cacheLocation.js";

const before = process.env[CACHE_DIR_ENV];
const made: string[] = [];

afterEach(() => {
  if (before === undefined) {
    delete process.env[CACHE_DIR_ENV];
  } else {
    process.env[CACHE_DIR_ENV] = before;
  }
  for (const dir of made.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

/** A repository with one commit, in a fresh folder: `main` is its checkout. */
function gitRepository(): { parent: string; main: string } {
  const parent = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-location-")),
  );
  made.push(parent);
  const main = path.join(parent, "main");
  fs.mkdirSync(path.join(main, "api"), { recursive: true });
  fs.writeFileSync(path.join(main, "api", "app.py"), "x = 1\n");
  git(main, "init", "-q");
  git(main, "add", ".");
  git(
    main,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.com",
    "commit",
    "-qm",
    "first",
  );
  return { parent, main };
}

describe("where suss keeps its own files", () => {
  it("is under .suss in the project when nothing is chosen", () => {
    delete process.env[CACHE_DIR_ENV];

    expect(extractionCacheDirFor("/work/shop")).toBe(
      path.join("/work/shop", ".suss", "cache"),
    );
    expect(liveRecordFor("/work/shop")).toBe(
      path.join("/work/shop", ".suss", "live", "server.json"),
    );
    expect(mapFolderFor("/work/shop")).toEqual({
      dir: path.join("/work/shop", ".suss"),
      summaries: path.join("/work/shop", ".suss", "summaries"),
    });
  });

  it("puts each project's map in its own folder under the chosen directory", () => {
    process.env[CACHE_DIR_ENV] = "/tmp/state";

    const shop = mapFolderFor("/work/shop");

    expect(shop?.dir.startsWith(path.join("/tmp/state", "map"))).toBe(true);
    expect(shop).not.toEqual(mapFolderFor("/work/blog"));
  });

  it("is under the chosen directory, apart for each project", () => {
    process.env[CACHE_DIR_ENV] = "/tmp/state";

    const shop = extractionCacheDirFor("/work/shop");
    const blog = extractionCacheDirFor("/work/blog");

    expect(shop?.startsWith(path.join("/tmp/state", "cache"))).toBe(true);
    expect(blog?.startsWith(path.join("/tmp/state", "cache"))).toBe(true);
    expect(shop).not.toBe(blog);
    expect(liveRecordFor("/work/shop")?.startsWith("/tmp/state")).toBe(true);
  });

  it("is one cache for every worktree of a repository", () => {
    delete process.env[CACHE_DIR_ENV];
    const repo = gitRepository();
    const worktree = path.join(repo.parent, "linked");
    git(repo.main, "worktree", "add", "-q", worktree);

    expect(extractionCacheDirFor(path.join(worktree, "api"))).toBe(
      path.join(repo.main, "api", ".suss", "cache"),
    );
    expect(liveRecordFor(worktree)).toBe(
      path.join(worktree, ".suss", "live", "server.json"),
    );

    process.env[CACHE_DIR_ENV] = path.join(repo.parent, "state");

    expect(extractionCacheDirFor(path.join(worktree, "api"))).toBe(
      extractionCacheDirFor(path.join(repo.main, "api")),
    );
    expect(extractionCacheDirFor(worktree)).not.toBe(
      extractionCacheDirFor(path.join(worktree, "api")),
    );
  });

  it("reads an empty variable as not chosen", () => {
    process.env[CACHE_DIR_ENV] = "";

    expect(extractionCacheDirFor("/work/shop")).toBe(
      path.join("/work/shop", ".suss", "cache"),
    );
  });
});

describe("a link at .suss or in it", () => {
  let said: string[] = [];

  beforeEach(() => {
    delete process.env[CACHE_DIR_ENV];
    said = [];
    vi.spyOn(process.stderr, "write").mockImplementation((text) => {
      said.push(String(text));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Makes `at` a link to `to`, with the folders above it. */
  function link(at: string, to: string): string {
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.symlinkSync(to, at);
    return at;
  }

  it("leaves suss without a place to write when it leads out of the repository", () => {
    const { parent, main } = gitRepository();
    const outside = path.join(parent, "outside");
    fs.mkdirSync(outside);
    const places = {
      ".suss": [extractionCacheDirFor, mapFolderFor, liveRecordFor],
      ".suss/cache": [extractionCacheDirFor],
      ".suss/summaries": [mapFolderFor],
      ".suss/live": [liveRecordFor],
    };

    for (const [place, folderFor] of Object.entries(places)) {
      const at = link(path.join(main, place), outside);

      expect(
        folderFor.map((one) => one(main)),
        place,
      ).toEqual(folderFor.map(() => null));

      fs.rmSync(at);
    }
  });

  it("says once that the cache is off, with the link and the flag that moves it", () => {
    const { parent, main } = gitRepository();
    const at = link(path.join(main, ".suss"), parent);

    extractionCacheDirFor(main);
    extractionCacheDirFor(main);

    expect(said).toEqual([
      `[suss] extraction cache off: ${at} is a link that leads out of the repository. Pass --cache-dir <path> to keep the cache somewhere else.\n`,
    ]);
  });

  it("says it once too when other processes printed it, without the rest of their output", () => {
    const { parent, main } = gitRepository();
    link(path.join(main, ".suss"), parent);
    extractionCacheDirFor(main);
    const [line] = said;
    const other = line.replaceAll(main, path.join(parent, "sibling"));

    repeatCacheIsOff(`Reading 3 files\n${line}${other}Done\n`);
    repeatCacheIsOff(other);

    expect(said).toEqual([line, other]);
  });

  it("leaves suss without a place to write when .suss is a file, and gives that as the reason", () => {
    const { main } = gitRepository();
    const at = path.join(main, ".suss");
    fs.writeFileSync(at, "mine");

    expect(extractionCacheDirFor(main)).toBeNull();
    expect(mapFolderFor(main)).toBeNull();
    expect(liveRecordFor(main)).toBeNull();
    expect(said).toEqual([
      `[suss] extraction cache off: ${at} can't be opened as a folder (not a directory). Pass --cache-dir <path> to keep the cache somewhere else.\n`,
    ]);
  });

  it("counts a link to something missing as leading out", () => {
    const { parent, main } = gitRepository();
    link(path.join(main, ".suss"), path.join(parent, "not-there"));

    expect(extractionCacheDirFor(main)).toBeNull();
  });

  it.each([".git", ".GIT", ".git/hooks"])(
    "counts a link into git's own folder as leading out: %s",
    (to) => {
      const { main } = gitRepository();
      fs.mkdirSync(path.join(main, to), { recursive: true });
      link(path.join(main, ".suss"), to);

      expect(extractionCacheDirFor(main)).toBeNull();
      expect(mapFolderFor(main)).toBeNull();
      expect(liveRecordFor(main)).toBeNull();
    },
  );

  it("is followed while it stays in the repository", () => {
    const { main } = gitRepository();
    fs.mkdirSync(path.join(main, "state"));
    link(path.join(main, "api", ".suss"), path.join("..", "state"));

    expect(extractionCacheDirFor(path.join(main, "api"))).toBe(
      path.join(main, "api", ".suss", "cache"),
    );
    expect(mapFolderFor(path.join(main, "api"))).not.toBeNull();
    expect(said).toEqual([]);
  });

  it("has to stay in the project outside git", () => {
    const parent = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "suss-location-")),
    );
    made.push(parent);
    const project = path.join(parent, "project");
    fs.mkdirSync(path.join(project, "state"), { recursive: true });
    const at = link(path.join(project, ".suss"), "state");

    expect(extractionCacheDirFor(project)).not.toBeNull();

    fs.rmSync(at);
    link(at, parent);

    expect(extractionCacheDirFor(project)).toBeNull();
  });

  it("counts on the way to the project's place in the main checkout", () => {
    const { parent, main } = gitRepository();
    const worktree = path.join(parent, "linked");
    git(main, "worktree", "add", "-q", worktree);
    fs.rmSync(path.join(main, "api"), { recursive: true });
    link(path.join(main, "api"), parent);

    expect(extractionCacheDirFor(path.join(worktree, "api"))).toBeNull();
  });

  it("doesn't matter when the user chose the folder", () => {
    const { parent, main } = gitRepository();
    link(path.join(main, ".suss"), parent);
    process.env[CACHE_DIR_ENV] = path.join(parent, "state");

    expect(extractionCacheDirFor(main)).not.toBeNull();
    expect(mapFolderFor(main)).not.toBeNull();
    expect(liveRecordFor(main)).not.toBeNull();
    expect(said).toEqual([]);
  });

  describe("for a folder a project has suss read", () => {
    /** Where the cache goes when `project` asks for `folder`, checked against `--cache-dir`. */
    function placeBeside(project: string, folder: string): string {
      const place = cachePlaceFor(folder, project);
      if (place.kind !== "inProject") {
        throw new Error(`The cache is ${place.kind}, not in the project.`);
      }
      process.env[CACHE_DIR_ENV] = place.root;
      expect(extractionCacheDirFor(folder)).toBe(place.dir);
      delete process.env[CACHE_DIR_ENV];
      return place.dir;
    }

    it("stays with that folder in the same repository", () => {
      const { main } = gitRepository();
      const shared = path.join(main, "shared");
      fs.mkdirSync(shared);

      expect(cachePlaceFor(shared, path.join(main, "api"))).toEqual({
        kind: "own",
      });
      expect(said).toEqual([]);
    });

    it("goes beside the project's own cache when the folder is in another repository", () => {
      const { main } = gitRepository();
      const other = gitRepository().main;
      const cache = path.join(main, "api", ".suss", "cache");

      const api = placeBeside(path.join(main, "api"), path.join(other, "api"));
      const whole = placeBeside(path.join(main, "api"), other);

      expect(path.dirname(api)).toBe(cache);
      expect(path.dirname(whole)).toBe(cache);
      expect(api).not.toBe(whole);
      expect(said).toEqual([]);
    });

    it("goes beside the project's own cache when the folder is a link out of the repository", () => {
      const { parent, main } = gitRepository();
      const elsewhere = path.join(parent, "elsewhere");
      fs.mkdirSync(elsewhere);
      const at = link(path.join(main, "web"), elsewhere);

      expect(path.dirname(placeBeside(main, at))).toBe(
        path.join(main, ".suss", "cache"),
      );
      expect(said).toEqual([]);
    });

    it("goes to the main checkout from a worktree", () => {
      const { parent, main } = gitRepository();
      const worktree = path.join(parent, "linked");
      git(main, "worktree", "add", "-q", worktree);
      const sibling = path.join(parent, "sibling");
      fs.mkdirSync(sibling);

      expect(path.dirname(placeBeside(worktree, sibling))).toBe(
        path.join(main, ".suss", "cache"),
      );
    });

    it("has nowhere to go when the project's own cache doesn't, and says why once", () => {
      const { parent, main } = gitRepository();
      const sibling = path.join(parent, "sibling");
      fs.mkdirSync(sibling);
      const at = link(path.join(main, ".suss"), parent);

      expect(cachePlaceFor(sibling, main)).toEqual({ kind: "none" });
      expect(cachePlaceFor(sibling, main)).toEqual({ kind: "none" });
      expect(said).toEqual([
        `[suss] extraction cache off: ${at} is a link that leads out of the repository. Pass --cache-dir <path> to keep the cache somewhere else.\n`,
      ]);
    });

    it("has nowhere to go when its own place there is a link out", () => {
      const { parent, main } = gitRepository();
      const sibling = path.join(parent, "sibling");
      fs.mkdirSync(sibling);
      const dir = placeBeside(main, sibling);
      link(dir, parent);

      expect(cachePlaceFor(sibling, main)).toEqual({ kind: "none" });
      expect(said.join("")).toContain(`extraction cache off: ${dir} is a link`);
    });

    it("goes to the folder the user chose", () => {
      const { parent, main } = gitRepository();
      link(path.join(main, ".suss"), parent);
      process.env[CACHE_DIR_ENV] = path.join(parent, "state");

      expect(cachePlaceFor(parent, main)).toEqual({ kind: "own" });
      expect(said).toEqual([]);
    });
  });

  describe("for a folder the user typed", () => {
    it("stays with that folder, wherever it is", () => {
      const { parent, main } = gitRepository();
      const sibling = path.join(parent, "sibling");
      fs.mkdirSync(sibling);

      for (const folder of [main, path.join(main, "api"), sibling]) {
        expect(cachePlaceFor(folder, folder)).toEqual({ kind: "own" });
      }
      expect(said).toEqual([]);
    });

    it("is off when a link on the way leads out of the repository", () => {
      const { parent, main } = gitRepository();
      const elsewhere = path.join(parent, "elsewhere");
      fs.mkdirSync(path.join(elsewhere, "src"), { recursive: true });
      const at = link(path.join(main, "web"), elsewhere);
      const typed = path.join(at, "src");

      expect(cachePlaceFor(typed, typed)).toEqual({ kind: "none" });
      expect(said).toEqual([
        `[suss] extraction cache off: ${at} is a link that leads out of the repository. Pass --cache-dir <path> to keep the cache somewhere else.\n`,
      ]);
    });

    it("stays with it through a link in the repository to another part of it, or a link to the repository", () => {
      const { parent, main } = gitRepository();
      const inside = link(path.join(main, "web"), "api");
      const toMain = link(path.join(parent, "shortcut"), main);

      for (const folder of [inside, path.join(toMain, "api")]) {
        expect(cachePlaceFor(folder, folder)).toEqual({ kind: "own" });
      }
      expect(said).toEqual([]);
    });
  });
});
