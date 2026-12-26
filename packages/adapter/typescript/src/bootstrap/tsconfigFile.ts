/**
 * Reads one tsconfig the way the compiler does, except that an `extends`
 * that gives a workspace package's name resolves in a checkout nobody
 * installed.
 *
 * A read that reports a missing file is read again with each workspace
 * package shown at the workspace root's `node_modules`, where an install
 * would link it, and only where nothing is installed there. TypeScript's
 * own resolver then reads the package's `exports` and files. A tsconfig
 * that reads without that error is read once, as it always was. The
 * errors that remain come back with the read, so the run can say which
 * tsconfig it read with TypeScript's defaults. The README says why.
 */

import fs from "node:fs";
import path from "node:path";

import { workspaceAt } from "../workspacePatterns.js";
import { compiler } from "./compiler.js";
import { readDirectoryNoting } from "./refusedFolders.js";

import type { TsconfigProblem } from "@suss/extractor";
import type { ts } from "ts-morph";
import type { RefusedFolders } from "./refusedFolders.js";

export interface TsconfigFileRead {
  /** Null when TypeScript could not read the file as JSON. */
  parsed: ts.ParsedCommandLine | null;
  /**
   * True when an `extends` resolved only through a linked workspace
   * package. ts-morph reads the tsconfig again on its own without the
   * links, so a project built from this file needs these options given.
   */
  throughWorkspaceLink: boolean;
  problems: TsconfigProblem[];
  refusedFolders: RefusedFolders;
  /** This file and every one its `extends` leads to, a missing one included. */
  configFiles: string[];
  /** The patterns of its `exclude`, with `${configDir}` filled in. */
  excludes: readonly string[];
}

// TypeScript keeps the patterns it read on the source file, and leaves them
// out of its types.
interface ReadPatterns {
  configFileSpecs?: { validatedExcludeSpecs?: readonly string[] };
}

/** TypeScript's "File '{0}' not found.", which an `extends` that resolves to nothing reports. */
const FILE_NOT_FOUND = 6053;

/** "No inputs were found", which a run already reports as a tsconfig that matched no files. */
const NO_INPUTS = 18003;

export function readTsconfigFile(tsConfigFilePath: string): TsconfigFileRead {
  const { readConfigFile, readJsonConfigFile, sys } = compiler();
  const { error } = readConfigFile(tsConfigFilePath, sys.readFile);
  if (error !== undefined) {
    return {
      parsed: null,
      throughWorkspaceLink: false,
      problems: problemsOf([error], tsConfigFilePath),
      refusedFolders: new Map(),
      configFiles: [tsConfigFilePath],
      excludes: [],
    };
  }

  const refusedFolders = new Map<string, unknown>();
  const readDirectory = readDirectoryNoting(refusedFolders);
  // Parsed from the source file, so each error says where in it TypeScript found it.
  const plain = parseTsconfigWith(
    readJsonConfigFile(tsConfigFilePath, sys.readFile),
    { ...sys, readDirectory },
    tsConfigFilePath,
  );
  const linked =
    missingFiles(plain).size > 0
      ? linkedRead(tsConfigFilePath, readDirectory)
      : null;
  const throughWorkspaceLink = linked !== null && resolvesMore(linked, plain);
  const parsed = throughWorkspaceLink ? linked : plain;
  const problems = problemsOf(parsed.errors, tsConfigFilePath);
  return {
    parsed,
    throughWorkspaceLink,
    problems,
    refusedFolders,
    configFiles: [
      tsConfigFilePath,
      ...extendedFilesOf(parsed),
      ...missingWithoutEnding(problems),
    ],
    excludes: sourceOf(parsed)?.configFileSpecs?.validatedExcludeSpecs ?? [],
  };
}

/** Every config the parse went through, as TypeScript lists them on the source file. */
function extendedFilesOf(parsed: ts.ParsedCommandLine): readonly string[] {
  return sourceOf(parsed)?.extendedSourceFiles ?? [];
}

function sourceOf(
  parsed: ts.ParsedCommandLine,
): (ts.TsConfigSourceFile & ReadPatterns) | undefined {
  return parsed.options.configFile as ts.TsConfigSourceFile | undefined;
}

/**
 * TypeScript lists a missing config when the path is written with `.json`,
 * and only reports an error when it's written without.
 */
function missingWithoutEnding(problems: readonly TsconfigProblem[]): string[] {
  return problems.flatMap(({ file, extends: written }) =>
    written !== undefined && /^\.\.?\//.test(written)
      ? [`${path.resolve(path.dirname(file), written)}.json`]
      : [],
  );
}

/**
 * What to give ts-morph to build a project from this tsconfig. A read
 * that resolved through no workspace link gives ts-morph nothing beyond
 * the path, so it reads the file exactly as it would on its own.
 */
export function projectOptionsFor(tsConfigFilePath: string): {
  tsConfigFilePath: string;
  compilerOptions?: ts.CompilerOptions;
} {
  const { parsed, throughWorkspaceLink } = readTsconfigFile(tsConfigFilePath);
  return throughWorkspaceLink && parsed !== null
    ? { tsConfigFilePath, compilerOptions: parsed.options }
    : { tsConfigFilePath };
}

/**
 * The compiler and the options it runs with, as text two runs can compare.
 * The options come from the whole `extends` chain, so an edit to any
 * config file in it that changes one of them changes this.
 */
export function compilerSettingsText(options: ts.CompilerOptions): string {
  return JSON.stringify([compiler().version, options]);
}

function parseTsconfigWith(
  source: ts.TsConfigSourceFile,
  host: ts.ParseConfigHost,
  tsConfigFilePath: string,
): ts.ParsedCommandLine {
  return compiler().parseJsonSourceFileConfigFileContent(
    source,
    host,
    path.dirname(tsConfigFilePath),
    /*existingOptions*/ undefined,
    tsConfigFilePath,
  );
}

/** Each missing file by the config that asked for it and what it asked for. */
function missingFiles(parsed: ts.ParsedCommandLine): Set<string> {
  return new Set(
    parsed.errors
      .filter((error) => error.code === FILE_NOT_FOUND)
      .map(
        (error) =>
          `${error.file?.fileName ?? ""}\n${compiler().flattenDiagnosticMessageText(error.messageText, " ")}`,
      ),
  );
}

/**
 * A config the link let TypeScript read can itself extend something
 * missing, so the linked read can report as many missing files as the
 * plain one, only different ones.
 */
function resolvesMore(
  linked: ts.ParsedCommandLine,
  plain: ts.ParsedCommandLine,
): boolean {
  const stillMissing = missingFiles(linked);
  return [...missingFiles(plain)].some((missing) => !stillMissing.has(missing));
}

/** The parse records what it read on the source file, so this read takes a fresh one. */
function linkedRead(
  tsConfigFilePath: string,
  readDirectory: ts.ParseConfigHost["readDirectory"],
): ts.ParsedCommandLine | null {
  const links = workspaceLinksFor(path.dirname(tsConfigFilePath));
  if (links === null) {
    return null;
  }

  const host = linkingHost(links, readDirectory);
  return parseTsconfigWith(
    compiler().readJsonConfigFile(tsConfigFilePath, host.readFile),
    host,
    tsConfigFilePath,
  );
}

function problemsOf(
  errors: readonly ts.Diagnostic[],
  tsConfigFilePath: string,
): TsconfigProblem[] {
  return errors
    .filter((error) => error.code !== NO_INPUTS)
    .map((error) => {
      const message = compiler().flattenDiagnosticMessageText(
        error.messageText,
        " ",
      );
      const file = path.resolve(error.file?.fileName ?? tsConfigFilePath);
      const written = extendsValueAt(error);
      return written === null
        ? { file, code: error.code, message }
        : { file, extends: written, code: error.code, message };
    });
}

/** The `extends` value as the tsconfig wrote it, from where TypeScript placed its error. */
function extendsValueAt(error: ts.Diagnostic): string | null {
  if (
    error.code !== FILE_NOT_FOUND ||
    error.file === undefined ||
    error.start === undefined ||
    error.length === undefined
  ) {
    return null;
  }

  try {
    const value: unknown = JSON.parse(
      error.file.text.slice(error.start, error.start + error.length),
    );
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

interface WorkspaceLinks {
  /** The workspace root's `node_modules`, with forward slashes as the compiler writes paths. */
  nodeModules: string;
  /** Each workspace package's directory, by the name in its package.json. */
  directories: ReadonlyMap<string, string>;
}

function workspaceLinksFor(anchor: string): WorkspaceLinks | null {
  const workspace = workspaceAt(anchor);
  if (workspace === null || workspace.packages.length === 0) {
    return null;
  }

  return {
    nodeModules: withForwardSlashes(path.join(workspace.root, "node_modules")),
    directories: new Map(
      workspace.packages.map((pkg) => [
        pkg.name,
        withForwardSlashes(path.dirname(pkg.packageJsonPath)),
      ]),
    ),
  };
}

function withForwardSlashes(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

/** TypeScript's own host, except that each workspace package is found at its link. */
function linkingHost(
  links: WorkspaceLinks,
  readDirectory: ts.ParseConfigHost["readDirectory"],
): ts.ParseConfigHost & ts.ModuleResolutionHost {
  const onDisk = (requested: string): string =>
    linkedPath(links, requested) ?? requested;
  const { sys } = compiler();
  return {
    useCaseSensitiveFileNames: sys.useCaseSensitiveFileNames,
    readDirectory,
    fileExists: (requested) => sys.fileExists(onDisk(requested)),
    readFile: (requested) => sys.readFile(onDisk(requested)),
    directoryExists: (requested) =>
      requested === links.nodeModules || sys.directoryExists(onDisk(requested)),
    realpath: (requested) =>
      sys.realpath?.(onDisk(requested)) ?? onDisk(requested),
    getCurrentDirectory: () => sys.getCurrentDirectory(),
  };
}

/**
 * Where a path under the workspace root's `node_modules` would lead once
 * an install linked its workspace package, or null when there is no such
 * package or the install already put something there.
 */
function linkedPath(links: WorkspaceLinks, requested: string): string | null {
  const prefix = `${links.nodeModules}/`;
  if (!requested.startsWith(prefix)) {
    return null;
  }

  const rest = requested.slice(prefix.length);
  const name = packageNameAt(rest);
  const directory = links.directories.get(name);
  if (directory === undefined || fs.existsSync(`${prefix}${name}`)) {
    return null;
  }
  return `${directory}${rest.slice(name.length)}`;
}

/** A scoped package's name is two segments long. */
function packageNameAt(rest: string): string {
  const segments = rest.split("/");
  return rest.startsWith("@")
    ? segments.slice(0, 2).join("/")
    : (segments[0] ?? "");
}
