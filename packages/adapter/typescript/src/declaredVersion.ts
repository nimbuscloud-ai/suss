/**
 * declaredVersion.ts, the version of a package the project says it
 * depends on.
 *
 * Express 4 and 5 treat a rejected promise differently, so which one a
 * project runs decides what a throw in an async route does. A checkout
 * often has no node_modules, so the version comes from the range that
 * the nearest package.json listing the package declares. A range written
 * `catalog:` is looked up in the workspace catalog, which pnpm keeps in
 * pnpm-workspace.yaml, Yarn in .yarnrc.yml and Bun in the root
 * package.json. Files are read through the project's file system. The
 * cache hears of each one as a dependency of the summary being built, and
 * as one of the run's own reads, since a version is also looked up while
 * no summary is being built.
 */

import path from "node:path";

import semver from "semver";
import { parse } from "yaml";

import { recordFileDependency } from "./depTracking.js";
import { runReadsOf } from "./runReads.js";

import type { FileSystemHost, Project } from "ts-morph";

export interface DeclaredVersion {
  /** The range as written, after a catalog lookup. */
  range: string;
  /** The major version every version in the range has, or null when they differ or don't read. */
  major: number | null;
  /** The directory of the package.json that lists the package. */
  packageDir: string;
}

/** The version of `pkg` declared for a file in `fromDir`, or null when no package.json up from there lists it. */
export type VersionReader = (
  fromDir: string,
  pkg: string,
) => DeclaredVersion | null;

interface Lookup {
  found: DeclaredVersion | null;
  files: string[];
}

export function createVersionReader(project: Project): VersionReader {
  const host = project.getFileSystem();
  const looked = new Map<string, Lookup>();
  const files: Files = {
    text: (filePath) => readText(host, filePath),
    hasGit: (dir) => host.directoryExistsSync(path.join(dir, ".git")),
  };
  return (fromDir, pkg) => {
    const key = `${pkg}\u0000${fromDir}`;
    const lookup = looked.get(key) ?? declaredFrom(files, fromDir, pkg);
    looked.set(key, lookup);
    const readByRun = runReadsOf(project);
    for (const file of lookup.files) {
      recordFileDependency(file);
      readByRun.file(file);
    }
    return lookup.found;
  };
}

/** The reads this module makes of the project's file system. */
interface Files {
  text: (filePath: string) => string | undefined;
  hasGit: (dir: string) => boolean;
}

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];

/**
 * `files` in the result lists every place looked, whether or not a file
 * is there, since one added later nearer to the source changes the answer.
 */
function declaredFrom(from: Files, fromDir: string, pkg: string): Lookup {
  const looked = new Set<string>();
  const files: Files = {
    ...from,
    text: (filePath) => {
      looked.add(filePath);
      return from.text(filePath);
    },
  };
  const found = declarationUp(files, fromDir, pkg);
  return { found, files: [...looked] };
}

function declarationUp(
  files: Files,
  fromDir: string,
  pkg: string,
): DeclaredVersion | null {
  for (const dir of directoriesUp(files, fromDir)) {
    const written = rangeIn(
      readJson(files, path.join(dir, "package.json")),
      pkg,
    );
    if (written === undefined) {
      continue;
    }

    const range = written.startsWith("catalog:")
      ? catalogRange(files, {
          catalog: written.slice("catalog:".length).trim(),
          pkg,
          dir,
        })
      : written;
    return {
      range: range ?? written,
      major: majorOf(range ?? ""),
      packageDir: dir,
    };
  }
  return null;
}

function rangeIn(manifest: unknown, pkg: string): string | undefined {
  for (const field of DEPENDENCY_FIELDS) {
    const range = stringAt(manifest, [field, pkg]);
    if (range !== undefined) {
      return range;
    }
  }
  return undefined;
}

/** From `dir` up to the directory that contains the repository's `.git`, or the root of the disk. */
function* directoriesUp(files: Files, dir: string): Generator<string> {
  let current = path.resolve(dir);
  for (;;) {
    yield current;
    const parent = path.dirname(current);
    if (parent === current || files.hasGit(current)) {
      return;
    }
    current = parent;
  }
}

/** A catalog lookup: which catalog, for which package, and starting where. */
interface CatalogLookup {
  catalog: string;
  pkg: string;
  dir: string;
}

/** The range a workspace catalog gives the package, or null when no catalog file up from the directory lists it. */
function catalogRange(files: Files, lookup: CatalogLookup): string | null {
  const { pkg } = lookup;
  const name = lookup.catalog === "" ? "default" : lookup.catalog;
  for (const up of directoriesUp(files, lookup.dir)) {
    for (const file of ["pnpm-workspace.yaml", ".yarnrc.yml"]) {
      const text = files.text(path.join(up, file));
      if (text === undefined) {
        continue;
      }
      const range = yamlCatalogEntry(text, name, pkg);
      if (range !== undefined) {
        return range;
      }
    }

    const manifest = readJson(files, path.join(up, "package.json"));
    const range = bunCatalogEntry(manifest, name, pkg);
    if (range !== undefined) {
      return range;
    }
  }
  return null;
}

function bunCatalogEntry(
  manifest: unknown,
  name: string,
  pkg: string,
): string | undefined {
  if (manifest === undefined) {
    return undefined;
  }
  const places =
    name === "default"
      ? [
          ["catalog", pkg],
          ["workspaces", "catalog", pkg],
        ]
      : [
          ["catalogs", name, pkg],
          ["workspaces", "catalogs", name, pkg],
        ];
  for (const place of places) {
    const range = stringAt(manifest, place);
    if (range !== undefined) {
      return range;
    }
  }
  return undefined;
}

/**
 * `pkg` under the default catalog, `catalog:` at the top level or
 * `catalogs.default`, or under a named one in `catalogs`.
 */
export function yamlCatalogEntry(
  text: string,
  name: string,
  pkg: string,
): string | undefined {
  const workspace = parseYaml(text);
  const places =
    name === "default"
      ? [
          ["catalog", pkg],
          ["catalogs", "default", pkg],
        ]
      : [["catalogs", name, pkg]];
  for (const place of places) {
    const range = stringAt(workspace, place);
    if (range !== undefined) {
      return range;
    }
  }
  return undefined;
}

function parseYaml(text: string): unknown {
  try {
    // The failsafe schema keeps every scalar a string, so `4.10` stays a version and not the number 4.1.
    return parse(text, { schema: "failsafe", merge: true }) as unknown;
  } catch {
    return undefined;
  }
}

const VERSION_TOKEN =
  /^[~^=v]*(\d+)(?:\.(?:\d+|[xX*])){0,2}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * The major version every version a range admits has: 4 for `^4.18.2`,
 * `~4.21.0` or `4.x`. Null for a range that spans majors, has an open
 * bound, or points somewhere other than the registry.
 */
export function majorOf(range: string): number | null {
  const tokens = unaliased(range)
    .split(/\s+|\|\|/)
    .filter((token) => token !== "" && token !== "-");
  const majors = new Set<number>();
  for (const token of tokens) {
    const version = VERSION_TOKEN.exec(token);
    if (version === null) {
      return null;
    }
    majors.add(Number(version[1]));
  }
  return majors.size === 1 ? ([...majors][0] as number) : null;
}

/** `^5.0.0` in `npm:express@^5.0.0`, and any other range as it is. */
function unaliased(range: string): string {
  const written = range.trim();
  return written.startsWith("npm:")
    ? written.slice(written.lastIndexOf("@") + 1)
    : written;
}

/**
 * Whether a project that declares this runs one of `versions`, an npm
 * range. Unknown for a range that admits others too, for one that isn't
 * a range, as `workspace:*`, and for a package no package.json lists.
 */
export function runsOneOf(
  declared: DeclaredVersion | null,
  versions: string,
): "yes" | "no" | "unknown" {
  const range =
    declared === null ? null : semver.validRange(unaliased(declared.range));
  if (range === null) {
    return "unknown";
  }

  const options = { includePrerelease: true };
  if (semver.subset(range, versions, options)) {
    return "yes";
  }
  return semver.intersects(range, versions, options) ? "unknown" : "no";
}

function stringAt(value: unknown, keys: readonly string[]): string | undefined {
  let current = value;
  for (const key of keys) {
    if (typeof current !== "object" || current === null) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === "string" ? current : undefined;
}

function readText(host: FileSystemHost, filePath: string): string | undefined {
  if (!host.fileExistsSync(filePath)) {
    return undefined;
  }
  try {
    return host.readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
}

function readJson(files: Files, filePath: string): unknown {
  const text = files.text(filePath);
  if (text === undefined) {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
