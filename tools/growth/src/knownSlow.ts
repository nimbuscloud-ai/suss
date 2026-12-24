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
    factor: 17,
    cause:
      "Quadratic growth when two helpers wrap one reassigned local (`options = withDefaults(withHeaders(options))`) across N callers; present since 0.42.3.",
  },
  "two-helpers-reassign/python": {
    factor: 20.4,
    cause:
      "Quadratic growth when two helpers wrap one reassigned local (`options = with_defaults(with_headers(options))`) across N callers; present since 0.42.3.",
  },
  "two-helpers-reassign/ruby": {
    factor: 20.3,
    cause:
      "Quadratic growth when two helpers wrap one reassigned local (`options = with_defaults(with_headers(options))`) across N callers; present since 0.42.3.",
  },
};
