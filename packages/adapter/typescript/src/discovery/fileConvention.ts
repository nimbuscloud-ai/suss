// fileConvention.ts: discover units in files whose place in the tree
// says what they are, which is how Next.js describes a route handler.

import path from "node:path";

import picomatch from "picomatch";

import { discoverNamedExports } from "./namedExport.js";

import type { DiscoveryPattern } from "@suss/extractor";
import type { SourceFile } from "ts-morph";
import type { ResolutionStore } from "../facts/store.js";
import type { DiscoveredUnit } from "./shared.js";

type FileConvention = Extract<
  DiscoveryPattern["match"],
  { type: "fileConvention" }
>;

/**
 * Compiled matchers, keyed by the pattern text. Discovery runs the same
 * pattern against every file in the project, and compiling a glob costs
 * more than testing one.
 */
const matchers = new Map<string, (path: string) => boolean>();

function matcherFor(pattern: string): (path: string) => boolean {
  const existing = matchers.get(pattern);
  if (existing !== undefined) {
    return existing;
  }
  // A file path is absolute, so any hidden directory above the project
  // (a cache, a worktree, .next) is inside it. Without this the pattern
  // matches nothing and the pack finds nothing, with no diagnostic.
  const compiled = picomatch(pattern, { dot: true });
  matchers.set(pattern, compiled);
  return compiled;
}

/**
 * Units in a file the pattern names. The exports are found the same way
 * a `namedExport` pattern finds them; the file pattern decides which
 * files get asked at all, so a project's own function called `GET` in
 * some helper module stays out of it.
 */
export function discoverFileConventions(
  sourceFile: SourceFile,
  match: FileConvention,
  kind: string,
  resolution?: ResolutionStore,
): DiscoveredUnit[] {
  if (!matcherFor(match.filePattern)(sourceFile.getFilePath())) {
    return [];
  }
  const units = discoverNamedExports(
    sourceFile,
    { type: "namedExport", names: match.exportNames },
    kind,
    resolution,
    { handlersInsideCalls: true },
  );
  const { runsInFrontOf } = match;
  if (runsInFrontOf !== undefined) {
    return isBesideAny(sourceFile, runsInFrontOf.directories)
      ? units.map((unit) => ({
          ...unit,
          ...match.unit,
          requestPath: runsInFrontOf.requestPath,
        }))
      : [];
  }
  return units.map((unit) =>
    // A layer a factory puts around a route serves no route of its own,
    // so it is read with no binding to state. It takes what the route
    // takes, so it is read with the route's terminals.
    unit.factoryContinuation === undefined
      ? { ...unit, ...match.unit, routeFile: sourceFile }
      : { ...unit, ...match.unit, pattern: { kind, match } },
  );
}

/** A `proxy.ts` anywhere else, such as in a folder of HTTP helpers, is an ordinary module. */
function isBesideAny(file: SourceFile, directories: readonly string[]) {
  const beside = file.getDirectory();
  const host = file.getProject().getFileSystem();
  return directories.some(
    (name) =>
      beside.getDirectory(name) !== undefined ||
      host.directoryExistsSync(path.join(beside.getPath(), name)),
  );
}
