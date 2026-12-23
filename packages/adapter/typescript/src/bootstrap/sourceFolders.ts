/**
 * Finds the source files in a folder and the tsconfig that covers them.
 * It never opens a file, so it doesn't need the compiler.
 */

import fs from "node:fs";
import path from "node:path";

import { SkippedFiles } from "@suss/extractor";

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

const SOURCE_EXTENSIONS = new Set<string>(SOURCE_SUFFIXES);

/**
 * Dependencies, build output and other languages' environments. `suss
 * init` skips the same folders, so a file it never saw as source is not
 * read here either. A Python virtualenv can contain thousands of
 * JavaScript files that belong to its packages.
 */
export const SKIP_DIRECTORIES: ReadonlySet<string> = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  ".git",
  ".turbo",
  ".next",
  ".suss",
  "vendor",
  "__pycache__",
  ".venv",
  "venv",
  ".tox",
  "tmp",
]);

/**
 * Whether a walk for source leaves this entry out: one of the folders
 * above, or anything hidden, such as `.github` or an editor's settings.
 */
export function isSkippedDirectory(name: string): boolean {
  return name.startsWith(".") || SKIP_DIRECTORIES.has(name);
}

/** Every source file under `rootDir`, skipping build output and dependencies. `skipped` gets the folders the system didn't let suss list. */
export function findSourceFiles(
  rootDir: string,
  skipped: SkippedFiles = new SkippedFiles(true),
  depth = 0,
): string[] {
  // Bounded so the walk cannot dominate the run on a deep tree.
  if (depth > 12) {
    return [];
  }

  const found: string[] = [];
  for (const entry of skipped.entriesIn(rootDir)) {
    if (isSkippedDirectory(entry.name)) {
      continue;
    }
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      found.push(...findSourceFiles(full, skipped, depth + 1));
    } else if (
      SOURCE_EXTENSIONS.has(path.extname(entry.name)) &&
      !entry.name.endsWith(".d.ts")
    ) {
      found.push(full);
    }
  }
  return found;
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
