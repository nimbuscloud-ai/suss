/**
 * packageLookups.ts: the installed packages a run's files ask for.
 *
 * The cache looks for the same packages on the next run, so one missing
 * here leaves an old type in a summary after an install. The program has
 * every file whose types can matter, the declarations of installed
 * packages included. What each of those imports is listed whether or not
 * it was found, since a package nobody has installed yet can be next time.
 */

import path from "node:path";

import {
  earliestFileTime,
  packageNameIn,
  packagesFound,
} from "@suss/extractor";

import { takesEveryTypesPackage } from "./automaticTypes.js";

import type { PackageLookups } from "@suss/extractor";
import type { Project, ts } from "ts-morph";

const NODE_MODULES = "/node_modules/";

/** What the compiler keeps on every file of a program and leaves out of its type. */
type ProgramFile = ts.SourceFile & {
  imports?: readonly ts.StringLiteralLike[];
};

export function packageLookupsIn(project: Project): PackageLookups {
  const from = new Set<string>();
  const names = new Set<string>();
  for (const file of filesRead(project)) {
    const installed = file.fileName.lastIndexOf(NODE_MODULES);
    const asked = [...specifiersIn(file)].filter(isPackage);
    if (installed !== -1) {
      const inPackages = file.fileName.slice(installed + NODE_MODULES.length);
      names.add(packageNameIn(inPackages));
    } else if (asked.length > 0) {
      from.add(path.dirname(file.fileName));
    }
    for (const specifier of asked) {
      names.add(packageNameIn(specifier));
    }
  }
  // The compiler adds these to every file, and looks from the tsconfig.
  const { types = [], configFilePath } = project.getCompilerOptions();
  from.add(
    typeof configFilePath === "string"
      ? path.dirname(configFilePath)
      : process.cwd(),
  );
  for (const name of types.filter(isPackage)) {
    names.add(packageNameIn(name));
  }
  if (takesEveryTypesPackage(project)) {
    names.add("@types/*");
  }
  return { from: [...from].sort(), names: [...names].sort() };
}

/** A project nobody loaded a file into has read nothing, and asking for its program would read every `@types` package. */
function filesRead(project: Project): readonly ProgramFile[] {
  return project.getSourceFiles().length === 0
    ? []
    : project.getProgram().compilerObject.getSourceFiles();
}

/** What a kept project's packages were last compared with. */
export interface PackagesSeen {
  readonly lookups: string;
  readonly hash: string;
  readonly checkedAt: number;
}

/**
 * What the project's packages are now, and whether an install since the
 * last check changed one. An edit can ask for other packages than before.
 * Then the hashes can't be compared, and the time of the change decides.
 */
export function checkPackages(
  project: Project,
  before: PackagesSeen | null,
  madeAt: number,
): { seen: PackagesSeen; changed: boolean } {
  const checkedAt = earliestFileTime();
  const asked = packageLookupsIn(project);
  const lookups = JSON.stringify(asked);
  const { hash, changedAt } = packagesFound(asked);
  return {
    seen: { lookups, hash, checkedAt },
    changed:
      before?.lookups === lookups
        ? before.hash !== hash
        : changedAt >= (before?.checkedAt ?? madeAt),
  };
}

const REQUIRED = /\brequire\(\s*["'`]([^"'`]+)["'`]/g;

function* specifiersIn(file: ProgramFile): Iterable<string> {
  for (const literal of file.imports ?? []) {
    yield literal.text;
  }
  for (const { fileName } of file.typeReferenceDirectives) {
    yield fileName;
  }
  // The compiler lists a `require` only for JavaScript. A match in a
  // comment or a string costs one more name to look for.
  if (!file.isDeclarationFile) {
    for (const [, specifier = ""] of file.text.matchAll(REQUIRED)) {
      yield specifier;
    }
  }
}

function isPackage(specifier: string): boolean {
  return !/^(\.|\/|node:|[A-Za-z]:)/.test(specifier) && specifier !== "";
}
