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
import { isGone, isRefusal, systemWordsFor } from "./systemErrors.js";

/** Whether `file` is a link, or could be one because the system won't let suss look. */
export function mayBeLink(file: string): boolean {
  return orWhenRefused(
    () => isLink(file),
    () => true,
  );
}

/** Whether something straight in `dir` is a link, or could be one because the system won't let suss list `dir`. */
export function mayHaveLinkIn(dir: string): boolean {
  return orWhenRefused(
    () =>
      fs
        .readdirSync(dir, { withFileTypes: true })
        .some((entry) => entry.isSymbolicLink()),
    (error) => !isGone(error),
  );
}

function isLink(file: string): boolean {
  return (
    fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() === true
  );
}

/**
 * What `look` finds, or what `refused` says when the system won't let suss
 * look. A machine that ran out of something still ends the run, because it
 * could give another answer a moment later.
 */
function orWhenRefused<T>(look: () => T, refused: (error: unknown) => T): T {
  try {
    return look();
  } catch (error) {
    if (isRefusal(error) || isGone(error)) {
      return refused(error);
    }
    throw error;
  }
}

/** What is in `dir`, or nothing when it can't be read. */
export function entriesIn(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** A file or folder suss doesn't write to or through. */
export interface Obstacle {
  at: string;
  /** The rest of a sentence that starts with the path. */
  why: string;
}

/**
 * The first thing on the way from `base` to the file or folder `inside` it
 * that keeps suss from writing there, or null. One is a link that leads out
 * of the repository `base` is in, or out of `base` itself outside git. A
 * link to something missing counts, because writing through it would create
 * that, and so does a link into git's own folder. The other is a folder the
 * system won't let suss look into, where any of that could be.
 */
export function obstacleOnTheWay(
  base: string,
  inside: readonly string[],
): Obstacle | null {
  let folder = path.resolve(base);
  for (const part of inside) {
    const at = path.join(folder, part);
    const obstacle = obstacleAt(at, () => repositoryAround(base));
    if (obstacle !== null) {
      return obstacle;
    }
    folder = at;
  }
  return null;
}

/**
 * The first link on the way to `folder` that leads out of the repository
 * the link is in, or null. Outside git, that is the folder suss was started
 * in, and a link of the machine's own, such as `/tmp` on macOS, doesn't
 * count.
 */
export function linkOutOnTheWayTo(folder: string): Obstacle | null {
  const full = path.resolve(folder);
  let above = path.parse(full).root;
  for (const part of path.relative(above, full).split(path.sep)) {
    const at = path.join(above, part);
    const obstacle = mayBeLink(at) ? linkOutAt(at, above) : null;
    if (obstacle !== null) {
      return obstacle;
    }
    above = at;
  }
  return null;
}

function linkOutAt(link: string, above: string): Obstacle | null {
  if (checkoutOf(above) !== null) {
    return obstacleAt(link, () => repositoryAround(above));
  }
  const started = process.cwd();
  return leadsInto(above, started) ? obstacleAt(link, () => started) : null;
}

function obstacleAt(at: string, repository: () => string): Obstacle | null {
  return orWhenRefused<Obstacle | null>(
    () =>
      isLink(at) && !leadsInto(at, repository())
        ? { at, why: "is a link that leads out of the repository" }
        : null,
    (error) => ({
      at: path.dirname(at),
      why: `can't be opened as a folder (${systemWordsFor(error)})`,
    }),
  );
}

/** Whether `folder` really is in the repository around `base`, past every link. */
export function isInRepositoryOf(base: string, folder: string): boolean {
  return leadsInto(folder, repositoryAround(base));
}

/**
 * The same for a file or folder that may not be there yet: whether it would
 * be in the repository. False when `base` itself isn't there.
 */
export function wouldBeInRepositoryOf(base: string, file: string): boolean {
  return orWhenRefused(
    () => isInRepositoryOf(base, nearestThere(file)),
    () => false,
  );
}

/** The path itself, or the nearest folder above it that is there. A link counts, also one that leads nowhere. */
function nearestThere(file: string): string {
  const full = path.resolve(file);
  const above = path.dirname(full);
  const isThere = fs.lstatSync(full, { throwIfNoEntry: false }) !== undefined;
  return isThere || above === full ? full : nearestThere(above);
}

function repositoryAround(base: string): string {
  const real = fs.realpathSync(base);
  const top = checkoutOf(base)?.root;
  return top !== undefined && isSameOrUnder(real, top) ? top : real;
}

function leadsInto(link: string, folder: string): boolean {
  return orWhenRefused(
    () => {
      const to = fs.realpathSync(link);
      return (
        isSameOrUnder(to, folder) && !isInGitFolder(path.relative(folder, to))
      );
    },
    () => false,
  );
}

/** Ignores case, since a link written `.GIT` leads to the same folder on macOS and Windows. */
function isInGitFolder(relative: string): boolean {
  return relative.toLowerCase().split(path.sep).includes(".git");
}
