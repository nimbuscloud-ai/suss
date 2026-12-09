/**
 * Writes a small Rails project to a temporary directory and reads it with
 * the Rails pack, for a test that checks what a whole run reports. The
 * directory is removed once the run has been read.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { extractRubyProject, findRubyFiles } from "@suss/adapter-ruby";

import { railsFramework } from "../index.js";

import type { RubyPack } from "@suss/adapter-ruby";
import type { BehavioralSummary } from "@suss/behavioral-ir";

export interface RailsProjectOptions {
  /** Read the files in reverse path order, for a result that mustn't depend on the order. */
  readonly reversed?: boolean;
  /** The pack to read with, built from the Rails pack, when a test needs another pack added to it. */
  readonly packFrom?: (rails: RubyPack) => RubyPack;
}

/** The summaries of a project made of these files, keyed by path from the project root. */
export async function extractRailsProject(
  sources: Readonly<Record<string, string>>,
  options: RailsProjectOptions = {},
): Promise<BehavioralSummary[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-rails-project-"));
  try {
    for (const [relative, source] of Object.entries(sources)) {
      const file = path.join(dir, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, source);
    }

    const appRoot = path.join(dir, "app");
    const rails = railsFramework({
      root: appRoot,
      routesFile: path.join(dir, "config/routes.rb"),
    });
    const files = findRubyFiles(appRoot).sort();
    const { summaries } = await extractRubyProject({
      files: options.reversed === true ? files.reverse() : files,
      packs: [options.packFrom?.(rails) ?? rails],
      workspaceRoot: dir,
    });
    return summaries;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
