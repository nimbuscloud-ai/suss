/**
 * Finds the source files in a folder and the tsconfig that covers them.
 * It never opens a file, so it doesn't need the compiler.
 */

import fs from "node:fs";
import path from "node:path";

import { isGone, isSkippedDirectory } from "@suss/extractor";

export { isSkippedDirectory, SKIP_DIRECTORIES } from "@suss/extractor";

/** The suffixes this adapter reads, JavaScript included. */
export const SOURCE_SUFFIXES = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
] as const;

/** A folder with one of these is a project of its own. */
export const PROJECT_FILES = [
  "package.json",
  "tsconfig.json",
  "jsconfig.json",
] as const;

const SOURCE_EXTENSIONS = new Set<string>(SOURCE_SUFFIXES);

/** Every source file under `rootDir`, skipping build output and dependencies. `refused` gets each folder the system didn't let suss list, with its error. */
export function findSourceFiles(
  rootDir: string,
  refused: Map<string, unknown> = new Map(),
  depth = 0,
): string[] {
  // Bounded so the walk cannot dominate the run on a deep tree.
  if (depth > 12) {
    return [];
  }

  const found: string[] = [];
  for (const entry of entriesIn(rootDir, refused)) {
    if (isSkippedDirectory(entry.name)) {
      continue;
    }
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      found.push(...findSourceFiles(full, refused, depth + 1));
    } else if (
      SOURCE_EXTENSIONS.has(path.extname(entry.name)) &&
      !entry.name.endsWith(".d.ts")
    ) {
      found.push(full);
    }
  }
  return found;
}

function entriesIn(folder: string, refused: Map<string, unknown>): fs.Dirent[] {
  try {
    return fs.readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    if (!isGone(error)) {
      refused.set(folder, error);
    }
    return [];
  }
}

/**
 * `tsconfig.base.json` is the file an Nx or similar monorepo root keeps
 * its path aliases in, with no `tsconfig.json` beside it. It is only
 * read in the directory the command points at: a base file has no
 * `include` of its own, so found while walking up it would claim every
 * file below it, well past the directory that was asked for.
 */
export const TSCONFIG_NAMES = [
  "tsconfig.json",
  "jsconfig.json",
  "tsconfig.base.json",
] as const;

const WALK_UP_TSCONFIG_NAMES = ["tsconfig.json", "jsconfig.json"] as const;

/** The nearest tsconfig or jsconfig at or above `startDir`, or null. */
export function findNearestTsconfig(startDir: string): string | null {
  const start = path.resolve(startDir);
  let dir = start;
  while (true) {
    const names = dir === start ? TSCONFIG_NAMES : WALK_UP_TSCONFIG_NAMES;
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}
