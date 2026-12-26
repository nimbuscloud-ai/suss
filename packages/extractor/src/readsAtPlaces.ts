/**
 * The reads off a value that can be at several places in the response:
 *
 *   const shown = data ?? previousData;
 *   return shown?.title ?? "Untitled";
 *
 * The code takes one of the places, so the response needs a title at one
 * of them only. Each place gets the read, and the reads say that they're
 * alternatives to each other.
 */

import type {
  PlaceInResponse,
  ResponseRead,
  WhenMissing,
} from "./responseReads.js";

/** Whether a value is always a field of the body, given its places and the members that give the body. */
export function areInBody(
  places: readonly PlaceInResponse[],
  bodyMembers: readonly string[],
): boolean {
  return (
    places.length > 0 &&
    places.every(
      ([member = "", ...fields]) =>
        fields.length > 0 && bodyMembers.includes(member),
    )
  );
}

/**
 * What a value's reads are, given the same reads at each of its places.
 * `of` tells the alternatives of one value from those of another.
 */
export function readsAtPlaces(
  atEach: ReadonlyArray<readonly ResponseRead[]>,
  of: string | number,
): ResponseRead[] {
  const [first, second] = atEach;
  if (first === undefined || second === undefined) {
    return atEach.flat();
  }
  return first.flatMap((_, at) =>
    alternatives(
      atEach.flatMap((reads) => reads.slice(at, at + 1)),
      `${of} ${at}`,
    ),
  );
}

/**
 * One read at each place, as reads that stand in for each other. When the
 * object at one place is null the code takes the next one, so the first
 * step off each place is as safe as a `?.`.
 */
function alternatives(
  reads: readonly ResponseRead[],
  of: string,
): ResponseRead[] {
  const shared = sharedTail(reads.map(({ path }) => path));
  return reads.map((read) => {
    const place = read.path.length - shared;
    return {
      ...read,
      nullSafeAt: new Set([...(read.nullSafeAt ?? []), place]),
      readElsewhere: place,
      whenMissing: orAnotherPlace(read.whenMissing, of, reads.length),
    };
  });
}

function orAnotherPlace(
  whenMissing: WhenMissing | null | undefined,
  of: string,
  places: number,
): WhenMissing {
  if (whenMissing === null || whenMissing === undefined) {
    return { is: "another", of, among: places };
  }
  return whenMissing.is === "another"
    ? { ...whenMissing, among: whenMissing.among + places - 1 }
    : whenMissing;
}

/** How many members at the end of the paths are the same in all of them. */
function sharedTail(paths: ReadonlyArray<readonly string[]>): number {
  const shortest = Math.min(...paths.map((path) => path.length));
  let shared = 0;
  while (
    shared < shortest &&
    new Set(paths.map((path) => path.at(-1 - shared))).size === 1
  ) {
    shared += 1;
  }
  return shared;
}
