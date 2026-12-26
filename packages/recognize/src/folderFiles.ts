/**
 * Which files a folder has, for an app that lists a folder as it starts
 * and loads whatever is in it:
 *
 *     for (const file of fs.readdirSync(routes)) {
 *       app.use(require(path.join(routes, file)));
 *     }
 *
 * No file says which routes those are, so the folder has to be read. Every
 * adapter reads it through here, and so does a pack for a library that does
 * the listing itself. A folder is read only when something asks about it.
 * Each question is noted for the cache as a listing, which makes the next
 * run read the app again once a file is added there or removed.
 *
 * Code can come to a folder far outside the project, such as the whole disk.
 * So suss only lists folders in the repository, and stops at `MOST_ENTRIES`.
 */

import fs from "node:fs";
import path from "node:path";

import picomatch from "picomatch";

import { wouldBeInRepositoryOf } from "@suss/extractor";

import type { FolderEntry, RunReads } from "@suss/extractor";

/** Far more than a folder of routes has. */
export const MOST_ENTRIES = 10_000;

/** Each one gives null for a folder that isn't there, that is outside the repository, or that has too many entries. */
export interface FolderFiles {
  /** Every file and folder directly in it, by name. */
  directlyIn(folder: string): readonly FolderEntry[] | null;
  /** Every file at any depth below it. */
  below(folder: string): readonly FolderEntry[] | null;
  /**
   * The files whose path matches one of the patterns, and none that starts
   * with `!`. A relative pattern starts at `from`.
   */
  matching(patterns: readonly string[], from: string): readonly string[] | null;
}

export interface FolderReads {
  /** A folder of the run. Outside git, it takes the place of the repository. */
  readonly root: string;
  readonly reads: Pick<RunReads, "listUpTo">;
  /** Gets the glob of each listing, for the work under way to depend on. */
  readonly noted?: (glob: string) => void;
}

export function folderFilesFrom({
  root,
  reads,
  noted,
}: FolderReads): FolderFiles {
  // The same folder is asked about once for each file in it.
  const inRepository = new Map<string, boolean>();
  const mayList = (folder: string): boolean => {
    const may = inRepository.get(folder) ?? wouldBeInRepositoryOf(root, folder);
    inRepository.set(folder, may);
    return may;
  };
  const listed = (folder: string, inside: string): FolderEntry[] | null => {
    if (!mayList(folder)) {
      return null;
    }

    const glob = path.join(folder, inside);
    noted?.(glob);
    const entries = reads.listUpTo(glob, MOST_ENTRIES);
    return entries !== null && isFolder(folder)
      ? [...entries].sort(byPath)
      : null;
  };
  const files: FolderFiles = {
    directlyIn: (folder) => listed(folder, "*"),
    below: (folder) => listed(folder, "**"),
    matching: (patterns, from) => {
      const wanted = patterns.filter((one) => !one.startsWith("!"));
      const without = patterns
        .filter((one) => one.startsWith("!"))
        .map((one) => path.resolve(from, one.slice(1)));
      const found = wanted.map((one) => matchesOf(one, from, files));
      return found.includes(null)
        ? null
        : [...new Set(found.flatMap((one) => one ?? []))].filter(
            (file) => !picomatch.isMatch(file, without),
          );
    },
  };
  return files;
}

function matchesOf(
  pattern: string,
  from: string,
  files: FolderFiles,
): readonly string[] | null {
  const { base, glob } = picomatch.scan(pattern);
  const folder = path.resolve(from, base);
  if (glob === "") {
    return files
      .directlyIn(path.dirname(folder))
      ?.some((entry) => entry.path === folder)
      ? [folder]
      : null;
  }

  const entries =
    glob.includes("/") || glob.includes("**")
      ? files.below(folder)
      : files.directlyIn(folder);
  const matches = picomatch(glob);
  return (
    entries
      ?.filter(
        (entry) =>
          !entry.isDirectory && matches(path.relative(folder, entry.path)),
      )
      .map((entry) => entry.path) ?? null
  );
}

function isFolder(folder: string): boolean {
  return fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory() === true;
}

function byPath(a: FolderEntry, b: FolderEntry): number {
  if (a.path === b.path) {
    return 0;
  }

  return a.path < b.path ? -1 : 1;
}
