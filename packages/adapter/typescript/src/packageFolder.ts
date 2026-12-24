/**
 * Which package a file belongs to: the nearest folder at or above it with a
 * package.json. The file doesn't need a name in it, so a folder whose
 * package.json only sets `type` counts as a package too.
 *
 * Each folder looked in is noted for the cache, because a package.json that
 * appears or goes away there changes the result while every source file stays
 * the same.
 */

import path from "node:path";

import { createProgramMemo } from "./programMemo.js";
import { runReadsOf } from "./runReads.js";

import type { Project } from "ts-morph";

const foldersByProject = createProgramMemo<
  Project,
  Map<string, string | null>
>();

/** Null for a file with no package.json above it. */
export function packageFolderOf(project: Project, file: string): string | null {
  const known =
    foldersByProject.get(project, project) ?? new Map<string, string | null>();
  foldersByProject.set(project, project, known);

  const passed: string[] = [];
  let folder: string | null = path.dirname(file);
  while (folder !== null && !known.has(folder)) {
    if (hasPackageJson(project, folder)) {
      known.set(folder, folder);
      break;
    }
    passed.push(folder);
    folder = folderAbove(folder);
  }
  const found = folder === null ? null : (known.get(folder) ?? null);
  for (const one of passed) {
    known.set(one, found);
  }
  return found;
}

function folderAbove(folder: string): string | null {
  const above = path.dirname(folder);
  return above === folder ? null : above;
}

function hasPackageJson(project: Project, folder: string): boolean {
  return runReadsOf(project)
    .list(path.join(folder, "*package.json"))
    .some((entry) => path.basename(entry.path) === "package.json");
}
