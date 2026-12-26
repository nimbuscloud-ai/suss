/**
 * projectReads.ts: the three ways a project on disk is read after an edit,
 * for each language.
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import {
  extractPythonProject,
  findPythonFiles,
  keptPythonParses,
  type PythonPack,
} from "@suss/adapter-python";
import {
  extractRubyProject,
  findRubyFiles,
  keptRubyParses,
  type RubyPack,
} from "@suss/adapter-ruby";
import { createTypeScriptAdapter } from "@suss/adapter-typescript";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { PatternPack } from "@suss/extractor";

type Read = () => Promise<BehavioralSummary[]>;

export interface ProjectReads {
  /** From nothing, which is what the other two are compared with. */
  readonly uncached: Read;
  /** With the cache on disk and nothing in memory, as the command line reads. */
  readonly onTheCache: Read;
  /** With what an earlier read in this process kept too, as the MCP server reads. */
  readonly keptOpen: Read;
}

/** `project` is the program on disk, and `caches` a directory outside it. */
export type OpenProject = (project: string, caches: string) => ProjectReads;

const EXPRESS = path.dirname(
  createRequire(import.meta.url).resolve("express/package.json"),
);

export function typescriptReads(packs: () => PatternPack[]): OpenProject {
  return (project, caches) => {
    fs.mkdirSync(path.join(project, "node_modules"));
    fs.symlinkSync(EXPRESS, path.join(project, "node_modules", "express"));
    const adapterFor = (cacheDir: string | null) =>
      createTypeScriptAdapter({
        tsConfigFilePath: path.join(project, "tsconfig.json"),
        frameworks: packs(),
        cacheDir,
      });
    const kept = adapterFor(path.join(caches, "kept"));
    return {
      uncached: () => adapterFor(null).extractAll(),
      onTheCache: () => adapterFor(path.join(caches, "disk")).extractAll(),
      keptOpen: () => kept.extractAll(),
    };
  };
}

export function pythonReads(packs: () => PythonPack[]): OpenProject {
  return (project, caches) => {
    const keptParses = keptPythonParses();
    return readsBy(caches, (cacheDir, keptOpen) =>
      extractPythonProject({
        files: findPythonFiles(project),
        packs: packs(),
        projectRoot: project,
        cacheDir,
        ...(keptOpen ? { keptParses } : {}),
      }),
    );
  };
}

export function rubyReads(packs: () => RubyPack[]): OpenProject {
  return (project, caches) => {
    const keptParses = keptRubyParses();
    return readsBy(caches, (cacheDir, keptOpen) =>
      extractRubyProject({
        files: findRubyFiles(project),
        packs: packs(),
        projectRoot: project,
        cacheDir,
        ...(keptOpen ? { keptParses } : {}),
      }),
    );
  };
}

function readsBy(
  caches: string,
  extract: (
    cacheDir: string | null,
    keptOpen: boolean,
  ) => Promise<{ summaries: BehavioralSummary[] }>,
): ProjectReads {
  const read = async (cacheDir: string | null, keptOpen = false) =>
    (await extract(cacheDir, keptOpen)).summaries;
  return {
    uncached: () => read(null),
    onTheCache: () => read(path.join(caches, "disk")),
    keptOpen: () => read(path.join(caches, "kept"), true),
  };
}
