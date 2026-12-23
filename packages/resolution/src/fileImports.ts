/**
 * The files each file in a run depends on, read from `importsFile`.
 *
 * No rule reads that relation. An adapter states it, and the run lists
 * each file's dependencies from it, which is what a cache invalidates a
 * summary by and what a checker rebuilds the module graph from.
 */

import type { Database } from "@suss/datalog";

/** Each importing file's imported files, both spelled by `displayPathOf`. */
export function importedFilesByFile(
  db: Database,
  displayPathOf: (file: string) => string,
): Map<string, string[]> {
  const byFile = new Map<string, string[]>();
  for (const [from, to] of db.facts("importsFile")) {
    if (typeof from !== "string" || typeof to !== "string") {
      continue;
    }
    const key = displayPathOf(from);
    const seen = byFile.get(key) ?? [];
    seen.push(displayPathOf(to));
    byFile.set(key, seen);
  }
  return byFile;
}

/**
 * The files of a run that only tests run: each one `isTest` accepts,
 * unless a file it doesn't accept imports it, directly or through other
 * files. A test folder's helper that production imports is production's.
 */
export function filesOnlyTestsRun(
  db: Database,
  files: readonly string[],
  isTest: (file: string) => boolean,
): ReadonlySet<string> {
  const onlyTests = new Set(files.filter(isTest));
  if (onlyTests.size === 0) {
    return onlyTests;
  }
  const imported = importedFilesByFile(db, (file) => file);
  // Grows while it is read, by each test file production turns out to run.
  const production = files.filter((file) => !onlyTests.has(file));
  for (const file of production) {
    for (const one of imported.get(file) ?? []) {
      if (onlyTests.delete(one)) {
        production.push(one);
      }
    }
  }
  return onlyTests;
}
