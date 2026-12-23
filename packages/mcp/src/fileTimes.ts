/**
 * Whether a file changed before a watch of it started. A build learns which
 * files to watch by reading them, and somebody can edit one between that
 * read and the start of the watch.
 */

import fs from "node:fs";
import path from "node:path";

/** Whether the file was written since then. One that isn't there wasn't. */
export function writtenSince(file: string, since: number): boolean {
  try {
    return fs.statSync(file).ctimeMs >= since;
  } catch {
    return false;
  }
}

/**
 * Whether the file was written since then, or got its path since then by a
 * link. A package manager can install a package as a link to a folder it
 * wrote long before.
 */
export function arrivedSince(file: string, since: number): boolean {
  return writtenSince(file, since) || linkedSince(file, since);
}

function linkedSince(at: string, since: number): boolean {
  const above = path.dirname(at);
  if (above === at) {
    return false;
  }

  try {
    const entry = fs.lstatSync(at);
    return (
      (entry.isSymbolicLink() && entry.ctimeMs >= since) ||
      linkedSince(above, since)
    );
  } catch {
    return false;
  }
}
