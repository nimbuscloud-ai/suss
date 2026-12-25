/**
 * The JavaScript a project's tsconfig doesn't include, for a command to
 * talk about. The adapter reads most of it anyway and decides which. An
 * extract, a check and `init` say what it read and what it left out.
 */

import path from "node:path";

import {
  findNearestTsconfig,
  readTsconfig,
} from "@suss/adapter-typescript/project-files";

import { firstServingFile } from "./libraryUse.js";

import type { TsconfigRead } from "@suss/adapter-typescript/project-files";
import type { JavaScriptLeftOut, JavaScriptRead } from "@suss/behavioral-ir";
import type { NamedPack } from "./libraryUse.js";

/** Each is null when there are no such files. */
export interface JavaScriptOutsideTsconfig {
  javascriptRead: JavaScriptRead | null;
  javascriptLeftOut: JavaScriptLeftOut | null;
}

export const NO_JAVASCRIPT_OUTSIDE: JavaScriptOutsideTsconfig = {
  javascriptRead: null,
  javascriptLeftOut: null,
};

/**
 * What the run through a tsconfig read and left out, with its paths written
 * by `spell`. `packs` are the ones the folder is read with, to tell whether
 * a file left out serves requests.
 */
export function javascriptOutsideOf(
  { javascriptOutside: { read, leftOut } }: TsconfigRead,
  spell: (file: string) => string,
  packs: readonly NamedPack[],
): JavaScriptOutsideTsconfig {
  const spelled = <T extends JavaScriptRead>(files: T): T => ({
    ...files,
    tsconfig: spell(files.tsconfig),
    example: spell(files.example),
    ...(files.built === undefined
      ? {}
      : { built: { ...files.built, example: spell(files.built.example) } }),
  });
  const serving =
    leftOut === null
      ? null
      : firstServingFile(leftOut.files, "typescript", packs);
  return {
    javascriptRead: read === null ? null : spelled(read.summary),
    javascriptLeftOut:
      leftOut === null
        ? null
        : {
            ...spelled(leftOut.summary),
            ...(serving === null
              ? {}
              : { serves: { ...serving, file: spell(serving.file) } }),
          },
  };
}

const READ_LINE =
  /^suss (?:reads [\d,]+ JavaScript files? that |leaves out [\d,]+ more JavaScript files?, )/;

/** What an extract printed about JavaScript it read, for a command that keeps the rest of the output to itself. */
export function javascriptReadLinesIn(output: string): string {
  return output
    .split("\n")
    .filter((line) => READ_LINE.test(line))
    .join("\n");
}

/** The same for an extract of `root` given no tsconfig, through the one it finds, with paths relative to `root`. */
export function javascriptOutsideAt(
  root: string,
  packs: readonly NamedPack[] = [],
): JavaScriptOutsideTsconfig {
  const tsconfig = findNearestTsconfig(root);
  return tsconfig === null
    ? NO_JAVASCRIPT_OUTSIDE
    : javascriptOutsideOf(
        readTsconfig(tsconfig, root),
        (file) => path.relative(root, file),
        packs,
      );
}
