// packageExports.ts: resolve the reachable source files behind a
// package's public API.
//
// Reads a package.json, walks its `exports` / `main` / `module` /
// `types` fields, and maps each published entry to the original
// TypeScript source file. The adapter feeds those source paths to
// the `packageExports` discovery variant so a pack can scan one file
// per sub-path without the pack author enumerating names by hand.
//
// v0 scope:
//   - Honors `exports` with string values and conditional objects
//     (prefers `types`, then `default`, then `import`).
//   - Falls back to `types`, then `main`, then `module` when no
//     `exports` field is set.
//   - Replaces `dist/` → `src/` and tries each source extension to
//     recover the pre-build source path, the uniform convention
//     every `@suss/*` package follows. Packages that build
//     elsewhere are expected to pass `srcRoot` explicitly.
//   - Skips pattern exports (`./utils/*`), null-mapped exports
//     (privacy), and the `development` / `require`-only
//     conditionals. Each case is surfaced as a warning on the
//     result so callers can decide how strict to be.

import fs from "node:fs";
import path from "node:path";

import { SOURCE_SUFFIXES } from "./bootstrap/sourceFolders.js";

export interface ResolvedPackageExport {
  /** Name as written in package.json (e.g. `"@suss/behavioral-ir"`). */
  packageName: string;
  /**
   * Sub-path key from the `exports` field, e.g. `"."` for root,
   * `"./schemas"` for `@scope/pkg/schemas`. Stripped of the leading
   * `./` in the returned shape (kept as `"."` for root for clarity).
   */
  subPath: string;
  /**
   * Segments prepended to every export name for bindings produced
   * from this entry. `"."` → `[]`, `"./schemas"` → `["schemas"]`.
   */
  exportPathPrefix: string[];
  /** Absolute path to the resolved source file. */
  sourceFile: string;
  /**
   * Absolute path to the file the manifest points at before the
   * dist to src mapping, usually a built declaration file. A file
   * that imports the package resolves to this one, so it is the key
   * for asking which of this entry's exports a declaration is.
   */
  publishedFile: string;
}

export interface UnresolvedPackageExport {
  /** Sub-path key normalized the same way as ResolvedPackageExport.subPath. */
  subPath: string;
  /** The entry key as written in package.json, such as `"."`, `"./body"`, or `"main"`. */
  entry: string;
  /** Why suss could not read this entry, written to follow "because". */
  reason: string;
}

export interface ResolvePackageExportsResult {
  packageName: string;
  entries: ResolvedPackageExport[];
  unresolved: UnresolvedPackageExport[];
  warnings: string[];
}

type ExportTarget =
  | string
  | null
  | undefined
  | readonly ExportTarget[]
  | { [condition: string]: ExportTarget };

interface PackageJson {
  name?: string;
  main?: string;
  module?: string;
  types?: string;
  exports?: ExportTarget;
}

/**
 * Resolve a package's publicly reachable source files.
 *
 * Supply `srcRoot` when the package's source lives somewhere other
 * than `src/`: otherwise the resolver applies the repo-wide
 * convention (dist → src, .d.ts → .ts).
 */
export function resolvePackageExports(
  packageJsonPath: string,
  opts: { srcRoot?: string } = {},
): ResolvePackageExportsResult {
  const absPkgJson = path.resolve(packageJsonPath);
  const pkgDir = path.dirname(absPkgJson);
  const raw = fs.readFileSync(absPkgJson, "utf8");
  const pkg = JSON.parse(raw) as PackageJson;

  const packageName = pkg.name ?? path.basename(pkgDir);
  const warnings: string[] = [];
  const entries: ResolvedPackageExport[] = [];
  const unresolved: UnresolvedPackageExport[] = [];

  const pushEntry = (
    subPath: string,
    entryName: string,
    candidates: readonly string[],
  ): void => {
    const codeCandidates = candidates.filter(isCodePath);
    if (codeCandidates.length === 0) {
      return;
    }
    const publishedCandidate =
      codeCandidates.find((candidate) => /\.d\.[cm]?ts$/.test(candidate)) ??
      codeCandidates[0] ??
      "";
    const preferredPublished = path.resolve(pkgDir, publishedCandidate);
    for (const distPath of codeCandidates) {
      const src = resolveSourceFor(pkgDir, distPath, opts.srcRoot);
      if (src !== null) {
        entries.push({
          packageName,
          subPath,
          exportPathPrefix: subPathToPrefix(subPath),
          sourceFile: src,
          publishedFile: isFile(preferredPublished)
            ? preferredPublished
            : path.resolve(pkgDir, distPath),
        });
        return;
      }
    }
    const target = codeCandidates[0] ?? "";
    warnings.push(
      `cannot resolve source for ${packageName} ${subPath} (${target})`,
    );
    unresolved.push({
      subPath,
      entry: entryName,
      reason: `suss found no source file for the "${entryName}" entry ("${target}")`,
    });
  };

  const exportsField = pkg.exports;
  if (Array.isArray(exportsField)) {
    const candidates = collectConditions(
      exportsField,
      warnings,
      unresolved,
      ".",
    );
    pushEntry(".", ".", candidates);
  } else if (
    exportsField !== undefined &&
    exportsField !== null &&
    typeof exportsField === "object"
  ) {
    const keys = Object.keys(exportsField);
    const hasSubpaths = keys.some((key) => key.startsWith("."));
    if (hasSubpaths) {
      for (const [key, value] of Object.entries(exportsField)) {
        if (value === null) {
          warnings.push(`export ${key} is null (privacy marker)`);
          continue;
        }
        if (key.includes("*")) {
          const targets: string[] = [];
          collectNestedConditions(value, targets);
          if (targets.length > 0 && !targets.some(isCodePath)) {
            continue;
          }
          warnings.push(`pattern export ${key} not yet supported`);
          unresolved.push({
            subPath: normalizeSubPath(key),
            entry: key,
            reason: `suss doesn't read an entry with a pattern ("${key}")`,
          });
          continue;
        }
        const candidates = collectConditions(value, warnings, unresolved, key);
        pushEntry(normalizeSubPath(key), key, candidates);
      }
    } else if (keys.length > 0) {
      const candidates = collectConditions(
        exportsField,
        warnings,
        unresolved,
        ".",
      );
      pushEntry(".", ".", candidates);
    }
  } else if (typeof exportsField === "string") {
    pushEntry(".", ".", [exportsField]);
  } else {
    // Fall back to top-level fields. Prefer `types`, then `main`, then `module`.
    const topLevel: Array<readonly [string, string]> = [];
    for (const field of ["types", "main", "module"] as const) {
      const value = pkg[field];
      if (typeof value === "string") {
        topLevel.push([field, value]);
      }
    }
    if (topLevel.length > 0) {
      const entryName =
        topLevel.find(([field]) => field === "main")?.[0] ??
        topLevel[0]?.[0] ??
        ".";
      const candidates = distinctStrings(topLevel.map(([, value]) => value));
      pushEntry(".", entryName, candidates);
    }
  }

  return { packageName, entries, unresolved, warnings };
}

/**
 * A run asks for the same package.json many times over, once per
 * (sourceFile × pattern) pair in discovery and once per call the
 * closure places. The cache outlives a run, so the key includes what
 * the file looked like when read: a rewritten package.json in a
 * watching process gets a new key rather than the old entry.
 */
const packageExportsCache = new Map<string, ResolvePackageExportsResult>();

/** A path cannot contain the ASCII unit separator, so the halves stay apart. */
const PATH_STAMP_SEPARATOR = "\u001f";

function packageJsonStamp(packageJsonPath: string): string {
  try {
    const stat = fs.statSync(packageJsonPath);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return "unreadable";
  }
}

export function resolvePackageExportsCached(
  packageJsonPath: string,
): ResolvePackageExportsResult {
  const stamp = packageJsonStamp(packageJsonPath);
  const key = `${packageJsonPath}${PATH_STAMP_SEPARATOR}${stamp}`;
  const cached = packageExportsCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const fresh = resolvePackageExports(packageJsonPath);
  packageExportsCache.set(key, fresh);
  return fresh;
}

/** Drop every resolved package.json. Tests reach for this; a run does not. */
export function clearPackageExportsCache(): void {
  packageExportsCache.clear();
}

const CONDITION_PRIORITY = [
  "source",
  "types",
  "default",
  "import",
  "module",
  "require",
] as const;

function collectConditions(
  value: ExportTarget,
  warnings: string[],
  unresolved: UnresolvedPackageExport[],
  key: string,
): string[] {
  if (value === undefined || value === null) {
    if (value === null) {
      warnings.push(`export ${key} is null (privacy marker)`);
    }
    return [];
  }
  if (typeof value === "string") {
    return [value];
  }
  const found: string[] = [];
  collectNestedConditions(value, found);
  const unique = distinctStrings(found);
  if (unique.length === 0) {
    warnings.push(`export ${key} has no resolvable condition`);
    unresolved.push({
      subPath: normalizeSubPath(key),
      entry: key,
      reason: `the "${key}" entry has no target path suss can read`,
    });
  }
  return unique;
}

function collectNestedConditions(value: ExportTarget, out: string[]): void {
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectNestedConditions(item, out);
    }
    return;
  }
  if (value === undefined || value === null || typeof value !== "object") {
    return;
  }
  const record = value as Record<string, ExportTarget>;
  const seen = new Set<string>();
  for (const cond of CONDITION_PRIORITY) {
    if (cond in record) {
      seen.add(cond);
      collectNestedConditions(record[cond], out);
    }
  }
  for (const [cond, entry] of Object.entries(record)) {
    if (!seen.has(cond)) {
      collectNestedConditions(entry, out);
    }
  }
}

function distinctStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function normalizeSubPath(key: string): string {
  if (key === ".") {
    return ".";
  }
  if (key.startsWith("./")) {
    return key.slice(2);
  }
  return key;
}

function subPathToPrefix(subPath: string): string[] {
  if (subPath === ".") {
    return [];
  }
  return subPath.split("/").filter((s) => s.length > 0);
}

const CODE_EXTENSION = /(\.d\.[cm]?ts|\.[cm]?[jt]sx?)$/;

function isCodePath(filePath: string): boolean {
  const ext = path.extname(filePath);
  return ext === "" || CODE_EXTENSION.test(filePath);
}

function isFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function resolveSourceFor(
  pkgDir: string,
  distPath: string,
  srcRoot: string | undefined,
): string | null {
  // Normalise distPath: "./dist/index.d.ts" → "dist/index.d.ts"
  const rel = distPath.replace(/^\.\//, "");
  // dist/foo/bar.d.ts → src/foo/bar
  const withoutDist = rel.replace(/^dist\//, `${srcRoot ?? "src"}/`);
  const stem = withoutDist.replace(CODE_EXTENSION, "");
  // A direct file (src/body.ts) wins over a folder index (src/body/index.ts),
  // and TypeScript wins over JavaScript at each level.
  for (const suffix of SOURCE_SUFFIXES) {
    const abs = path.resolve(pkgDir, `${stem}${suffix}`);
    if (isFile(abs)) {
      return abs;
    }
  }
  for (const suffix of SOURCE_SUFFIXES) {
    const abs = path.resolve(pkgDir, stem, `index${suffix}`);
    if (isFile(abs)) {
      return abs;
    }
  }
  return null;
}
