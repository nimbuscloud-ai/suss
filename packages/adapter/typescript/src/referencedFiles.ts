/**
 * referencedFiles.ts: the project files a file references directly.
 *
 * The per-file cache invalidates a file's summaries when a file they
 * depend on changes. The file's own imports cover the types and
 * helpers it uses one hop away; reads that go further arrive through
 * recorded mechanisms (the resolution store's walks, the reachable
 * closure, unit claims), so the dependency set stays close to what a
 * walk can see rather than the whole import closure. A shape records
 * the files its types are declared in.
 */

import { programImportsOf } from "./bootstrap/programImports.js";

import type { SourceFile } from "ts-morph";

export interface ReferenceIndex {
  /** The directly referenced project files, one hop only. */
  directOf(filePath: string): ReadonlySet<string>;
}

/**
 * Project files only: a package's change comes in through the key. The
 * compiler's own list leaves out a `require` in a TypeScript file.
 */
export function createReferenceIndex(
  sourceFiles: ReadonlyArray<SourceFile>,
): ReferenceIndex {
  const byPath = new Map(
    sourceFiles
      .filter((one) => !one.isInNodeModules() && !one.isDeclarationFile())
      .map((one) => [one.getFilePath() as string, one] as const),
  );
  const direct = new Map(
    [...byPath].map(([filePath, sourceFile]) => {
      const { files } = programImportsOf(sourceFile.getProject(), filePath);
      return [filePath, new Set(files.filter((one) => byPath.has(one)))];
    }),
  );

  const none: ReadonlySet<string> = new Set();
  return {
    directOf(filePath: string): ReadonlySet<string> {
      return direct.get(filePath) ?? none;
    },
  };
}
