/**
 * What a command asks about a project before it reads any source. This is
 * the `@suss/adapter-ruby/project-files` entry, and importing it doesn't
 * load the parser.
 */

export { type GemfileLock, readGemfileLock } from "./gemfileLock.js";
