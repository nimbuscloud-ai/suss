/**
 * What a command asks about a project before it reads any source: which
 * files are source, which tsconfig covers them, and how a path is written.
 *
 * This is the `@suss/adapter-typescript/project-files` entry. Importing
 * it doesn't load the compiler. Reading a tsconfig does.
 */

export {
  findNearestTsconfig,
  isSkippedDirectory,
  PROJECT_FILES,
  SKIP_DIRECTORIES,
  SOURCE_SUFFIXES,
  TSCONFIG_NAMES,
} from "./bootstrap/sourceFolders.js";
export {
  readIncludeSet,
  readTsconfig,
  readTsconfigFileList,
  type TsconfigRead,
} from "./bootstrap/tsconfigRead.js";
export {
  type FilePlace,
  pathFromRun,
  placeOutsideRun,
  projectPlaceOf,
  workspaceNameFor,
  workspaceRootFor,
} from "./summaryIdentity.js";
