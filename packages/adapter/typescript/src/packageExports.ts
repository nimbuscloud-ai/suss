// packageExports.ts: resolve the reachable source files behind a
// package's public API from package.json (`exports`, `types`, `main`,
// `module`). Folder mapping and tsconfig lookup live in
// `packageExportSources.ts`; pattern expansion lives in
// `packageExportPatterns.ts`.

import fs from "node:fs";
import path from "node:path";

import { RunReads } from "@suss/extractor";

import {
  buildPatternIndex,
  createSourceListingCache,
  expandPatternRule,
} from "./packageExportPatterns.js";
import {
  CODE_EXTENSION,
  createTsconfigLoader,
  DECLARATION_EXTENSION,
  isFile,
  resolveSourceFile,
} from "./packageExportSources.js";
import { createProgramMemo } from "./programMemo.js";
import { runReadsOf } from "./runReads.js";

import type { Project } from "ts-morph";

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
   * from this entry. `"."` -> `[]`, `"./schemas"` -> `["schemas"]`.
   */
  exportPathPrefix: string[];
  /** Absolute path to the resolved source file. */
  sourceFile: string;
  /**
   * Absolute path to the file the manifest points at before the
   * output-to-source mapping, usually a built declaration file.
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
  /** Tsconfig files read or checked while resolving output mappings. */
  configFiles: string[];
  /** Listing globs scanned while expanding pattern exports. */
  watchedGlobs: string[];
}

export type ExportTarget =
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
  scripts?: Record<string, unknown>;
}

/**
 * Resolve a package's publicly reachable source files.
 *
 * Supply `srcRoot` when the package's source lives somewhere other
 * than `src/`: otherwise the resolver tries `src/` first for `dist/`
 * paths and falls back to tsconfig `outDir` / `declarationDir` / `rootDir`.
 */
export function resolvePackageExports(
  packageJsonPath: string,
  opts: { srcRoot?: string; reads?: RunReads } = {},
): ResolvePackageExportsResult {
  const absPkgJson = path.resolve(packageJsonPath);
  const pkgDir = path.dirname(absPkgJson);
  const pkg = JSON.parse(fs.readFileSync(absPkgJson, "utf8")) as PackageJson;

  const packageName = pkg.name ?? path.basename(pkgDir);
  const warnings: string[] = [];
  const entries: ResolvedPackageExport[] = [];
  const unresolved: UnresolvedPackageExport[] = [];
  const configFiles = new Set<string>();
  const watchedGlobs = new Set<string>();
  const reads = opts.reads;

  reads?.file(absPkgJson);

  const tsconfigLoader = createTsconfigLoader(
    pkgDir,
    pkg.scripts,
    reads,
    configFiles,
  );
  const listingCache = createSourceListingCache(reads, watchedGlobs);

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
      codeCandidates.find((candidate) =>
        DECLARATION_EXTENSION.test(candidate),
      ) ??
      codeCandidates[0] ??
      "";
    const preferredPublished = path.resolve(pkgDir, publishedCandidate);
    for (const distPath of codeCandidates) {
      const src = resolveSourceFile(
        pkgDir,
        distPath,
        opts.srcRoot,
        tsconfigLoader,
      );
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
    const exportsRecord = exportsField as Record<string, ExportTarget>;
    const keys = Object.keys(exportsRecord);
    if (keys.some((key) => key.startsWith("."))) {
      const patternIndex = buildPatternIndex(exportsRecord);
      for (const [key, value] of Object.entries(exportsRecord)) {
        if (value === null) {
          warnings.push(`export ${key} is null (privacy marker)`);
          continue;
        }
        if (patternIndex.multiStarKeys.has(key)) {
          const targets: string[] = [];
          collectNestedConditions(value, targets);
          if (targets.length > 0 && !targets.some(isCodePath)) {
            continue;
          }
          warnings.push(`pattern export ${key} not supported`);
          unresolved.push({
            subPath: normalizeSubPath(key),
            entry: key,
            reason: `suss doesn't read an entry with multiple wildcards ("${key}")`,
          });
          continue;
        }
        const rule = patternIndex.rulesByKey.get(key);
        if (rule !== undefined) {
          const candidates = collectConditions(
            rule.value,
            warnings,
            unresolved,
            rule.key,
          );
          expandPatternRule({
            rule,
            codeCandidates: candidates.filter(isCodePath),
            pkgDir,
            packageName,
            srcRoot: opts.srcRoot,
            patternIndex,
            tsconfigLoader,
            listingCache,
            entries,
            unresolved,
            warnings,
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

  return {
    packageName,
    entries,
    unresolved,
    warnings,
    configFiles: [...configFiles].sort(),
    watchedGlobs: [...watchedGlobs].sort(),
  };
}

interface CachedPackageExports {
  result: ResolvePackageExportsResult;
  pkgStamp: string;
  configStamps: ReadonlyArray<readonly [path: string, stamp: string]>;
  globHashes: ReadonlyArray<readonly [glob: string, hash: string]>;
}

const packageExportsCache = new Map<string, CachedPackageExports>();
const exportsByProject = createProgramMemo<
  Project,
  Map<string, ResolvePackageExportsResult>
>();

function fileStamp(filePath: string): string {
  try {
    const stat = fs.statSync(filePath);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return "unreadable";
  }
}

function cachedStillValid(entry: CachedPackageExports): boolean {
  for (const [cfgPath, stamp] of entry.configStamps) {
    if (fileStamp(cfgPath) !== stamp) {
      return false;
    }
  }
  if (entry.globHashes.length > 0) {
    const probe = new RunReads();
    for (const [glob, expected] of entry.globHashes) {
      probe.list(glob);
      if (probe.listings.get(glob) !== expected) {
        return false;
      }
    }
  }
  return true;
}

export function resolvePackageExportsCached(
  packageJsonPath: string,
  reads?: RunReads,
): ResolvePackageExportsResult {
  const absPkgJson = path.resolve(packageJsonPath);
  const pkgStamp = fileStamp(absPkgJson);
  const cached = packageExportsCache.get(absPkgJson);
  if (
    cached !== undefined &&
    cached.pkgStamp === pkgStamp &&
    cachedStillValid(cached)
  ) {
    if (reads !== undefined) {
      reads.file(absPkgJson);
      for (const cf of cached.result.configFiles) {
        reads.file(cf);
      }
      for (const glob of cached.result.watchedGlobs) {
        reads.list(glob);
      }
    }
    return cached.result;
  }

  const runReads = reads ?? new RunReads();
  const fresh = resolvePackageExports(absPkgJson, { reads: runReads });
  const configStamps = fresh.configFiles.map(
    (cf) => [cf, fileStamp(cf)] as const,
  );
  const globHashes = fresh.watchedGlobs.flatMap((glob) => {
    const hash = runReads.listings.get(glob);
    return hash === undefined ? [] : ([[glob, hash]] as const);
  });
  packageExportsCache.set(absPkgJson, {
    result: fresh,
    pkgStamp,
    configStamps,
    globHashes,
  });
  return fresh;
}

/**
 * Resolve once per `(project, package.json)` and register every read
 * manifest, tsconfig, and pattern directory listing on `runReadsOf(project)`.
 */
export function resolvePackageExportsForProject(
  project: Project,
  packageJsonPath: string,
): ResolvePackageExportsResult {
  const absPkgJson = path.resolve(packageJsonPath);
  let byPath = exportsByProject.get(project, project);
  if (byPath === undefined) {
    byPath = new Map();
    exportsByProject.set(project, project, byPath);
  }
  const memoized = byPath.get(absPkgJson);
  if (memoized !== undefined) {
    return memoized;
  }
  const fresh = resolvePackageExportsCached(absPkgJson, runReadsOf(project));
  byPath.set(absPkgJson, fresh);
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
  return key.startsWith("./") ? key.slice(2) : key;
}

function subPathToPrefix(subPath: string): string[] {
  if (subPath === ".") {
    return [];
  }
  return subPath.split("/").filter((s) => s.length > 0);
}

function isCodePath(filePath: string): boolean {
  const ext = path.extname(filePath);
  return ext === "" || CODE_EXTENSION.test(filePath);
}
