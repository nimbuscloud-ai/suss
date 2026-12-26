// packageExportSources.ts: ordered source-folder lookup for package.json
// entries, shared by exact entries and pattern entries.
//
// Keeps `src/` (or `srcRoot`) as the first guess for `dist/` targets,
// strips bundler subfolders (`dist/esm`, `dist/cjs`, `dist/types`,
// `dist/src`), and falls back lazily to `outDir`, `declarationDir`, and
// `rootDir` from the package's tsconfig via `readTsconfigFile`.

import fs from "node:fs";
import path from "node:path";

import { isSameOrUnder } from "@suss/behavioral-ir/files";
import { commonDirectoryOf, type RunReads } from "@suss/extractor";

import { SOURCE_SUFFIXES } from "./bootstrap/sourceFolders.js";
import { readTsconfigFile } from "./bootstrap/tsconfigFile.js";

export const CODE_EXTENSION = /(\.d\.[cm]?ts|\.[cm]?[jt]sx?)$/;
export const DECLARATION_EXTENSION = /\.d\.[cm]?ts$/i;
export const TS_SOURCE_EXTENSION = /\.[cm]?tsx?$/i;

const BUNDLER_SUBFOLDERS =
  /^(?:(?:esm|cjs|types)\/src|(?:esm|cjs|types|src))\//;
const DIST_BUNDLER_PREFIX =
  /^dist\/(?:(?:esm|cjs|types)\/src|(?:esm|cjs|types|src))\//;
const TSC_COMMAND = /(?:^|\s)(?:[\w./-]*\/)?(?:tsc|vue-tsc|ttsc|tsgo)(?:\s|$)/;
const PROJECT_FLAG =
  /(?:^|\s)(?:-p|--project)(?:\s+|=)(?:"([^"]+)"|'([^']+)'|(\S+))/g;

export interface TsconfigMapping {
  readonly outDirs: readonly string[];
  readonly rootDir: string;
}

export interface TsconfigInfo {
  readonly mappings: readonly TsconfigMapping[];
  readonly configFiles: readonly string[];
  /**
   * Non-declaration files included by the tsconfig that builds this
   * package, or null when no build tsconfig was found.
   */
  readonly buildIncludedFiles: ReadonlySet<string> | null;
}

export interface TsconfigLoader {
  readonly pkgDir: string;
  readonly scripts: Record<string, unknown> | undefined;
  readonly reads: RunReads | undefined;
  readonly configFiles: Set<string>;
  loaded: TsconfigInfo | null;
}

export interface SourcePlace {
  /** Folder to resolve an exact file in or list pattern files under. */
  readonly baseDir: string;
  /** Relative file path under `baseDir`, or `""` for directory-only pattern targets. */
  readonly relPath: string;
  /** True when mapped from an output folder (`dist/`, `outDir`, `declarationDir`). */
  readonly remapped: boolean;
  /** Output folders under `baseDir` to skip when listing files. */
  readonly excludeDirs: readonly string[];
}

export function createTsconfigLoader(
  pkgDir: string,
  scripts: Record<string, unknown> | undefined,
  reads: RunReads | undefined,
  configFiles: Set<string>,
): TsconfigLoader {
  return { pkgDir, scripts, reads, configFiles, loaded: null };
}

export function readPackageTsconfigs(loader: TsconfigLoader): TsconfigInfo {
  if (loader.loaded === null) {
    loader.loaded = loadPackageTsconfigs(loader.pkgDir, loader.scripts);
    for (const cf of loader.loaded.configFiles) {
      loader.configFiles.add(cf);
      loader.reads?.file(cf);
    }
  }
  return loader.loaded;
}

/**
 * Candidate source folders for one package.json target path, in priority
 * order. Both exact entries and pattern entries walk this generator so
 * they always agree on precedence:
 *   1. `src/` (and bundler subfolders under `dist/`) for `dist/` targets
 *   2. Direct path for targets already under `src/` or pointing at `.ts`/`.tsx`
 *   3. Tsconfig `outDir` / `declarationDir` -> `rootDir` (and bundler subfolders)
 *   4. Package root / `rootDir` fallback for `dist/` or direct fallback otherwise
 */
export function* sourcePlacesFor(
  pkgDir: string,
  targetPath: string,
  srcRoot: string | undefined,
  loader: TsconfigLoader,
  isDirectTsSource = false,
): Generator<SourcePlace> {
  const rel = targetPath.replace(/^\.\//, "");
  const srcFolder = `${srcRoot ?? "src"}/`;
  const directTs =
    isDirectTsSource ||
    (!DECLARATION_EXTENSION.test(rel) && TS_SOURCE_EXTENSION.test(rel));

  const rawPlaces = rel.startsWith("dist/")
    ? distPlaces(pkgDir, rel, srcRoot, loader)
    : rel.startsWith(srcFolder) || directTs
      ? directSourcePlaces(pkgDir, rel, loader)
      : otherOutputPlaces(pkgDir, rel, loader);

  const seen = new Set<string>();
  for (const place of rawPlaces) {
    const absBase = path.resolve(place.baseDir);
    const key = `${absBase}\u001f${place.relPath}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    yield { ...place, baseDir: absBase };
  }
}

function* distPlaces(
  pkgDir: string,
  rel: string,
  srcRoot: string | undefined,
  loader: TsconfigLoader,
): Generator<SourcePlace> {
  const srcFolder = `${srcRoot ?? "src"}/`;
  yield placeAt(pkgDir, rel.replace(/^dist\//, srcFolder), true, []);
  if (DIST_BUNDLER_PREFIX.test(rel)) {
    yield placeAt(
      pkgDir,
      rel.replace(DIST_BUNDLER_PREFIX, srcFolder),
      true,
      [],
    );
  }

  const tsconfig = readPackageTsconfigs(loader);
  const excludeDirs = outDirsToExclude(pkgDir, tsconfig);
  for (const mapped of tsconfigMappedPlaces(pkgDir, rel, tsconfig)) {
    yield { ...mapped, remapped: true, excludeDirs };
  }

  const defaultSrcDir = path.resolve(pkgDir, srcRoot ?? "src");
  const variants = [rel.replace(/^dist\//, "")];
  if (DIST_BUNDLER_PREFIX.test(rel)) {
    variants.push(rel.replace(DIST_BUNDLER_PREFIX, ""));
  }
  for (const { rootDir } of tsconfig.mappings) {
    if (rootDir === defaultSrcDir) {
      continue;
    }
    for (const variant of variants) {
      yield placeAt(rootDir, variant, true, excludeDirs);
    }
  }
  for (const variant of variants) {
    yield placeAt(pkgDir, variant, true, excludeDirs);
  }
}

function directSourcePlaces(
  pkgDir: string,
  rel: string,
  loader: TsconfigLoader,
): SourcePlace[] {
  const parts = splitDirAndFile(rel);
  const baseDir = path.resolve(pkgDir, parts.dir);
  const excludeDirs =
    baseDir === pkgDir
      ? outDirsToExclude(pkgDir, readPackageTsconfigs(loader))
      : [];
  return [{ baseDir, relPath: parts.file, remapped: false, excludeDirs }];
}

function otherOutputPlaces(
  pkgDir: string,
  rel: string,
  loader: TsconfigLoader,
): SourcePlace[] {
  // Output folders outside `dist/` and `src/` (such as `lib/` or `types/`):
  // try tsconfig mappings before the raw path so built JS does not shadow TS.
  const tsconfig = readPackageTsconfigs(loader);
  const excludeDirs = outDirsToExclude(pkgDir, tsconfig);
  const places: SourcePlace[] = tsconfigMappedPlaces(pkgDir, rel, tsconfig).map(
    (mapped) => ({ ...mapped, remapped: true, excludeDirs }),
  );

  const parts = splitDirAndFile(rel);
  const baseDir = path.resolve(pkgDir, parts.dir);
  places.push({
    baseDir,
    relPath: parts.file,
    remapped: false,
    excludeDirs: baseDir === pkgDir ? excludeDirs : [],
  });
  return places;
}

function placeAt(
  rootDir: string,
  relPath: string,
  remapped: boolean,
  excludeDirs: readonly string[],
): SourcePlace {
  const parts = splitDirAndFile(relPath);
  return {
    baseDir: path.resolve(rootDir, parts.dir),
    relPath: parts.file,
    remapped,
    excludeDirs,
  };
}

export function resolveSourceFile(
  pkgDir: string,
  distPath: string,
  srcRoot: string | undefined,
  loader: TsconfigLoader,
): string | null {
  for (const place of sourcePlacesFor(pkgDir, distPath, srcRoot, loader)) {
    const found = resolveStem(place.baseDir, place.relPath);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

export function resolveStem(baseDir: string, relPath: string): string | null {
  const stem = relPath.replace(CODE_EXTENSION, "");
  // A direct file (src/body.ts) wins over a folder index (src/body/index.ts),
  // and TypeScript wins over JavaScript at each level.
  for (const suffix of SOURCE_SUFFIXES) {
    const abs = path.resolve(baseDir, `${stem}${suffix}`);
    if (!DECLARATION_EXTENSION.test(abs) && isFile(abs)) {
      return abs;
    }
  }
  for (const suffix of SOURCE_SUFFIXES) {
    const abs = path.resolve(baseDir, stem, `index${suffix}`);
    if (!DECLARATION_EXTENSION.test(abs) && isFile(abs)) {
      return abs;
    }
  }
  return null;
}

function splitDirAndFile(relPath: string): { dir: string; file: string } {
  const lastSlash = relPath.lastIndexOf("/");
  if (lastSlash === -1) {
    return { dir: "", file: relPath };
  }
  return {
    dir: relPath.slice(0, lastSlash + 1),
    file: relPath.slice(lastSlash + 1),
  };
}

function tsconfigMappedPlaces(
  pkgDir: string,
  rel: string,
  tsconfig: TsconfigInfo,
): Array<{ baseDir: string; relPath: string }> {
  const parts = splitDirAndFile(rel);
  const absTargetDir = path.resolve(pkgDir, parts.dir);
  const results: Array<{ baseDir: string; relPath: string }> = [];

  for (const { outDirs, rootDir } of tsconfig.mappings) {
    for (const outDir of outDirs) {
      if (!isSameOrUnder(absTargetDir, outDir)) {
        continue;
      }
      const relUnderOut = toPosix(path.relative(outDir, absTargetDir));
      results.push({
        baseDir: path.resolve(rootDir, relUnderOut),
        relPath: parts.file,
      });
      const relWithSlash =
        relUnderOut.length > 0 && !relUnderOut.endsWith("/")
          ? `${relUnderOut}/`
          : relUnderOut;
      if (BUNDLER_SUBFOLDERS.test(relWithSlash)) {
        results.push({
          baseDir: path.resolve(
            rootDir,
            relWithSlash.replace(BUNDLER_SUBFOLDERS, ""),
          ),
          relPath: parts.file,
        });
      }
    }
  }
  return results;
}

function outDirsToExclude(pkgDir: string, tsconfig: TsconfigInfo): string[] {
  const dirs = new Set<string>();
  for (const { outDirs, rootDir } of tsconfig.mappings) {
    for (const outDir of outDirs) {
      if (
        outDir !== pkgDir &&
        outDir !== rootDir &&
        isSameOrUnder(outDir, pkgDir)
      ) {
        dirs.add(outDir);
      }
    }
  }
  return [...dirs];
}

function loadPackageTsconfigs(
  pkgDir: string,
  scripts: Record<string, unknown> | undefined,
): TsconfigInfo {
  const scriptConfigs = scriptTsconfigPaths(pkgDir, scripts);
  const defaultConfig = path.resolve(pkgDir, "tsconfig.json");
  const configFiles = new Set<string>();
  const mappings: TsconfigMapping[] = [];
  const visited = new Set<string>();
  const fromScripts = new Set<string>();
  const fromDefault = new Set<string>();

  const readChain = (
    roots: readonly string[],
    isBuildScript: boolean,
  ): void => {
    const queue = [...roots];
    for (let i = 0; i < queue.length; i++) {
      const cfgPath = path.resolve(queue[i]);
      if (visited.has(cfgPath)) {
        continue;
      }
      visited.add(cfgPath);
      configFiles.add(cfgPath);

      if (!isFile(cfgPath)) {
        continue;
      }
      const read = readTsconfigFile(cfgPath);
      for (const cf of read.configFiles) {
        configFiles.add(path.resolve(cf));
      }
      const parsed = read.parsed;
      if (parsed === null) {
        continue;
      }

      const outDirs = [
        ...new Set(
          [parsed.options.outDir, parsed.options.declarationDir]
            .filter(
              (dir): dir is string => typeof dir === "string" && dir.length > 0,
            )
            .map((dir) => path.resolve(dir)),
        ),
      ];
      const ownSourceFiles = parsed.fileNames
        .map((file) => path.resolve(file))
        .filter(
          (file) =>
            !DECLARATION_EXTENSION.test(file) && isSameOrUnder(file, pkgDir),
        );
      const rootDir =
        typeof parsed.options.rootDir === "string" &&
        parsed.options.rootDir.length > 0
          ? path.resolve(parsed.options.rootDir)
          : (commonDirectoryOf(ownSourceFiles) ?? pkgDir);
      mappings.push({ outDirs, rootDir });

      if (isBuildScript) {
        for (const file of ownSourceFiles) {
          fromScripts.add(file);
        }
      } else if (parsed.options.noEmit !== true || outDirs.length > 0) {
        for (const file of ownSourceFiles) {
          fromDefault.add(file);
        }
      }

      for (const ref of parsed.projectReferences ?? []) {
        const refAbs = path.resolve(path.dirname(cfgPath), ref.path);
        const refConfig = isDirectory(refAbs)
          ? path.join(refAbs, "tsconfig.json")
          : refAbs;
        if (!visited.has(refConfig)) {
          queue.push(refConfig);
        }
      }
    }
  };

  readChain(scriptConfigs, true);
  readChain([defaultConfig], false);

  const buildIncludedFiles =
    fromScripts.size > 0
      ? fromScripts
      : fromDefault.size > 0
        ? fromDefault
        : null;

  return { mappings, configFiles: [...configFiles], buildIncludedFiles };
}

function scriptTsconfigPaths(
  pkgDir: string,
  scripts: Record<string, unknown> | undefined,
): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (filePath: string): void => {
    const abs = path.resolve(filePath);
    if (!seen.has(abs)) {
      seen.add(abs);
      candidates.push(abs);
    }
  };

  if (scripts === undefined) {
    return candidates;
  }

  for (const [name, raw] of Object.entries(scripts)) {
    if (
      (name !== "build" && !name.startsWith("build:")) ||
      typeof raw !== "string"
    ) {
      continue;
    }
    for (const segment of raw.split(/\s*(?:&&|\|\||;|\|)\s*/)) {
      if (!TSC_COMMAND.test(segment)) {
        continue;
      }
      PROJECT_FLAG.lastIndex = 0;
      let match = PROJECT_FLAG.exec(segment);
      while (match !== null) {
        const arg = match[1] ?? match[2] ?? match[3];
        if (arg !== undefined && arg.length > 0) {
          const resolved = path.resolve(pkgDir, arg);
          add(
            isDirectory(resolved)
              ? path.join(resolved, "tsconfig.json")
              : resolved,
          );
        }
        match = PROJECT_FLAG.exec(segment);
      }
    }
  }
  return candidates;
}

export function isFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function isDirectory(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isDirectory();
  } catch {
    return false;
  }
}

export function toPosix(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

export function sourceSuffixRank(filePath: string): number {
  for (let i = 0; i < SOURCE_SUFFIXES.length; i++) {
    if (filePath.endsWith(SOURCE_SUFFIXES[i])) {
      return i;
    }
  }
  return -1;
}
