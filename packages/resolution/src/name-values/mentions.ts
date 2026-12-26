/**
 * Which parts of a source a walk has to look at.
 *
 * A walk over a body looks for what happens to one or two names, and most
 * of a body never mentions them. An adapter lists those names and the
 * words a path can leave by, such as `return`, and the walk goes past
 * every node that says none of them.
 *
 * A word counts inside a string and a comment as well, so a node may be
 * looked at for nothing, and never left out by mistake.
 */

/** Whether the source between two positions says one of the words. */
export type SaysOneOf = (start: number, end: number) => boolean;

/**
 * Finds each place `source` says one of `words`. `startsAt` is the
 * position of the source's first character, for a part of a file.
 */
export function partsThatSay(
  words: Iterable<string>,
  source: string,
  startsAt = 0,
): SaysOneOf {
  return anyOf(new Places(source, startsAt), words);
}

/** The start and the end of a node in the source. */
interface Span {
  readonly start: number;
  readonly end: number;
}

/** A name the walk was asked about. */
export interface AskedName {
  readonly text: string;
  /** The function it is a local of, or null for a name of the file. */
  readonly owner: Span | null;
}

/** A function or a class that other code calls by its name. */
export interface NamedFunction extends Span {
  readonly name: string;
}

/** What a walk over one file asks about. */
export interface AskedNames {
  readonly source: string;
  readonly names: readonly AskedName[];
  readonly functions: readonly NamedFunction[];
  /** The words a path can leave by. */
  readonly leaving: readonly string[];
}

/** Where a walk has to look. */
export interface Mentions {
  readonly inPart: SaysOneOf;
  /** The same for a whole function, where a way out only leaves the function. */
  readonly inFunction: SaysOneOf;
  /**
   * The names of the functions that use a name from around them, or call
   * a function that does. When another function runs changes nothing for
   * the names that were asked about.
   */
  readonly callable: ReadonlySet<string>;
}

export function mentionsOf({
  source,
  names,
  functions,
  leaving,
}: AskedNames): Mentions {
  const places = new Places(source, 0);
  const callable = functionsThatMatter(places, names, functions);
  const said = [...names.map(({ text }) => text), ...callable];
  return {
    inPart: anyOf(places, [...said, ...leaving]),
    inFunction: anyOf(places, said),
    callable,
  };
}

function functionsThatMatter(
  places: Places,
  names: readonly AskedName[],
  functions: readonly NamedFunction[],
): ReadonlySet<string> {
  const asked = names.map(({ text, owner }) => ({
    owner,
    isSaid: anyOf(places, [text]),
  }));
  const found = new Set<string>();
  let added = functions.filter((one) =>
    asked.some(
      ({ owner, isSaid }) => isInside(one, owner) && isSaid(one.start, one.end),
    ),
  );
  while (added.length > 0) {
    const called = new Set(added.map(({ name }) => name));
    called.forEach((name) => found.add(name));
    const callsOne = anyOf(places, called);
    added = functions.filter(
      ({ name, start, end }) => !found.has(name) && callsOne(start, end),
    );
  }
  return found;
}

/** Whether a function is made in another one, or anywhere in the file for null. */
function isInside(one: Span, owner: Span | null): boolean {
  return (
    owner === null ||
    (one.start >= owner.start &&
      one.end <= owner.end &&
      one.end - one.start < owner.end - owner.start)
  );
}

function anyOf(places: Places, words: Iterable<string>): SaysOneOf {
  const all = [...new Set(words)].map((word) => places.of(word));
  const inOrder =
    all.length === 1 && all[0] !== undefined
      ? all[0]
      : all.flat().sort((a, b) => a - b);
  return (start, end) => {
    const next = firstFrom(inOrder, start);
    return next !== undefined && next < end;
  };
}

/** Where a source says a word, found once for each word. */
class Places {
  private readonly known = new Map<string, readonly number[]>();

  constructor(
    private readonly source: string,
    private readonly startsAt: number,
  ) {}

  of(word: string): readonly number[] {
    const before = this.known.get(word);
    if (before !== undefined) {
      return before;
    }
    const found: number[] = [];
    // A word that isn't a name, such as `<<`, counts wherever it is written.
    const isName = isPartOfName(word, 0);
    const { source } = this;
    for (
      let at = word === "" ? -1 : source.indexOf(word);
      at !== -1;
      at = source.indexOf(word, at + 1)
    ) {
      const isLonger =
        isName &&
        (isPartOfName(source, at - 1) ||
          isPartOfName(source, at + word.length));
      if (!isLonger) {
        found.push(at + this.startsAt);
      }
    }
    this.known.set(word, found);
    return found;
  }
}

const PART_OF_NAME = /[$\w]|[^\s!-~]/;

/** Whether the character there is a letter, a digit, `_` or `$`, or anything outside ASCII but a space. */
function isPartOfName(source: string, at: number): boolean {
  return at >= 0 && at < source.length && PART_OF_NAME.test(source.charAt(at));
}

/** The first of these numbers, which are in order, that isn't below `from`. */
function firstFrom(
  places: readonly number[],
  from: number,
): number | undefined {
  let low = 0;
  let high = places.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const isTooEarly = (places[middle] as number) < from;
    low = isTooEarly ? middle + 1 : low;
    high = isTooEarly ? high : middle;
  }
  return places[low];
}
