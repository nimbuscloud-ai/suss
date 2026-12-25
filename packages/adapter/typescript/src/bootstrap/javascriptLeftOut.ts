/**
 * The JavaScript in a folder that the folder's tsconfig doesn't include.
 *
 * TypeScript leaves JavaScript out unless `allowJs` is on, so an app
 * written in JavaScript with a tsconfig for a few typed files looks like
 * those few files. A run reads this JavaScript too, unless it's only a
 * stray script or two. It leaves out what the tsconfig says to leave out,
 * with `exclude` or a written `allowJs: false`, and says so.
 *
 * Only JavaScript a person wrote for the app counts. Tests, tooling and
 * bundles are left out the way `init` leaves them out, and compiled code
 * is left out by the tsconfig's `outDir` and by the TypeScript beside it.
 */

import path from "node:path";

import { isPartOfTheApp } from "@suss/behavioral-ir";
import { isSameOrUnder } from "@suss/behavioral-ir/files";
import {
  filesOfOneProject,
  isProjectSourcePath,
  packageEntriesOf,
} from "@suss/extractor";

import { PROJECT_FILES } from "./sourceFolders.js";

import type { JavaScriptLeftOut } from "@suss/behavioral-ir";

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

interface ListedFiles {
  files: readonly string[];
  summary: JavaScriptLeftOut;
}

/** The JavaScript a tsconfig doesn't include. Every path is absolute. */
export interface JavaScriptOutside {
  /** What a run reads anyway. */
  read: ListedFiles | null;
  leftOut: ListedFiles | null;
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
  ): ListedFiles | null => {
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
  const reason = excluded.length === 0 ? {} : { excluded: excluded.length };
  const rest = listOf(all.filter((file) => !rules.isExcluded(file)).sort());
  if (rest === null || !rules.wasRead || !isPartOfTheApp(rest.summary)) {
    return { read: null, leftOut: listOf(all, reason) };
  }
  return { read: rest, leftOut: listOf(excluded, reason) };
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
