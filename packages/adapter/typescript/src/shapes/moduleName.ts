/**
 * How the text of a type spells a module, as in
 * `typeof import("@shop/orders/src/routes")`.
 *
 * The checker writes the module's absolute path there, which has the
 * user's folder in it. This spells the module by its package's name and
 * its place in that package, so every checkout gets the same text and two
 * packages with the same `src/index` stay apart. A package linked from
 * another checkout, as `check --base` links them, also keeps its name.
 */

import path from "node:path";

import {
  defaultProjectRoot,
  namedPackageDirAbove,
  packageNameAt,
  pathInProject,
} from "@suss/behavioral-ir/files";

const NODE_MODULES = "/node_modules/";

export interface ModuleName {
  readonly name: string;
  /** The package.json the name was read from, when it's one of the project's. */
  readonly manifest: string | null;
}

/** `module` is what the checker wrote: a path with no extension, or the name in a `declare module`. */
export function moduleNameOf(module: string): ModuleName {
  const inPackages = placeInNodeModules(module);
  if (inPackages !== null || !path.isAbsolute(module)) {
    return { name: inPackages ?? module, manifest: null };
  }
  const packageDir = namedPackageDirAbove(path.dirname(module));
  return packageDir === null
    ? {
        name: pathInProject(module, defaultProjectRoot(module)),
        manifest: null,
      }
    : {
        name: `${packageNameAt(packageDir)}/${pathInProject(module, packageDir)}`,
        manifest: path.join(packageDir, "package.json"),
      };
}

/** An installed file's path from inside `node_modules`, or null for any other file. */
export function placeInNodeModules(file: string): string | null {
  const installed = file.lastIndexOf(NODE_MODULES);
  return installed === -1 ? null : file.slice(installed + NODE_MODULES.length);
}
