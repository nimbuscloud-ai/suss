/**
 * Files the system doesn't let suss open, such as one without read
 * permission.
 *
 * The compiler loads what a file imports while it builds the program, and
 * ts-morph lets it go on only without a file that isn't there. Any other
 * error ends the build, and with it the run. A project opened here tells
 * the compiler that such a file is missing, and keeps the system's error,
 * so the run can say which files it went on without.
 */

import fs from "node:fs";

import * as tsMorph from "ts-morph";
import { Project } from "ts-morph";

import { readTsconfigFileList } from "./lazyProjectInit.js";
import { isRefusal } from "./refusedFolders.js";
import { projectOptionsFor } from "./tsconfigFile.js";

import type { SkippedFile } from "@suss/extractor";
import type { ProjectOptions } from "ts-morph";

// The one error ts-morph takes to mean that a file isn't there. It exports
// the class and leaves it out of its types.
const { FileNotFoundError } = tsMorph as unknown as {
  FileNotFoundError: new (filePath: string) => Error;
};

type Refused = ReadonlyMap<string, unknown>;

const refusedByProject = new WeakMap<Project, Refused>();

export function openProject(options: ProjectOptions): Project {
  const refused = new Map<string, unknown>();
  const fileSystem = new Project().getFileSystem();
  const readFileSync = fileSystem.readFileSync.bind(fileSystem);
  fileSystem.readFileSync = (filePath, encoding) =>
    unlessRefused(
      () => readFileSync(filePath, encoding),
      (error) => {
        refused.set(filePath, error);
        throw new FileNotFoundError(filePath);
      },
    );
  // ts-morph lists the tsconfig's files too, for the options. A run takes
  // the folders it has to leave out from its own read of the tsconfig.
  const readDirSync = fileSystem.readDirSync.bind(fileSystem);
  fileSystem.readDirSync = (folder) =>
    unlessRefused(
      () => readDirSync(folder),
      () => [],
    );
  const project = new Project({ ...options, fileSystem });
  refusedByProject.set(project, refused);
  return project;
}

/**
 * A project with every file its tsconfig lists and what those import. When
 * ts-morph adds the files of a tsconfig itself, it throws on the first one
 * it can't load.
 */
export function openWholeProject(tsConfigFilePath: string): Project {
  const project = openProject({
    ...projectOptionsFor(tsConfigFilePath),
    skipAddingFilesFromTsConfig: true,
  });
  for (const file of readTsconfigFileList(tsConfigFilePath)) {
    project.addSourceFileAtPathIfExists(file);
  }
  project.resolveSourceFileDependencies();
  return project;
}

/** Every file the project was refused so far, with the system's error. */
export function refusedFilesIn(project: Project): Refused {
  return refusedByProject.get(project) ?? new Map();
}

/** Whether a file that couldn't be opened can be now, or is gone. */
export function anyOpensNow(skipped: readonly SkippedFile[]): boolean {
  return skipped.some(
    ({ cause, file }) => cause === "notOpened" && !isRefused(file),
  );
}

export function isRefused(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.R_OK);
    return false;
  } catch (error) {
    return isRefusal(error);
  }
}

/** What `read` returns, or what `refused` does with the system's error when it didn't let suss read. */
function unlessRefused<T>(read: () => T, refused: (error: unknown) => T): T {
  try {
    return read();
  } catch (error) {
    if (!isRefusal(error)) {
      throw error;
    }
    return refused(error);
  }
}
