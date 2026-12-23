/**
 * Which files a run goes on without, because suss threw an error on them
 * or couldn't open them.
 *
 * An adapter does each file's work through `read`, so an error belongs to
 * a file. A file that throws before the rules have run is left out of the
 * run entirely, since they would otherwise read half of its facts. A file
 * that throws later keeps its facts, so a mount or a base class in it
 * still applies to the other files, and loses its summaries.
 */

import fs from "node:fs";
import path from "node:path";

import { gitIgnores } from "./checkout.js";
import { skippedFile, skippedFolder } from "./runUnread.js";
import { isGone, machineRanOut } from "./systemErrors.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { SkippedFile } from "./runUnread.js";

export class SkippedFiles {
  private readonly byFile: Map<string, SkippedFile>;

  /** With `goOn` false, every error ends the run. One about the machine, such as too many open files, always does. `leftOut` lists the files an earlier start of the run already gave up on. */
  constructor(
    private readonly goOn: boolean,
    private readonly leftOut: readonly SkippedFile[] = [],
  ) {
    this.byFile = new Map(leftOut.map((one) => [one.file, one]));
  }

  has(file: string): boolean {
    return this.byFile.has(file);
  }

  list(): SkippedFile[] {
    return [...this.byFile.values()];
  }

  /** Records that suss threw `error` on this file, or throws it again when the run can't go on. */
  add(file: string, error: unknown): void {
    const skipped = skippedFile(file, error);
    if (!this.canGoOnAfter(error)) {
      throw skipped.cause === "notOpened" ? new FileNotOpened(skipped) : error;
    }

    this.byFile.set(file, skipped);
  }

  /**
   * Records a folder the system didn't let suss list. One git ignores is
   * left out without a word, since it's usually a database's or another
   * program's, and none of the project's code is in it.
   */
  addFolder(folder: string, error: unknown): void {
    if (!machineRanOut(error) && gitIgnores(folder)) {
      return;
    }

    const skipped = skippedFolder(folder, error);
    if (!this.canGoOnAfter(error)) {
      throw new FileNotOpened(skipped);
    }
    this.byFile.set(folder, skipped);
  }

  private canGoOnAfter(error: unknown): boolean {
    return this.goOn && !machineRanOut(error);
  }

  /** What a walk finds in `folder`, which is nothing when the system doesn't let suss list it, or when it's gone since the walk found it. */
  entriesIn(folder: string): fs.Dirent[] {
    try {
      return fs.readdirSync(folder, { withFileTypes: true });
    } catch (error) {
      if (!isGone(error)) {
        this.addFolder(folder, error);
      }
      return [];
    }
  }

  /** Every file under `root` with this ending, sorted. `leftOut` lists what the folders it doesn't look in are called. Throws when `root` isn't a folder. */
  filesUnder(
    root: string,
    ending: string,
    leftOut: ReadonlySet<string>,
  ): string[] {
    if (!fs.statSync(root).isDirectory()) {
      throw new Error(`${root} isn't a folder.`);
    }

    const walk = (folder: string): string[] =>
      this.entriesIn(folder).flatMap((entry) => {
        const at = path.join(folder, entry.name);
        if (entry.isDirectory()) {
          return leftOut.has(entry.name) ? [] : walk(at);
        }
        return entry.isFile() && entry.name.endsWith(ending) ? [at] : [];
      });
    return walk(root).sort();
  }

  /** What one file's `work` returns, or `instead` when it throws or the file threw before. */
  read<T>(file: string, work: () => T, instead: T): T {
    if (this.has(file)) {
      return instead;
    }

    try {
      return work();
    } catch (error) {
      this.add(file, error);
      return instead;
    }
  }

  /** `read` for work that awaits. */
  async readAsync<T>(
    file: string,
    work: () => Promise<T>,
    instead: T,
  ): Promise<T> {
    if (this.has(file)) {
      return instead;
    }

    try {
      return await work();
    } catch (error) {
      this.add(file, error);
      return instead;
    }
  }

  /** The summaries of every other file. `placeOf` writes a path the way a summary's location does. */
  leftFrom(
    summaries: BehavioralSummary[],
    placeOf: (file: string) => string,
  ): BehavioralSummary[] {
    const places = new Set(this.list().map(({ file }) => placeOf(file)));
    return summaries.filter(({ location }) => !places.has(location.file));
  }

  /** Call before the rules run. When a file threw since the run started, the run starts again without it. */
  startAgainIfAnyThrew(): void {
    if (this.byFile.size > this.leftOut.length) {
      throw new StartAgain(this.list());
    }
  }
}

/** Ends a run that can't go on without a file or folder the system didn't let suss open. It isn't a bug in suss, so a caller prints only the message. */
export class FileNotOpened extends Error {
  constructor({ file, message }: SkippedFile) {
    super(`suss couldn't open ${file}: ${message}.`);
  }
}

class StartAgain extends Error {
  constructor(readonly leftOut: readonly SkippedFile[]) {
    super("The run starts again without the files suss threw an error on.");
  }
}

/** Runs `read`, and runs it again without the files that threw before the rules ran. */
export async function withoutFailedFiles<T>(
  goOn: boolean,
  read: (skipped: SkippedFiles) => Promise<T>,
): Promise<T> {
  let leftOut: readonly SkippedFile[] = [];
  for (;;) {
    try {
      return await read(new SkippedFiles(goOn, leftOut));
    } catch (error) {
      if (!(error instanceof StartAgain)) {
        throw error;
      }
      leftOut = error.leftOut;
    }
  }
}

/**
 * What `work` returns, or `instead` when it throws. This is for asking
 * many files' questions at once before each file asks its own. An error
 * there could come from any of them, and the file it belongs to throws it
 * again when its turn comes.
 */
export function askedAhead<T>(work: () => T, instead: T): T {
  try {
    return work();
  } catch {
    return instead;
  }
}
