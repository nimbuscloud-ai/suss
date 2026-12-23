/**
 * Lists the folders of a Rails app that the pack looks through beside the
 * run's own files. A folder the system doesn't let suss list is empty
 * here. The run reports it, because it lists the app's folders too.
 */

import fs from "node:fs";
import path from "node:path";

import { SkippedFiles } from "@suss/extractor";

/** What a folder has in it, by name. A folder that isn't there has nothing. */
export function entriesOf(directory: string): fs.Dirent[] {
  return fs.existsSync(directory)
    ? new SkippedFiles(true)
        .entriesIn(directory)
        .sort((a, b) => (a.name < b.name ? -1 : 1))
    : [];
}

/** The files with this ending in a folder, without the ones in folders below it. */
export function filesIn(directory: string, ending: string): string[] {
  return entriesOf(directory)
    .filter((entry) => entry.name.endsWith(ending) && isFile(directory, entry))
    .map((entry) => path.join(directory, entry.name));
}

/** Every `.rb` file in a folder and below it, sorted. */
export function rubyFilesUnder(directory: string): string[] {
  const below = entriesOf(directory)
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => rubyFilesUnder(path.join(directory, entry.name)));
  return [...filesIn(directory, ".rb"), ...below].sort();
}

function isFile(directory: string, entry: fs.Dirent): boolean {
  if (!entry.isSymbolicLink()) {
    return entry.isFile();
  }

  const at = path.join(directory, entry.name);
  return fs.statSync(at, { throwIfNoEntry: false })?.isFile() === true;
}
