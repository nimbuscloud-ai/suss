import type { Project } from "ts-morph";

const listedByProject = new WeakMap<Project, readonly string[]>();

/** Keeps what the run's tsconfig lists, for `listedFilesOf`. */
export function noteListedFiles(
  project: Project,
  files: readonly string[],
): void {
  listedByProject.set(project, files);
}

/**
 * Every file the run's tsconfig lists, loaded or not. The packs decide which
 * of them a run loads, so code that looks for something anywhere in the
 * project starts from this list. It's empty for a project the caller made.
 */
export function listedFilesOf(project: Project): readonly string[] {
  return listedByProject.get(project) ?? [];
}

/**
 * Whether a file is code of the project itself: no declaration file, and not
 * in an installed package. Told from the path, since the file may not be loaded.
 */
export function isOwnSourcePath(file: string): boolean {
  return !/\.d\.[cm]?ts$/.test(file) && !file.includes("/node_modules/");
}
