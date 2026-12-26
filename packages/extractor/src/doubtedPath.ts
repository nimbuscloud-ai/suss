/**
 * What becomes of a route when suss didn't read all of its path. The
 * adapters say what they couldn't read and leave the choice here, so it's
 * the same in every framework.
 *
 * A route below a prefix suss couldn't read keeps the rest at low
 * confidence, while that has some text to pair on. `/:id` alone would
 * pair with every call one segment long, most of them meant for another
 * route, so such a route has no path and says why.
 */

import {
  pathsEndingIn,
  pathsForAnyValueOf,
  routeOf,
  withoutOpenName,
} from "@suss/ir-core";

import type { HttpMetadata } from "@suss/behavioral-ir";
import type { RawCodeStructure } from "./index.js";

/** What suss knows of a route's path when it couldn't read a part of it. */
export type UnreadPath = NonNullable<HttpMetadata["unreadPath"]>;

/** Why the path an adapter gives a route may be wrong. */
export interface UncertainPath {
  /** The reason, as the summary's confidence gives it. */
  readonly why: string;
  /** Whether a prefix in front of the path wasn't read, so the path may be missing it. False when suss read every part and isn't sure of one. */
  readonly missingPrefix: boolean;
}

/**
 * What is known of the unit's path when suss didn't read all of it: what
 * its adapter says, how a path ends that is missing a prefix, or every
 * path the route may have when a part of its own is a value suss couldn't
 * read. Such a route keeps its path and what it pairs with.
 */
export function unreadPathOf(raw: RawCodeStructure): UnreadPath | undefined {
  const { uncertainPath, unreadPathParts = [], boundaryBinding } = raw;
  const path = routeOf(boundaryBinding?.semantics)?.path ?? null;
  const known =
    raw.unreadPath ??
    (uncertainPath?.missingPrefix === true && path !== null
      ? { why: uncertainPath.why, fits: [pathsEndingIn(path)] }
      : undefined);
  const anyValue = (one: string) => pathsForAnyValueOf(unreadPathParts, one);
  if (known !== undefined) {
    const { fits } = known;
    return fits === undefined
      ? known
      : { ...known, fits: fits.flatMap(anyValue) };
  }

  const fits = path === null ? [] : anyValue(path);
  return fits.every((one) => one === path)
    ? undefined
    : { why: whyPartsUnread(unreadPathParts), fits };
}

/** The names a hole gets when the source has no name for the value in it. */
const UNNAMED: ReadonlySet<string> = new Set(["value", "param"]);

function whyPartsUnread(parts: readonly string[]): string {
  const named = parts
    .filter((part) => !UNNAMED.has(part))
    .map((part) => `\`${part}\``);
  return `suss couldn't read ${named.length === 0 ? "a part of" : `${named.join(" and ")} in`} this route's path, and the value may have a slash in it`;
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
    unreadPath: raw.unreadPath ?? {
      why: uncertainPath.why,
      fits: [pathsEndingIn(unnamed.rest)],
    },
    unreadBinding: [
      ...(raw.unreadBinding === undefined ? [] : [raw.unreadBinding]),
      `${uncertainPath.why}. The part suss read is \`${unnamed.rest}\`, which has no text to pair on, so the binding has no path and doesn't pair with anything`,
    ].join(". "),
  };
}
