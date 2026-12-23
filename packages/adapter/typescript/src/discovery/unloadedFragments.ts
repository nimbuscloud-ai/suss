/**
 * Finds the source files that could define a GraphQL fragment and that the
 * run didn't load. The packs and `--dir` decide what a run loads, while a
 * build with code generation takes a fragment from any file of the project.
 *
 * The files are parsed in a project of their own. The search starts in the
 * middle of a run, and adding them to the run's project there would make the
 * compiler build its program again. A name imported from another file leads
 * nowhere in that project, so a fragment that interpolates a string from
 * another file is read without the string.
 */

import { Project, type SourceFile } from "ts-morph";

import { readFileText } from "../bootstrap/lazyProjectInit.js";
import { couldDefineFragment } from "../fragmentText.js";
import { isOwnSourcePath, listedFilesOf } from "../listedFiles.js";

/** Opens every listed file that isn't in `loaded`, so a run should ask once and only when a query needs it. */
export function unloadedFragmentSources(
  project: Project,
  loaded: ReadonlySet<string>,
): SourceFile[] {
  const apart = new Project({
    useInMemoryFileSystem: true,
    skipLoadingLibFiles: true,
    compilerOptions: { allowJs: true, noLib: true, noResolve: true },
  });
  for (const file of listedFilesOf(project).files) {
    if (loaded.has(file) || !isOwnSourcePath(file)) {
      continue;
    }

    const text = readFileText(project, file);
    if (text !== null && couldDefineFragment(text)) {
      apart.createSourceFile(file, text);
    }
  }
  return apart.getSourceFiles();
}
