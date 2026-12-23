import fs from "node:fs";
import path from "node:path";

/**
 * The paths that have something at them now: a file, or a folder for a
 * path that ends with a slash. An import is looked for under several names
 * in one folder, so each folder is listed once and only a name found in it
 * is checked on its own. Names are compared without case first, since some
 * file systems open `Sizes.ts` for `sizes.ts`.
 */
export function existingAmong(paths: Iterable<string>): string[] {
  const listed = new Map<string, ReadonlySet<string>>();
  const namesIn = (folder: string): ReadonlySet<string> => {
    const known = listed.get(folder);
    if (known !== undefined) {
      return known;
    }
    const names = new Set(
      entriesOf(folder).map((entry) => entry.toLowerCase()),
    );
    listed.set(folder, names);
    return names;
  };
  return [...new Set(paths)].filter(
    (one) =>
      namesIn(path.dirname(one)).has(path.basename(one).toLowerCase()) &&
      isThere(one),
  );
}

function isThere(asked: string): boolean {
  // Without the slash, since asking for `sizes.ts/` throws.
  const stat = fs.statSync(path.resolve(asked), { throwIfNoEntry: false });
  return asked.endsWith("/")
    ? stat?.isDirectory() === true
    : stat?.isFile() === true;
}

function entriesOf(folder: string): string[] {
  try {
    return fs.readdirSync(folder);
  } catch {
    return [];
  }
}
