/**
 * Which parts of a source say one of a few words.
 *
 * A walk over a body looks for what happens to one or two names, and most
 * of a body never mentions them. An adapter lists those names and the
 * words a path can leave by, such as `return`, and the walk goes past
 * every node that says none of them.
 */

/** Whether the source between two positions says one of the words. */
export type SaysOneOf = (start: number, end: number) => boolean;

/**
 * Finds each place `source` says one of `words`. `startsAt` is the
 * position of the source's first character, for a part of a file. A word
 * counts inside a string and a comment as well, so a node may be looked
 * at for nothing, and never left out by mistake.
 */
export function partsThatSay(
  words: Iterable<string>,
  source: string,
  startsAt = 0,
): SaysOneOf {
  const places = placesOf(new Set(words), source);
  return (start, end) => {
    const next = firstFrom(places, start - startsAt);
    return next !== undefined && next < end - startsAt;
  };
}

/** Letters, digits, `_` and `$`, and anything outside ASCII but a space. */
const NAME =
  "[^\\s\\x00-\\x23\\x25-\\x2f\\x3a-\\x40\\x5b-\\x5e\\x60\\x7b-\\x7f]+";
const IS_A_NAME = new RegExp(`^${NAME}$`);

/**
 * Reads the source once, however many words there are. A word that isn't
 * a name, such as `<<`, counts wherever it is written.
 */
function placesOf(words: ReadonlySet<string>, source: string): number[] {
  const signs = [...words]
    .filter((word) => !IS_A_NAME.test(word))
    .map((sign) => sign.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"));
  const token = new RegExp([NAME, ...signs].join("|"), "g");
  const places: number[] = [];
  for (const { 0: text, index } of source.matchAll(token)) {
    if (words.has(text)) {
      places.push(index);
    }
  }
  return places;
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
