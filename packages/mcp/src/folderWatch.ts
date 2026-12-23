/**
 * Watches a set of folders, each without the folders below it.
 *
 * A recursive watch takes in everything below a folder, node_modules
 * included, and on Linux Node starts a watch for every file there to do it.
 * Here the caller lists the folders, so it decides what the watch covers.
 */

import fs from "node:fs";
import path from "node:path";

interface Watched {
  watcher: fs.FSWatcher;
  inode: number;
}

export class FolderWatch {
  private readonly open = new Map<string, Watched>();
  private refusedFolders: string[] = [];

  constructor(private readonly onChange: (changed: string) => void) {}

  /**
   * Watches these and stops watching any others, and returns the ones that
   * weren't watched before. A folder that replaced one at the same path is
   * watched anew, since the old watch stays with the old folder.
   */
  watch(folders: Iterable<string>): string[] {
    const wanted = new Set(folders);
    for (const folder of [...this.open.keys()]) {
      if (!wanted.has(folder)) {
        this.drop(folder);
      }
    }

    this.refusedFolders = [];
    return [...wanted].filter((folder) => this.start(folder));
  }

  /** The folders the machine wouldn't watch the last time, for example because it ran out of watches. */
  refused(): readonly string[] {
    return this.refusedFolders;
  }

  private start(folder: string): boolean {
    try {
      const inode = fs.statSync(folder).ino;
      if (this.open.get(folder)?.inode === inode) {
        return false;
      }

      this.drop(folder);
      const watcher = fs.watch(folder, { persistent: false }, (_event, name) =>
        this.report(folder, name),
      );
      watcher.on("error", () => this.drop(folder));
      this.open.set(folder, { watcher, inode });
      return true;
    } catch {
      this.refusedFolders.push(folder);
      return false;
    }
  }

  private drop(folder: string): void {
    this.open.get(folder)?.watcher.close();
    this.open.delete(folder);
  }

  private report(folder: string, name: string | null): void {
    // When the folder itself is moved or deleted, Linux gives its own name.
    if (name === null || name === path.basename(folder)) {
      this.onChange(folder);
    }

    if (name !== null) {
      this.onChange(path.join(folder, name));
    }
  }
}
