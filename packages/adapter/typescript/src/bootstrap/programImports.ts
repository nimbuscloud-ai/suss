/**
 * programImports.ts: where each import in a file leads, for the cache.
 *
 * The next run compares these to find what an added, removed or edited
 * file can change, so an import missing here leaves an old answer in
 * place. The list of imports is the one the compiler made when it built
 * its program, with each load that only suss follows, such as a `require`
 * in a TypeScript file. The load walk reads text before there is a
 * program and can miss an import, so its list isn't used here.
 */

import path from "node:path";

import { ts } from "ts-morph";

import { loadedSpecifiersOf } from "../facts/moduleLoads.js";
import { createPerFileCache } from "../perFileCache.js";
import { resolutionCacheFor } from "./lazyProjectInit.js";

import type { Project, SourceFile } from "ts-morph";

export interface FileImports {
  /** The project files the imports lead to. */
  readonly files: readonly string[];
  /**
   * Every path an import was looked for at and not found. Something that
   * appears at one changes where the import leads. A path that ends with
   * a slash is a folder, and is there for everything looked for in it.
   */
  readonly missing: readonly string[];
  /** The package.json files the compiler read to find them, or looked for. A change to one can move an import. */
  readonly manifests: readonly string[];
}

interface ResolvedImports extends FileImports {
  /** The project files each module specifier leads to. A specifier can lead to two. */
  readonly bySpecifier: ReadonlyMap<string, readonly string[]>;
}

const NO_IMPORTS: FileImports = { files: [], missing: [], manifests: [] };

/** Lasts as long as the parse, since a kept project starts over when a file joins or leaves it. */
const importsByParse = createPerFileCache<ResolvedImports>();

const rememberedByProject = new WeakMap<Project, Map<string, FileImports>>();

export function programImportsOf(
  project: Project,
  filePath: string,
): FileImports {
  const remembered = rememberedByProject.get(project)?.get(filePath);
  if (remembered !== undefined) {
    return remembered;
  }

  const sourceFile = project.getSourceFile(filePath);
  if (sourceFile === undefined) {
    return NO_IMPORTS;
  }

  return resolvedImportsOf(project, sourceFile);
}

/** The project files a file imports, and which of them each specifier in it leads to. */
export function importTargetsIn(
  project: Project,
  sourceFile: SourceFile,
): {
  readonly files: readonly string[];
  leadsTo(specifier: string): readonly string[];
} {
  const { files, bySpecifier } = resolvedImportsOf(project, sourceFile);
  return { files, leadsTo: (specifier) => bySpecifier.get(specifier) ?? [] };
}

function resolvedImportsOf(
  project: Project,
  sourceFile: SourceFile,
): ResolvedImports {
  const known = importsByParse.get(sourceFile);
  if (known !== undefined) {
    return known;
  }

  const found = resolveImportsOf(project, sourceFile);
  importsByParse.set(sourceFile, found);
  return found;
}

/**
 * Use what an earlier run found. `resolvedImports` has only the files
 * whose imports still lead where they did.
 */
export function rememberProgramImports(
  project: Project,
  stored: {
    resolvedImports: ReadonlyMap<string, readonly string[]>;
    missingImports: ReadonlyMap<string, readonly string[]>;
    importManifests: ReadonlyMap<string, readonly string[]>;
  },
): void {
  const remembered = new Map<string, FileImports>();
  for (const [importer, files] of stored.resolvedImports) {
    remembered.set(importer, {
      files,
      missing: stored.missingImports.get(importer) ?? [],
      manifests: stored.importManifests.get(importer) ?? [],
    });
  }
  rememberedByProject.set(project, remembered);
}

export function forgetProgramImportsOf(
  project: Project,
  changedPaths: readonly string[],
): void {
  const remembered = rememberedByProject.get(project);
  for (const changed of changedPaths) {
    remembered?.delete(changed);
  }
}

/** What the cache keeps about the imports of every project file loaded, by importer. */
export function importLookupsIn(project: Project): {
  missingImports: Map<string, readonly string[]>;
  importManifests: Map<string, readonly string[]>;
} {
  const imports = project
    .getSourceFiles()
    .filter((one) => !one.isInNodeModules())
    .map((one) => {
      const filePath = one.getFilePath();
      return [filePath, programImportsOf(project, filePath)] as const;
    });
  return {
    missingImports: new Map(
      imports.map(([filePath, { missing }]) => [filePath, missing]),
    ),
    importManifests: new Map(
      imports.map(([filePath, { manifests }]) => [filePath, manifests]),
    ),
  };
}

function resolveImportsOf(
  project: Project,
  sourceFile: SourceFile,
): ResolvedImports {
  const options = project.getCompilerOptions();
  const host = project.getModuleResolutionHost();
  const cache = resolutionCacheFor(project, options);
  const disk = diskSeenWith(cache, host);
  const files = new Set<string>();
  const bySpecifier = new Map<string, string[]>();
  const missing = new Set<string>();
  const manifests = new Set<string>();
  for (const { specifier, mode } of importsIn(sourceFile, options)) {
    // The facts resolve an import without a mode and the program with one.
    // They differ for a package with an entry for each module system.
    for (const asked of new Set([undefined, mode])) {
      const resolution = ts.resolveModuleName(
        specifier,
        sourceFile.getFilePath(),
        options,
        host,
        cache,
        undefined,
        asked,
      );
      const resolved = resolution.resolvedModule?.resolvedFileName;
      if (resolved !== undefined && !resolved.includes(NODE_MODULES)) {
        files.add(resolved);
        const others = bySpecifier.get(specifier) ?? [];
        if (!others.includes(resolved)) {
          bySpecifier.set(specifier, [...others, resolved]);
        }
      }
      const lookups = lookupsOf(resolution, disk);
      for (const tried of lookups.missing) {
        missing.add(tried);
      }
      for (const manifest of lookups.manifests) {
        manifests.add(manifest);
      }
    }
  }
  // `/// <reference path="./sizes.ts" />`
  for (const { fileName } of sourceFile.compilerNode.referencedFiles) {
    const referenced = path.resolve(sourceFile.getDirectoryPath(), fileName);
    (host.fileExists(referenced) ? files : missing).add(referenced);
  }
  return {
    files: [...files],
    bySpecifier,
    missing: [...missing],
    manifests: [...manifests],
  };
}

interface WrittenImport {
  readonly specifier: string;
  readonly mode: ts.ResolutionMode;
}

function importsIn(
  sourceFile: SourceFile,
  options: ts.CompilerOptions,
): WrittenImport[] {
  const listed = sourceFile.getImportStringLiterals().map((literal) => ({
    specifier: literal.getLiteralValue(),
    mode: ts.getModeForUsageLocation(
      sourceFile.compilerNode,
      literal.compilerNode,
      options,
    ),
  }));
  const others = new Set(loadedSpecifiersOf(sourceFile));
  for (const { specifier } of listed) {
    others.delete(specifier);
  }
  return [
    ...listed,
    ...[...others].map((specifier) => ({ specifier, mode: undefined })),
  ];
}

const NODE_MODULES = "/node_modules/";
const MANIFEST = "/package.json";

/** A resolution with what the compiler keeps on every one and leaves out of its type. */
type Resolution = ts.ResolvedModuleWithFailedLookupLocations & {
  failedLookupLocations?: readonly string[];
  /** The package.json files it read on the way. */
  affectingLocations?: readonly string[];
};

interface Lookups {
  readonly missing: Set<string>;
  readonly manifests: Set<string>;
  /** How many of the resolution's paths these come from. */
  triedSoFar: number;
  readSoFar: number;
}

const lookupsByResolution = new WeakMap<Resolution, Lookups>();

/**
 * Where the compiler looked before it settled on a module, or gave up.
 * It looks inside a workspace package through the link in node_modules,
 * and such a path is given here by where the link leads. A path in an
 * installed package is left out.
 *
 * One import looks for several files in a folder, and in folders inside
 * that one. When the outermost isn't there, it replaces all of them.
 *
 * Every folder that imports `react` can get the same resolution, and the
 * compiler adds the paths it tried for each of them to the end of its
 * lists. They get long, so each path is only looked at once.
 */
function lookupsOf(resolution: Resolution, disk: DiskSeen): Lookups {
  const known = lookupsByResolution.get(resolution);
  const lookups = known ?? {
    missing: new Set(),
    manifests: new Set(),
    triedSoFar: 0,
    readSoFar: 0,
  };
  if (known === undefined) {
    lookupsByResolution.set(resolution, lookups);
  }

  const installed =
    resolution.resolvedModule?.resolvedFileName.includes(NODE_MODULES) === true;
  const inProject = (tried: string): string | null => {
    if (!tried.includes(NODE_MODULES)) {
      return tried;
    }
    return installed ? null : pathThroughLink(tried, disk);
  };

  const { affectingLocations: read = [], failedLookupLocations: tried = [] } =
    resolution;
  for (const one of [
    ...read.slice(lookups.readSoFar),
    ...tried.slice(lookups.triedSoFar),
  ]) {
    const where = inProject(one);
    if (where !== null) {
      noteLookup(lookups, where, disk);
    }
  }
  lookups.readSoFar = read.length;
  lookups.triedSoFar = tried.length;
  return lookups;
}

function noteLookup(
  { missing, manifests }: Lookups,
  where: string,
  disk: DiskSeen,
): void {
  const missingFolder = disk.missingFolderOn(path.dirname(where));
  if (missingFolder !== null) {
    missing.add(missingFolder);
  } else if (where.endsWith(MANIFEST)) {
    manifests.add(where);
  } else {
    missing.add(where);
  }
}

/** Where a path inside a package leads when node_modules has a link to the package, or null when it has none. */
function pathThroughLink(tried: string, disk: DiskSeen): string | null {
  const start = tried.lastIndexOf(NODE_MODULES) + NODE_MODULES.length;
  const [first = "", second = ""] = tried.slice(start).split("/");
  const name = first.startsWith("@") ? `${first}/${second}` : first;
  const packageDir = tried.slice(0, start) + name;
  const real = disk.linkedTo(packageDir);
  return real === null ? null : real + tried.slice(packageDir.length);
}

/** What the disk was asked about the folders that imports are looked for in. */
interface DiskSeen {
  /** The first folder on the way to this one, or this one, that isn't there. It ends with a slash. */
  missingFolderOn(folder: string): string | null;
  /** Where a package's folder in node_modules leads, or null when it isn't a link out of node_modules. */
  linkedTo(packageDir: string): string | null;
}

const diskByCache = new WeakMap<ts.ModuleResolutionCache, DiskSeen>();

/**
 * One import can be looked for at a dozen paths in one package, and the
 * disk is slow to ask. What it said is kept for as long as the compiler
 * keeps its own lookups, which go through the same folders.
 */
function diskSeenWith(
  cache: ts.ModuleResolutionCache,
  host: ts.ModuleResolutionHost,
): DiskSeen {
  const known = diskByCache.get(cache);
  if (known !== undefined) {
    return known;
  }

  // The outer folder goes first, since most folders have no node_modules
  // and the disk then isn't asked about any package in it.
  const missingFolderOn = askedOncePerFolder((folder) => {
    const parent = path.dirname(folder);
    if (parent === folder) {
      return null;
    }
    const isMissing = () => host.directoryExists?.(folder) === false;
    return missingFolderOn(parent) ?? (isMissing() ? `${folder}/` : null);
  });
  const linkedTo = askedOncePerFolder((packageDir) => {
    if (missingFolderOn(packageDir) !== null) {
      return null;
    }
    const real = host.realpath?.(packageDir) ?? packageDir;
    return real.includes(NODE_MODULES) ? null : real;
  });
  const disk: DiskSeen = { missingFolderOn, linkedTo };
  diskByCache.set(cache, disk);
  return disk;
}

function askedOncePerFolder(
  ask: (folder: string) => string | null,
): (folder: string) => string | null {
  const known = new Map<string, string | null>();
  return (folder) => {
    const earlier = known.get(folder);
    if (earlier !== undefined) {
      return earlier;
    }

    const found = ask(folder);
    known.set(folder, found);
    return found;
  };
}
