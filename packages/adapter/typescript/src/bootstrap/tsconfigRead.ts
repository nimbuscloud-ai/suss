/**
 * A tsconfig's include set and options, together with those of the
 * tsconfigs it references.
 */

import path from "node:path";

import { isSameOrUnder } from "@suss/behavioral-ir/files";

import { compiler } from "./compiler.js";
import { javascriptOutside } from "./javascriptLeftOut.js";
import { excludedBy } from "./refusedFolders.js";
import { readTsconfigFile } from "./tsconfigFile.js";

import type { TsconfigProblem } from "@suss/extractor";
import type { ts } from "ts-morph";
import type { JavaScriptOutside } from "./javascriptLeftOut.js";
import type { RefusedFolders } from "./refusedFolders.js";

/** The files and compiler options of a project, read once for a run. */
export interface ProjectRead {
  fileNames: string[];
  options: ts.CompilerOptions;
  /** Folders the list goes through and couldn't look into, so their files aren't in it. */
  refusedFolders: RefusedFolders;
}

/** A tsconfig's include set and options, and those of the tsconfigs it references. */
interface IncludeSet extends ProjectRead {
  /** Where it and the tsconfigs it references write compiled code. */
  outputDirectories: string[];
  /** Errors TypeScript reported reading it and the tsconfigs it references. */
  problems: TsconfigProblem[];
  /** The tsconfig, the ones it references, and every config those extend, a missing one included. */
  configFiles: string[];
  /** The patterns of its own `exclude`. */
  excludes: readonly string[];
  /** False when TypeScript couldn't read it as JSON. */
  wasRead: boolean;
}

/**
 * What a run reads of a folder through a tsconfig, with the JavaScript it
 * reads although the tsconfig doesn't include it. The folder's
 * package.json is one of the `configFiles`.
 */
export interface TsconfigRead extends IncludeSet {
  javascriptOutside: JavaScriptOutside;
}

/** What the tsconfig includes, without a look at the JavaScript next to it. A run given its files by name needs no more. */
export function readIncludeSet(tsConfigFilePath: string): IncludeSet {
  return parseTsconfig(tsConfigFilePath);
}

/** Doesn't parse any source, so a cache hit never pays for the bootstrap. */
export function readTsconfigFileList(
  tsConfigFilePath: string,
  folder?: string,
): string[] {
  return readTsconfig(tsConfigFilePath, folder).fileNames;
}

/**
 * The files and the options, for a run of `folder`. A folder with the
 * tsconfig in it or below it narrows nothing. No source is parsed here, so
 * a run the cache serves can still say what the tsconfig leaves out.
 */
export function readTsconfig(
  tsConfigFilePath: string,
  folder?: string,
): TsconfigRead {
  const included = parseTsconfig(tsConfigFilePath);
  const directory = path.dirname(tsConfigFilePath);
  const root =
    folder === undefined || isSameOrUnder(directory, folder)
      ? directory
      : folder;
  const listed = {
    ...included,
    // It says whether the JavaScript there is part of the app.
    configFiles: [...included.configFiles, path.join(root, "package.json")],
  };
  const outside = javascriptOutside(root, {
    tsconfig: tsConfigFilePath,
    includes: listed.fileNames,
    outputDirectories: listed.outputDirectories,
    isExcluded: excludedBy(directory, listed.excludes),
    allowJs: listed.options.allowJs,
    wasRead: listed.wasRead,
  });
  if (outside.read === null) {
    return { ...listed, javascriptOutside: outside };
  }

  return {
    ...listed,
    fileNames: [...listed.fileNames, ...outside.read.files],
    options: { ...listed.options, allowJs: true },
    javascriptOutside: outside,
  };
}

/**
 * A solution-style tsconfig lists no files of its own and points at
 * `tsconfig.app.json` and `tsconfig.spec.json` under `references`, so
 * the file list is the union of what those list.
 */
function parseTsconfig(
  tsConfigFilePath: string,
  seen: Set<string> = new Set(),
): IncludeSet {
  seen.add(tsConfigFilePath);
  const { parsed, problems, refusedFolders, configFiles, excludes } =
    readTsconfigFile(tsConfigFilePath);
  if (parsed === null) {
    return {
      fileNames: [],
      options: {},
      outputDirectories: [],
      problems,
      refusedFolders,
      configFiles,
      excludes,
      wasRead: false,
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
      excludes,
      wasRead: true,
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
    excludes,
    wasRead: true,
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
  referenced: ReadonlyArray<IncludeSet>,
): ts.CompilerOptions {
  const allowed = referenced.some(
    (reference) =>
      reference.options.allowJs ?? reference.options.checkJs ?? false,
  );
  return allowed ? { ...options, allowJs: true } : options;
}
