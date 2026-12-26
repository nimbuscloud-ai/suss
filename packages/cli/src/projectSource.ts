/**
 * Which files are a project's own source, as `suss init` judges it when
 * it looks for a call to a library the language ships, such as fetch.
 * A call in a build script, a config file or a test does not count.
 *
 * For TypeScript and JavaScript, a file counts when an extract would read
 * it, through the project's own tsconfig or the nearest one above it.
 * Without a tsconfig, as in a Rails app's `app/javascript`, and in every
 * other language, any file in the project counts.
 */

import fs from "node:fs";
import path from "node:path";

import {
  findNearestTsconfig,
  readTsconfigFileList,
} from "@suss/adapter-typescript/project-files";
import { isSameOrUnder } from "@suss/behavioral-ir/files";
import { filesOfOneProject, isProjectSourcePath } from "@suss/extractor";

import { languageOfFile, projectFileNames } from "./language.js";
import { readsProjectsBelow } from "./projectsBelow.js";

import type { Language } from "./language.js";

export { PROJECT_WALK_DEPTH, TEST_DIRECTORIES } from "@suss/extractor";

/** The first `bytes` of a file as text, or "" when it cannot be read. */
export function headOf(file: string, bytes: number): string {
  let handle: number | undefined;
  try {
    handle = fs.openSync(file, "r");
    const buffer = Buffer.alloc(bytes);
    const read = fs.readSync(handle, buffer, 0, bytes, 0);
    return buffer.subarray(0, read).toString("utf8");
  } catch {
    return "";
  } finally {
    if (handle !== undefined) {
      fs.closeSync(handle);
    }
  }
}
/** How many files a search of the project's text looks at before it gives up. */
export const MATCH_FILES = 5000;
/** A file this large is a bundle or generated code, not something the project wrote. */
const MATCH_FILE_BYTES = 512 * 1024;

/**
 * The first of the project's own source files in `language` whose text
 * matches `pattern`, relative to `root`, or null when none does.
 */
export function firstSourceMatching(
  root: string,
  language: Language,
  pattern: RegExp,
): string | null {
  let budget = MATCH_FILES;
  for (const file of projectSourceFiles(root, language)) {
    if (budget <= 0) {
      return null;
    }

    budget -= 1;
    if (pattern.test(sourceText(file))) {
      return path.relative(root, file);
    }
  }
  return null;
}

/** Whether the project has any source file of its own in `language`. */
export function hasProjectSource(root: string, language: Language): boolean {
  return !projectSourceFiles(root, language).next().done;
}

/** The project's own source files in `language`, as absolute paths. */
export function* projectSourceFiles(
  root: string,
  language: Language,
): Generator<string> {
  const candidates =
    language === "typescript"
      ? typescriptCandidates(root)
      : filesOfProject(root, language);
  for (const file of candidates) {
    if (
      isSameOrUnder(file, root) &&
      languageOfFile(file) === language &&
      isProjectSourcePath(path.relative(root, file))
    ) {
      yield file;
    }
  }
}

/**
 * Whether an extract of `root` in `language` would have a file to read.
 * A folder with no tsconfig of its own is read through the nearest one
 * above it, and that one may include nothing in the folder.
 */
export function extractReadsAnything(
  root: string,
  language: Language,
): boolean {
  const candidates =
    language === "typescript"
      ? typescriptCandidates(root)
      : filesOfProject(root, language);
  for (const file of candidates) {
    if (isSameOrUnder(file, root) && languageOfFile(file) === language) {
      return true;
    }
  }
  return false;
}

/** Whether one of a tsconfig's files is in `folder`. An extract of a folder reads only those. */
export function hasFileIn(files: readonly string[], folder: string): boolean {
  return files.some((file) => isSameOrUnder(path.resolve(file), folder));
}

/** Why an extract of `folder` through a tsconfig without a file there doesn't read anything, as a clause that follows "because". */
export function whyFolderIsLeftOut(folder: string, tsconfig: string): string {
  return `an extract here reads through ${path.relative(folder, tsconfig)}, which doesn't include any file in this folder`;
}

/**
 * The megabytes of source an extract of `root` loads. Files outside
 * `root` that the tsconfig includes count, since they take memory too.
 * Files that only an import reaches are left out.
 */
export function extractSourceMb(
  root: string,
  language: Language,
  tsconfig?: string,
): number {
  const candidates =
    language === "typescript"
      ? typescriptCandidates(root, tsconfig)
      : filesOfProject(root, language);
  let bytes = 0;
  for (const file of candidates) {
    if (languageOfFile(file) === language) {
      bytes += fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    }
  }
  return bytes / (1024 * 1024);
}

/** The files an extract of `root` walks, before it keeps the ones under `root`. */
function typescriptCandidates(
  root: string,
  tsconfig: string | null = findNearestTsconfig(root),
): Iterable<string> {
  if (tsconfig !== null) {
    return readTsconfigFileList(tsconfig, root);
  }
  return filesOfProject(root, "typescript");
}

/** Every file on disk in the project at `root`, whatever its tsconfig includes. It stops at a project of its own below `root`, unless a read takes that in too, as it does for a Go module. */
function filesOfProject(root: string, language: Language): Iterable<string> {
  const otherProjects = readsProjectsBelow(language)
    ? []
    : projectFileNames(language);
  return filesOfOneProject(root, otherProjects);
}

/** The text of a source file, or "" for a bundle and for a file that can't be read. */
export function sourceText(file: string): string {
  try {
    return fs.statSync(file).size > MATCH_FILE_BYTES
      ? ""
      : fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}
