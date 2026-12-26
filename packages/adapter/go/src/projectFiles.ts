/**
 * What a command asks about a project before it reads any source. This is
 * the `@suss/adapter-go/project-files` entry, and importing it doesn't
 * load the parser.
 */

export { discoverGoProject, withFiles, withoutTestFiles } from "./project.js";

export type { GoProject } from "./project.js";
