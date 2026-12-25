/**
 * The summaries file of the last run, given back when nothing changed.
 *
 * The cache stores the summaries as the adapter made them. An extract
 * then composes their wrappers, links their calls, shortens their paths
 * and looks for repeated values, which takes about half of a run over an
 * unchanged project. So the file is kept in the run's own folder of the
 * cache, and the next run copies it to its output.
 *
 * The name of the kept file has a key for everything those last steps
 * depend on, and how many summaries are in it. The file is written under
 * another name and renamed once it is complete, so a file with the right
 * name is always the whole file.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { placeOutsideRun } from "@suss/adapter-typescript/project-files";
import {
  copyFileAtomically,
  testFilesUnder,
  writeSummaryFile,
} from "@suss/behavioral-ir/files";
import { computeContentHash } from "@suss/extractor";

import { packageCodeHash } from "./packageCode.js";
import { projectHosts } from "./projectHosts.js";
import { type RepositoryRecord, repositoryRecord } from "./repositoryRecord.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { OnStoredRun, StoredRun } from "@suss/extractor";

/** What the last steps read beside the summaries. */
export interface FinishedWith {
  /** Absolute. The folder the paths in a summary start from. */
  root: string;
  ownHosts: ReadonlySet<string>;
  inTests: (file: string) => boolean;
  repository: RepositoryRecord | null;
}

export function finishedWithAt(root: string): FinishedWith {
  return {
    root,
    ownHosts: projectHosts(root),
    inTests: testFilesUnder(root),
    repository: repositoryRecord(root),
  };
}

const KEPT = "finished-";

export class FinishedFile {
  /** How many summaries are in the file this run gave back, or null when the run has to write one. */
  givenBack: number | null = null;
  private keepAs: { folder: string; key: string } | null = null;
  private readFrom: FinishedWith | null = null;

  constructor(private readonly output: string) {}

  /** Read once for the run, since the repository takes three git commands. */
  finishedWith(root: string): FinishedWith {
    if (this.readFrom?.root !== root) {
      this.readFrom = finishedWithAt(root);
    }
    return this.readFrom;
  }

  /** For the cache of a run whose paths start from `root`. */
  listener(root: string): OnStoredRun {
    return {
      unchanged: (run) => {
        this.noteRun(run, root);
        this.givenBack = this.giveBack();
        return this.givenBack !== null;
      },
      written: (run) => this.noteRun(run, root),
    };
  }

  /** Writes the output, and keeps the file when the cache has the run it came from. */
  write(summaries: readonly BehavioralSummary[]): void {
    if (this.keepAs === null) {
      writeSummaryFile(this.output, summaries);
      return;
    }

    const { folder, key } = this.keepAs;
    const kept = `${KEPT}${key}-${summaries.length}.json`;
    try {
      writeSummaryFile(path.join(folder, kept), summaries);
      copyFileAtomically(path.join(folder, kept), this.output);
      removeOlder(folder, kept);
    } catch {
      // A cache that can't be written to costs the next run some time, and
      // an output that can't be fails again here with its own error.
      writeSummaryFile(this.output, summaries);
    }
  }

  private noteRun(run: StoredRun, root: string): void {
    const code = finishingCode();
    this.keepAs =
      code === ""
        ? null
        : {
            folder: run.folder,
            key: keyOf(run, this.finishedWith(root), code),
          };
  }

  private giveBack(): number | null {
    if (this.keepAs === null) {
      return null;
    }

    const { folder, key } = this.keepAs;
    try {
      const kept = fs
        .readdirSync(folder)
        .find((name) => name.startsWith(`${KEPT}${key}-`));
      const count = /-(\d+)\.json$/.exec(kept ?? "")?.[1];
      if (kept === undefined || count === undefined) {
        return null;
      }
      copyFileAtomically(path.join(folder, kept), this.output);
      return Number(count);
    } catch {
      // Another run may have replaced the file, and then this one reads
      // the summaries instead.
      return null;
    }
  }
}

function keyOf(run: StoredRun, finished: FinishedWith, code: string): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        code,
        run.id,
        finished.root,
        [...finished.ownHosts].sort(),
        finished.repository,
        run.unitFiles.filter(finished.inTests),
        placesOutside(run.files, finished.root),
      ]),
    )
    .digest("hex")
    .slice(0, 16);
}

/** A file outside the root is written as part of its own project, so a new name for that project changes what is written. */
function placesOutside(files: readonly string[], root: string): unknown[] {
  const folders = new Set(files.map((file) => path.dirname(file)));
  return [...folders].flatMap((folder) => {
    const place = placeOutsideRun(path.join(folder, "file"), root);
    return place === null ? [] : [[folder, place.root, place.workspace]];
  });
}

/** Also removes what a run that was stopped while it wrote left behind. */
function removeOlder(folder: string, kept: string): void {
  for (const name of fs.readdirSync(folder)) {
    const isOurs = name.startsWith(KEPT) || name.startsWith(`.${KEPT}`);
    if (isOurs && name !== kept) {
      fs.rmSync(path.join(folder, name), { force: true });
    }
  }
}

let codeSeen: string | undefined;

/**
 * A hash of the code the last steps run: this command's own files and the
 * path rules it takes from an adapter. The rest of it is in the packages
 * that every adapter loads, and the entry's own key covers those. Empty
 * when the command's files can't be read, and then no file is kept.
 */
function finishingCode(): string {
  codeSeen ??= readFinishingCode();
  return codeSeen;
}

function readFinishingCode(): string {
  try {
    const own = path.dirname(fileURLToPath(import.meta.url));
    const files = fs
      .readdirSync(own)
      .filter((name) => /\.[jt]s$/.test(name))
      .map((name) => path.join(own, name));
    const hash = computeContentHash(files);
    return hash === ""
      ? ""
      : `${hash}${packageCodeHash("@suss/adapter-typescript/project-files")}`;
  } catch {
    return "";
  }
}
