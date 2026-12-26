/**
 * The files a loop loads from a folder that the run doesn't read, because
 * the tsconfig doesn't include them. The app runs them anyway, so what they
 * serve is missing from the summaries, and the run has to say so.
 *
 * Tests aren't counted. A loop over a folder in the source seems to load
 * the test files beside the routes, and the compiled app doesn't have them.
 */

import { Node } from "ts-morph";

import { isTestFileIn } from "@suss/behavioral-ir/files";
import { commonDirectoryOf } from "@suss/extractor";

import { folderLoadsIn } from "./folderLoads.js";

import type { LoadedFilesLeftOut } from "@suss/behavioral-ir";
import type { SourceFile } from "ts-morph";
import type { FolderLoads } from "./folderLoads.js";

export function loadedFilesLeftOutOf(
  sourceFiles: readonly SourceFile[],
  { read, tsconfig }: { read: ReadonlySet<string>; tsconfig: string },
): LoadedFilesLeftOut[] {
  return sourceFiles.flatMap((sourceFile) => {
    const loads = folderLoadsIn(sourceFile);
    const project = sourceFile.getProject();
    const file: string = sourceFile.getFilePath();
    if (loads === null || isTestFileIn(project, file)) {
      return [];
    }

    const byFolder = new Map<string, Set<string>>();
    for (const files of loadedInLoops(loads)) {
      const leftOut = files.filter(
        (one) => !read.has(one) && !isTestFileIn(project, one),
      );
      const folder = commonDirectoryOf(leftOut);
      if (folder !== undefined) {
        const known = byFolder.get(folder) ?? new Set();
        byFolder.set(folder, new Set([...known, ...leftOut]));
      }
    }
    return [...byFolder].flatMap(([folder, leftOut]) => {
      const [example] = [...leftOut].sort();
      return example === undefined
        ? []
        : [{ file, folder, count: leftOut.size, example, tsconfig }];
    });
  });
}

/** The files of each load that a loop runs. A path worked out once, outside any loop, isn't a folder's file. */
function loadedInLoops({ byNode, times }: FolderLoads): string[][] {
  return [...byNode]
    .filter(
      ([node]) =>
        !Node.isCallExpression(node) ||
        times.of(node).some((given) => given.size > 0),
    )
    .map(([, files]) => files.map(({ file }) => file));
}
