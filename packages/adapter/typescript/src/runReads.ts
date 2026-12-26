import { readTestFilesFrom } from "@suss/behavioral-ir/files";
import { RunReads } from "@suss/extractor";

import { createProgramMemo } from "./programMemo.js";

import type { Project } from "ts-morph";

const readsByProject = createProgramMemo<Project, RunReads>();
const roots = new WeakMap<Project, string>();

/**
 * What the run over this project has read besides the files it walks, for
 * the cache to compare on the next run. Code that lists a folder or reads
 * a file no import leads to does it through here.
 */
export function runReadsOf(project: Project): RunReads {
  const known = readsByProject.get(project, project);
  if (known !== undefined) {
    return known;
  }
  const reads = new RunReads();
  readsByProject.set(project, project, reads);
  return reads;
}

/** Sets the folder a run starts from, which decides what counts as test code and which folders suss may list. */
export function startRunAt(project: Project, root: string): void {
  roots.set(project, root);
  readTestFilesFrom(project, root);
}

/** Undefined for a project that nobody gave a root. */
export function runRootOf(project: Project): string | undefined {
  return roots.get(project);
}
