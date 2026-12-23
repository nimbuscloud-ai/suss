/**
 * neededFiles.ts: the files a run can need that the compiler wouldn't load.
 *
 * ts-morph throws away its program and type checker when a file joins the
 * project, so a project loads these before the first program is built.
 *
 * The compiler loads the types of each package a file imports. It leaves
 * out a package that only ships JavaScript, and one that a TypeScript file
 * loads with `require`. The facts read both when a call leads there. A
 * sibling package gives the compiler its built declarations, and suss goes
 * on from those to the source.
 */

import path from "node:path";

import { namedPackageDirAbove } from "@suss/behavioral-ir/files";

import { builtEntriesOf } from "../packageExports.js";
import { nodeLoadsItsOwn } from "../walk/nodeOwnModules.js";
import { checkerReads, isJavaScript } from "./sourceFileLookup.js";

import type { Project } from "ts-morph";

/**
 * Whether the project has to load the file that an import in one of its
 * own files leads to. `listed` says whether the compiler counts it as an
 * import, which it doesn't for a `require` in a TypeScript file.
 *
 * Don't ask about an import in an installed file. One untyped package
 * would then bring in all of its files.
 */
export function projectLoads(
  project: Project,
  {
    specifier,
    resolved,
    listed,
  }: { specifier: string; resolved: string; listed: boolean },
): boolean {
  if (!isInstalled(resolved)) {
    return true;
  }
  return (
    !nodeLoadsItsOwn(specifier, resolved) &&
    checkerReads(project, resolved) &&
    (isJavaScript(resolved) || !listed)
  );
}

/**
 * The source of the package a declaration file is in, when the package
 * publishes built files. Those come too, since an export there says which
 * source declaration is meant.
 */
export function sourceBehind(filePath: string): string[] {
  if (!/\.d\.[cm]?ts$/.test(filePath) || isInstalled(filePath)) {
    return [];
  }

  const packageDir = namedPackageDirAbove(path.dirname(filePath));
  return packageDir === null
    ? []
    : builtEntriesOf(packageDir).flatMap((one) => [
        one.publishedFile,
        one.sourceFile,
      ]);
}

export function isInstalled(filePath: string): boolean {
  return filePath.includes("/node_modules/");
}
