/**
 * Which programs of a run each file is built into. Every `main` package
 * is a program, and it is built from the packages its imports lead to.
 * Two programs share a package's code and none of its state, so
 * each has its own copy of net/http's default ServeMux.
 *
 * A file with `//go:build ignore` is run by its own name, `go run
 * gen.go`, so it is a program by itself. Test code is in none.
 */

import path from "node:path";

import { resolveImport } from "./modules.js";

import type { GoParsedFile } from "./facts/modules.js";
import type { GoModule } from "./modules.js";

export interface Programs {
  /** Every program, in the order its first file was read: a folder, or a file run by its own name. */
  readonly all: readonly string[];
  /** The programs a file is built into. */
  readonly of: (file: string) => ReadonlySet<string>;
  /** Whether a program in another project can be built with a file: its package can be imported, or one that can be imports it. */
  readonly isReachedOutside: (file: string) => boolean;
}

const NONE: ReadonlySet<string> = new Set();

export function programsIn(files: readonly GoParsedFile[]): Programs {
  const production = files.filter((file) => file.testCode === null);
  const folders = new Map<string, GoParsedFile[]>();
  const starts = new Map<string, GoParsedFile[]>();
  for (const file of production) {
    const isMain = file.packageName === "main";
    const isAlone = isRunByName(file);
    if (isMain) {
      const program = isAlone ? file.path : file.packageDir;
      starts.set(program, [...(starts.get(program) ?? []), file]);
    }
    if (!isMain && !isAlone) {
      const { packageDir } = file;
      folders.set(packageDir, [...(folders.get(packageDir) ?? []), file]);
    }
  }
  const folderOf = foldersImported(production);
  const foldersOf = new Map(
    production.map(({ path: file, imports, module }) => [
      file,
      new Set(imports.map((one) => folderOf(one.path, module))),
    ]),
  );
  /** The files a build of these ones contains. */
  const builtFrom = (first: readonly GoParsedFile[]): Set<string> => {
    const built = new Set(first.map((file) => file.path));
    const entered = new Set<string | null>();
    const pending = [...first];
    for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
      for (const folder of foldersOf.get(file.path) ?? []) {
        if (entered.has(folder)) {
          continue;
        }
        entered.add(folder);
        const more = folders.get(folder ?? "") ?? [];
        for (const { path: added } of more) {
          built.add(added);
        }
        pending.push(...more);
      }
    }
    return built;
  };
  const programs = new Map<string, Set<string>>();
  for (const [program, first] of starts) {
    for (const file of builtFrom(first)) {
      programs.set(file, (programs.get(file) ?? new Set()).add(program));
    }
  }
  const outside = builtFrom([...folders.values()].flat().filter(isImportable));
  return {
    all: [...starts.keys()],
    of: (file) => programs.get(file) ?? NONE,
    isReachedOutside: (file) => outside.has(file),
  };
}

/** Whether code outside the project may import a file's package, which Go forbids for one under `internal`. */
function isImportable({ module, packageDir }: GoParsedFile): boolean {
  return (
    module === null ||
    !importPathOf(module, packageDir).split("/").includes("internal")
  );
}

/** The folder each import leads to, or null for a package outside the run. */
function foldersImported(
  files: readonly GoParsedFile[],
): (path: string, from: GoModule | null) => string | null {
  const modules = [...new Set(files.flatMap(({ module }) => module ?? []))];
  // Modules a go.work file joins import one another with nothing in go.mod.
  const byPath = new Map(
    files.flatMap(({ module, packageDir }) =>
      module === null ? [] : [[importPathOf(module, packageDir), packageDir]],
    ),
  );
  return (importPath, from) => {
    const target = resolveImport(importPath, from, {
      modules,
      workspace: null,
    });
    return target.kind === "local"
      ? target.dir
      : (byPath.get(importPath) ?? null);
  };
}

function importPathOf(module: GoModule, folder: string): string {
  const below = path.relative(module.root, folder).split(path.sep).join("/");
  return below === "" ? module.path : `${module.path}/${below}`;
}

/** Whether a file's build constraint leaves it out of every build, as `ignore` does by convention. */
function isRunByName({ root }: GoParsedFile): boolean {
  const clause = root.namedChildren.findIndex(
    (child) => child?.type === "package_clause",
  );
  return root.namedChildren
    .slice(0, Math.max(clause, 0))
    .some((child) => /^\/\/\s*(go:build|\+build) ignore\b/.test(child.text));
}
