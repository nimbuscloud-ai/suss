/**
 * What a command asks about a project before it reads any source. This is
 * the `@suss/adapter-rust/project-files` entry, and importing it doesn't
 * load the parser.
 */

export {
  discoverRustProject,
  withFiles,
  withoutTestFiles,
} from "./project.js";

export type { RustProject } from "./project.js";
