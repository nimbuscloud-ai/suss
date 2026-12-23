import { RunReads } from "@suss/extractor";

import { createProgramMemo } from "./programMemo.js";

import type { Project } from "ts-morph";

const readsByProject = createProgramMemo<Project, RunReads>();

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
