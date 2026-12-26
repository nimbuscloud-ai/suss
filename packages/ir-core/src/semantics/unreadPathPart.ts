/**
 * The paths a route may be served at when a part of its path is a value
 * suss couldn't read.
 *
 * `/admin/${PREFIX}` comes out as `/admin/{PREFIX}`, which pairing reads
 * as one segment, since that is the likeliest value. `PREFIX` may also be
 * `reports/daily`, so before suss says that a call has no route, it asks
 * whether the call fits one of the wider paths here.
 *
 * A path parameter looks the same in FastAPI's templates and always is
 * one segment, so a caller passes which holes are values.
 */

import { rangedHole } from "./pathPattern.js";

const HOLE = /\{([^{}]*?)([?+*]?)\}/g;

interface Hole {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  /** Whether the hole may already take no segment at all. */
  readonly mayBeEmpty: boolean;
}

/**
 * The route paths that cover every value the `unread` holes of `path`
 * may have. Text beside such a hole still has to match. A hole in front
 * of the first slash is a base path, which pairing reads by itself, so
 * it stays as it is.
 */
export function pathsForAnyValueOf(
  unread: readonly string[],
  path: string,
): string[] {
  const names = new Set(unread);
  const [front = "", ...segments] = path.split("/");
  return segments.reduce(
    (paths, segment, at) => {
      const isLast = at === segments.length - 1;
      const wider = segmentsForAnyValue(names, segment, isLast);
      return paths.flatMap((before) => wider.map((one) => `${before}/${one}`));
    },
    [front],
  );
}

/** The `unread` holes that `pathsForAnyValueOf` widens in `path`, which leaves out the base in front of it. */
export function unreadPastBase(
  unread: readonly string[],
  path: string,
): string[] {
  const [, ...segments] = path.split("/");
  const names = new Set(segments.flatMap(holesIn).map(({ name }) => name));
  return unread.filter((name) => names.has(name));
}

function segmentsForAnyValue(
  names: ReadonlySet<string>,
  segment: string,
  isLast: boolean,
): string[] {
  const holes = holesIn(segment).filter(({ name }) => names.has(name));
  const first = holes[0];
  const last = holes.at(-1);
  if (first === undefined || last === undefined) {
    return [segment];
  }

  const before = segment.slice(0, first.start);
  const after = segment.slice(last.end);
  if (before === "" && after === "") {
    // An empty value leaves `//` in the middle of a path, which isn't the
    // path without the segment. At the end it leaves a slash, which is.
    const range = isLast || first.mayBeEmpty ? "any" : "many";
    return [rangedHole(first.name, range)];
  }
  // A star at either end of a segment goes on past the slash, and one
  // between two texts doesn't, so that one is spelled both ways.
  return before === "" || after === ""
    ? [`${before}*${after}`]
    : [`${before}*${after}`, `${before}*/*${after}`];
}

function holesIn(segment: string): Hole[] {
  return [...segment.matchAll(HOLE)].map((found) => ({
    name: found[1] ?? "",
    start: found.index,
    end: found.index + found[0].length,
    mayBeEmpty: found[2] === "?" || found[2] === "*",
  }));
}
