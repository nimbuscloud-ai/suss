/**
 * What `@suss/recognize/ops` exports: the ops over an adapter's facts,
 * the runner that reads a pack over them, the lookups an adapter builds
 * its fact source from, and the reader for the files of a folder that a
 * loop goes over. They are one entry so that a CommonJS
 * build has one copy of the ops, which remember the key of each value
 * they hand out.
 */

export * from "./factLookups.js";
export * from "./factOps.js";
export * from "./folderFiles.js";
export * from "./packRunner.js";
