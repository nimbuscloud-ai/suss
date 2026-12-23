/**
 * Says when one of a list of files is edited, added or deleted, by watching
 * the folders they are in.
 *
 * A file can be on the list before it exists, because an import looked for
 * it. When its folder isn't there either, the nearest folder above it is
 * watched, until the folder in between appears and the list is given again.
 */

import fs from "node:fs";
import path from "node:path";

import { writtenSince } from "./fileTimes.js";
import { FolderWatch } from "./folderWatch.js";

export class ListedFiles {
  private readonly folders: FolderWatch;
  /** Each file, and the folders above it down from the one that is watched. */
  private expected = new Set<string>();

  constructor(private readonly onChange: (changed: string) => void) {
    this.folders = new FolderWatch((changed) => {
      if (this.expected.has(changed)) {
        this.onChange(changed);
      }
    });
  }

  /**
   * Watches these files and no others. `since` is when the caller began to
   * read them. An edit between then and the start of a watch is reported
   * right away, because no watch saw it.
   */
  watch(files: readonly string[], since: number): void {
    const existing = new Map<string, string>();
    const watchedFor = new Map<string, string>();
    this.expected = new Set();
    for (const listed of files) {
      const file = path.resolve(listed);
      const folder = nearestFolder(path.dirname(file), existing);
      watchedFor.set(file, folder);
      for (let at = file; at !== folder; at = path.dirname(at)) {
        this.expected.add(at);
      }
      this.expected.add(folder);
    }

    const started = new Set(this.folders.watch(new Set(watchedFor.values())));
    for (const [file, folder] of watchedFor) {
      if (started.has(folder) && writtenSince(file, since)) {
        this.onChange(file);
      }
    }
  }

  /** See `FolderWatch.refused`. */
  refused(): readonly string[] {
    return this.folders.refused();
  }
}

/** `folder`, or the first one above it that exists. */
function nearestFolder(folder: string, known: Map<string, string>): string {
  const before = known.get(folder);
  if (before !== undefined) {
    return before;
  }
  const above = path.dirname(folder);
  const nearest =
    above === folder || isFolder(folder) ? folder : nearestFolder(above, known);
  known.set(folder, nearest);
  return nearest;
}

function isFolder(at: string): boolean {
  try {
    return fs.statSync(at).isDirectory();
  } catch {
    return false;
  }
}
