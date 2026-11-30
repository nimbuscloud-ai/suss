/**
 * `suss inspect --at <target>`, which prints the summaries one target
 * points at instead of every summary in the project.
 *
 * The target is spelled and resolved the way `check --at` does it, with
 * `resolveTarget`, so one spelling works in every command. Each summary
 * prints through the same renderer as a bare `inspect`, with the context
 * built from the summaries file it came from, so its block is the lines
 * the full render prints for it. Only the tree characters in front of the
 * lines can differ, because they depend on which siblings print beside it.
 */

import fs from "node:fs";
import path from "node:path";

import { summaryWithDefinitionsInlined } from "@suss/checker";

import {
  readSummaryFilesFromDir,
  renderSummaryTrees,
  summaryCountLine,
} from "./inspect.js";
import { readSummaries } from "./summaryFile.js";
import { resolveTarget } from "./target.js";
import { UsageError } from "./usageError.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

/** A render longer than this many lines ends with a line about `--at`. */
const LONG_RENDER_LINES = 300;

export interface InspectGroupsOptions {
  /** The summaries of each file the run read, one list per file. */
  groups: BehavioralSummary[][];
  at?: string;
}

/** Reads summaries files and prints them, or the part `at` points at. */
export function inspectFiles(options: {
  files: readonly string[];
  at?: string;
  types?: boolean;
}): number {
  const groups = options.files.map((file) => {
    const resolved = path.resolve(file);
    if (!fs.existsSync(resolved)) {
      throw new UsageError(`File not found: ${resolved}`);
    }

    const summaries = readSummaries(resolved);
    return options.types === true
      ? summaries.map(summaryWithDefinitionsInlined)
      : summaries;
  });
  return inspectGroups({
    groups,
    ...(options.at !== undefined ? { at: options.at } : {}),
  });
}

/** Reads every summaries file in a folder and prints the part `at` points at. */
export function inspectFolderAt(options: {
  dir: string;
  at: string;
  types?: boolean;
}): number {
  const groups = readSummaryFilesFromDir(options.dir).map((summaries) =>
    options.types === true
      ? summaries.map(summaryWithDefinitionsInlined)
      : summaries,
  );
  return inspectGroups({ groups, at: options.at });
}

export function inspectGroups(options: InspectGroupsOptions): number {
  if (options.at === undefined) {
    process.stdout.write(everything(options.groups));
    return 0;
  }

  const resolution = resolveTarget(options.at, options.groups.flat());
  if (!resolution.matched) {
    // Same as `check --at`: the message goes to stdout and the exit code is
    // non-zero, so a script does not take a missed target for a render.
    process.stdout.write(`${resolution.message}\n`);
    return 1;
  }

  const picked = new Set(resolution.target.summaries);
  let units = 0;
  const parts: string[] = [];
  for (const group of options.groups) {
    const shown = group.filter((s) => picked.has(s));
    if (shown.length === 0) {
      continue;
    }

    const rendered = renderSummaryTrees(group, shown);
    units += rendered.units;
    parts.push(rendered.text);
  }
  process.stdout.write(`${parts.join("\n")}${summaryCountLine(units)}`);
  return 0;
}

function everything(groups: readonly BehavioralSummary[][]): string {
  let text = "";
  let units = 0;
  for (const group of groups) {
    const rendered = renderSummaryTrees(group, group);
    units += rendered.units;
    text += `${rendered.text}${summaryCountLine(rendered.units)}`;
  }

  if (text.split("\n").length <= LONG_RENDER_LINES) {
    return text;
  }
  return `${text}\n${longRenderHint(units)}\n`;
}

function longRenderHint(units: number): string {
  return `That is ${units} summaries. To see one, run suss inspect --at <route, file, file:line, function or table>, for example --at "GET /items".`;
}
