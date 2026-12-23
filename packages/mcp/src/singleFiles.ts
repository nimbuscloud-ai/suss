/**
 * Watches files one by one, for the few a build reads that the watch of the
 * project's root doesn't report.
 *
 * A tsconfig can extend one in a folder above the project. A recursive watch
 * of that folder would report every write in the rest of the monorepo. Each
 * file is looked at by its path every second instead, which also notices one
 * that is replaced, or that isn't there yet.
 */

import fs from "node:fs";

import { arrivedSince } from "./fileTimes.js";

const LOOK_EVERY_MS = 1000;

export class SingleFiles {
  private watched = new Set<string>();

  constructor(private readonly onChange: () => void) {}

  /**
   * Watches these and stops watching any others. A file already watched
   * keeps what was last seen of it. `since` is when the caller began to
   * read them. A file that changed between then and the start of its watch
   * is reported right away, because the watch takes it for the one read.
   */
  watch(files: readonly string[], since: number): void {
    const wanted = new Set(files);
    for (const file of this.watched) {
      if (!wanted.has(file)) {
        fs.unwatchFile(file, this.look);
      }
    }

    const added = [...wanted].filter((file) => !this.watched.has(file));
    for (const file of added) {
      fs.watchFile(
        file,
        { interval: LOOK_EVERY_MS, persistent: false },
        this.look,
      );
    }
    this.watched = wanted;
    if (added.some((file) => arrivedSince(file, since))) {
      this.onChange();
    }
  }

  // Node also calls this once for a file that isn't there, and when
  // something only read the file.
  private readonly look = (now: fs.Stats, before: fs.Stats): void => {
    if (now.mtimeMs !== before.mtimeMs || now.size !== before.size) {
      this.onChange();
    }
  };
}
