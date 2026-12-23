/**
 * Finds a project's `.graphql` and `.gql` files. A build reads them for
 * fragments the way it reads the TypeScript, wherever they are, so
 * `src/graphql/fragments` counts without a source file in it.
 *
 * The search covers the folder the run was started for, and each package
 * below it that has source in the run. Another package's files are left
 * out, because it can define a fragment under the same name. Source that
 * no search gets to, such as a sibling package's, is searched beside.
 */

import fs from "node:fs";
import path from "node:path";

import { isSameOrUnder } from "@suss/behavioral-ir/files";
import { isSkippedDirectory } from "@suss/extractor";

import { isOwnSourcePath, listedFilesOf } from "../listedFiles.js";
import { runReadsOf } from "../runReads.js";

import type { Project } from "ts-morph";

const GRAPHQL_FILES = "*.{graphql,gql}";

export interface GraphqlFile {
  path: string;
  text: string;
}

/** The files the project has now, for a run that has loaded the source files at `loaded`. */
export function graphqlFilesOf(
  project: Project,
  loaded: Iterable<string>,
): GraphqlFile[] {
  const { folder, files } = listedFilesOf(project);
  const source = [...loaded, ...files].filter(isOwnSourcePath);
  const reads = runReadsOf(project);
  const found = new Set(
    globsFor(folder, new Set(source.map((file) => path.dirname(file))))
      .flatMap((glob) => reads.list(glob))
      .map((entry) => entry.path),
  );
  return [...found].sort().flatMap((file) => {
    reads.file(file);
    try {
      return [{ path: file, text: fs.readFileSync(file, "utf8") }];
    } catch {
      // A file the run cannot read says nothing either way.
      return [];
    }
  });
}

function globsFor(
  root: string | undefined,
  sourceFolders: ReadonlySet<string>,
): string[] {
  if (root === undefined) {
    return [...sourceFolders].map((folder) => path.join(folder, GRAPHQL_FILES));
  }

  const known = new Map<string, string | null>([[root, root]]);
  const globs = new Set([path.join(root, "**", GRAPHQL_FILES)]);
  for (const folder of sourceFolders) {
    const searched = isSameOrUnder(folder, root)
      ? packageSearching(folder, known)
      : null;
    globs.add(
      searched === null
        ? path.join(folder, GRAPHQL_FILES)
        : path.join(searched, "**", GRAPHQL_FILES),
    );
  }
  return [...globs];
}

/** The package whose search gets to a folder under the root, or null for one in a folder that a search skips. */
function packageSearching(
  folder: string,
  known: Map<string, string | null>,
): string | null {
  const before = known.get(folder);
  if (before !== undefined) {
    return before;
  }

  const above = packageSearching(path.dirname(folder), known);
  const found = searchedFrom(folder, above);
  known.set(folder, found);
  return found;
}

function searchedFrom(folder: string, above: string | null): string | null {
  if (fs.existsSync(path.join(folder, "package.json"))) {
    return folder;
  }
  return isSkippedDirectory(path.basename(folder)) ? null : above;
}
