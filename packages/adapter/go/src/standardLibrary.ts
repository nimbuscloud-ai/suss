/**
 * The methods of a Go standard library type, from a table generated from
 * one Go release's api files. A module sees the library of the release its
 * go.mod `go` line asks for, so a type or method that came later is left
 * out. A type the table does not list, such as a third-party one, is not
 * known at all.
 */

import {
  STANDARD_LIBRARY_ALIASES,
  STANDARD_LIBRARY_RELEASE,
  STANDARD_LIBRARY_TYPES,
} from "./standardLibraryTypes.js";

import type { GoModule } from "./modules.js";

/** A Go 1 minor release, such as 21 for Go 1.21. */
export type GoRelease = number;

/** Go reads a go.mod with no `go` line as asking for Go 1.16. */
const WITHOUT_GO_LINE: GoRelease = 16;

const NEWEST = releaseOf(STANDARD_LIBRARY_RELEASE.slice("go".length));

const SINCE = /^@1\.(\d+)/;
const METHOD = /(\w+)\((\d+)\)(?:@1\.(\d+))?/g;

/**
 * The release whose standard library a module's files see. A file in no
 * module sees the newest release the table lists.
 */
export function goReleaseOf(
  module: Pick<GoModule, "goVersion"> | null,
): GoRelease {
  if (module === null) {
    return NEWEST;
  }
  return module.goVersion === null
    ? WITHOUT_GO_LINE
    : releaseOf(module.goVersion);
}

function releaseOf(version: string): GoRelease {
  return Number(/^1\.(\d+)/.exec(version)?.[1] ?? 0);
}

/**
 * The methods the standard library type `name` in the package at `path`
 * has in `release`, each with how many parameters it takes, or null when
 * that release has no such type.
 */
export function standardLibraryMethodsOf(
  path: string,
  name: string,
  release: GoRelease,
): ReadonlyMap<string, number> | null {
  return methodsListedFor(`${path}.${name}`, release);
}

/** Whether a package of the standard library declares `name` as a type, in any release the table lists. */
export function isStandardLibraryType(path: string, name: string): boolean {
  return Object.hasOwn(STANDARD_LIBRARY_TYPES, `${path}.${name}`);
}

/** Packages such as `testing` and `net/http/httptest`, whose values only test code makes. */
const FOR_TESTS = /(^|\/)(testing|\w+test)([/.]|$)/;

/**
 * Every standard library type in `release` with a method called one of
 * `names`, by import path and type name such as `net/http.Client`, with
 * its methods. Production code never gets a value of a type from a
 * package for tests, so those are left out.
 */
export function standardLibraryTypesWith(
  names: ReadonlySet<string>,
  release: GoRelease,
): Map<string, ReadonlyMap<string, number>> {
  const found = new Map<string, ReadonlyMap<string, number>>();
  for (const type of Object.keys(STANDARD_LIBRARY_TYPES)) {
    const methods = FOR_TESTS.test(type)
      ? null
      : methodsListedFor(type, release);
    if (methods !== null && [...methods.keys()].some((one) => names.has(one))) {
      found.set(type, methods);
    }
  }
  return found;
}

/**
 * One text for a type from a package outside the run, `io/fs.FileInfo`,
 * the same for `os.FileInfo`, which is another name for it. The table has
 * every such name in the standard library. Another module can have one
 * too, and suss reads that as a type of its own.
 */
export function libraryTypeText(path: string, name: string): string {
  const type = `${path}.${name}`;
  return STANDARD_LIBRARY_ALIASES[type] ?? type;
}

function methodsListedFor(
  type: string,
  release: GoRelease,
): ReadonlyMap<string, number> | null {
  const listed = STANDARD_LIBRARY_TYPES[type];
  const since = Number(SINCE.exec(listed ?? "")?.[1] ?? 0);
  if (listed === undefined || since > release) {
    return null;
  }

  const methods = new Map<string, number>();
  for (const [, method = "", count, added] of listed.matchAll(METHOD)) {
    if (Number(added ?? since) <= release) {
      methods.set(method, Number(count));
    }
  }
  return methods;
}
