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

  /** Adds what another reader of the run read, such as a pack's routing. */
  include({ files, listings }: Pick<RunReads, "files" | "listings">): void {
    for (const file of files) {
      this.read.add(file);
    }

    for (const [glob, hash] of listings) {
      this.noteListing(glob, hash);
    }
  }

  /** What is there now. A folder that doesn't exist is an empty one. */
  list(glob: string): FolderEntry[] {
    return this.listUpTo(glob, Number.POSITIVE_INFINITY) ?? [];
  }

  /** The same, or null once there are more than `most`. The next run stops there too when it compares. */
  listUpTo(glob: string, most: number): FolderEntry[] | null {
    const entries = entriesOf(glob, most);
    this.noteListing(glob, hashUpTo(most, glob, entries));
    return entries;
  }

  /** Notes a listing with its hash, such as one of an earlier run that still lists the same. */
  noteListing(glob: string, hash: string): void {
    const known = this.hashes.get(glob);
    // A full listing notices every change that one with a limit does.
    if (known === undefined || limitOf(known) !== Number.POSITIVE_INFINITY) {
      this.hashes.set(glob, hash);
    }
  }
}

/** The globs that list something else now. */
export function listingsChanged(
  listings: Iterable<readonly [glob: string, hash: string]>,
): string[] {
  return [...listings].flatMap(([glob, hash]) => {
    const most = limitOf(hash);
    return hashUpTo(most, glob, entriesOf(glob, most)) === hash ? [] : [glob];
  });
}

const WITH_LIMIT = /^up to (\d+): /;

function hashUpTo(
  most: number,
  glob: string,
  entries: readonly FolderEntry[] | null,
): string {
  const hash = entries === null ? "more" : hashOfListing(glob, entries);
  return most === Number.POSITIVE_INFINITY ? hash : `up to ${most}: ${hash}`;
}

function limitOf(hash: string): number {
  const written = WITH_LIMIT.exec(hash)?.[1];
  return written === undefined ? Number.POSITIVE_INFINITY : Number(written);
}

/** What the glob lists, or null once there are more entries than `most`. */
function entriesOf(glob: string, most: number): FolderEntry[] | null {
  const folder = path.dirname(glob);
  const pattern = path.basename(glob);
  if (pattern === "**") {
    return filesBelow(folder, most);
  }

  const entries = entriesWanted(folder, pattern);
  return entries.length > most ? null : entries;
}

function entriesWanted(folder: string, pattern: string): FolderEntry[] {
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

/** Every file below the folder, or null once the walk has met more files and folders than `most`. */
function filesBelow(folder: string, most: number): FolderEntry[] | null {
  const files: FolderEntry[] = [];
  let met = 0;
  for (const entry of walkBelow(folder)) {
    met += 1;
    if (met > most) {
      return null;
    }

    if (!entry.isDirectory) {
      files.push(entry);
    }
  }
  return files;
}

/** Node's own recursive listing gives up on every folder when it can't list one of them. */
function* walkBelow(folder: string): Generator<FolderEntry> {
  if (path.basename(folder) === "node_modules") {
    return;
  }

  for (const entry of directlyIn(folder)) {
    if (entry.isDirectory()) {
      yield entryAt(folder, entry);
      yield* walkBelow(path.join(folder, entry.name));
    } else if (entry.isFile()) {
      yield entryAt(folder, entry);
    }
  }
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
