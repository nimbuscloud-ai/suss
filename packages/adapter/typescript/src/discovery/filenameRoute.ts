/**
 * Turns where a file is into the route path it serves, following the
 * convention its pack declares.
 *
 * The path starts below a directory with a name such as `app`. A folder
 * above that one can have the same name: a container often has the
 * project in `/app`, and a workspace can have a package in `apps/app`.
 * So the search starts at the run's root, and the package the file is in
 * decides between two.
 */

import fs from "node:fs";
import path from "node:path";

import { recordFileDependency } from "../depTracking.js";

import type { BindingExtraction } from "@suss/extractor";

type FilenameRoute = Extract<
  BindingExtraction["path"],
  { type: "fromFilename" }
>;

/**
 * The route a file serves, or null when the file is outside the root
 * the pack named. Placeholders come out in `{name}` form, which the
 * checker's path comparison already treats as equal to `:name`.
 */
export function routePathFromFile(
  filePath: string,
  convention: FilenameRoute,
  runRoot?: string,
): string | null {
  const directory = routingDirectoryOf(filePath, convention.root, runRoot);
  if (directory === null) {
    return null;
  }

  const belowRoot = filePath
    .slice(directory.length)
    .replace(/\.[^./]+$/, "")
    .split("/")
    .filter((segment) => segment.length > 0);
  const parts: string[] = [];
  belowRoot.forEach((segment, index) => {
    const isBasename = index === belowRoot.length - 1;
    for (const part of splitSegment(segment, convention)) {
      const rewritten = rewriteSegment(part, convention, isBasename);
      if (rewritten !== null) {
        parts.push(rewritten);
      }
    }
  });
  return `/${parts.join("/")}`;
}

/** The directory a file's route path is measured from, or null when no directory above it has the root's name. */
export function routingDirectoryOf(
  filePath: string,
  root: string,
  runRoot?: string,
): string | null {
  const all = directoriesCalled(root, filePath);
  if (all.length === 0) {
    return null;
  }
  const project = projectAround(filePath, runRoot);
  const found =
    project === undefined ? all : all.filter((one) => isBelow(one, project));
  if (found.length < 2) {
    return found[0] ?? null;
  }
  // The first one counts, since `app/api/app/route.ts` serves `/api/app`.
  // Which folder the run's root is in only decides when there's no package.
  return (
    firstInItsPackage(found, filePath) ??
    found.find((one) => runRoot !== undefined && isBelow(one, runRoot)) ??
    found[0] ??
    null
  );
}

/**
 * The run's root when it's the package a file belongs to, which makes
 * the folders above it no part of the project. Without a `package.json`
 * it may be the routing directory itself, as in a run over `--dir app`.
 */
export function projectAround(
  filePath: string,
  runRoot: string | undefined,
): string | undefined {
  return runRoot !== undefined &&
    isBelow(filePath, runRoot) &&
    isPackage(runRoot)
    ? runRoot
    : undefined;
}

/** Each directory above a file whose path ends in the root's name, the outermost first. */
function directoriesCalled(root: string, filePath: string): string[] {
  const parts = filePath.split("/");
  const rootParts = root.split("/").filter((part) => part.length > 0);
  return parts.flatMap((_, start) => {
    const end = start + rootParts.length;
    const isRoot =
      end < parts.length &&
      rootParts.every((part, index) => parts[start + index] === part);
    return isRoot ? [parts.slice(0, end).join("/")] : [];
  });
}

/** The first of these directories below the nearest package that has one, or null when none is in a package. */
function firstInItsPackage(
  directories: readonly string[],
  filePath: string,
): string | null {
  let above = path.dirname(filePath);
  while (above !== path.dirname(above)) {
    const inside = directories.find((one) => isBelow(one, above));
    if (inside !== undefined && isPackage(above)) {
      return inside;
    }
    above = path.dirname(above);
  }
  return null;
}

function isPackage(directory: string): boolean {
  const manifest = path.join(directory, "package.json");
  // One that isn't there is recorded too, since adding it moves the route.
  recordFileDependency(manifest);
  return fs.existsSync(manifest);
}

function isBelow(file: string, directory: string): boolean {
  return file.startsWith(directory.endsWith("/") ? directory : `${directory}/`);
}

/** A flat route writes its whole path in one filename, split on dots. */
function splitSegment(segment: string, convention: FilenameRoute): string[] {
  return convention.flat === true ? segment.split(".") : [segment];
}

/**
 * One path segment, or null when the framework drops it: a filename
 * naming the file's role, a directory in parentheses that only groups
 * files.
 */
function rewriteSegment(
  segment: string,
  convention: FilenameRoute,
  isBasename: boolean,
): string | null {
  if (segment.length === 0) {
    return null;
  }
  // Only the filename decides the file's role. A directory called
  // `route` is a path segment like any other.
  if (isBasename && (convention.dropBasenames ?? []).includes(segment)) {
    return null;
  }
  if (convention.dropParenthesized === true && isGrouping(segment)) {
    return null;
  }
  return parameterName(segment, convention) ?? segment;
}

/**
 * A directory that organises files without appearing in the URL. Next
 * writes three of these: `(shop)` groups routes, `@modal` marks a slot
 * rendered alongside them, and a leading underscore keeps a directory
 * out of routing altogether.
 */
function isGrouping(segment: string): boolean {
  if (segment.startsWith("@")) {
    return true;
  }
  if (segment.startsWith("_")) {
    return true;
  }
  return segment.startsWith("(") && segment.endsWith(")");
}

/**
 * The parameter a segment declares, or null when it declares none. A
 * catch-all (`[...slug]`) takes one or more segments and comes out as
 * `{slug+}`. An optional catch-all (`[[...slug]]`) takes any number,
 * the folder's own path included, and comes out as `{slug*}`.
 */
function parameterName(
  segment: string,
  convention: FilenameRoute,
): string | null {
  if (convention.dynamic === "brackets") {
    const inner = segment.replace(/^\[+/, "").replace(/\]+$/, "");
    if (inner === segment) {
      return null;
    }
    if (!inner.startsWith("...")) {
      return `{${inner}}`;
    }
    return `{${inner.slice(3)}${segment.startsWith("[[") ? "*" : "+"}}`;
  }
  if (convention.dynamic === "dollarPrefix" && segment.startsWith("$")) {
    return `{${segment.slice(1)}}`;
  }
  return null;
}
