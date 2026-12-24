/**
 * The one import scan.
 *
 * Fifteen copies of "which names did this file import from module X"
 * grew across discovery handlers and packs, and two of them disagreed
 * about aliases (#674). Every question about a file's imports of a
 * module is asked here: which declarations name it, what the named
 * imports are called locally, and which local spellings the default
 * and namespace imports go by. Matching semantics are explicit
 * options, so a caller that accepts subpath specifiers or resolves
 * path-shaped specifiers through the store says so, and one that
 * matches the specifier verbatim stays verbatim.
 */

import path from "node:path";

import { Node, type Project, type SourceFile } from "ts-morph";

import { commonDirectoryOf } from "@suss/extractor";

import {
  isModuleItself,
  type LoadedName,
  loadedFileOf,
  type ModuleLoad,
  moduleLoadsOf,
  withMembersTaken,
} from "../facts/moduleLoads.js";
import { loadedSourceOf } from "../listedFiles.js";

import type { ResolutionStore } from "../facts/store.js";

export interface ImportScanOptions {
  /**
   * Accept `module/subpath` specifiers beside the exact module, the
   * way `react-dom/client` is still react-dom's surface.
   */
  subpaths?: boolean;
  /** Resolve path-shaped specifiers through the store's module graph. */
  resolution?: ResolutionStore;
}

function specifierMatches(
  specifier: string,
  moduleName: string,
  subpaths: boolean,
): boolean {
  if (specifier === moduleName) {
    return true;
  }
  return subpaths && specifier.startsWith(`${moduleName}/`);
}

/** One named import: how the file spells it, and what it is. */
export interface NamedImport {
  /** The spelling this file binds, the alias when there is one. */
  local: string;
  /** The name the module exports it as. */
  canonical: string;
  /** The specifier as written, for a caller that reads sub-paths. */
  specifier: string;
}

/** Every named import of these modules, aliases resolved. */
export function namedImportsOf(
  sourceFile: SourceFile,
  modules: readonly string[],
  options: ImportScanOptions = {},
): NamedImport[] {
  return loadsOfModules(sourceFile, modules, options).flatMap((load) =>
    load.names
      .filter((name) => !isWholeModule(name) || takesOneMember(name))
      .map(({ local, canonical }) => ({
        local,
        canonical,
        specifier: load.specifier,
      })),
  );
}

/** Whether a name is for the module itself, its default export included. */
export function isWholeModule(name: LoadedName): boolean {
  return isModuleItself(name.canonical);
}

/** `import { default as x }` and `const { default: x } = require("p")` write the default as a member. */
function takesOneMember(name: LoadedName): boolean {
  return (
    Node.isImportSpecifier(name.declaration) ||
    Node.isBindingElement(name.declaration)
  );
}

/**
 * Local spelling to canonical exported name, for every named import
 * of these modules. `import { Get as HttpGet }` yields HttpGet -> Get.
 */
export function importedNamesOf(
  sourceFile: SourceFile,
  modules: readonly string[],
  options: ImportScanOptions = {},
): Map<string, string> {
  const names = new Map<string, string>();
  for (const one of namedImportsOf(sourceFile, modules, options)) {
    names.set(one.local, one.canonical);
  }
  return names;
}

/** The local spellings of default and namespace imports of these modules. */
export function importedRootsOf(
  sourceFile: SourceFile,
  modules: readonly string[],
  options: ImportScanOptions = {},
): Set<string> {
  return new Set(
    loadsOfModules(sourceFile, modules, options).flatMap((load) =>
      load.names.filter(isWholeModule).map((name) => name.local),
    ),
  );
}

/**
 * Whether any of this file's imports binds `name`, from whichever module.
 * Any module will do, so the import clauses answer it without resolving
 * a specifier to a file.
 */
export function importBindsName(sourceFile: SourceFile, name: string): boolean {
  return specifierImportedAs(sourceFile, name) !== null;
}

/** Whether the file imports `name` or declares it outside any function. */
export function bindsAtTopLevel(sourceFile: SourceFile, name: string): boolean {
  return (
    importBindsName(sourceFile, name) ||
    sourceFile.getVariableDeclaration(name) !== undefined ||
    sourceFile.getFunction(name) !== undefined ||
    sourceFile.getClass(name) !== undefined
  );
}

/**
 * The module a default or namespace import binds to this local name:
 * the project file it resolves to, or the specifier as written when it
 * resolves to none. Null when no such import binds the name.
 */
export function moduleImportedWholeAs(
  sourceFile: SourceFile,
  local: string,
): string | null {
  const load = moduleLoadsOf(sourceFile).find((one) =>
    one.names.some((name) => name.local === local && isWholeModule(name)),
  );
  if (load === undefined) {
    return null;
  }
  const target = loadedFileOf(load);
  return target !== undefined && !target.isInNodeModules()
    ? target.getFilePath()
    : load.specifier;
}

/**
 * The specifier, as written, of the import that binds this local name,
 * whether as a named, default or namespace import. Null when no import
 * in the file binds it.
 */
export function specifierImportedAs(
  sourceFile: SourceFile,
  local: string,
): string | null {
  const load = moduleLoadsOf(sourceFile).find((one) =>
    one.names.some((name) => name.local === local),
  );
  return load?.specifier ?? null;
}

/** Whether the name is a file's own import from a package, which the run has no source for. */
export function importedFromPackage(
  sourceFile: SourceFile,
  local: string,
): boolean {
  const load = moduleLoadsOf(sourceFile).find((one) =>
    one.names.some((name) => name.local === local),
  );
  if (load === undefined || /^\.{0,2}\//.test(load.specifier)) {
    return false;
  }
  const file = loadedFileOf(load);
  return (
    file === undefined || file.isInNodeModules() || file.isDeclarationFile()
  );
}

/** Every place the file loads one of `modules`, by an import or a `require`. */
export function loadsOfModules(
  sourceFile: SourceFile,
  modules: readonly string[],
  options: ImportScanOptions = {},
): ModuleLoad[] {
  return [
    ...new Set(
      modules.flatMap((moduleName) =>
        loadsOfModule(
          sourceFile,
          moduleName,
          options.resolution,
          options.subpaths === true,
        ),
      ),
    ),
  ];
}

/**
 * Every place this file loads `importModule`.
 *
 * A bare specifier ("axios") is compared as written: two files
 * spelling a package's name the same way mean the same package by
 * definition. A path-shaped specifier (starts with "." or "/") names
 * a location relative to wherever it's written, so a factory
 * configured as "./apiClient" and a file importing it as
 * "../apiClient" can point at the same file without sharing a single
 * character in common; only resolving both to the file they point at
 * decides whether they do.
 *
 * Falls back to the literal comparison when a path-shaped specifier
 * doesn't resolve to a project file at all, rather than answering
 * "nothing imports this": a pattern naming a module that was never
 * meant to resolve (a pack's own test fixture, a module outside the
 * project the type checker can't place) still has calls to match by
 * the text its own file states, the way this pack always has.
 */
export function loadsOfModule(
  sourceFile: SourceFile,
  importModule: string,
  resolution?: ResolutionStore,
  subpaths = false,
): ModuleLoad[] {
  const target = isPathShapedSpecifier(importModule)
    ? resolvedModuleFile(sourceFile.getProject(), importModule, resolution)
    : null;
  return moduleLoadsOf(sourceFile)
    .filter((load) =>
      target !== null
        ? loadedFileOf(load) === target
        : specifierMatches(load.specifier, importModule, subpaths),
    )
    .map(withMembersTaken);
}

/** A relative or absolute specifier points at a location rather than a package. */
function isPathShapedSpecifier(specifier: string): boolean {
  return specifier.startsWith(".") || specifier.startsWith("/");
}

/**
 * Resolved paths, not SourceFile nodes: a caller can reuse the same
 * ts-morph Project across separate runs (a rebuilt fixture in a test,
 * an editor reusing one project between edits), and a Project doing
 * that removes and re-adds files at the same path rather than staying
 * put, so a node cached from an earlier run reports "removed or
 * forgotten" once ts-morph notices the swap. A path never goes stale;
 * looking the current node up by it, fresh, on every hit does.
 *
 * Scoped to the resolution store rather than the project for the same
 * reason: one store is built per extraction run and thrown away after,
 * so nothing here outlives the run whose project it was resolved
 * against. A caller with no store gets no caching, and resolves fresh
 * every time; that only costs a run without cross-file resolution
 * asked for anyway, which had nothing to compose against here either.
 */
const resolvedModuleFileCache = new WeakMap<
  ResolutionStore,
  Map<string, string | null>
>();

/**
 * The project file a path-shaped `importModule` names, resolved once
 * from the project's own root. A relative specifier has no meaning by
 * itself, only relative to wherever it's written, so a pack config's
 * own module path is anchored the same way regardless of which file
 * ends up asking about it, rather than on where that file happens to
 * be.
 */
export function resolvedModuleFile(
  project: Project,
  importModule: string,
  resolution: ResolutionStore | undefined,
): SourceFile | null {
  if (resolution === undefined) {
    return projectFileNamedBy(project, importModule);
  }
  let perRun = resolvedModuleFileCache.get(resolution);
  if (perRun === undefined) {
    perRun = new Map();
    resolvedModuleFileCache.set(resolution, perRun);
  }
  const cachedPath = perRun.get(importModule);
  if (cachedPath !== undefined) {
    return cachedPath === null
      ? null
      : (project.getSourceFile(cachedPath) ?? null);
  }
  const resolved = projectFileNamedBy(project, importModule);
  perRun.set(importModule, resolved?.getFilePath() ?? null);
  return resolved;
}

/**
 * The project's own source file `specifier` leads to, from the common
 * directory of the files the run was asked to read. Source loaded from a
 * sibling package would move that directory up, so every loaded file
 * counts only when the first try finds none. A declaration file never
 * counts: a factory is a function the project wrote.
 */
function projectFileNamedBy(
  project: Project,
  specifier: string,
): SourceFile | null {
  const { listed, others } = loadedSourceOf(project);
  return (
    fileFromCommonDirectory(listed, specifier) ??
    fileFromCommonDirectory([...listed, ...others], specifier)
  );
}

function fileFromCommonDirectory(
  files: readonly SourceFile[],
  specifier: string,
): SourceFile | null {
  const root = commonDirectoryOf(files.map((sf) => sf.getFilePath())) ?? "/";
  const target = withoutSourceExtension(path.resolve(root, specifier));
  for (const candidate of files) {
    if (withoutSourceExtension(candidate.getFilePath()) === target) {
      return candidate;
    }
  }
  return null;
}

/**
 * Strips a source extension and a trailing implicit-index segment, so
 * "./apiClient" as configured and "/apiClient/index.ts" as resolved
 * compare equal the same way a bundler's own resolution treats them.
 */
function withoutSourceExtension(filePath: string): string {
  return filePath
    .replace(/\.(ts|tsx|js|jsx|mjs|cjs)$/, "")
    .replace(/\/index$/, "");
}
