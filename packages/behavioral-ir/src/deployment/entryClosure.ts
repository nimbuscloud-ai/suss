// Which files a runtime's handler entry reaches through imports.

import { readModuleImports } from "../metadata.js";
import {
  referencedFile,
  referencedFileKey,
  sameProject,
  summaryFileKey,
} from "../summaryId.js";

import type { BehavioralSummary } from "../index.js";

/**
 * Edges from each summary file to the files it imports, keyed the way
 * `summaryFileKey` keys a file, so two projects' `src/index.ts` stay
 * two nodes. A file whose summaries don't list its imports has undefined.
 * The TypeScript adapter leaves the list out when it found none.
 */
export type ModuleGraph = ReadonlyMap<string, readonly string[] | undefined>;

export function buildModuleGraph(
  summaries: readonly BehavioralSummary[],
): ModuleGraph {
  const graph = new Map<string, readonly string[] | undefined>();
  for (const summary of summaries) {
    const imports = readModuleImports(summary);
    const key = summaryFileKey(summary);
    if (graph.get(key) === undefined) {
      graph.set(
        key,
        imports && importKeys(summary.location.workspace, imports),
      );
    }
  }
  return graph;
}

/** Each imported file, read against the importer's project and keyed as the graph keys it. */
function importKeys(
  owner: string | undefined,
  imports: readonly string[],
): string[] {
  return imports.map((file) => referencedFileKey(owner, file));
}

/**
 * Every file the entry reaches through the graph, the entry's own file
 * included, keyed as the graph keys them. The entry comes from a
 * template's `Handler`, written without an extension
 * ("src/handlers/confirm"), so it is compared with each graph file's
 * path with the extension stripped. Null when no file with a list of its
 * imports matches the entry. The graph then does not show what the
 * runtime loads, and the caller falls back to the directory.
 */
export function entryClosure(
  entry: string,
  graph: ModuleGraph,
  /** The project the entry is measured from, when the template says. */
  workspace?: string,
): ReadonlySet<string> | null {
  const listed = [...graph.keys()].filter((key) => graph.get(key));
  const entryKey = entryKeyAmong(entry, listed, workspace);
  if (entryKey === undefined) {
    return null;
  }

  const reached = new Set<string>([entryKey]);
  const queue = [entryKey];
  while (queue.length > 0) {
    const key = queue.pop();
    // The loop condition guarantees a key. The check only narrows the type.
    /* istanbul ignore start */
    if (key === undefined) {
      break;
    }
    /* istanbul ignore stop */

    for (const imported of graph.get(key) ?? []) {
      if (!reached.has(imported)) {
        reached.add(imported);
        queue.push(imported);
      }
    }
  }
  return reached;
}

/**
 * The entry's own file and nothing else, for a caller that has no
 * directory to fall back to. It also matches a file whose summaries don't
 * list its imports. Null when no file matches the entry.
 */
export function entryFileAlone(
  entry: string,
  graph: ModuleGraph,
  workspace?: string,
): ReadonlySet<string> | null {
  const entryKey = entryKeyAmong(entry, graph.keys(), workspace);
  return entryKey === undefined ? null : new Set([entryKey]);
}

/** The key of the entry's file, among the keys of files in the entry's own project. */
function entryKeyAmong(
  entry: string,
  keys: Iterable<string>,
  workspace: string | undefined,
): string | undefined {
  const keyByFile = new Map<string, string>();
  for (const key of keys) {
    const place = referencedFile(undefined, key);
    if (!keyByFile.has(place.file) && sameProject(place.workspace, workspace)) {
      keyByFile.set(place.file, key);
    }
  }
  const file = entryFileAmong(entry, keyByFile.keys());
  return file === undefined ? undefined : keyByFile.get(file);
}

/**
 * The file among these that a template's entry, written without an
 * extension, refers to: `src/confirm` or the Python-style
 * `src/handlers.confirm`. Undefined when none does.
 */
export function entryFileAmong(
  entry: string,
  candidates: Iterable<string>,
): string | undefined {
  const files = [...candidates];
  return (
    files.find((file) => stripExtension(file) === entry) ??
    files.find((file) => stripExtension(file) === asModuleDirectory(entry))
  );
}

function stripExtension(file: string): string {
  return file.replace(/\.([cm]?[jt]sx?|py|rb)$/, "");
}

/** A Python handler writes its module with dots (`shop.app.handler`), so the last segment of the entry is also tried as a directory path. */
function asModuleDirectory(entry: string): string {
  const slash = entry.lastIndexOf("/");
  const directory = entry.slice(0, slash + 1);
  return directory + entry.slice(slash + 1).replace(/\./g, "/");
}
