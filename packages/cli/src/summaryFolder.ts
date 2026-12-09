/**
 * The files in a folder of summaries that are not summaries.
 *
 * `extract` writes a note beside its output when it could not read
 * everything, `<name>.incomplete.json`, a read of the whole project adds
 * `project.incomplete.json`, and a project can keep its `.sussignore` in
 * the same folder. Every command that reads a folder leaves these out of
 * the summaries it reads, and the commands that report on what is
 * missing read the notes through `unreadRecordIn`.
 */

import fs from "node:fs";
import path from "node:path";

import { distinctUnreadParts, unreadPartsOfNote } from "@suss/behavioral-ir";

import { DEFAULT_SUPPRESSIONS_FILENAMES } from "./suppressionsLoader.js";

import type { UnreadRecord } from "@suss/behavioral-ir";

export function isExtractNote(file: string): boolean {
  return file.endsWith(".incomplete.json");
}

/** The summaries files among a folder's entries. */
export function summaryFilesAmong(entries: readonly string[]): string[] {
  return entries.filter(
    (f) =>
      f.endsWith(".json") &&
      !isExtractNote(f) &&
      !DEFAULT_SUPPRESSIONS_FILENAMES.includes(f),
  );
}

/**
 * Every part of the run that was not read, from every note in the
 * folder, each listed once. A note an older suss wrote still reports,
 * and one that is missing or doesn't parse counts as empty, since its
 * job is to warn and a bad one should not stop a run.
 */
export function unreadRecordIn(dir: string): UnreadRecord {
  return unreadRecordOf(dir, fs.readdirSync(dir).filter(isExtractNote));
}

/** The record from the notes among `notes`, which the caller has already listed. */
export function unreadRecordOf(
  dir: string,
  notes: readonly string[],
): UnreadRecord {
  return distinctUnreadParts(
    [...notes].sort().flatMap((note) => unreadPartsOfNote(noteAt(dir, note))),
  );
}

function noteAt(dir: string, note: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, note), "utf8"));
  } catch {
    return null;
  }
}
