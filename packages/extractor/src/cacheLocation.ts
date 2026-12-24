/**
 * Where suss keeps the files it writes for itself while it reads a
 * project: the extraction cache, and the record the MCP server leaves for
 * the plugin's hooks.
 *
 * By default they go under `.suss` in the project, which fails in a
 * checkout the process may only read. `SUSS_CACHE_DIR` moves them
 * somewhere else. The `--cache-dir` flag and the MCP server's argument
 * set the same variable for the process, so one setting reaches every
 * adapter and a flag wins over the variable already in the environment.
 * Several projects can share one chosen directory, so each project gets a
 * subdirectory of its own. The extraction cache is the one every worktree
 * of a repository shares.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { checkoutOf } from "./checkout.js";
import {
  isInRepositoryOf,
  linkOutOnTheWayTo,
  type Obstacle,
  obstacleOnTheWay,
} from "./linkedFolders.js";

export const CACHE_DIR_ENV = "SUSS_CACHE_DIR";

const OWN_FOLDER = ".suss";

/** The directory the environment names, made absolute, or null when it names none. */
export function chosenCacheRoot(): string | null {
  const chosen = process.env[CACHE_DIR_ENV];
  if (chosen === undefined || chosen === "") {
    return null;
  }
  return path.resolve(chosen);
}

/**
 * Hashes the real path, so a project reached through a symlink (macOS
 * keeps /tmp under /private) has one key however it is named. The plugin's
 * hook script computes the same key and has a test that they agree.
 */
function realPathOrSelf(dir: string): string {
  try {
    return fs.realpathSync(dir);
  } catch {
    return dir;
  }
}

function projectKey(projectDir: string): string {
  return hashKey(realPathOrSelf(path.resolve(projectDir)));
}

function hashKey(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/**
 * The extraction cache for the files read under `projectDir`. Every
 * worktree of a repository shares one: under the main checkout, at the
 * project's place in it, or under the chosen root by the repository and
 * that place. A directory outside git keeps a cache of its own. Null, after
 * saying why, when a link on the way there leads out of the repository or
 * one of the folders can't be opened.
 */
export function extractionCacheDirFor(projectDir: string): string | null {
  const shared = placeInRepository(projectDir);
  const root = chosenCacheRoot();
  if (root !== null) {
    return cacheInChosen(root, projectDir, shared);
  }
  if (shared === null || shared.main === null) {
    return cacheUnder(projectDir, []);
  }
  return cacheUnder(
    shared.main,
    shared.relative.split(path.sep).filter((part) => part !== ""),
  );
}

/** Where the cache of one read goes. */
export type CachePlace =
  /** Where `extractionCacheDirFor` puts it. */
  | { kind: "own" }
  /** In `dir`, which is also where it goes with `--cache-dir` set to `root`. */
  | { kind: "inProject"; root: string; dir: string }
  | { kind: "none" };

/**
 * Where the cache goes when the project at `project` has suss read
 * `folder`. What a project says to read can be in another repository, and
 * suss writes only into the one it was pointed at, so that cache goes
 * beside the project's own. It's none, after saying why, when the way to
 * the project itself or to that place leads through a link out of the
 * repository. For a folder the user typed, both are that folder.
 */
export function cachePlaceFor(folder: string, project: string): CachePlace {
  if (chosenCacheRoot() !== null) {
    return { kind: "own" };
  }

  const linkOut = linkOutOnTheWayTo(project);
  if (linkOut !== null) {
    sayCacheIsOff(linkOut);
    return { kind: "none" };
  }

  if (folder === project || isInRepositoryOf(project, folder)) {
    return { kind: "own" };
  }

  const cache = extractionCacheDirFor(project);
  if (cache === null) {
    return { kind: "none" };
  }
  const root = path.dirname(cache);
  const dir = cacheInChosen(root, folder, placeInRepository(folder));
  const obstacle = obstacleOnTheWay(cache, [path.basename(dir)]);
  if (obstacle !== null) {
    sayCacheIsOff(obstacle);
    return { kind: "none" };
  }
  return { kind: "inProject", root, dir };
}

/** The folder for one project under `root`, which many projects can share. */
function cacheInChosen(
  root: string,
  projectDir: string,
  shared: PlaceInRepository | null,
): string {
  return path.join(
    root,
    "cache",
    shared === null
      ? projectKey(projectDir)
      : hashKey(`${shared.commonDir}\u0000${shared.relative}`),
  );
}

/** The cache under `project`, given as its place under `base`, whose own folders can be links too. */
function cacheUnder(base: string, project: readonly string[]): string | null {
  const inside = [...project, OWN_FOLDER, "cache"];
  const obstacle = obstacleOnTheWay(base, inside);
  if (obstacle === null) {
    return path.join(base, ...inside);
  }

  sayCacheIsOff(obstacle);
  return null;
}

const CACHE_OFF = "[suss] extraction cache off:";

function sayCacheIsOff({ at, why }: Obstacle): void {
  sayOnce(
    `${CACHE_OFF} ${at} ${why}. Pass --cache-dir <path> to keep the cache somewhere else.`,
  );
}

/** Says again what a read in a process of its own printed about its cache, for a command that keeps the rest to itself. */
export function repeatCacheIsOff(output: string): void {
  for (const line of output.split("\n")) {
    if (line.startsWith(CACHE_OFF)) {
      sayOnce(line);
    }
  }
}

function sayOnce(line: string): void {
  if (!linesSaid.has(line)) {
    linesSaid.add(line);
    process.stderr.write(`${line}\n`);
  }
}

const linesSaid = new Set<string>();

interface PlaceInRepository {
  commonDir: string;
  main: string | null;
  relative: string;
}

/** Where `projectDir` is in its repository, the same for every worktree, or null outside git. */
function placeInRepository(projectDir: string): PlaceInRepository | null {
  const checkout = checkoutOf(projectDir);
  if (checkout === null) {
    return null;
  }
  const relative = path.relative(checkout.root, realPathOrSelf(projectDir));
  return relative.startsWith("..") || path.isAbsolute(relative)
    ? null
    : { commonDir: checkout.commonDir, main: checkout.main, relative };
}

/** Where `suss map` writes its page, and the folder for the summaries behind it. */
export interface MapFolder {
  dir: string;
  summaries: string;
}

/**
 * `.suss` in the project, or a folder of its own under the chosen root.
 * Null when a link there leads out of the repository or `.suss` can't be
 * opened.
 */
export function mapFolderFor(projectDir: string): MapFolder | null {
  const root = chosenCacheRoot();
  if (root !== null) {
    return mapFolderAt(path.join(root, "map", projectKey(projectDir)));
  }
  return obstacleOnTheWay(projectDir, [OWN_FOLDER, "summaries"]) === null
    ? mapFolderAt(path.join(projectDir, OWN_FOLDER))
    : null;
}

function mapFolderAt(dir: string): MapFolder {
  return { dir, summaries: path.join(dir, "summaries") };
}

/**
 * The file where the server for `projectDir` says how to reach it. Null
 * when a link on the way there leads out of the repository or `.suss`
 * can't be opened.
 */
export function liveRecordFor(projectDir: string): string | null {
  const root = chosenCacheRoot();
  if (root !== null) {
    return path.join(root, "live", `${projectKey(projectDir)}.json`);
  }
  return obstacleOnTheWay(projectDir, [OWN_FOLDER, "live"]) === null
    ? path.join(projectDir, OWN_FOLDER, "live", "server.json")
    : null;
}
