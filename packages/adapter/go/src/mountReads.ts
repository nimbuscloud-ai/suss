/**
 * What a mount the route table couldn't read hands over. In
 * `r.Mount("/admin", auth(admin))` the table finds a call to `auth` where
 * it looks for the call that builds a router. The value is a handler, so
 * it is read the way a route's handler is, through `auth` to `admin`.
 */

import { argumentAt, handlersOf } from "./handlerReads.js";
import { goHandlerTypes } from "./handlerTypes.js";

import type { Database } from "@suss/datalog";
import type { CallOps, ValueOps } from "@suss/extractor";
import type { HandlerRead, ValuesElsewhere } from "./handlerReads.js";
import type { GoPackFile, GoRoutePattern } from "./pack.js";

/** A mount as its call writes it, with what a parameter is at the call the walk came through. */
export interface MountWritten {
  readonly call: CallOps;
  readonly at: number;
  readonly handedAt?: (value: ValueOps) => ValueOps;
}

/** Each handler a mount may serve, read in one library's words. */
export type GoMounts = (
  mount: MountWritten,
  words: GoRoutePattern,
) => readonly HandlerRead[];

/** Reads mounts over the routers any of the tables starts from. */
export function goMounts(
  files: readonly GoPackFile[],
  patterns: readonly GoRoutePattern[],
  db: Database,
  elsewhere: ValuesElsewhere,
  everyCall: () => readonly CallOps[],
): GoMounts {
  const typesOf = new Map(
    patterns.map((pattern) => [
      pattern,
      goHandlerTypes(files, db, pattern.handlerType),
    ]),
  );
  let routers: ReadonlySet<string> | null = null;
  return ({ call, at, handedAt }, words) => {
    const types = typesOf.get(words);
    routers ??= rootsBuilt(everyCall(), patterns);
    if (types === undefined) {
      return [];
    }
    const reading = { words, db, types, routers, ...elsewhere, handedAt };
    const value = argumentAt(call, at, reading);
    return value === null ? [] : handlersOf(value, reading);
  };
}

/** The calls that build a router one of the tables starts from. */
function rootsBuilt(
  calls: readonly CallOps[],
  patterns: readonly GoRoutePattern[],
): ReadonlySet<string> {
  const roots = patterns.map(({ table }) => ({
    origin: "imported" as const,
    importedFrom: table.from ?? [],
    named: Object.keys(table.roots.kinds),
  }));
  // Where a callee comes from is a question for the facts, so only the calls spelled as one ask it.
  const mayBeRoot = (call: CallOps): boolean => {
    const written = call.calleeText();
    const last = written.slice(written.lastIndexOf(".") + 1);
    return roots.some(({ named }) => named.includes(last));
  };
  return new Set(
    calls
      .filter(mayBeRoot)
      .filter((call) => roots.some((root) => call.isFrom(root)))
      .map((call) => call.site?.() ?? ""),
  );
}
