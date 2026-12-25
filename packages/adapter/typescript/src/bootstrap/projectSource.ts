/**
 * Where a run's files and compiler options come from: a tsconfig, or a
 * folder in a project that has none.
 *
 * The adapter picks the files it walks, keeps a project between runs and
 * caches its summaries the same way for both, through this interface.
 */

import path from "node:path";

import { pinAutomaticTypes } from "./automaticTypes.js";
import {
  projectWithoutTsconfig,
  readFolderWithoutTsconfig,
} from "./noTsconfigProject.js";
import { openProject } from "./refusedFiles.js";
import { projectOptionsFor } from "./tsconfigFile.js";
import { readTsconfig } from "./tsconfigRead.js";

import type { Project } from "ts-morph";
import type { ProjectRead } from "./tsconfigRead.js";

export interface ProjectSource {
  /** The folder itself, or the one the tsconfig is in. */
  readonly directory: string;
  readonly tsConfigFilePath: string | undefined;
  /** Lists the folders on every call, and doesn't open any source file. */
  read(): ProjectRead;
  /** A project with the options and without any files. */
  open(): Project;
}

/** `walkedDirectory` is the folder the run was pointed at, when the tsconfig is above it. */
export function tsconfigSource(
  tsConfigFilePath: string,
  walkedDirectory?: string,
): ProjectSource {
  return {
    directory: path.dirname(tsConfigFilePath),
    tsConfigFilePath,
    read: () => readTsconfig(tsConfigFilePath, walkedDirectory),
    open: () => {
      const project = openProject({
        ...projectOptionsFor(tsConfigFilePath),
        skipAddingFilesFromTsConfig: true,
      });
      pinAutomaticTypes(project);
      return project;
    },
  };
}

export function folderSource(directory: string): ProjectSource {
  return {
    directory,
    tsConfigFilePath: undefined,
    read: () => readFolderWithoutTsconfig(directory),
    open: () => projectWithoutTsconfig(directory),
  };
}
