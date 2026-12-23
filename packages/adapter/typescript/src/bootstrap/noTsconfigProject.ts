/**
 * noTsconfigProject.ts: read a project that has no tsconfig.
 *
 * Many JavaScript codebases have no tsconfig. The compiler options
 * below are the minimum the parser needs to read modern source. Nothing
 * here typechecks.
 */

import path from "node:path";

import {
  ModuleKind,
  ModuleResolutionKind,
  type Project,
  ScriptTarget,
} from "ts-morph";

import { noteListedFiles } from "../listedFiles.js";
import { pinAutomaticTypes } from "./automaticTypes.js";
import { scopeFilesAsModules } from "./moduleScope.js";
import { openProject } from "./refusedFiles.js";
import { findSourceFiles } from "./sourceFolders.js";

import type { SkippedFiles } from "@suss/extractor";

/**
 * A Project covering `rootDir`, for a codebase with no tsconfig to read.
 * Returns the project and the files it loaded.
 */
export function createProjectWithoutTsconfig(
  rootDir: string,
  skipped?: SkippedFiles,
): {
  project: Project;
  files: string[];
} {
  const project = projectWithoutTsconfig();
  const files = findSourceFiles(rootDir, skipped);
  noteListedFiles(project, { folder: path.resolve(rootDir), files });
  for (const file of files) {
    try {
      project.addSourceFileAtPath(file);
    } catch {
      // Skip a file that will not parse; the rest still extract.
    }
  }
  return { project, files };
}

/** An empty project with the options a codebase with no tsconfig is read under, JavaScript allowed. */
export function projectWithoutTsconfig(): Project {
  const project = openProject({
    skipAddingFilesFromTsConfig: true,
    compilerOptions: {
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
    },
  });
  pinAutomaticTypes(project);
  scopeFilesAsModules(project);
  return project;
}
