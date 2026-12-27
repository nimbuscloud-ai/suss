/**
 * The middleware of two ways to a route as one list, in the order it runs.
 *
 * With `auth, logged` on one way and `cors, logged` on the other, that is
 * `auth, cors, logged`, and only `logged` is on both.
 */

/** One item of the two lists, null on the side that doesn't have it. */
export type Paired<Item> = readonly [ours: Item | null, theirs: Item | null];

export function inOneOrder<Item>(
  ours: readonly Item[],
  theirs: readonly Item[],
  keyOf: (item: Item) => string,
): Paired<Item>[] {
  const keys = ours.map(keyOf);
  const pairs: Paired<Item>[] = [];
  let next = 0;
  for (const item of theirs) {
    const same = keys.indexOf(keyOf(item), next);
    if (same < 0) {
      pairs.push([null, item]);
      continue;
    }
    pairs.push(...ours.slice(next, same).map(onlyOurs));
    pairs.push([ours[same] ?? null, item]);
    next = same + 1;
  }
  pairs.push(...ours.slice(next).map(onlyOurs));
  return withoutRepeats(pairs, keyOf);
}

const onlyOurs = <Item>(item: Item): Paired<Item> => [item, null];

/** Two ways can run the same middleware in another order, and a route lists it once. */
function withoutRepeats<Item>(
  pairs: readonly Paired<Item>[],
  keyOf: (item: Item) => string,
): Paired<Item>[] {
  const seen = new Set<string>();
  return pairs.filter(([ours, theirs]) => {
    const item = ours ?? theirs;
    if (item === null || seen.has(keyOf(item))) {
      return false;
    }
    seen.add(keyOf(item));
    return true;
  });
}
