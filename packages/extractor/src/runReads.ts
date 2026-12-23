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

export interface FolderEntry {
  path: string;
  isDirectory: boolean;
}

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

  /**
   * What a folder contains: everything directly in it for `dir/*`, the
   * files with some extensions for `dir/*.{graphql,gql}`, or every file at
   * any depth outside `node_modules` for `dir/**`. A folder that isn't
   * there is an empty one.
   */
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
  const recursive = pattern === "**";
  let found: fs.Dirent[];
  try {
    found = fs.readdirSync(folder, { withFileTypes: true, recursive });
  } catch {
    return [];
  }

  const endings = endingsOf(pattern);
  return found
    .filter((entry) =>
      recursive
        ? entry.isFile() && !isInstalled(entry.parentPath)
        : endings.length === 0 ||
          (entry.isFile() && endings.some((one) => entry.name.endsWith(one))),
    )
    .map((entry) => ({
      path: path.join(entry.parentPath, entry.name),
      isDirectory: entry.isDirectory(),
    }));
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

function isInstalled(folder: string): boolean {
  return folder.split(path.sep).includes("node_modules");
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
