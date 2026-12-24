/**
 * noTsconfigProject.ts: read a project that has no tsconfig.
 *
 * Many JavaScript codebases have no tsconfig. The compiler options
 * below are the minimum the parser needs to read modern source. Nothing
 * here typechecks.
 */

import path from "node:path";

import {
  type CompilerOptions,
  ModuleKind,
  ModuleResolutionKind,
  type Project,
  ScriptTarget,
} from "ts-morph";

import { SkippedFiles } from "@suss/extractor";

import { noteListedFiles } from "../listedFiles.js";
import { pinAutomaticTypes } from "./automaticTypes.js";
import { scopeFilesAsModules } from "./moduleScope.js";
import { openProject } from "./refusedFiles.js";
import { findSourceFiles } from "./sourceFolders.js";

import type { ProjectRead } from "./tsconfigRead.js";

const OPTIONS: CompilerOptions = {
  target: ScriptTarget.ES2022,
  module: ModuleKind.ESNext,
  moduleResolution: ModuleResolutionKind.Bundler,
  allowJs: true,
  checkJs: false,
  noEmit: true,
  // Off, because this project was never configured for strictness
  // and the parse should not care.
  strict: false,
  allowSyntheticDefaultImports: true,
  esModuleInterop: true,
  jsx: 4, // ReactJSX, so .jsx and .tsx parse without configuration
};

/** What a tsconfig would say about a folder that has none. */
export function readFolderWithoutTsconfig(directory: string): ProjectRead {
  const refusedFolders = new Map<string, unknown>();
  return {
    fileNames: findSourceFiles(directory, refusedFolders).sort(),
    options: OPTIONS,
    refusedFolders,
  };
}

/**
 * A Project covering `rootDir`, for a codebase with no tsconfig to read.
 * Returns the project and the files it loaded.
 */
export function createProjectWithoutTsconfig(rootDir: string): {
  project: Project;
  files: string[];
} {
  const { fileNames, refusedFolders } = readFolderWithoutTsconfig(rootDir);
  failOnMachineError(refusedFolders);
  const project = projectWithoutTsconfig(rootDir);
  noteListedFiles(project, {
    folder: path.resolve(rootDir),
    files: fileNames,
  });
  for (const file of fileNames) {
    try {
      project.addSourceFileAtPath(file);
    } catch {
      // Skip a file that will not parse; the rest still extract.
    }
  }
  return { project, files: fileNames };
}

/** Ends the run when reading a folder failed for a machine error rather than access. */
function failOnMachineError(
  refusedFolders: ReadonlyMap<string, unknown>,
): void {
  const skipped = new SkippedFiles(true);
  for (const [folder, error] of refusedFolders) {
    skipped.addFolder(folder, error);
  }
}

/** An empty project with the options a codebase with no tsconfig is read under, JavaScript allowed. */
export function projectWithoutTsconfig(directory: string): Project {
  const project = openProject({
    skipAddingFilesFromTsConfig: true,
    compilerOptions: OPTIONS,
  });
  pinAutomaticTypes(project, directory);
  scopeFilesAsModules(project);
  return project;
}
