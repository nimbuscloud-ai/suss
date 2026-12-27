/** Runs the adapter of a language that has a cache over a folder, with the packs the CLI would load for it. */

import path from "node:path";

import { extractPythonProject, findPythonFiles } from "@suss/adapter-python";
import { extractRubyProject, findRubyFiles } from "@suss/adapter-ruby";
import { createTypeScriptAdapter } from "@suss/adapter-typescript";

import {
  resolveFramework,
  resolvePythonPack,
  resolveRubyPack,
} from "../extract.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { CacheDiagnostic } from "@suss/extractor";

export interface RunOver {
  readonly root: string;
  /** Each pack as `-f` takes it. */
  readonly specs: readonly string[];
  /** Null for a run without a cache. */
  readonly cacheDir: string | null;
  readonly onCacheDiagnostic?: (one: CacheDiagnostic) => void;
}

export type CachedLanguage = "typescript" | "python" | "ruby";

export const RUN_IN_LANGUAGE: Record<
  CachedLanguage,
  (over: RunOver) => Promise<BehavioralSummary[]>
> = {
  typescript: async ({ root, specs, ...cache }) =>
    createTypeScriptAdapter({
      tsConfigFilePath: path.join(root, "tsconfig.json"),
      frameworks: await Promise.all(
        specs.map((spec) => resolveFramework(spec, undefined, root)),
      ),
      ...cache,
    }).extractAll(),
  python: async ({ root, specs, ...cache }) => {
    const { summaries } = await extractPythonProject({
      files: findPythonFiles(root),
      packs: await Promise.all(
        specs.map((spec) => resolvePythonPack(spec, undefined, root)),
      ),
      projectRoot: root,
      ...cache,
    });
    return summaries;
  },
  ruby: async ({ root, specs, ...cache }) => {
    const { summaries } = await extractRubyProject({
      files: findRubyFiles(root),
      packs: await Promise.all(
        specs.map((spec) => resolveRubyPack(spec, undefined, root)),
      ),
      projectRoot: root,
      ...cache,
    });
    return summaries;
  },
};
