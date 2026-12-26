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

import { BOUNDARY_ROLE } from "@suss/behavioral-ir";
import {
  pathsEndingIn,
  pathsForAnyValueOf,
  routeOf,
  unreadPastBase,
  withoutOpenName,
} from "@suss/ir-core";

import type { BoundaryRole, HttpMetadata } from "@suss/behavioral-ir";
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
  if (path === null || fits.every((one) => one === path)) {
    return undefined;
  }
  const parts = namesOf(unreadPastBase(unreadPathParts, path));
  const unread = PARTS_UNREAD[BOUNDARY_ROLE[raw.identity.kind]](parts);
  return { why: `${unread}, and the value may ${otherValue(fits)}`, fits };
}

/** The names a hole gets when the source has no name for the value in it. */
const UNNAMED: ReadonlySet<string> = new Set(["value", "param"]);

/** The parts by name, `` `REGION` and `AREA` ``, or null when none has one. */
function namesOf(parts: readonly string[]): string | null {
  const named = parts
    .filter((part) => !UNNAMED.has(part))
    .map((part) => `\`${part}\``);
  return named.length === 0 ? null : named.join(" and ");
}

/**
 * What went unread, on each side. A client's adapter gives only the
 * parts a deployment sets, since a caller escapes any other value.
 */
const PARTS_UNREAD: Record<BoundaryRole, (parts: string | null) => string> = {
  provider: (parts) =>
    `suss couldn't read ${parts === null ? "a part of" : `${parts} in`} this route's path`,
  consumer: (parts) =>
    `the deployment sets ${parts ?? "a part of this call's path"}`,
};

/** What the value may be, other than one segment. An empty one fits only where it ends the path. */
function otherValue(fits: readonly string[]): string {
  return fits.some((path) => /\*\}?$/.test(path))
    ? "be empty or contain a slash"
    : "contain a slash";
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
