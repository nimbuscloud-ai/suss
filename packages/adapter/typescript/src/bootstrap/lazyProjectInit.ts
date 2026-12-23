/**
 * Picks the files a run walks, and gets the compiler ahead of the
 * import graph before anything asks it a question.
 *
 * `createLazyProject` reads the tsconfig's file list and keeps the
 * files whose imports match some active pack's `requiresImport` gate.
 * Those candidates are what the run walks; everything else is loaded
 * later, one file at a time, by `lazyAddSourceFile` when symbol
 * resolution points at it.
 *
 * The rest of the module is about load order. TypeScript follows a
 * re-export chain by recursing, so a barrel chain a few hundred files
 * deep runs the call stack out. `loadImportGraphsDepthFirst` loads each
 * file after everything it imports. The README says why that matters.
 */

import fs from "node:fs/promises";
import path from "node:path";

import { type Project, type SourceFile, ts } from "ts-morph";

import { matchesTestFileName } from "@suss/extractor";

import { generatedModulesOf } from "../facts/generatedModules.js";
import { namesAnyPackage } from "../facts/moduleGraph.js";
import { specifiersInText } from "../facts/moduleLoads.js";
import {
  collectPackGates,
  collectPackMarks,
  collectPackNameGates,
  packIsUngated,
} from "./preFilter.js";
import { readTsconfigFile } from "./tsconfigFile.js";

import type { PackTally, PatternPack, TsconfigProblem } from "@suss/extractor";
import type { RefusedFolders } from "./refusedFolders.js";

export type { Project } from "ts-morph";

export interface LazyProjectInit {
  /** Files matching a pack's gate. The run walks these and only these. */
  candidatePaths: string[];
  /** Every file in the tsconfig include set, loaded or not. */
  projectFileSet: ReadonlySet<string>;
}

/** A tsconfig's include set and compiler options, read once for a run. */
export interface TsconfigRead {
  fileNames: string[];
  options: ts.CompilerOptions;
  /** Where it and the tsconfigs it references write compiled code. */
  outputDirectories: string[];
  /** Errors TypeScript reported reading it and the tsconfigs it references. */
  problems: TsconfigProblem[];
  /** Folders their include sets go through, whose files the list doesn't have. */
  refusedFolders: RefusedFolders;
}

/**
 * `walkedDirectory`, when given, keeps the walk to the tsconfig's files
 * under it. The gate still reads the whole include set, so a file there
 * that reaches a pack through a wrapper outside the directory is kept.
 */
export async function createLazyProject(
  tsConfigFilePath: string,
  packs: ReadonlyArray<PatternPack>,
  parsed: TsconfigRead = readTsconfig(tsConfigFilePath),
  walkedDirectory?: string,
  tallies?: ReadonlyMap<string, PackTally>,
): Promise<LazyProjectInit> {
  const allFiles = parsed.fileNames;
  const candidates = await selectCandidateFiles(
    allFiles,
    packs,
    parsed.options,
    tallies,
  );

  return {
    candidatePaths:
      walkedDirectory === undefined
        ? candidates
        : filesUnder(candidates, walkedDirectory),
    projectFileSet: new Set(allFiles),
  };
}

function filesUnder(files: ReadonlyArray<string>, directory: string): string[] {
  const prefix = directory.endsWith(path.sep)
    ? directory
    : `${directory}${path.sep}`;
  return files.filter((file) => path.resolve(file).startsWith(prefix));
}

/** Reads no source, so a cache hit never pays for the bootstrap. */
export function readTsconfigFileList(tsConfigFilePath: string): string[] {
  return parseTsconfig(tsConfigFilePath).fileNames;
}

/**
 * The include set and the options, from one walk of the directories. It
 * doesn't read any source, so a run the cache serves can still say what
 * TypeScript could not read and what the tsconfig leaves out.
 */
export function readTsconfig(tsConfigFilePath: string): TsconfigRead {
  return parseTsconfig(tsConfigFilePath);
}

/**
 * `addSourceFileAtPath` runs even when `getSourceFile` already returns
 * the file. Symbol resolution can produce a SourceFile without putting it
 * in `project.getSourceFiles()`, and a pass that enumerates the project
 * list would then miss it.
 */
export function lazyAddSourceFile(
  project: Project,
  projectFileSet: ReadonlySet<string>,
  filePath: string,
): SourceFile | null {
  if (!projectFileSet.has(filePath)) {
    return null;
  }
  try {
    return project.addSourceFileAtPath(filePath);
  } catch {
    return null;
  }
}

/**
 * Load everything a file imports, each file before the files that
 * import it. The package README says why the order matters.
 */
export function loadImportGraphDepthFirst(root: SourceFile): void {
  loadImportGraphsDepthFirst([root]);
}

/**
 * Call this after the walked-file list is settled. A file arriving
 * before the list is taken gets walked for units too, which changes
 * what the run reports.
 */
export function loadImportGraphsDepthFirst(
  roots: ReadonlyArray<SourceFile>,
): DeepImportGraphs {
  const first = roots[0];
  if (first === undefined) {
    return { deepRoots: [] };
  }

  return loadImportGraphsDepthFirstFromPaths(
    first.getProject(),
    roots.map((root) => root.getFilePath()),
  );
}

/**
 * The same walk from bare paths, for roots not yet in the project. The
 * walk's postorder puts each root after everything it imports, so the
 * roots themselves land in the project last. The compiler then takes
 * its program files in that order, and every file it processes finds
 * its imports already done instead of descending the whole chain.
 */
export function loadImportGraphsDepthFirstFromPaths(
  project: Project,
  rootPaths: ReadonlyArray<string>,
): DeepImportGraphs {
  if (rootPaths.length === 0) {
    return { deepRoots: [] };
  }

  const host = project.getModuleResolutionHost();
  const options = project.getCompilerOptions();

  const resolvedByFile = specifierCacheFor(project);

  const specifierPaths = (filePath: string): string[] => {
    const already = resolvedByFile.get(filePath);
    if (already !== undefined) {
      return already;
    }

    const paths = readSpecifierPaths(project, filePath, options, host);
    resolvedByFile.set(filePath, paths);
    return paths;
  };

  const chainDepth = settledDepthsFor(project);
  const visited = new Set<string>();
  const loadOrder: string[] = [];
  for (const rootPath of rootPaths) {
    if (visited.has(rootPath) || chainDepth.has(rootPath)) {
      continue;
    }

    visited.add(rootPath);
    const stack: Array<{ path: string; deps: string[]; next: number }> = [
      { path: rootPath, deps: specifierPaths(rootPath), next: 0 },
    ];
    while (stack.length > 0) {
      const top = stack[stack.length - 1] as (typeof stack)[number];
      const dep = top.deps[top.next];
      if (dep !== undefined) {
        top.next += 1;
        if (!visited.has(dep) && !chainDepth.has(dep)) {
          visited.add(dep);
          stack.push({ path: dep, deps: specifierPaths(dep), next: 0 });
        }
        continue;
      }

      stack.pop();
      loadOrder.push(top.path);
      // A cycle leaves a dependency's depth unset. Zero is right, since
      // going round the cycle again adds nothing to the depth.
      let deepest = 0;
      for (const path of top.deps) {
        deepest = Math.max(deepest, chainDepth.get(path) ?? 0);
      }
      chainDepth.set(top.path, deepest + 1);
    }
  }

  let loadedAnything = false;
  for (const filePath of loadOrder) {
    if (project.getSourceFile(filePath) !== undefined) {
      continue;
    }
    try {
      project.addSourceFileAtPath(filePath);
      loadedAnything = true;
    } catch {
      // The resolver gave a path the file system does not have.
    }
  }

  // A run with nothing left to load already had the whole graph, in an
  // order the compiler could walk.
  if (!loadedAnything) {
    return { deepRoots: [] };
  }

  const deepRoots: SourceFile[] = [];
  for (const rootPath of rootPaths) {
    if ((chainDepth.get(rootPath) ?? 0) < WARM_DEPTH) {
      continue;
    }

    const loaded = project.getSourceFile(rootPath);
    if (loaded !== undefined) {
      deepRoots.push(loaded);
    }
  }
  return { deepRoots };
}

export interface DeepImportGraphs {
  /** Roots too deep for the checker to walk on its own. */
  deepRoots: SourceFile[];
}

/** Well under the depth the checker handles alone, far above a barrel. */
const WARM_DEPTH = 100;

/**
 * Hand the load walk the imports an earlier run resolved, so it skips
 * reading and resolving those files again. Only right for a file whose
 * content is unchanged, in a project that neither gained nor lost a
 * file since, because either can change where an import resolves.
 */
export function rememberResolvedImports(
  project: Project,
  importsByFile: ReadonlyMap<string, readonly string[]>,
): void {
  const cache = specifierCacheFor(project);
  for (const [filePath, imports] of importsByFile) {
    if (!cache.has(filePath)) {
      cache.set(filePath, [...imports]);
    }
  }
}

/**
 * Drop what the load walk recorded about files whose text changed: the
 * imports each one resolves, and the chain depth of every file that
 * reaches it, since that depth was worked out from the changed file's.
 * Where an unchanged file's imports resolve stays put while no file
 * joins or leaves the project.
 */
export function forgetImportsOf(
  project: Project,
  changedPaths: readonly string[],
): void {
  const specifiers = specifierCacheFor(project);
  const depths = settledDepthsFor(project);
  const importers = new Map<string, string[]>();
  for (const [from, targets] of specifiers) {
    for (const target of targets) {
      const list = importers.get(target);
      if (list === undefined) {
        importers.set(target, [from]);
      } else {
        list.push(from);
      }
    }
  }

  const reached = new Set(changedPaths);
  const queue = [...changedPaths];
  while (queue.length > 0) {
    const next = queue.pop() as string;
    depths.delete(next);
    for (const importer of importers.get(next) ?? []) {
      if (!reached.has(importer)) {
        reached.add(importer);
        queue.push(importer);
      }
    }
  }
  for (const changed of changedPaths) {
    specifiers.delete(changed);
  }
}

/**
 * Drop where every import of a project resolves. A caller that supplies
 * its own project can swap the files in it between two adapters, and an
 * import would then still resolve to a file that is gone.
 */
export function forgetAllImports(project: Project): void {
  resolutionCachesByProject.delete(project);
  specifiersByProject.delete(project);
  depthsByProject.delete(project);
}

/** Read from the load walk's record, never from the checker. */
export function importedFilePathsOf(
  project: Project,
  filePath: string,
): string[] {
  const cache = specifierCacheFor(project);
  const already = cache.get(filePath);
  if (already !== undefined) {
    return already;
  }

  const paths = readSpecifierPaths(
    project,
    filePath,
    project.getCompilerOptions(),
    project.getModuleResolutionHost(),
  );
  cache.set(filePath, paths);
  return paths;
}

/**
 * The compiler's own resolution cache, one per project. Without it every
 * file resolves its imports cold, and most of that is re-reading the
 * same package.json files up the directory tree.
 */
export function resolutionCacheFor(
  project: Project,
  options: ts.CompilerOptions,
): ts.ModuleResolutionCache {
  const existing = resolutionCachesByProject.get(project);
  if (existing !== undefined) {
    return existing;
  }

  const fresh = ts.createModuleResolutionCache(
    project.getFileSystem().getCurrentDirectory(),
    (name) => name,
    options,
  );
  resolutionCachesByProject.set(project, fresh);
  return fresh;
}

const resolutionCachesByProject = new WeakMap<
  Project,
  ts.ModuleResolutionCache
>();

/** Keyed on the project, so two projects never share results. */
function specifierCacheFor(project: Project): Map<string, string[]> {
  const existing = specifiersByProject.get(project);
  if (existing !== undefined) {
    return existing;
  }

  const fresh = new Map<string, string[]>();
  specifiersByProject.set(project, fresh);
  return fresh;
}

const specifiersByProject = new WeakMap<Project, Map<string, string[]>>();

function settledDepthsFor(project: Project): Map<string, number> {
  const existing = depthsByProject.get(project);
  if (existing !== undefined) {
    return existing;
  }

  const fresh = new Map<string, number>();
  depthsByProject.set(project, fresh);
  return fresh;
}

const depthsByProject = new WeakMap<Project, Map<string, number>>();

function readSpecifierPaths(
  project: Project,
  filePath: string,
  options: ts.CompilerOptions,
  host: ts.ModuleResolutionHost,
): string[] {
  const text = readFileText(project, filePath);
  if (text === null) {
    return [];
  }

  const cache = resolutionCacheFor(project, options);
  const paths: string[] = [];
  for (const specifier of specifiersInText(text)) {
    const resolved = ts.resolveModuleName(
      specifier,
      filePath,
      options,
      host,
      cache,
    ).resolvedModule?.resolvedFileName;
    if (resolved !== undefined && !resolved.includes("/node_modules/")) {
      paths.push(resolved);
    }
  }
  return paths;
}

function readFileText(project: Project, filePath: string): string | null {
  const loaded = project.getSourceFile(filePath);
  if (loaded !== undefined) {
    return loaded.getFullText();
  }
  try {
    return project.getFileSystem().readFileSync(filePath, "utf-8");
  } catch {
    return null;
  }
}

/**
 * A solution-style tsconfig lists no files of its own and points at
 * `tsconfig.app.json` and `tsconfig.spec.json` under `references`, so
 * the file list is the union of what those list.
 */
function parseTsconfig(
  tsConfigFilePath: string,
  seen: Set<string> = new Set(),
): TsconfigRead {
  seen.add(tsConfigFilePath);
  const { parsed, problems, refusedFolders } =
    readTsconfigFile(tsConfigFilePath);
  if (parsed === null) {
    return {
      fileNames: [],
      options: {},
      outputDirectories: [],
      problems,
      refusedFolders,
    };
  }

  const { outDir } = parsed.options;
  const outputDirectories = outDir === undefined ? [] : [outDir];
  if (parsed.fileNames.length > 0) {
    return {
      fileNames: parsed.fileNames,
      options: parsed.options,
      outputDirectories,
      problems,
      refusedFolders,
    };
  }
  const referenced = (parsed.projectReferences ?? [])
    .map((reference) => ts.resolveProjectReferencePath(reference))
    .filter((referencePath) => !seen.has(referencePath))
    .map((referencePath) => parseTsconfig(referencePath, seen));
  const fileNames = [
    ...new Set(referenced.flatMap((reference) => reference.fileNames)),
  ];
  return {
    fileNames,
    options: admittingReferencedJavaScript(parsed.options, referenced),
    outputDirectories: [
      ...outputDirectories,
      ...referenced.flatMap((reference) => reference.outputDirectories),
    ],
    problems: [
      ...problems,
      ...referenced.flatMap((reference) => reference.problems),
    ],
    refusedFolders: new Map([
      ...refusedFolders,
      ...referenced.flatMap((reference) => [...reference.refusedFolders]),
    ]),
  };
}

/**
 * A solution-style tsconfig usually sets no options of its own, while the
 * references it lists do. A program built with the solution's options
 * would leave out the JavaScript files a reference allows, and the checker
 * throws on a file the program left out, so JavaScript is allowed when
 * any reference allows it.
 */
function admittingReferencedJavaScript(
  options: ts.CompilerOptions,
  referenced: ReadonlyArray<TsconfigRead>,
): ts.CompilerOptions {
  const allowed = referenced.some(
    (reference) =>
      reference.options.allowJs ?? reference.options.checkJs ?? false,
  );
  return allowed ? { ...options, allowJs: true } : options;
}

/**
 * Give the project the options that decide which listed files the
 * compiler takes in. The project reads its options from the tsconfig
 * file itself, which for a solution-style tsconfig leaves out what its
 * references allow.
 */
export function admitListedFiles(
  project: Project,
  tsconfig: TsconfigRead,
): void {
  if (
    tsconfig.options.allowJs === true &&
    project.getCompilerOptions().allowJs !== true
  ) {
    project.compilerOptions.set({ allowJs: true });
  }
}

interface FileImports {
  path: string;
  importedModules: string[];
  /** Which of the packs' marks this file's own text contains. */
  marked: boolean;
  /** Such a file is kept, since any pack could have read it and the run has to say so. */
  notOpened?: true;
}

async function selectCandidateFiles(
  allFiles: ReadonlyArray<string>,
  packs: ReadonlyArray<PatternPack>,
  options: ts.CompilerOptions,
  tallies: ReadonlyMap<string, PackTally> | undefined,
): Promise<string[]> {
  // One pack matching every file leaves nothing to pre-filter.
  const ungatedExists = packs.some(packIsUngated);
  if (ungatedExists) {
    return [...allFiles];
  }
  const gates = unionOver(packs, collectPackGates);
  const marks = unionOver(packs, collectPackMarks);
  const named = unionOver(packs, collectPackNameGates);
  const generated = generatedModulesOf(packs, tallies);
  if (
    gates.length === 0 &&
    marks.length === 0 &&
    named.length === 0 &&
    !generated.declared
  ) {
    return [];
  }

  const fileImports = await readImportsConcurrently(allFiles, marks);
  const matched = new Set<string>();
  for (const { path: p, importedModules, marked } of fileImports) {
    if (
      marked ||
      namesAnyPackage(importedModules, gates) ||
      matchesTestFileName(p, named) ||
      generated.reachedFrom(p, importedModules, options)
    ) {
      matched.add(p);
    }
  }

  addImportersOfMatches(fileImports, matched, options);
  return fileImports.flatMap(({ path: p, notOpened }) =>
    matched.has(p) || notOpened === true ? [p] : [],
  );
}

/**
 * A consumer can reach a gated package through a project module of its
 * own, a wrapper around an HTTP client say, and a file selected only by
 * its direct imports skips that consumer before parsing (#181). So a
 * file that imports a selected file is selected too, to a fixpoint.
 * Only relative specifiers and tsconfig path aliases resolve here,
 * against the include set alone, with no filesystem probing: a
 * specifier this cannot resolve either leaves the project, where the
 * direct gate already decided, or goes through a mapping the compiler
 * would need, and then the file loads later the way it always has.
 */
function addImportersOfMatches(
  fileImports: ReadonlyArray<FileImports>,
  matched: Set<string>,
  options: ts.CompilerOptions,
): void {
  const resolve = internalSpecifierResolver(
    fileImports.map((fi) => fi.path),
    options,
  );
  const importersOf = new Map<string, string[]>();
  for (const { path: from, importedModules } of fileImports) {
    for (const spec of importedModules) {
      const target = resolve(from, spec);
      if (target === null || target === from) {
        continue;
      }
      const list = importersOf.get(target);
      if (list === undefined) {
        importersOf.set(target, [from]);
      } else {
        list.push(from);
      }
    }
  }

  const queue = [...matched];
  while (queue.length > 0) {
    const target = queue.pop() as string;
    for (const importer of importersOf.get(target) ?? []) {
      if (!matched.has(importer)) {
        matched.add(importer);
        queue.push(importer);
      }
    }
  }
}

/**
 * Resolve a specifier to a file in the include set, or null, with the
 * compiler's own resolver, so every specifier resolves the way the
 * program will resolve it later. An in-memory string probe measured
 * the same wall time on a 12k-file tree and misses workspace packages.
 */
function internalSpecifierResolver(
  files: ReadonlyArray<string>,
  options: ts.CompilerOptions,
): (fromFile: string, spec: string) => string | null {
  const fileSet = new Set(files);
  const cache = ts.createModuleResolutionCache(
    ts.sys.getCurrentDirectory(),
    (name) => name,
    options,
  );
  return (fromFile, spec) => {
    const resolved = ts.resolveModuleName(
      spec,
      fromFile,
      options,
      ts.sys,
      cache,
    ).resolvedModule?.resolvedFileName;
    if (resolved === undefined) {
      return null;
    }
    if (fileSet.has(resolved)) {
      return resolved;
    }
    // A workspace symlink resolves through node_modules; the include
    // set knows the file by its target path.
    const real = ts.sys.realpath?.(resolved) ?? resolved;
    return fileSet.has(real) ? real : null;
  };
}

/** What `collect` gives for any of the packs, each once. */
function unionOver(
  packs: ReadonlyArray<PatternPack>,
  collect: (pack: PatternPack) => string[],
): string[] {
  return [...new Set(packs.flatMap(collect))];
}

/** Bounded so a huge project does not exhaust the file-handle limit. */
const READ_CONCURRENCY = 32;

async function readImportsConcurrently(
  paths: ReadonlyArray<string>,
  marks: ReadonlyArray<string>,
): Promise<FileImports[]> {
  const results: FileImports[] = new Array(paths.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (true) {
      const i = next++;
      if (i >= paths.length) {
        return;
      }
      const p = paths[i];
      try {
        const text = await fs.readFile(p, "utf-8");
        results[i] = {
          path: p,
          importedModules: specifiersInText(text),
          marked: marks.some((mark) => text.includes(mark)),
        };
      } catch {
        results[i] = {
          path: p,
          importedModules: [],
          marked: false,
          notOpened: true,
        };
      }
    }
  }
  const workers: Promise<void>[] = [];
  for (let i = 0; i < READ_CONCURRENCY; i++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  return results;
}
