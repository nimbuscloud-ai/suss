/**
 * dogfoodOutputs.mjs: where a dogfood run puts what it produces.
 *
 * dogfood.mjs writes these, and checkDogfoodBaseline.mjs reads the counts
 * back. The per-package location serves a second reason to live here,
 * which is that it has to stay somewhere npm will not pick up, and a
 * second spelling of it elsewhere would be how that quietly stops being
 * true.
 */

import path from "node:path";

import { ROOT } from "./workspacePackages.mjs";

/**
 * A dogfood run writes each package's own summaries to
 * `<pkg>/.suss/suss-summaries.json`. That directory already contains the
 * adapter's extraction cache, so it is already gitignored and already
 * outside every manifest's `files`. Writing into `dist/` instead put the
 * file inside what npm ships, and since nothing reads it back, being in
 * the build output bought nothing.
 */
export const SUMMARIES_DIR = ".suss";
export const SUMMARIES_FILE = "suss-summaries.json";

/**
 * Repo-relative path of the counts a dogfood run measured. It is
 * gitignored, because the check compares it with the merge base's counts.
 */
export const COUNTS_REL_PATH = "scripts/dogfood-counts.json";

export const COUNTS_PATH = path.join(ROOT, COUNTS_REL_PATH);

/**
 * Where a commit from before the counts left git kept them, which the
 * check still reads when the merge base is such a commit.
 */
export const COMMITTED_BASELINE_REL_PATH = "scripts/dogfood-baseline.json";

export const COMMITTED_PACKAGE_BASELINE_FILE = "dogfood-baseline.json";
