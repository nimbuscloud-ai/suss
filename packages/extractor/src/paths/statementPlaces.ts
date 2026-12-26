/**
 * Which statement a piece of the source is in, by offsets.
 *
 * A caller asks about nodes of its own syntax tree, and the steps of a
 * body only have places. Both come from one file, so two places are either
 * apart or one is inside the other.
 */

import type { StructuredStatement } from "./structuredStatement.js";

/** Offsets into the file. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

export interface Home<Cond> {
  readonly statement: StructuredStatement<Cond>;
  /** The part of the source the statement is for. What's written around that isn't in it. */
  readonly span: Span;
}

/** A part of the source, and the statement that was made for it. */
export interface PlacedStatement<Cond> extends Span {
  /**
   * Whether anything inside belongs to the statement. An `if` has only its
   * test for itself, and a node somewhere else in it has to be in an arm.
   */
  readonly ownsAll: boolean;
  /** Null until it's made, and for good when nobody needs one here. */
  statement: StructuredStatement<Cond> | null;
}

export class StatementPlaces<Cond> {
  private readonly placed: PlacedStatement<Cond>[] = [];
  private sorted: Sorted<Cond> | null = null;

  /** Of two with the same place, the one added later is inside. */
  add(span: Span, ownsAll: boolean): PlacedStatement<Cond> {
    const place = {
      start: span.start,
      end: span.end,
      ownsAll,
      statement: null,
    };
    this.placed.push(place);
    this.sorted = null;
    return place;
  }

  /** How many there are, to go back to with `keepFirst`. */
  get count(): number {
    return this.placed.length;
  }

  keepFirst(count: number): void {
    this.placed.length = count;
    this.sorted = null;
  }

  /**
   * The statement a node is in, or null when the reader left out what it's
   * in. A node with several statements in it gets the first.
   */
  homeOf(node: Span): Home<Cond> | null {
    this.sorted ??= sortedByStart(this.placed.filter(isMade));
    const { places, around } = this.sorted;
    let at = lastWith(places, ({ start }) => start <= node.start);
    while (at !== -1 && (places[at]?.end ?? 0) < node.end) {
      at = around[at] ?? -1;
    }
    const found = places[at];
    if (found !== undefined && (found.ownsAll || isSame(found, node))) {
      return homeIn(found);
    }
    const inside =
      places[lastWith(places, ({ start }) => start < node.start) + 1];
    return inside !== undefined && inside.end <= node.end
      ? homeIn(inside)
      : null;
  }

  /** Where the first part of a statement starts, or null for a statement that isn't made from the source. */
  startOf(statement: StructuredStatement<Cond>): number | null {
    this.sorted ??= sortedByStart(this.placed.filter(isMade));
    return this.sorted.starts.get(statement) ?? null;
  }
}

interface Made<Cond> extends PlacedStatement<Cond> {
  statement: StructuredStatement<Cond>;
}

interface Sorted<Cond> {
  readonly places: readonly Made<Cond>[];
  /** For each place, the index of the one right around it, or -1. */
  readonly around: readonly number[];
  readonly starts: ReadonlyMap<StructuredStatement<Cond>, number>;
}

function sortedByStart<Cond>(placed: readonly Made<Cond>[]): Sorted<Cond> {
  // The sort keeps the order of two with the same place.
  const places = [...placed].sort(
    (one, other) => one.start - other.start || other.end - one.end,
  );
  const around: number[] = [];
  const starts = new Map<StructuredStatement<Cond>, number>();
  places.forEach(({ start, end, statement }, index) => {
    let outer = index - 1;
    while (outer !== -1 && (places[outer]?.end ?? 0) < end) {
      outer = around[outer] ?? -1;
    }
    around.push(outer);
    if (!starts.has(statement)) {
      starts.set(statement, start);
    }
  });
  return { places, around, starts };
}

/** The index of the last place of the sorted ones that fits, or -1. */
function lastWith<Item>(
  items: readonly Item[],
  fits: (item: Item) => boolean,
): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (fits(items[middle] as Item)) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low - 1;
}

const isSame = (one: Span, other: Span): boolean =>
  one.start === other.start && one.end === other.end;

const isMade = <Cond>(place: PlacedStatement<Cond>): place is Made<Cond> =>
  place.statement !== null;

const homeIn = <Cond>({ statement, start, end }: Made<Cond>): Home<Cond> => ({
  statement,
  span: { start, end },
});

/** The places a caller asks about, to find out quickly whether one is in or around a step. */
export class AskedPlaces {
  private readonly asked: readonly Span[];
  /** The highest end up to each index. */
  private readonly endsBy: readonly number[];

  constructor(asked: readonly Span[]) {
    this.asked = [...asked].sort((one, other) => one.start - other.start);
    let highest = 0;
    this.endsBy = this.asked.map(({ end }) => {
      highest = Math.max(highest, end);
      return highest;
    });
  }

  touches(span: Span): boolean {
    const last = lastWith(this.asked, ({ start }) => start < span.end);
    return last !== -1 && (this.endsBy[last] ?? 0) > span.start;
  }

  /** Whether one of them is this place, and not only in it or around it. */
  has(span: Span): boolean {
    return this.touches(span) && this.asked.some((one) => isSame(one, span));
  }

  /** The ones written in a function. One around the function belongs to the code outside it. */
  within(func: Span): AskedPlaces {
    return new AskedPlaces(
      this.asked.filter(
        (one) =>
          one.start >= func.start && one.end <= func.end && !isSame(one, func),
      ),
    );
  }
}
