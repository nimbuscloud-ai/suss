// sourceFileLookup.ts: O(1) path → SourceFile map for the
// post-extraction passes (rethrow enrichment, reachable closure,
// wrapper expansion, sub-unit synthesis) that need to locate the
// function a summary describes by its `summary.location` path and
// line range.
//
// `project.getSourceFiles()` walks the directory tree on every call;
// scanning that result per-summary turned the locate step into the
// dominant cost on monorepo-scale extracts. Building the lookup
// once and indexing by absolute path takes per-summary locate from
// O(N source files × tree walk) down to O(1 + one tree walk).
//
// The same argument applies inside a file. Several summaries usually
// describe functions in one source file, so `functionAt` indexes a
// file's functions by line range the first time it is asked, and reads
// the rest out of that index.
//
// `summary.location.file` is the source file's absolute path during
// extraction (the CLI rewrites it to a project-relative path AFTER
// `extractAll` returns). The map keys on the absolute path; a
// secondary suffix-index handles the rare case of a downstream pass
// that already saw a relative path.

import path from "node:path";

import { FUNCTION_ROOT_KINDS } from "../discovery/shared.js";
import { endLineOf, startLineOf } from "../lines.js";
import { createPerFileCache } from "../perFileCache.js";
import {
  forEachDescendantOfKinds,
  isTypeOnlySyntax,
} from "../walk/rawDescent.js";

import type { Project, SourceFile, ts } from "ts-morph";
import type { FunctionRoot } from "../conditions.js";

export interface SummaryLocation {
  file: string;
  range: { start: number; end: number };
  /** Character offsets, which the index prefers: lines can collide. */
  span?: { start: number; end: number } | undefined;
}

export interface SourceFileLookup {
  /** Direct lookup by absolute path. */
  byPath(absolutePath: string): SourceFile | null;
  /**
   * Suffix lookup, mirroring `sf.getFilePath().endsWith(rel)`.
   * Linear in the number of source files in the worst case but
   * each scan is over the cached list: no directory tree walk.
   */
  bySuffix(pathSuffix: string): SourceFile | null;
  /**
   * The function occupying a summary's line range, in the file that
   * summary names. When two functions share a range the outermost
   * one wins, which is what a document-order scan used to return.
   */
  functionAt(location: SummaryLocation): FunctionRoot | null;
  /**
   * The function at exactly these offsets in the file at this absolute
   * path, loading the file when no pass has read it yet.
   */
  functionWithSpan(
    absolutePath: string,
    span: { start: number; end: number },
  ): FunctionRoot | null;
}

/**
 * Find the source file at a module key, loading it when no pass has
 * read that file yet. A bare package specifier is checked first because
 * ts-morph looks a non-path key up by comparing path segments against
 * every source file, and a package name never matches one.
 */
export function sourceFileFor(
  project: Project,
  moduleKey: string,
): SourceFile | undefined {
  if (!isPathKey(moduleKey)) {
    return undefined;
  }

  if (!checkerReads(project, moduleKey)) {
    return undefined;
  }

  const known = project.getSourceFile(moduleKey);
  if (known !== undefined) {
    return known;
  }

  if (!moduleKey.startsWith("/")) {
    return undefined;
  }

  try {
    return project.addSourceFileAtPathIfExists(moduleKey) ?? undefined;
  } catch {
    return undefined;
  }
}

const JAVASCRIPT_EXTENSIONS = new Set([".js", ".jsx", ".mjs", ".cjs"]);

/**
 * Whether the compiler binds the file at this path, which it has to
 * before the checker can answer anything about it. A project that does
 * not allow JavaScript leaves a `.js` file out of the program even after
 * the file is loaded, and the checker then throws on its nodes. The
 * default for `allowJs` follows `checkJs`, the way the compiler reads it.
 */
export function checkerReads(project: Project, filePath: string): boolean {
  if (!JAVASCRIPT_EXTENSIONS.has(path.extname(filePath))) {
    return true;
  }
  const options = project.getCompilerOptions();
  return options.allowJs ?? options.checkJs ?? false;
}

/**
 * The file that the checker reads in place of this one, or null when it reads
 * this one. An install can have two copies of one version of a package. The
 * compiler then reads the types of the copy it finds first for both, and
 * throws on a name in the other.
 */
export function copyReadInstead(sourceFile: SourceFile): string | null {
  const { compilerObject } = sourceFile.getProject().getProgram();
  const inProgram: MaybeSecondCopy | undefined = compilerObject.getSourceFile(
    sourceFile.getFilePath(),
  );
  return inProgram?.redirectInfo?.redirectTarget.fileName ?? null;
}

/** What the compiler puts in the program for the second copy. Its types leave this out. */
type MaybeSecondCopy = ts.SourceFile & {
  readonly redirectInfo?: { readonly redirectTarget: ts.SourceFile };
};

/** Whether ts-morph reads this key as a path and looks it up in its map. */
function isPathKey(moduleKey: string): boolean {
  return path.isAbsolute(moduleKey) || moduleKey.includes("/");
}

export function createSourceFileLookup(project: Project): SourceFileLookup {
  const all = project.getSourceFiles();
  const byAbs = new Map<string, SourceFile>();
  for (const sf of all) {
    byAbs.set(sf.getFilePath(), sf);
  }
  const bySuffixResult = new Map<string, SourceFile | null>();

  function functionsOf(sf: SourceFile): Map<string, FunctionRoot> {
    const known = functionIndexes.get(sf);
    if (known !== undefined) {
      return known;
    }
    const index = indexFunctions(sf);
    functionIndexes.set(sf, index);
    return index;
  }

  function bySuffix(pathSuffix: string): SourceFile | null {
    const memo = bySuffixResult.get(pathSuffix);
    if (memo !== undefined) {
      return memo;
    }
    const answer = scanForSuffix(all, byAbs, pathSuffix);
    bySuffixResult.set(pathSuffix, answer);
    return answer;
  }

  return {
    byPath(absolutePath: string): SourceFile | null {
      return byAbs.get(absolutePath) ?? null;
    },
    bySuffix,
    functionAt(location: SummaryLocation): FunctionRoot | null {
      const sf = bySuffix(location.file);
      if (sf === null) {
        return null;
      }
      const index = functionsOf(sf);
      if (location.span !== undefined) {
        const bySpan = index.get(spanKey(location.span));
        if (bySpan !== undefined) {
          return bySpan;
        }
      }
      return index.get(rangeKey(location.range)) ?? null;
    },
    functionWithSpan(absolutePath, span): FunctionRoot | null {
      const sf =
        byAbs.get(absolutePath) ?? sourceFileFor(project, absolutePath);
      return sf === undefined
        ? null
        : (functionsOf(sf).get(spanKey(span)) ?? null);
    },
  };
}

function scanForSuffix(
  all: SourceFile[],
  byAbs: Map<string, SourceFile>,
  pathSuffix: string,
): SourceFile | null {
  const direct = byAbs.get(pathSuffix);
  if (direct !== undefined) {
    return direct;
  }
  for (const sf of all) {
    if (sf.getFilePath().endsWith(pathSuffix)) {
      return sf;
    }
  }
  return null;
}

function rangeKey(range: { start: number; end: number }): string {
  return `lines ${range.start}:${range.end}`;
}

function spanKey(span: { start: number; end: number }): string {
  return `span ${span.start}:${span.end}`;
}

/** A file's functions by where they are, kept for as long as its parse. */
const functionIndexes = createPerFileCache<Map<string, FunctionRoot>>();

function indexFunctions(sf: SourceFile): Map<string, FunctionRoot> {
  const index = new Map<string, FunctionRoot>();
  forEachDescendantOfKinds(
    sf,
    FUNCTION_ROOT_KINDS,
    (found) => {
      const node = found as FunctionRoot;
      const bySpan = spanKey({ start: node.getStart(), end: node.getEnd() });
      index.set(bySpan, node);
      const key = rangeKey({ start: startLineOf(node), end: endLineOf(node) });
      if (!index.has(key)) {
        index.set(key, node);
      }
      return false;
    },
    isTypeOnlySyntax,
  );
  return index;
}
