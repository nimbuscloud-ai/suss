/**
 * The JavaScript in a folder that the folder's tsconfig doesn't include. A
 * run reads it too, unless it's only a stray script or two. It leaves out
 * what the tsconfig says to leave out, with `exclude` or a written
 * `allowJs: false`, and says so.
 *
 * Only JavaScript a person wrote for the app counts. Tests, tooling and
 * bundles are left out the way `init` leaves them out, and compiled code
 * by the tsconfig's `outDir`, by the TypeScript beside it, or by its text.
 * An import still leads into a built file, as it does for a file the
 * tsconfig includes.
 */

import path from "node:path";

import { isPartOfTheApp } from "@suss/behavioral-ir";
import { isSameOrUnder } from "@suss/behavioral-ir/files";
import {
  filesOfOneProject,
  isBuiltFile,
  isProjectSourcePath,
  packageEntriesOf,
} from "@suss/extractor";

import { PROJECT_FILES } from "./sourceFolders.js";

import type { JavaScriptLeftOut, JavaScriptRead } from "@suss/behavioral-ir";

const JAVASCRIPT = /\.[cm]?jsx?$/;

/** What a tsconfig says about the files around it. */
export interface TsconfigRules {
  tsconfig: string;
  /** The files it includes, those of the tsconfigs it references among them. */
  includes: readonly string[];
  /** Where compiled code goes. */
  outputDirectories: readonly string[];
  isExcluded: (file: string) => boolean;
  /** Undefined when nobody wrote it. */
  allowJs: boolean | undefined;
  /** False when TypeScript couldn't read the tsconfig, so nothing here says what it leaves out on purpose. */
  wasRead: boolean;
}

interface ListedFiles<Summary> {
  files: readonly string[];
  summary: Summary;
}

/** The JavaScript a tsconfig doesn't include. Every path is absolute. */
export interface JavaScriptOutside {
  /** What a run reads anyway. */
  read: ListedFiles<JavaScriptRead> | null;
  leftOut: ListedFiles<JavaScriptLeftOut> | null;
}

export function javascriptOutside(
  folder: string,
  rules: TsconfigRules,
): JavaScriptOutside {
  const included = rules.includes
    .map((file) => path.resolve(file))
    .filter((file) => isSameOrUnder(file, folder));
  const outside = writtenJavaScript(folder, rules);
  for (const file of included) {
    outside.delete(file);
  }
  if (outside.size === 0) {
    return { read: null, leftOut: null };
  }

  const entries = packageEntriesOf(folder);
  const listOf = (
    files: readonly string[],
    reason: Pick<JavaScriptLeftOut, "allowJs" | "excluded"> = {},
  ): ListedFiles<JavaScriptLeftOut> | null => {
    const [first] = files;
    if (first === undefined) {
      return null;
    }

    const entry = entries.find(({ file }) => files.includes(file));
    return {
      files,
      summary: {
        tsconfig: rules.tsconfig,
        included: included.length,
        count: files.length,
        example: entry?.file ?? first,
        ...(entry === undefined ? {} : { entry: entry.from }),
        ...reason,
      },
    };
  };

  const all = [...outside];
  if (rules.allowJs === false) {
    return { read: null, leftOut: listOf(all, { allowJs: false }) };
  }

  const excluded = all.filter(rules.isExcluded);
  const rest = all.filter((file) => !rules.isExcluded(file));
  const built = rest.filter(isBuiltFile);
  const files = rest.filter((file) => !built.includes(file)).sort();
  const written = listOf(files);
  const reason = excluded.length === 0 ? {} : { excluded: excluded.length };
  if (written === null || !rules.wasRead || !isPartOfTheApp(written.summary)) {
    return { read: null, leftOut: listOf([...excluded, ...files], reason) };
  }

  const [example] = built;
  return {
    read: {
      files,
      summary: {
        ...written.summary,
        ...(example === undefined
          ? {}
          : { built: { count: built.length, example } }),
      },
    },
    leftOut: listOf(excluded, reason),
  };
}

function writtenJavaScript(folder: string, rules: TsconfigRules): Set<string> {
  // An `outDir` at or above the folder has the source in it too, so it says
  // nothing about which files are compiled.
  const compiled = rules.outputDirectories
    .map((directory) => path.resolve(directory))
    .filter((directory) => !isSameOrUnder(folder, directory));
  const files = new Set(filesOfOneProject(folder, PROJECT_FILES));
  return new Set(
    [...files].filter(
      (file) =>
        JAVASCRIPT.test(file) &&
        !path.basename(file).startsWith(".") &&
        isProjectSourcePath(path.relative(folder, file)) &&
        !compiled.some((directory) => isSameOrUnder(file, directory)) &&
        !hasTypeScriptBeside(file, files),
    ),
  );
}

function hasTypeScriptBeside(file: string, files: Set<string>): boolean {
  const typescript = file.replace(/jsx?$/, "ts");
  return files.has(typescript) || files.has(`${typescript}x`);
}
