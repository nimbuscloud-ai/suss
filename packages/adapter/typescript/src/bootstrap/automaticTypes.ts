/**
 * Sets the list of a project's automatic type packages before the first
 * program is built, read from disk the way TypeScript reads it.
 *
 * Left to TypeScript, the list is read through ts-morph's file system,
 * which can report a missing `node_modules/@types` as present once a file
 * there was asked for. Listing it then throws on every program build. The
 * README in this folder has the details.
 */

import path from "node:path";

import { type Project, ts } from "ts-morph";

/** The projects that take every `@types` package, since nothing chose some of them. */
const takeEvery = new WeakSet<Project>();

/** The folder of each project that has no tsconfig. */
const folders = new WeakMap<Project, string>();

/** `directory` is the folder of a project with no tsconfig, where TypeScript would look from the folder the process runs in. */
export function pinAutomaticTypes(project: Project, directory?: string): void {
  if (directory !== undefined) {
    folders.set(project, directory);
    const roots = ts.getEffectiveTypeRoots(
      {},
      { getCurrentDirectory: () => directory },
    );
    // Projects share the parsed libraries when their options are the same,
    // and the folders that don't exist would make every project's differ.
    project.compilerOptions.set({
      typeRoots: (roots ?? []).filter((root) => ts.sys.directoryExists(root)),
    });
  }

  const options = project.getCompilerOptions();
  if (options.types !== undefined) {
    return;
  }

  takeEvery.add(project);
  project.compilerOptions.set({
    types: ts.getAutomaticTypeDirectiveNames(options, ts.sys),
  });
}

/** The folder the compiler looks for them from, and whether installing any `@types` package adds it to the project. */
export function automaticTypesOf(project: Project): {
  from: string;
  takesEvery: boolean;
} {
  const { configFilePath } = project.getCompilerOptions();
  const besideTsconfig =
    typeof configFilePath === "string" ? path.dirname(configFilePath) : null;
  return {
    from: folders.get(project) ?? besideTsconfig ?? process.cwd(),
    takesEvery: takeEvery.has(project),
  };
}
