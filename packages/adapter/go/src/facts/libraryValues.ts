/**
 * The standard library types a value in the run may be, for telling when
 * a call through a project interface may run library code: an
 * `*http.Client` can be put in any field whose interface asks for `Do`.
 */

import { standardLibraryTypesWith } from "../standardLibrary.js";

import type { Database } from "@suss/datalog";
import type { GoFileNames } from "./names.js";

/**
 * States `libraryValueType` and its `libraryMethod` rows for each
 * standard library type with a method some interface in the run lists or
 * embeds. The run's newest `go` line picks the release, since a value
 * can come from any module in it. Runs after every file is walked.
 */
export function emitLibraryValueTypes(
  db: Database,
  files: Iterable<GoFileNames>,
): void {
  const names = interfaceMethodNames(db);
  if (names.size === 0) {
    return;
  }
  const release = [...files].reduce(
    (newest, file) => Math.max(newest, file.goRelease),
    0,
  );
  for (const [type, methods] of standardLibraryTypesWith(names, release)) {
    db.add("libraryValueType", [type]);
    for (const [method, count] of methods) {
      db.add("libraryMethod", [type, method, String(count)]);
    }
  }
}

/** The name of each method an interface in the run lists, or gets from a standard library interface it embeds. */
export function interfaceMethodNames(db: Database): Set<string> {
  const names = new Set<string>();
  for (const [iface] of db.facts("interfaceType")) {
    for (const [, name] of db.lookup("holdsProperty", 0, iface)) {
      names.add(String(name));
    }

    for (const [, base] of db.lookup("extends", 0, iface)) {
      for (const [, name] of db.lookup("libraryMethod", 0, base)) {
        names.add(String(name));
      }
    }
  }
  return names;
}
