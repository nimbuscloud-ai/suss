/**
 * How a summary spells a file on disk: relative to the root of the
 * project it was read from, with forward slashes.
 *
 * A summary's id and location are built from this spelling, so two
 * checkouts of one project at different absolute paths write the same
 * summaries, and a diff between them shows only what the code changed.
 * The CLI works out the root once per read and passes it to the reader.
 * A reader called without one measures from the repository the file is
 * in, or from the working directory outside one. A file outside the
 * root gets a path that climbs out of it, never an absolute one.
 */

import fs from "node:fs";
import path from "node:path";

// A spec fetched from a URL keeps the URL, because the fetched copy is a
// temp file with a meaningless name.
const URL_ORIGIN = /^https?:\/\//i;

/** `file` relative to `root`, with forward slashes on every platform. */
export function pathInProject(file: string, root: string): string {
  const relative = path.relative(root, path.resolve(file));
  return relative === "" ? "." : relative.split(path.sep).join("/");
}

/** Whether `file` is `directory` itself or anywhere below it. Both may be relative, read from the same place. */
export function isSameOrUnder(file: string, directory: string): boolean {
  const relative = path.relative(directory, file);
  return !relative.startsWith("..") && !path.isAbsolute(relative);
}

/** The root a reader measures `file` from when its caller gives none. */
export function defaultProjectRoot(file: string): string {
  return repositoryRoot(path.resolve(file)) ?? process.cwd();
}

/**
 * The label a reader puts on the summaries from one document, as in
 * `cloudformation:infra/template.yaml`. Everything downstream tells
 * documents apart by it, and in a repository of services every one has
 * a template.yaml, so the label is the document's path in its project.
 */
export function documentSourceLabel(
  prefix: string,
  origin: string,
  root?: string,
): string {
  if (URL_ORIGIN.test(origin)) {
    return `${prefix}:${origin}`;
  }

  return `${prefix}:${pathInProject(origin, root ?? defaultProjectRoot(origin))}`;
}

/**
 * What the project a folder is in calls itself: the name in the nearest
 * package.json at or above it that has one, which is what a sibling
 * package imports it by. A project without one is called by its folder.
 */
export function projectNameOf(dir: string): string | null {
  const named = namedPackageDirAbove(dir);
  if (named !== null) {
    return packageNameAt(named);
  }
  const folder = folderNameOf(path.resolve(dir));
  return folder.length > 0 ? folder : null;
}

/**
 * What a folder is called. A linked worktree has the name of the main
 * checkout's folder, so every worktree of a repository says the same.
 */
export function folderNameOf(dir: string): string {
  return path.basename(mainCheckoutOf(dir) ?? dir);
}

/**
 * The main checkout, when `dir` is the top of a linked worktree. There
 * `.git` is a file that says which folder git keeps the worktree's own
 * records in, and `commondir` in it leads to the repository's.
 */
function mainCheckoutOf(dir: string): string | null {
  try {
    const written = fs.readFileSync(path.join(dir, ".git"), "utf8");
    const records = path.resolve(dir, written.replace(/^gitdir:/, "").trim());
    const shared = path.resolve(
      records,
      fs.readFileSync(path.join(records, "commondir"), "utf8").trim(),
    );
    return path.basename(shared) === ".git" ? path.dirname(shared) : null;
  } catch {
    // A main checkout, whose .git is a folder, a submodule, or no checkout.
    return null;
  }
}

/**
 * The nearest directory at or above `start` whose package.json has a
 * name. A built `dist/package.json` that only sets `type` is skipped,
 * so a declaration file under `dist/` resolves to the package that
 * built it. A package.json above the repository says where somebody put
 * the checkout, so the walk ends at the repository's top.
 */
export function namedPackageDirAbove(start: string): string | null {
  let at = path.resolve(start);
  for (let up = 0; up < 12; up += 1) {
    if (packageNameAt(at) !== null) {
      return at;
    }

    if (fs.existsSync(path.join(at, ".git"))) {
      break;
    }

    const parent = path.dirname(at);
    if (parent === at) {
      break;
    }
    at = parent;
  }
  return null;
}

/** The files other than a named package.json that make a folder a package. */
const OTHER_MANIFESTS = [
  "pyproject.toml",
  "setup.py",
  "setup.cfg",
  "requirements.txt",
  "Gemfile",
  "go.mod",
  "Cargo.toml",
];

/** A package's folder as a path from the project root, and its package.json name when it has one. */
export interface PackagePlace {
  folder: string;
  workspace?: string;
}

/**
 * The nearest package a document is in, or null when that is the whole
 * repository. A document at the top of a repository can describe any
 * service below it, so it isn't in one. Outside a repository the top is
 * `root`.
 */
export function packageAround(file: string, root: string): PackagePlace | null {
  const document = path.resolve(file);
  const top = repositoryRoot(document) ?? path.resolve(root);
  let dir = path.dirname(document);
  while (dir !== top && isSameOrUnder(dir, top)) {
    const workspace = packageNameAt(dir);
    if (workspace !== null) {
      return { folder: pathInProject(dir, root), workspace };
    }

    if (hasOtherManifest(dir)) {
      return { folder: pathInProject(dir, root) };
    }
    dir = path.dirname(dir);
  }
  return null;
}

function hasOtherManifest(dir: string): boolean {
  return OTHER_MANIFESTS.some((name) => fs.existsSync(path.join(dir, name)));
}

export function packageNameAt(dir: string): string | null {
  try {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(dir, "package.json"), "utf8"),
    ) as { name?: unknown };
    if (typeof manifest.name === "string" && manifest.name.length > 0) {
      return manifest.name;
    }
  } catch {
    // Nothing here, or nothing readable.
  }
  return null;
}

/**
 * The nearest ancestor with a `.git` entry, which a linked worktree
 * writes as a file. A repository vendored inside another is its own root.
 */
function repositoryRoot(file: string): string | null {
  let dir = path.dirname(file);
  for (;;) {
    if (fs.existsSync(path.join(dir, ".git"))) {
      return dir;
    }

    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }

    dir = parent;
  }
}
