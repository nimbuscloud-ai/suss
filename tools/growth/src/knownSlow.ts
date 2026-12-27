import type { KnownSlow } from "./types.js";

/**
 * Patterns whose extraction cost currently grows faster than the 8x limit
 * from N to 4N, or reaches the per-run time limit.
 *
 * A fix that brings a pattern back under the limit makes `growth.test.ts`
 * fail until its entry is removed from this table.
 */
export const KNOWN_SLOW: Readonly<Record<string, KnownSlow>> = {
  "two-helpers-reassign/typescript": {
    factor: 13.7,
    cause:
      "Quadratic growth when two helpers wrap one reassigned local (`options = withDefaults(withHeaders(options))`) across N callers; present since 0.42.3.",
  },
  "functions-in-a-row/typescript": {
    factor: 9.9,
    cause:
      "Quadratic growth when N functions in one file each pass their response on to the next one. To say what the response is, suss goes through every function before it again.",
  },
};
