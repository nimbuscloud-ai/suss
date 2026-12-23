import type { Project } from "ts-morph";

export interface ListedFiles {
  /** The tsconfig's folder, or the one suss was pointed at when there's no tsconfig. */
  folder?: string;
  files: readonly string[];
}

const listedByProject = new WeakMap<Project, ListedFiles>();

/** Keeps what the run was asked to read, for `listedFilesOf`. */
export function noteListedFiles(project: Project, listed: ListedFiles): void {
  listedByProject.set(project, listed);
}

/**
 * Every file the run was asked to read, loaded or not. The packs decide which
 * of them a run loads, so code that looks for something anywhere in the
 * project starts from this list. It's empty for a project the caller made.
 */
export function listedFilesOf(project: Project): ListedFiles {
  return listedByProject.get(project) ?? { files: [] };
}

/**
 * Whether a file is code of the project itself: no declaration file, and not
 * in an installed package. Told from the path, since the file may not be loaded.
 */
export function isOwnSourcePath(file: string): boolean {
  return !/\.d\.[cm]?ts$/.test(file) && !file.includes("/node_modules/");
}
