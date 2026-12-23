/**
 * What a framework pack read that serves requests beside its routes,
 * written on every route the pack recognized in the run, and the part
 * of that every adapter reads the same way: the files a static
 * directory serves. The checker reports a call to a missing route only
 * in a service whose routes all have a statement from their pack.
 */

import path from "node:path";

import {
  BOUNDARY_ROLE,
  bindingIs,
  readHttpMetadata,
  withHttpMetadata,
  withServedBesideMetadata,
} from "@suss/behavioral-ir";

import { RunReads } from "./runReads.js";

import type {
  BehavioralSummary,
  HttpMetadata,
  ServedBesideEntry,
} from "@suss/behavioral-ir";
import type { OtherMethods } from "./framework.js";

/**
 * Writes the pack's statement on each unit the pack recognized that serves
 * a boundary, and on each route the other methods that get a response there.
 */
export function stampServedBeside(
  summaries: readonly BehavioralSummary[],
  pack: string,
  entries: readonly ServedBesideEntry[],
  otherMethods: OtherMethods = {},
): void {
  const statement = {
    pack,
    entries: entries.map((entry) => withOtherMethods(entry, otherMethods)),
  };
  for (const summary of summaries) {
    const binding = summary.identity.boundaryBinding;
    if (
      binding?.recognition !== pack ||
      BOUNDARY_ROLE[summary.kind] !== "provider"
    ) {
      continue;
    }
    summary.metadata = withServedBesideMetadata(summary.metadata, statement);
    const method = bindingIs(binding, "rest") ? binding.semantics.method : null;
    const others = method === null ? {} : methodsBeside(method, otherMethods);
    if (Object.keys(others).length > 0) {
      summary.metadata = withHttpMetadata(summary.metadata, {
        ...readHttpMetadata(summary),
        ...others,
      });
    }
  }
}

/** The other methods that get a response where a route is for `method`. A route for every method has none left. */
function methodsBeside(
  method: string,
  { headOnGet, optionsOnRoutes }: OtherMethods,
): Pick<HttpMetadata, "alsoServes" | "answeredFor"> {
  const written = method.toUpperCase();
  return {
    ...(headOnGet !== undefined && written === "GET"
      ? { alsoServes: ["HEAD"] }
      : {}),
    ...(optionsOnRoutes !== undefined && !["*", "OPTIONS"].includes(written)
      ? { answeredFor: ["OPTIONS"] }
      : {}),
  };
}

/** A route the pack found without reading it is still a route, so the same other methods get a response there. */
function withOtherMethods(
  entry: ServedBesideEntry,
  otherMethods: OtherMethods,
): ServedBesideEntry {
  if (entry.by !== "unread" || entry.methods === undefined) {
    return entry;
  }
  const others = entry.methods.flatMap((method) => {
    const { alsoServes, answeredFor } = methodsBeside(method, otherMethods);
    return [...(alsoServes ?? []), ...(answeredFor ?? [])];
  });
  return { ...entry, methods: [...new Set([...entry.methods, ...others])] };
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
