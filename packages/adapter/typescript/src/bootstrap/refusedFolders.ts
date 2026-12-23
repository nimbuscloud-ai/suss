/**
 * Lists a tsconfig's files the way TypeScript does, and says which folders
 * the system didn't let it look into.
 *
 * TypeScript takes a folder it can't list for an empty one and tells
 * nobody, so a run would leave out every file in it without a word. The
 * walk is still TypeScript's, which only goes into a folder the tsconfig
 * includes. Only listing one folder is done here.
 */

import fs from "node:fs";
import path from "node:path";

import { ts } from "ts-morph";

/** The folders the system didn't let suss list, with its error for each. */
export type RefusedFolders = ReadonlyMap<string, unknown>;

interface Names {
  files: string[];
  directories: string[];
}

// TypeScript exports its walk and leaves it out of its types.
const { matchFiles, getFileMatcherPatterns } = ts as unknown as {
  getFileMatcherPatterns: (
    folder: string,
    excludes: readonly string[] | undefined,
    includes: readonly string[] | undefined,
    useCaseSensitiveFileNames: boolean,
    currentDirectory: string,
  ) => { excludePattern: string | undefined };
  matchFiles: (
    folder: string,
    extensions: readonly string[] | undefined,
    excludes: readonly string[] | undefined,
    includes: readonly string[] | undefined,
    useCaseSensitiveFileNames: boolean,
    currentDirectory: string,
    depth: number | undefined,
    namesIn: (folder: string) => Names,
    realpath: (file: string) => string,
  ) => string[];
};

/** `ts.sys.readDirectory`, which also adds each folder it can't list to `refused`. */
export function readDirectoryNoting(
  refused: Map<string, unknown>,
): ts.ParseConfigHost["readDirectory"] {
  return (root, extensions, excludes, includes, depth) => {
    const caseSensitive = ts.sys.useCaseSensitiveFileNames;
    const startedIn = ts.sys.getCurrentDirectory();
    // TypeScript lists a folder that `exclude` gives by name, and leaves out
    // everything in it.
    const leavesOutAllOf = (folder: string): boolean => {
      const { excludePattern } = getFileMatcherPatterns(
        root,
        excludes,
        includes,
        caseSensitive,
        startedIn,
      );
      return (
        excludePattern !== undefined &&
        new RegExp(excludePattern, caseSensitive ? "" : "i").test(
          `${folder.split(path.sep).join("/")}/anything`,
        )
      );
    };
    const namesIn = (listed: string): Names => {
      try {
        return namesOf(listed);
      } catch (error) {
        const folder = path.resolve(listed);
        if (isRefusal(error) && !leavesOutAllOf(folder)) {
          refused.set(folder, error);
        }
        return { files: [], directories: [] };
      }
    };
    return matchFiles(
      root,
      extensions,
      excludes,
      includes,
      caseSensitive,
      startedIn,
      depth,
      namesIn,
      (file) => ts.sys.realpath?.(file) ?? file,
    );
  };
}

function namesOf(folder: string): Names {
  const names: Names = { files: [], directories: [] };
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const at = entry.isSymbolicLink()
      ? targetOf(path.join(folder, entry.name))
      : entry;
    if (at?.isFile()) {
      names.files.push(entry.name);
    } else if (at?.isDirectory()) {
      names.directories.push(entry.name);
    }
  }
  return names;
}

function targetOf(link: string): fs.Stats | null {
  try {
    return fs.statSync(link);
  } catch {
    return null;
  }
}

/** Whether the system kept suss from something that is there. */
export function isRefusal(error: unknown): boolean {
  const { errno, code } = Object(error) as Partial<NodeJS.ErrnoException>;
  return errno !== undefined && code !== "ENOENT";
}
