/**
 * One walk of the folders below a root: the folders with a manifest of
 * their own, and the files in a format no adapter reads, such as Vue
 * single-file components, counted under the nearest of those folders.
 *
 * A read records the formats under its own folder, and `init` and a
 * read of the whole project use the walk to find projects deeper than
 * init looks. This module stays clear of init, which the extract imports
 * by way of this one otherwise.
 */

import fs from "node:fs";
import path from "node:path";

import { UNREAD_FORMATS } from "@suss/behavioral-ir";

import { isSkippedDirectory } from "./language.js";
import { PROJECT_WALK_DEPTH, TEST_DIRECTORIES } from "./projectSource.js";
import { isProjectIn } from "./projectsBelow.js";

import type { Language } from "./language.js";

/** Files in one format no adapter reads, under one folder. */
export interface FormatCount {
  /** Relative to the root of the walk, "." for the root itself. */
  directory: string;
  /** The extension, such as `.vue`. */
  format: string;
  count: number;
}

export interface FoldersBelow {
  /** Folders below the root with a manifest, relative to it. */
  projects: string[];
  formats: FormatCount[];
}

export const MANIFEST_LANGUAGES: readonly Language[] = [
  "typescript",
  "python",
  "ruby",
];

/** The files that make a folder a project of its own to init. */
const HAS_MANIFEST: Record<Language, (dir: string) => boolean> = {
  typescript: (dir) => fs.existsSync(path.join(dir, "package.json")),
  python: (dir) => isProjectIn(dir, "python"),
  ruby: (dir) => isProjectIn(dir, "ruby"),
};

export const hasManifest = (dir: string, language: Language): boolean =>
  HAS_MANIFEST[language](dir);

/** `owners` are more folders, relative to the root, that count files under them, such as the folders reads were pointed at. */
export function foldersBelow(
  root: string,
  owners: ReadonlySet<string> = new Set(),
): FoldersBelow {
  const walked: Walked = { projects: [], formats: new Map(), owners };
  walk(root, root, ".", 0, walked);
  return {
    projects: walked.projects,
    formats: [...walked.formats].flatMap(([directory, counts]) =>
      [...counts].map(([format, count]) => ({ directory, format, count })),
    ),
  };
}

interface Walked {
  projects: string[];
  /** Counts by format, by the nearest project folder or owner. */
  formats: Map<string, Map<string, number>>;
  owners: ReadonlySet<string>;
}

function walk(
  root: string,
  dir: string,
  owner: string,
  depth: number,
  walked: Walked,
): void {
  if (depth > PROJECT_WALK_DEPTH) {
    return;
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (
        isSkippedDirectory(entry.name) ||
        TEST_DIRECTORIES.has(entry.name) ||
        fs.existsSync(path.join(full, ".git"))
      ) {
        continue;
      }

      const relative = path.relative(root, full);
      const isProject = MANIFEST_LANGUAGES.some((language) =>
        hasManifest(full, language),
      );
      if (isProject) {
        walked.projects.push(relative);
      }
      const owns = isProject || walked.owners.has(relative);
      walk(root, full, owns ? relative : owner, depth + 1, walked);
      continue;
    }

    countFile(full, owner, walked);
  }
}

function countFile(file: string, owner: string, walked: Walked): void {
  const extension = path.extname(file);
  if (UNREAD_FORMATS[extension] === undefined) {
    return;
  }
  const counts = walked.formats.get(owner) ?? new Map<string, number>();
  counts.set(extension, (counts.get(extension) ?? 0) + 1);
  walked.formats.set(owner, counts);
}
