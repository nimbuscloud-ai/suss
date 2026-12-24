/**
 * Brings a project an earlier run loaded up to date with the disk.
 *
 * A long-lived process keeps one adapter between runs, and with it one
 * ts-morph project. Before the next run, every loaded file is stat'ed, a
 * file whose stamp moved is read and compared with the text the project
 * parsed, and a file whose text differs is parsed again. The compiler
 * builds its next program from the old one and keeps every other parse.
 *
 * What was worked out from a changed file is dropped with it. A file
 * joining or leaving the include set, or a tsconfig edit, can move where
 * an unchanged file's imports resolve, so then the caller starts over
 * with a new project. The package README says what is kept and why.
 */

import fs from "node:fs";

import {
  earliestFileTime,
  existingAmong,
  stampMayMissAWrite,
} from "@suss/extractor";

import { forgetProgramMemos } from "../programMemo.js";
import { forgetAllImports, forgetImportsOf } from "./lazyProjectInit.js";
import { checkPackages } from "./packageLookups.js";
import { forgetProgramImportsOf, importLookupsIn } from "./programImports.js";
import { isRefused, refusedFilesIn } from "./refusedFiles.js";
import { compilerSettingsText } from "./tsconfigFile.js";

import type { Project, SourceFile } from "ts-morph";
import type { PackagesSeen } from "./packageLookups.js";
import type { ProjectRead } from "./tsconfigRead.js";

/** What the project was last checked against, kept by the adapter. */
export interface LoadedState {
  /** The stamp each file had when its text was last found to match the parse. */
  readonly verified: Map<string, string>;
  /** The include set the files in the project were loaded from. */
  fileList: ReadonlySet<string> | null;
  configStamp: string | null;
  /** The compiler options the project was built with. */
  settings: string | null;
  /** When the project was about to be made, which lists the `@types` packages. */
  readonly madeAt: number;
  /** When the project's files were about to be loaded. */
  loadedAt: number;
  /** What each package.json the imports went through said when last checked, null for one that isn't there. */
  readonly manifests: Map<string, string | null>;
  packages: PackagesSeen | null;
}

export interface RefreshOutcome {
  /** Files parsed again because their text changed. */
  changed: string[];
  /** Why the caller has to start from a new project, or null when it does not. */
  startOver: string | null;
}

export function emptyLoadedState(): LoadedState {
  return {
    verified: new Map(),
    fileList: null,
    configStamp: null,
    settings: null,
    madeAt: earliestFileTime(),
    loadedAt: 0,
    manifests: new Map(),
    packages: null,
  };
}

/**
 * Records the file list and the options a run read. Null when the
 * project can go on as it is, or why it has to start over because one of
 * them changed since the files in it were loaded.
 */
export function noteRunRead(
  state: LoadedState,
  tsConfigFilePath: string | undefined,
  { fileNames, options }: Pick<ProjectRead, "fileNames" | "options">,
): string | null {
  const now = new Set(fileNames);
  const settings = compilerSettingsText(options);
  if (state.fileList !== null && !sameMembers(state.fileList, now)) {
    return "a file joined or left the project";
  }
  if (state.settings !== null && state.settings !== settings) {
    return "a tsconfig this one extends changed the compiler options";
  }
  if (state.fileList === null) {
    state.fileList = now;
    state.configStamp = stampOf(tsConfigFilePath);
    state.settings = settings;
    state.loadedAt = earliestFileTime();
  }
  return null;
}

/** Drops what an earlier adapter worked out over a project the caller supplies. */
export function forgetEarlierRuns(project: Project): void {
  forgetAllImports(project);
  forgetProgramMemos(project);
}

/**
 * Re-reads what changed on disk. `alsoChanged` are paths the caller
 * knows were written, such as the ones a file watcher reported; they are
 * compared with the parse whatever their stamps say. A file added to the
 * include set is found by the next run, which reads the set anyway.
 */
export function refreshLoadedProject(
  project: Project,
  state: LoadedState,
  tsConfigFilePath: string | undefined,
  alsoChanged: readonly string[] = [],
): RefreshOutcome {
  const configStamp = stampOf(tsConfigFilePath);
  if (state.configStamp !== null && configStamp !== state.configStamp) {
    return { changed: [], startOver: "the tsconfig changed" };
  }
  for (const refused of refusedFilesIn(project).keys()) {
    if (!isRefused(refused)) {
      return { changed: [], startOver: `${refused} can be opened now` };
    }
  }
  const lookups = importLookupsIn(project);
  const manifest = changedManifest(
    [...lookups.importManifests.values()].flat(),
    state,
  );
  if (manifest !== null) {
    return { changed: [], startOver: `${manifest} can move an import` };
  }
  const [appeared] = existingAmong([...lookups.missingImports.values()].flat());
  if (appeared !== undefined) {
    return { changed: [], startOver: `an import can lead to ${appeared} now` };
  }
  const packages = checkPackages(project, state.packages, state.madeAt);
  state.packages = packages.seen;
  if (packages.changed) {
    return { changed: [], startOver: "an installed package changed" };
  }

  for (const known of alsoChanged) {
    state.verified.delete(known);
  }

  const changed: SourceFile[] = [];
  const checkedAt = Date.now();
  for (const sourceFile of project.getSourceFiles()) {
    if (sourceFile.isInNodeModules()) {
      continue;
    }
    const filePath = sourceFile.getFilePath();
    const stat = statOf(filePath);
    if (stat === null) {
      return { changed: [], startOver: `${filePath} was deleted` };
    }
    const stamp = stampFrom(stat);
    if (state.verified.get(filePath) === stamp) {
      continue;
    }
    const text = readText(filePath);
    if (text === null) {
      return { changed: [], startOver: `${filePath} can't be opened now` };
    }
    if (text !== sourceFile.getFullText()) {
      changed.push(sourceFile);
    }
    // Stat'ed before the read, so a later write moves the stamp, unless it
    // lands in the clock tick of the last change. Then the text is compared
    // again next time.
    if (stampMayMissAWrite(stat, checkedAt)) {
      state.verified.delete(filePath);
    } else {
      state.verified.set(filePath, stamp);
    }
  }

  for (const sourceFile of changed) {
    sourceFile.refreshFromFileSystemSync();
  }
  const changedPaths = changed.map((sourceFile) => sourceFile.getFilePath());
  if (changedPaths.length > 0) {
    forgetImportsOf(project, changedPaths);
    forgetProgramImportsOf(project, changedPaths);
  }
  // A memo can come from a file the program doesn't have, such as a
  // `.graphql` file, and nothing above looks at those.
  forgetProgramMemos(project);
  state.configStamp = configStamp;
  return { changed: changedPaths, startOver: null };
}

/** The fields of a package.json that people edit most, and that never decide which file an import leads to. */
const FIELDS_IMPORTS_IGNORE: ReadonlySet<string> = new Set([
  "description",
  "scripts",
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
]);

/**
 * A package.json whose change can move an import, or null. One seen for
 * the first time was read when the project was loaded, so a write since
 * then counts as a change.
 */
function changedManifest(
  manifests: readonly string[],
  state: LoadedState,
): string | null {
  for (const filePath of new Set(manifests)) {
    const stat = statOf(filePath);
    const says = stat === null ? null : resolutionFieldsOf(filePath);
    const before = state.manifests.get(filePath);
    const changed =
      before === undefined
        ? stat !== null && stat.ctimeMs >= state.loadedAt
        : before !== says;
    if (changed) {
      return filePath;
    }
    state.manifests.set(filePath, says);
  }
  return null;
}

function resolutionFieldsOf(manifestPath: string): string {
  const text = readText(manifestPath) ?? "";
  try {
    const manifest = JSON.parse(text) as Record<string, unknown>;
    return JSON.stringify(
      Object.entries(manifest).filter(
        ([field]) => !FIELDS_IMPORTS_IGNORE.has(field),
      ),
    );
  } catch {
    return text;
  }
}

function statOf(filePath: string): fs.Stats | null {
  try {
    return fs.statSync(filePath);
  } catch {
    return null;
  }
}

function stampFrom(stat: fs.Stats): string {
  return `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
}

/** Null for a file that isn't there, and for a project with no tsconfig. */
function stampOf(filePath: string | undefined): string | null {
  const stat = filePath === undefined ? null : statOf(filePath);
  return stat === null ? null : stampFrom(stat);
}

function readText(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function sameMembers(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  if (left.size !== right.size) {
    return false;
  }
  for (const member of left) {
    if (!right.has(member)) {
      return false;
    }
  }
  return true;
}
