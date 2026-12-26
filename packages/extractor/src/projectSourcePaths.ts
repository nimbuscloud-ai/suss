/**
 * Which files in a project are source that somebody wrote for the
 * application. In every language, tooling, tests, build output,
 * dependencies, `*.config.*` files, type declarations and bundles are left
 * out. A folder that declares a project of its own is left to that project,
 * unless the caller reads both as one, as a read of Go modules does.
 */

import fs from "node:fs";
import path from "node:path";

import { isSkippedDirectory } from "./skippedFolders.js";

/** Folders of tests and the fixtures they read, which describe no service of the project's own. */
export const TEST_DIRECTORIES: ReadonlySet<string> = new Set([
  "test",
  "tests",
  "__tests__",
  "__mocks__",
  "__fixtures__",
  "fixtures",
  "e2e",
  "e2e-tests",
  "cypress",
]);

/** On top of the folders `isSkippedDirectory` leaves out, which are dependencies, build output and hidden folders. */
const NOT_SOURCE_DIRECTORIES = new Set([
  ...TEST_DIRECTORIES,
  "public",
  "builds",
  "generated",
  "__generated__",
  "scripts",
  "script",
  "tools",
  "config",
  "spec",
]);

/** `orders.test.ts`, `orders.spec.js`, `orders_test.py`, `orders_spec.rb`, `test_orders.py`. */
const TEST_FILE = /[._](test|spec)\.[a-z]+$|^test_[^.]+\.py$/;

/** `vite.config.ts`, `jest.config.cjs`. */
const CONFIG_FILE = /\.config\.[^.]+$/;

/** `server.min.js`, `app-bundle.js`. */
const BUNDLE = /[.-](?:min|bundle|chunk)(\.[cm]?js)$/;

/** A type declaration, or a file some generator wrote. */
const DECLARATION_OR_GENERATED = /\.d\.[cm]?ts$|\.generated\.[cm]?[jt]sx?$/;

/** Whether a relative path is a test file or sits inside a test directory. */
export function isTestPath(relative: string): boolean {
  const segments = relative.split(/[\\/]/);
  const name = segments.pop() ?? "";
  return (
    segments.some((segment) => TEST_DIRECTORIES.has(segment)) ||
    TEST_FILE.test(name)
  );
}

/** Whether a path, relative to its project, is one of the project's own source files. */
export function isProjectSourcePath(relative: string): boolean {
  const segments = relative.split(/[\\/]/);
  const name = segments.pop() ?? "";
  return (
    segments.every(isSourceDirectoryName) &&
    !TEST_FILE.test(name) &&
    !CONFIG_FILE.test(name) &&
    !DECLARATION_OR_GENERATED.test(name) &&
    !BUNDLE.test(name)
  );
}

/** The file a bundle was made from, going by its name: `server.js` for `server.min.js`. Null for a file that isn't named like a bundle. */
export function sourceOfBundle(file: string): string | null {
  return BUNDLE.test(file) ? file.replace(BUNDLE, "$1") : null;
}

const isSourceDirectoryName = (name: string): boolean =>
  !NOT_SOURCE_DIRECTORIES.has(name) && !isSkippedDirectory(name);

/**
 * How many folders down a walk of one project goes. Init's walk for
 * contract files goes as deep, so a spec next to the code is found.
 */
export const PROJECT_WALK_DEPTH = 10;

/**
 * Every file on disk in the project at `root`, apart from the folders of
 * tests, tooling and build output. A folder below it with one of
 * `projectFiles` in it, such as a package.json, is a project of its own.
 * An empty list is for a read that takes those projects in too.
 */
export function filesOfOneProject(
  root: string,
  projectFiles: readonly string[],
): Generator<string> {
  const isOtherProject = (dir: string): boolean =>
    projectFiles.some((name) => fs.existsSync(path.join(dir, name)));
  return filesBelow(root, 0, isOtherProject);
}

function* filesBelow(
  dir: string,
  depth: number,
  isOtherProject: (dir: string) => boolean,
): Generator<string> {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  const directories: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (!entry.isDirectory()) {
      yield full;
      continue;
    }

    if (isSourceDirectoryName(entry.name)) {
      directories.push(full);
    }
  }

  if (depth === PROJECT_WALK_DEPTH) {
    return;
  }
  for (const directory of directories) {
    if (!isOtherProject(directory)) {
      yield* filesBelow(directory, depth + 1, isOtherProject);
    }
  }
}
