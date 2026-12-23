/**
 * What a run read besides the files it walked, when no single file's
 * result accounts for it: a folder it listed, such as the one with an
 * app's static files, or a file that decides something for every route.
 *
 * The cache compares these on every lookup. A change to one makes the
 * run a partial one, and the adapter then reads them again. A listing is
 * kept with a hash of the names the run saw, so a folder that changes
 * while the run goes on is noticed too.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { isSkippedDirectory } from "./skippedFolders.js";
import { machineRanOut } from "./systemErrors.js";

export interface FolderEntry {
  path: string;
  isDirectory: boolean;
}

/**
 * A listing is written as a glob, in one of four forms:
 *
 * - `dir/*` is everything directly in the folder.
 * - `dir/*.{graphql,gql}` is the files directly in it with those endings.
 * - `dir/**` is every file at any depth outside `node_modules`.
 * - `dir/**` followed by `*.{graphql,gql}` is the files with those endings
 *   that belong to the package in `dir`. Folders that a search for source
 *   skips are left out, and so is one with a package.json of its own.
 */
export class RunReads {
  private readonly read = new Set<string>();
  private readonly hashes = new Map<string, string>();

  get files(): ReadonlySet<string> {
    return this.read;
  }

  /** Each listing's glob, with the hash of what the run saw. */
  get listings(): ReadonlyMap<string, string> {
    return this.hashes;
  }

  file(filePath: string): void {
    this.read.add(filePath);
  }

  /** What is there now. A folder that doesn't exist is an empty one. */
  list(glob: string): FolderEntry[] {
    const entries = entriesOf(glob);
    this.hashes.set(glob, hashOfListing(glob, entries));
    return entries;
  }
}

/** The globs that list something else now. */
export function listingsChanged(
  listings: Iterable<readonly [glob: string, hash: string]>,
): string[] {
  return [...listings].flatMap(([glob, hash]) =>
    hashOfListing(glob, entriesOf(glob)) === hash ? [] : [glob],
  );
}

function entriesOf(glob: string): FolderEntry[] {
  const folder = path.dirname(glob);
  const pattern = path.basename(glob);
  if (pattern === "**") {
    return filesBelow(folder);
  }

  const endings = endingsOf(pattern);
  const isWanted = (entry: fs.Dirent): boolean =>
    endings.length === 0 ||
    (entry.isFile() && endings.some((one) => entry.name.endsWith(one)));
  if (path.basename(folder) === "**") {
    return filesOfPackage(path.dirname(folder), isWanted);
  }
  return directlyIn(folder)
    .filter(isWanted)
    .map((entry) => entryAt(folder, entry));
}

function filesOfPackage(
  folder: string,
  isWanted: (entry: fs.Dirent) => boolean,
  entries: readonly fs.Dirent[] = directlyIn(folder),
): FolderEntry[] {
  return entries.flatMap((entry) => {
    if (!entry.isDirectory()) {
      return isWanted(entry) ? [entryAt(folder, entry)] : [];
    }

    if (isSkippedDirectory(entry.name)) {
      return [];
    }

    const below = path.join(folder, entry.name);
    const inside = directlyIn(below);
    return inside.some((one) => one.name === "package.json")
      ? []
      : filesOfPackage(below, isWanted, inside);
  });
}

/** Node's own recursive listing gives up on every folder when it can't list one of them. */
function filesBelow(folder: string): FolderEntry[] {
  return path.basename(folder) === "node_modules"
    ? []
    : directlyIn(folder).flatMap((entry) => {
        if (entry.isDirectory()) {
          return filesBelow(path.join(folder, entry.name));
        }
        return entry.isFile() ? [entryAt(folder, entry)] : [];
      });
}

function directlyIn(folder: string): fs.Dirent[] {
  try {
    return fs.readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    if (machineRanOut(error)) {
      throw error;
    }
    return [];
  }
}

function entryAt(folder: string, entry: fs.Dirent): FolderEntry {
  return {
    path: path.join(folder, entry.name),
    isDirectory: entry.isDirectory(),
  };
}

/** The endings `*.txt` or `*.{graphql,gql}` asks for, and none for `*`. */
function endingsOf(pattern: string): string[] {
  const ending = pattern.slice(1);
  if (ending === "") {
    return [];
  }

  const listed = /^\.\{(.+)\}$/.exec(ending)?.[1]?.split(",");
  return listed?.map((one) => `.${one}`) ?? [ending];
}

/** Hashed relative to the folder, since worktrees of one repository share a cache. */
function hashOfListing(glob: string, entries: readonly FolderEntry[]): string {
  const folder = path.dirname(glob);
  const lines = entries
    .map((entry) => {
      const name = path.relative(folder, entry.path);
      return entry.isDirectory ? name + path.sep : name;
    })
    .sort();
  return createHash("sha256")
    .update(lines.join("\n"))
    .digest("hex")
    .slice(0, 16);
}
