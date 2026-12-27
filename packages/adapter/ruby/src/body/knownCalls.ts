/** What Ruby itself does with a block and a pattern, as far as the order of a body depends on it. */

import { RUNS_BLOCK_IN_PLACE } from "../facts/languageWords.js";

import type { KnownCalls } from "@suss/resolution";

export const KNOWN_CALLS: Partial<KnownCalls> = {
  /** Any other method may keep its block and run it later. */
  runsItsBlock: ({ callee }) =>
    callee.kind === "member" && RUNS_BLOCK_IN_PLACE.has(callee.name),

  // `in { id:, status: 200 }` has given `id` its value when `status` doesn't fit.
  patternsWriteFirst: true,
  readsMethodFirst: false,
};
