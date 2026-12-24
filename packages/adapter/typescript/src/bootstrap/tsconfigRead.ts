/**
 * A tsconfig's include set and options, together with those of the
 * tsconfigs it references.
 */

import { compiler } from "./compiler.js";
import { readTsconfigFile } from "./tsconfigFile.js";

import type { TsconfigProblem } from "@suss/extractor";
import type { ts } from "ts-morph";
import type { RefusedFolders } from "./refusedFolders.js";

/** The files and compiler options of a project, read once for a run. */
export interface ProjectRead {
  fileNames: string[];
  options: ts.CompilerOptions;
  /** Folders the list goes through and couldn't look into, so their files aren't in it. */
  refusedFolders: RefusedFolders;
}

/** A tsconfig's include set and options, and those of the tsconfigs it references. */
export interface TsconfigRead extends ProjectRead {
  /** Where it and the tsconfigs it references write compiled code. */
  outputDirectories: string[];
  /** Errors TypeScript reported reading it and the tsconfigs it references. */
  problems: TsconfigProblem[];
  /** The tsconfig, the ones it references, and every config those extend, a missing one included. */
  configFiles: string[];
}

/** Reads no source, so a cache hit never pays for the bootstrap. */
export function readTsconfigFileList(tsConfigFilePath: string): string[] {
  return parseTsconfig(tsConfigFilePath).fileNames;
}

/**
 * The include set and the options, from one walk of the directories. It
 * doesn't read any source, so a run the cache serves can still say what
 * TypeScript could not read and what the tsconfig leaves out.
 */
export function readTsconfig(tsConfigFilePath: string): TsconfigRead {
  return parseTsconfig(tsConfigFilePath);
}

/**
 * A solution-style tsconfig lists no files of its own and points at
 * `tsconfig.app.json` and `tsconfig.spec.json` under `references`, so
 * the file list is the union of what those list.
 */
function parseTsconfig(
  tsConfigFilePath: string,
  seen: Set<string> = new Set(),
): TsconfigRead {
  seen.add(tsConfigFilePath);
  const { parsed, problems, refusedFolders, configFiles } =
    readTsconfigFile(tsConfigFilePath);
  if (parsed === null) {
    return {
      fileNames: [],
      options: {},
      outputDirectories: [],
      problems,
      refusedFolders,
      configFiles,
    };
  }

  const { outDir } = parsed.options;
  const outputDirectories = outDir === undefined ? [] : [outDir];
  if (parsed.fileNames.length > 0) {
    return {
      fileNames: parsed.fileNames,
      options: parsed.options,
      outputDirectories,
      problems,
      refusedFolders,
      configFiles,
    };
  }
  const referenced = (parsed.projectReferences ?? [])
    .map((reference) => compiler().resolveProjectReferencePath(reference))
    .filter((referencePath) => !seen.has(referencePath))
    .map((referencePath) => parseTsconfig(referencePath, seen));
  const fileNames = [
    ...new Set(referenced.flatMap((reference) => reference.fileNames)),
  ];
  return {
    fileNames,
    options: admittingReferencedJavaScript(parsed.options, referenced),
    outputDirectories: [
      ...outputDirectories,
      ...referenced.flatMap((reference) => reference.outputDirectories),
    ],
    problems: [
      ...problems,
      ...referenced.flatMap((reference) => reference.problems),
    ],
    refusedFolders: new Map([
      ...refusedFolders,
      ...referenced.flatMap((reference) => [...reference.refusedFolders]),
    ]),
    configFiles: [
      ...configFiles,
      ...referenced.flatMap((reference) => reference.configFiles),
    ],
  };
}

/**
 * A solution-style tsconfig usually sets no options of its own, while the
 * references it lists do. A program built with the solution's options
 * would leave out the JavaScript files a reference allows, and the checker
 * throws on a file the program left out, so JavaScript is allowed when
 * any reference allows it.
 */
function admittingReferencedJavaScript(
  options: ts.CompilerOptions,
  referenced: ReadonlyArray<TsconfigRead>,
): ts.CompilerOptions {
  const allowed = referenced.some(
    (reference) =>
      reference.options.allowJs ?? reference.options.checkJs ?? false,
  );
  return allowed ? { ...options, allowJs: true } : options;
}
