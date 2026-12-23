/**
 * Links among the folders suss writes to and cleans up.
 *
 * git stores links, so a checkout can come with a `.suss` folder, or a
 * folder in it, that is a link to somewhere else. suss creates, replaces
 * and deletes files there, which is only safe in a folder of its own. So
 * it follows a link on the way to the cache as far as the repository
 * reaches, and it doesn't follow any link in the cache.
 */

import fs from "node:fs";
import path from "node:path";

import { isSameOrUnder } from "@suss/behavioral-ir/files";

import { checkoutOf } from "./checkout.js";

export function isLink(file: string): boolean {
  return (
    fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() === true
  );
}

/** Whether a file or folder straight in `dir` is a link. */
export function hasLinkIn(dir: string): boolean {
  return entriesIn(dir).some((entry) => entry.isSymbolicLink());
}

/** What is in `dir`, or nothing when it can't be read. */
export function entriesIn(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/**
 * The first link on the way from `base` to the file or folder `inside` it
 * that leads out of the repository `base` is in, or out of `base` itself
 * outside git. Null when there is none. A link to something missing counts,
 * because writing through it would create that, and so does a link into
 * git's own folder.
 */
export function linkLeadingOut(
  base: string,
  inside: readonly string[],
): string | null {
  let at = path.resolve(base);
  for (const part of inside) {
    at = path.join(at, part);
    if (isLink(at) && !leadsInto(at, repositoryAround(base))) {
      return at;
    }
  }
  return null;
}

function repositoryAround(base: string): string {
  const real = fs.realpathSync(base);
  const top = checkoutOf(base)?.root;
  return top !== undefined && isSameOrUnder(real, top) ? top : real;
}

function leadsInto(link: string, folder: string): boolean {
  try {
    const to = fs.realpathSync(link);
    return (
      isSameOrUnder(to, folder) && !isInGitFolder(path.relative(folder, to))
    );
  } catch {
    return false;
  }
}

/** Ignores case, since a link written `.GIT` leads to the same folder on macOS and Windows. */
function isInGitFolder(relative: string): boolean {
  return relative.toLowerCase().split(path.sep).includes(".git");
}
