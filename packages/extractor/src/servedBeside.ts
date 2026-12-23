/**
 * What a framework pack read that serves requests beside its routes,
 * written on every route the pack recognized in the run, and the part
 * of that every adapter reads the same way: the files a static
 * directory serves. The checker reports a call to a missing route only
 * in a service whose routes all have a statement from their pack.
 */

import path from "node:path";

import { BOUNDARY_ROLE, withServedBesideMetadata } from "@suss/behavioral-ir";

import { RunReads } from "./runReads.js";

import type { BehavioralSummary, ServedBesideEntry } from "@suss/behavioral-ir";

/** Writes the pack's statement on each unit the pack recognized that serves a boundary. */
export function stampServedBeside(
  summaries: readonly BehavioralSummary[],
  pack: string,
  entries: readonly ServedBesideEntry[],
): void {
  const statement = { pack, entries: [...entries] };
  for (const summary of summaries) {
    if (
      summary.identity.boundaryBinding?.recognition !== pack ||
      BOUNDARY_ROLE[summary.kind] !== "provider"
    ) {
      continue;
    }
    summary.metadata = withServedBesideMetadata(summary.metadata, statement);
  }
}

/**
 * The files each static directory serves for GET: a file at the top at
 * its own path, and a directory as every path under it. A directory is
 * read against `root` unless it is absolute. An adapter that caches
 * passes the run's reads, or a new static file goes unnoticed.
 */
export function staticDirectoryEntries(
  root: string,
  directories: readonly string[],
  reads: RunReads = new RunReads(),
): ServedBesideEntry[] {
  return directories.flatMap((directory) =>
    reads.list(path.join(path.resolve(root, directory), "*")).map((entry) => {
      const served = `/${path.basename(entry.path).toLowerCase()}`;
      return {
        by: "static" as const,
        path: entry.isDirectory ? `${served}/{rest*}` : served,
        methods: ["GET", "HEAD"],
        file: entry.path,
        line: 1,
      };
    }),
  );
}
