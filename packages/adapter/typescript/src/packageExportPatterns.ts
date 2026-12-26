// packageExportPatterns.ts: expand single-`*` package.json pattern exports
// against source files using Node's specificity order and privacy markers.

import path from "node:path";

import { isSameOrUnder } from "@suss/behavioral-ir/files";
import { isTestPath, RunReads } from "@suss/extractor";

import { SOURCE_SUFFIXES } from "./bootstrap/sourceFolders.js";
import {
  CODE_EXTENSION,
  DECLARATION_EXTENSION,
  isFile,
  readPackageTsconfigs,
  type SourcePlace,
  sourcePlacesFor,
  sourceSuffixRank,
  TS_SOURCE_EXTENSION,
  type TsconfigLoader,
  toPosix,
} from "./packageExportSources.js";

import type {
  ExportTarget,
  ResolvedPackageExport,
  UnresolvedPackageExport,
} from "./packageExports.js";

export interface PatternRule {
  readonly key: string;
  readonly prefix: string;
  readonly suffix: string;
  readonly isNull: boolean;
  readonly value: ExportTarget;
}

export interface PatternIndex {
  readonly exactKeys: ReadonlySet<string>;
  readonly rulesByKey: ReadonlyMap<string, PatternRule>;
  readonly sortedPatterns: readonly PatternRule[];
  readonly multiStarKeys: ReadonlySet<string>;
}

export interface SourceListingCache {
  readonly reads: RunReads | undefined;
  readonly watchedGlobs: Set<string>;
  readonly byGlob: Map<string, string[]>;
}

interface ParsedPatternTarget {
  readonly candidate: string;
  readonly dirPrefix: string;
  readonly namePrefix: string;
  readonly pathSuffixBeforeExt: string;
  readonly extSuffix: string;
  readonly isDirectTsSource: boolean;
}

interface PatternCandidateMatch {
  readonly entry: ResolvedPackageExport;
  readonly isFolderIndex: boolean;
  readonly candidateRank: number;
  readonly suffixRank: number;
}

const PATTERN_SOURCE_GLOB = "*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}";
const INDEX_SUFFIX_SEGMENT = "/index";
const STORY_FILE = /[._](?:stories|story)\.[cm]?[jt]sx?$/i;

export function createSourceListingCache(
  reads: RunReads | undefined,
  watchedGlobs: Set<string>,
): SourceListingCache {
  return { reads, watchedGlobs, byGlob: new Map() };
}

export function buildPatternIndex(
  exportsObj: Record<string, ExportTarget>,
): PatternIndex {
  const exactKeys = new Set<string>();
  const patternRules: PatternRule[] = [];
  const multiStarKeys = new Set<string>();

  for (const [key, value] of Object.entries(exportsObj)) {
    const firstStar = key.indexOf("*");
    if (firstStar === -1) {
      exactKeys.add(key);
      continue;
    }
    if (key.indexOf("*", firstStar + 1) !== -1) {
      multiStarKeys.add(key);
      continue;
    }
    patternRules.push({
      key,
      prefix: key.slice(0, firstStar),
      suffix: key.slice(firstStar + 1),
      isNull: value === null,
      value,
    });
  }

  // Node's pattern specificity: longest prefix before `*`, then longest suffix.
  const sortedPatterns = [...patternRules].sort(
    (a, b) =>
      b.prefix.length - a.prefix.length || b.suffix.length - a.suffix.length,
  );
  const rulesByKey = new Map(patternRules.map((rule) => [rule.key, rule]));
  return { exactKeys, rulesByKey, sortedPatterns, multiStarKeys };
}

function ownerPatternOf(
  index: PatternIndex,
  concreteKey: string,
): PatternRule | null {
  if (index.exactKeys.has(concreteKey)) {
    return null;
  }
  for (const rule of index.sortedPatterns) {
    if (
      concreteKey.length >= rule.prefix.length + rule.suffix.length &&
      concreteKey.startsWith(rule.prefix) &&
      concreteKey.endsWith(rule.suffix)
    ) {
      return rule;
    }
  }
  return null;
}

export interface ExpandPatternInput {
  readonly rule: PatternRule;
  readonly codeCandidates: readonly string[];
  readonly pkgDir: string;
  readonly packageName: string;
  readonly srcRoot: string | undefined;
  readonly patternIndex: PatternIndex;
  readonly tsconfigLoader: TsconfigLoader;
  readonly listingCache: SourceListingCache;
  readonly entries: ResolvedPackageExport[];
  readonly unresolved: UnresolvedPackageExport[];
  readonly warnings: string[];
}

export function expandPatternRule(input: ExpandPatternInput): void {
  const { rule, codeCandidates, pkgDir, srcRoot, tsconfigLoader } = input;
  if (codeCandidates.length === 0) {
    return;
  }

  const publishedTemplate =
    codeCandidates.find((candidate) => DECLARATION_EXTENSION.test(candidate)) ??
    codeCandidates[0] ??
    "";
  const matched = new Map<string, PatternCandidateMatch>();
  let sawAnySourceFile = false;

  for (let i = 0; i < codeCandidates.length; i++) {
    const parsed = parsePatternTarget(codeCandidates[i]);
    if (parsed === null) {
      continue;
    }
    for (const place of sourcePlacesFor(
      pkgDir,
      parsed.dirPrefix,
      srcRoot,
      tsconfigLoader,
      parsed.isDirectTsSource,
    )) {
      const buildIncludedFiles = place.remapped
        ? readPackageTsconfigs(tsconfigLoader).buildIncludedFiles
        : null;
      const foundInPlace = matchPlaceForPattern({
        input,
        parsed,
        place,
        candidateRank: i,
        publishedTemplate,
        buildIncludedFiles,
        matched,
      });
      if (foundInPlace) {
        sawAnySourceFile = true;
        // Higher-priority source folder matched; keep it over fallback folders.
        break;
      }
    }
  }

  if (!sawAnySourceFile) {
    const target = codeCandidates[0] ?? "";
    input.warnings.push(
      `pattern export ${rule.key} matched no source files (${target})`,
    );
    input.unresolved.push({
      subPath: normalizePatternSubPath(rule.key),
      entry: rule.key,
      reason: `suss found no source file for the "${rule.key}" entry ("${target}")`,
    });
    return;
  }

  const ordered = [...matched.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  for (const [, match] of ordered) {
    input.entries.push(match.entry);
  }
}

function parsePatternTarget(candidate: string): ParsedPatternTarget | null {
  const starIdx = candidate.indexOf("*");
  if (starIdx === -1 || candidate.indexOf("*", starIdx + 1) !== -1) {
    return null;
  }
  const rawPrefix = candidate.slice(0, starIdx).replace(/^\.\//, "");
  const rawSuffix = candidate.slice(starIdx + 1);
  const lastSlash = rawPrefix.lastIndexOf("/");
  const dirPrefix = lastSlash === -1 ? "" : rawPrefix.slice(0, lastSlash + 1);
  const namePrefix =
    lastSlash === -1 ? rawPrefix : rawPrefix.slice(lastSlash + 1);
  const extMatch = CODE_EXTENSION.exec(rawSuffix);
  const extSuffix = extMatch?.[0] ?? "";
  const pathSuffixBeforeExt =
    extMatch === null
      ? rawSuffix
      : rawSuffix.slice(0, rawSuffix.length - extSuffix.length);
  const isDirectTsSource =
    extSuffix.length > 0 &&
    !DECLARATION_EXTENSION.test(extSuffix) &&
    TS_SOURCE_EXTENSION.test(extSuffix);

  return {
    candidate,
    dirPrefix,
    namePrefix,
    pathSuffixBeforeExt,
    extSuffix,
    isDirectTsSource,
  };
}

interface MatchPlaceInput {
  readonly input: ExpandPatternInput;
  readonly parsed: ParsedPatternTarget;
  readonly place: SourcePlace;
  readonly candidateRank: number;
  readonly publishedTemplate: string;
  readonly buildIncludedFiles: ReadonlySet<string> | null;
  readonly matched: Map<string, PatternCandidateMatch>;
}

function matchPlaceForPattern({
  input,
  parsed,
  place,
  candidateRank,
  publishedTemplate,
  buildIncludedFiles,
  matched,
}: MatchPlaceInput): boolean {
  const exactTsExt = !place.remapped && parsed.isDirectTsSource;
  const files = listSourceFiles(input.listingCache, place.baseDir);
  let foundInPlace = false;

  for (const absFile of files) {
    if (place.excludeDirs.some((dir) => isSameOrUnder(absFile, dir))) {
      continue;
    }
    const suffixRank = sourceSuffixRank(absFile);
    if (suffixRank === -1) {
      continue;
    }
    if (exactTsExt && !absFile.endsWith(parsed.extSuffix)) {
      continue;
    }

    const relPosix = toPosix(path.relative(place.baseDir, absFile));
    if (isExcludedPatternFile(absFile, relPosix, buildIncludedFiles)) {
      continue;
    }

    const ext = SOURCE_SUFFIXES[suffixRank];
    const stem = relPosix.slice(0, relPosix.length - ext.length);
    const extracted = extractPatternCapture(
      stem,
      parsed.namePrefix,
      parsed.pathSuffixBeforeExt,
    );
    if (extracted === null) {
      continue;
    }

    foundInPlace = true;
    const concreteKey = `${input.rule.prefix}${extracted.capture}${input.rule.suffix}`;
    if (
      ownerPatternOf(input.patternIndex, concreteKey)?.key !== input.rule.key
    ) {
      continue;
    }

    const subPath = normalizePatternSubPath(concreteKey);
    const existing = matched.get(subPath);
    if (
      existing !== undefined &&
      !isBetterPatternMatch(
        {
          isFolderIndex: extracted.isFolderIndex,
          candidateRank,
          suffixRank,
        },
        existing,
      )
    ) {
      continue;
    }

    matched.set(subPath, {
      entry: {
        packageName: input.packageName,
        subPath,
        exportPathPrefix:
          subPath === "." ? [] : subPath.split("/").filter((s) => s.length > 0),
        sourceFile: absFile,
        publishedFile: resolvePatternPublishedFile(
          input.pkgDir,
          publishedTemplate,
          parsed.candidate,
          extracted.capture,
          extracted.isFolderIndex,
        ),
      },
      isFolderIndex: extracted.isFolderIndex,
      candidateRank,
      suffixRank,
    });
  }

  return foundInPlace;
}

function isExcludedPatternFile(
  absFile: string,
  relPosix: string,
  buildIncludedFiles: ReadonlySet<string> | null,
): boolean {
  if (buildIncludedFiles !== null && !buildIncludedFiles.has(absFile)) {
    return true;
  }
  return isTestPath(relPosix) || STORY_FILE.test(path.basename(relPosix));
}

function listSourceFiles(cache: SourceListingCache, baseDir: string): string[] {
  const glob = path.join(baseDir, "**", PATTERN_SOURCE_GLOB);
  cache.watchedGlobs.add(glob);
  const cached = cache.byGlob.get(glob);
  if (cached !== undefined) {
    return cached;
  }
  const runner = cache.reads ?? new RunReads();
  const listed = runner
    .list(glob)
    .filter(
      (item) => !item.isDirectory && !DECLARATION_EXTENSION.test(item.path),
    )
    .map((item) => item.path);
  cache.byGlob.set(glob, listed);
  return listed;
}

function extractPatternCapture(
  stem: string,
  namePrefix: string,
  pathSuffixBeforeExt: string,
): { capture: string; isFolderIndex: boolean } | null {
  if (!stem.startsWith(namePrefix)) {
    return null;
  }
  const afterPrefix = stem.slice(namePrefix.length);

  if (pathSuffixBeforeExt.length > 0) {
    if (!afterPrefix.endsWith(pathSuffixBeforeExt)) {
      return null;
    }
    const capture = afterPrefix.slice(
      0,
      afterPrefix.length - pathSuffixBeforeExt.length,
    );
    return isValidCapture(capture) ? { capture, isFolderIndex: false } : null;
  }

  if (
    afterPrefix.endsWith(INDEX_SUFFIX_SEGMENT) &&
    afterPrefix.length > INDEX_SUFFIX_SEGMENT.length
  ) {
    const capture = afterPrefix.slice(
      0,
      afterPrefix.length - INDEX_SUFFIX_SEGMENT.length,
    );
    return isValidCapture(capture) ? { capture, isFolderIndex: true } : null;
  }

  return isValidCapture(afterPrefix)
    ? { capture: afterPrefix, isFolderIndex: false }
    : null;
}

function isValidCapture(capture: string): boolean {
  return (
    capture.length > 0 && !capture.startsWith("/") && !capture.endsWith("/")
  );
}

function isBetterPatternMatch(
  next: { isFolderIndex: boolean; candidateRank: number; suffixRank: number },
  current: PatternCandidateMatch,
): boolean {
  if (next.isFolderIndex !== current.isFolderIndex) {
    return !next.isFolderIndex;
  }
  if (next.candidateRank !== current.candidateRank) {
    return next.candidateRank < current.candidateRank;
  }
  return next.suffixRank < current.suffixRank;
}

function resolvePatternPublishedFile(
  pkgDir: string,
  publishedTemplate: string,
  candidateTemplate: string,
  capture: string,
  isFolderIndex: boolean,
): string {
  const preferred = path.resolve(
    pkgDir,
    publishedTemplate.replace("*", capture),
  );
  if (isFile(preferred)) {
    return preferred;
  }
  if (isFolderIndex) {
    const indexVariant = path.resolve(
      pkgDir,
      publishedTemplate.replace("*", `${capture}${INDEX_SUFFIX_SEGMENT}`),
    );
    if (isFile(indexVariant)) {
      return indexVariant;
    }
  }
  return path.resolve(pkgDir, candidateTemplate.replace("*", capture));
}

function normalizePatternSubPath(key: string): string {
  if (key === ".") {
    return ".";
  }
  return key.startsWith("./") ? key.slice(2) : key;
}
