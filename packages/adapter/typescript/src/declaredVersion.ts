/**
 * declaredVersion.ts, the major version of a package the project says
 * it depends on.
 *
 * Express 4 and 5 treat a rejected promise differently, so which one a
 * project runs decides what a throw in an async route does. A checkout
 * often has no node_modules, so the version comes from the range that
 * the nearest package.json listing the package declares. A range written
 * `catalog:` is looked up in the workspace catalog, which pnpm keeps in
 * pnpm-workspace.yaml, Yarn in .yarnrc.yml and Bun in the root
 * package.json. Files are read through the project's file system, and
 * each is recorded as a dependency of the summary being built.
 */

import path from "node:path";

import { recordFileDependency } from "./depTracking.js";

import type { FileSystemHost } from "ts-morph";

export interface DeclaredVersion {
  /** The range as written, after a catalog lookup. */
  range: string;
  /** The major version every version in the range has, or null when they differ or don't read. */
  major: number | null;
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

export function createVersionReader(host: FileSystemHost): VersionReader {
  const looked = new Map<string, Lookup>();
  const files: Files = {
    text: (filePath) => readText(host, filePath),
    hasGit: (dir) => host.directoryExistsSync(path.join(dir, ".git")),
  };
  return (fromDir, pkg) => {
    const key = `${pkg}\u0000${fromDir}`;
    const lookup = looked.get(key) ?? declaredFrom(files, fromDir, pkg);
    looked.set(key, lookup);
    for (const file of lookup.files) {
      recordFileDependency(file);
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

function declaredFrom(files: Files, fromDir: string, pkg: string): Lookup {
  const read: string[] = [];
  for (const dir of directoriesUp(files, fromDir)) {
    const manifestPath = path.join(dir, "package.json");
    const manifest = readJson(files, manifestPath);
    if (manifest === undefined) {
      continue;
    }
    read.push(manifestPath);
    const written = rangeIn(manifest, pkg);
    if (written === undefined) {
      continue;
    }
    const catalog = written.startsWith("catalog:")
      ? written.slice("catalog:".length).trim()
      : undefined;
    const range =
      catalog === undefined
        ? written
        : catalogRange(files, { catalog, pkg, dir, read });
    return {
      found: { range: range ?? written, major: majorOf(range ?? "") },
      files: read,
    };
  }
  return { found: null, files: read };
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

/** A catalog lookup: which catalog, for which package, starting where, and the files read so far. */
interface CatalogLookup {
  catalog: string;
  pkg: string;
  dir: string;
  read: string[];
}

/** The range a workspace catalog gives the package, or null when no catalog file up from the directory lists it. */
function catalogRange(files: Files, lookup: CatalogLookup): string | null {
  const { pkg, read } = lookup;
  const name = lookup.catalog === "" ? "default" : lookup.catalog;
  for (const up of directoriesUp(files, lookup.dir)) {
    for (const file of ["pnpm-workspace.yaml", ".yarnrc.yml"]) {
      const filePath = path.join(up, file);
      const text = files.text(filePath);
      if (text === undefined) {
        continue;
      }
      read.push(filePath);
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

const KEY_LINE =
  /^(\s*)(?:"([^"]+)"|'([^']+)'|([^\s"'#][^:#]*?))\s*:\s*(?:"([^"]*)"|'([^']*)'|([^#]*?))\s*(?:#.*)?$/;

/**
 * `pkg` under the default catalog, `catalog:` at the top level or
 * `catalogs.default`, or under a named one in `catalogs`.
 */
export function yamlCatalogEntry(
  text: string,
  name: string,
  pkg: string,
): string | undefined {
  let top: string | null = null;
  let catalogIndent: number | null = null;
  let current: string | null = null;
  for (const line of text.split("\n")) {
    const parts = KEY_LINE.exec(line);
    if (parts === null || line.trim().startsWith("#")) {
      continue;
    }
    const indent = parts[1]?.length ?? 0;
    const key = parts[2] ?? parts[3] ?? parts[4] ?? "";
    const value = parts[5] ?? parts[6] ?? parts[7] ?? "";
    if (indent === 0) {
      top = key;
      catalogIndent = null;
      current = null;
      continue;
    }
    if (top === "catalog" && name === "default" && key === pkg) {
      return value;
    }
    if (top !== "catalogs") {
      continue;
    }
    catalogIndent ??= indent;
    if (indent === catalogIndent) {
      current = key;
      continue;
    }
    if (current === name && key === pkg) {
      return value;
    }
  }
  return undefined;
}

const VERSION_TOKEN =
  /^[~^=v]*(\d+)(?:\.(?:\d+|[xX*])){0,2}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * The major version every version a range admits has: 4 for `^4.18.2`,
 * `~4.21.0` or `4.x`. Null for a range that spans majors, has an open
 * bound, or points somewhere other than the registry.
 */
export function majorOf(range: string): number | null {
  const written = range.trim();
  const unaliased = written.startsWith("npm:")
    ? written.slice(written.lastIndexOf("@") + 1)
    : written;
  const tokens = unaliased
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
