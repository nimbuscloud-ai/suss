/**
 * The extraction cache for an adapter that reads a project whole. When
 * nothing the run reads has changed, it gets the last run's summaries
 * back, and after any edit it reads the project again.
 *
 * An adapter that can replay part of a run calls `createCacheLayer`
 * itself and records which file each summary came from.
 */

import {
  type AdapterStamp,
  extractionConfigStamp,
  runDigest,
} from "./adapterStamp.js";
import {
  type CacheDiagnostic,
  type CacheInput,
  type CacheLayer,
  type CacheListeners,
  createCacheLayer,
} from "./cache.js";
import { extractionCacheDirFor } from "./cacheLocation.js";
import { storedPathsOfRun } from "./cachePaths.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { ExtractorOptions } from "./index.js";
import type { RunUnread } from "./runUnread.js";
import type { Timer } from "./timing.js";

/** What the caller of an adapter says about the cache. */
export interface WholeRunCacheOptions extends CacheListeners {
  /** Absolute. `<root>/.suss/cache` by default, or under `SUSS_CACHE_DIR`; `null` turns it off. */
  readonly cacheDir?: string | null;
  /** Called once with what the cache decided, for `suss extract --timing`. */
  readonly onCacheDiagnostic?: (diagnostic: CacheDiagnostic) => void;
}

/** Everything a run's result depends on. */
export interface WholeRunInput {
  readonly stamp: AdapterStamp;
  /** Absolute. */
  readonly root: string;
  /** Absolute. The source files the run reads. */
  readonly files: readonly string[];
  /** Absolute. The project's own files it reads besides, such as each go.mod. */
  readonly manifests: readonly string[];
  readonly packs: readonly {
    readonly name: string;
    readonly version?: string | undefined;
    readonly discoveryInputs?:
      | ((files: readonly string[]) => string[])
      | undefined;
  }[];
  readonly gapHandling: ExtractorOptions["gapHandling"] | undefined;
}

export interface WholeRun {
  readonly summaries: BehavioralSummary[];
  readonly unread: RunUnread;
}

/**
 * The last run's result when nothing changed, or else what `read` gives.
 * `read` returns `keep: false` for a run the next one should try again,
 * such as one that couldn't parse a file.
 */
export async function wholeRun<Run extends WholeRun>(
  options: WholeRunCacheOptions,
  run: WholeRunInput,
  timer: Timer,
  read: () => Promise<{ readonly result: Run; readonly keep: boolean }>,
): Promise<Run | WholeRun> {
  const cacheDir = run.stamp.declineWhenRunFromSource(
    options.cacheDir === undefined
      ? extractionCacheDirFor(run.root)
      : options.cacheDir,
  );
  if (cacheDir === null) {
    return (await read()).result;
  }
  const layer = createCacheLayer(cacheDir, options);
  const input = cacheInputOf(run);
  const { stored, diagnostic } = await timer.timeAsync("cache.lookup", () =>
    storedRun(layer, input),
  );
  options.onCacheDiagnostic?.(diagnostic);
  if (stored !== null) {
    return stored;
  }

  const { result, keep } = await read();
  // An empty run isn't kept, since only a run that reads the files can
  // say why it found nothing.
  if (keep && result.summaries.length > 0) {
    await timer.timeAsync("cache.write", () =>
      // A failed write must not fail the extract.
      layer
        .write(input, result.summaries, result.unread, {
          roots: [],
          owners: result.summaries.map(() => []),
        })
        .catch(() => undefined),
    );
  }
  return result;
}

function cacheInputOf(run: WholeRunInput): CacheInput {
  const { stamp, root, packs, gapHandling } = run;
  const files = [...run.files, ...run.manifests];
  const packsDigest = `${stamp.packsDigest(
    packs.map(({ name, version }) => ({
      name,
      ...(version === undefined ? {} : { version }),
    })),
  )}|${extractionConfigStamp({ gapHandling, projectRoot: root })}`;
  return {
    files,
    adapterPacksDigest: runDigest(packsDigest, packs, run.files, {
      asStored: storedPathsOfRun(files[0]).paths.keyText,
      root,
    }),
  };
}

/** The run the cache has for this input, or null when something in it changed. */
async function storedRun(
  layer: CacheLayer,
  input: CacheInput,
): Promise<{ stored: WholeRun | null; diagnostic: CacheDiagnostic }> {
  const found = await layer.lookup(input);
  if (found.kind === "hit") {
    const { summaries, unread, diagnostic } = found;
    return { stored: { summaries, unread }, diagnostic };
  }
  const plan =
    found.diagnostic.missReason === "files-changed"
      ? await layer.plan(input)
      : null;
  if (plan === null || plan.changed.size > 0 || plan.removed.size > 0) {
    return { stored: null, diagnostic: found.diagnostic };
  }

  // Only the files' times moved. Writing the entry again lets the next
  // run compare times alone.
  const stored = { summaries: plan.allSummaries(), unread: plan.unread };
  await layer
    .write(input, stored.summaries, stored.unread, plan.attribution())
    .catch(() => undefined);
  return { stored, diagnostic: { kind: "hit" } };
}
