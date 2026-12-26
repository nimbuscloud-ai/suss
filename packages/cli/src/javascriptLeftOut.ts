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
import { isJavaScriptReadLine } from "@suss/behavioral-ir";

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
  const serving =
    leftOut === null
      ? null
      : firstServingFile(leftOut.files, "typescript", packs);
  return {
    javascriptRead: read === null ? null : readWith(read.summary, spell),
    javascriptLeftOut:
      leftOut === null
        ? null
        : {
            ...leftOut.summary,
            tsconfig: spell(leftOut.summary.tsconfig),
            example: spell(leftOut.summary.example),
            ...(serving === null
              ? {}
              : { serves: { ...serving, file: spell(serving.file) } }),
          },
  };
}

function readWith(
  { builtFiles, ...read }: JavaScriptRead,
  spell: (file: string) => string,
): JavaScriptRead {
  return {
    ...read,
    tsconfig: spell(read.tsconfig),
    example: spell(read.example),
    ...(builtFiles === undefined
      ? {}
      : { builtFiles: { ...builtFiles, example: spell(builtFiles.example) } }),
  };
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

/** What an extract printed about JavaScript it read, for a command that keeps the rest of the output to itself. */
export function javascriptReadLinesIn(output: string): string {
  return output.split("\n").filter(isJavaScriptReadLine).join("\n");
}
