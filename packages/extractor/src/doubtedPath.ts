/**
 * What becomes of a route when a prefix in front of its path wasn't read.
 *
 * It keeps the part suss read, at low confidence, while that part has
 * some text to pair on. `/:id` alone would pair with every call one
 * segment long, most of them meant for another route, so such a route
 * has no path and says why, as one whose own path wasn't read does. The
 * adapters set `uncertainPath` and leave this choice here, so it's the
 * same in every framework.
 */

import { withoutOpenName } from "@suss/ir-core";

import type { RawCodeStructure } from "./index.js";

/** Why the path an adapter gives a route may be wrong. */
export interface UncertainPath {
  /** The reason, as the summary's confidence gives it. */
  readonly why: string;
  /** Whether a prefix in front of the path wasn't read, so the path may be missing it. False when suss read every part and isn't sure of one. */
  readonly missingPrefix: boolean;
}

/** The unit with no path when a prefix is missing from it and the rest has only parameters in it, or as it is. */
export function withoutPathOfParameters(
  raw: RawCodeStructure,
): RawCodeStructure {
  const { uncertainPath, ...unit } = raw;
  const { boundaryBinding: binding } = raw;
  if (uncertainPath?.missingPrefix !== true || binding === null) {
    return raw;
  }

  const unnamed = withoutOpenName(binding);
  if (unnamed === null) {
    return raw;
  }

  return {
    ...unit,
    boundaryBinding: unnamed.binding,
    unreadBinding: [
      ...(raw.unreadBinding === undefined ? [] : [raw.unreadBinding]),
      `${uncertainPath.why}. The part suss read is \`${unnamed.rest}\`, which has no text to pair on, so the binding has no path and doesn't pair with anything`,
    ].join(". "),
  };
}
