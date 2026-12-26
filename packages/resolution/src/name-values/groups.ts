/** Puts the nodes of a graph that lead to each other in one group. */

interface Visit<T> {
  readonly node: T;
  readonly left: Iterator<T>;
}

/**
 * The groups reached from `starts`, each one after every group it leads
 * to. A node that doesn't lead back to itself is a group of one. This is
 * Tarjan's algorithm with a list in place of recursion, since a long
 * body has more nodes in a row than the call stack has room for.
 */
export function groupsLeadingToEachOther<T>(
  starts: Iterable<T>,
  next: (node: T) => Iterable<T>,
): T[][] {
  const groups: T[][] = [];
  const grouped = new Set<T>();
  const order = new Map<T, number>();
  /** The earliest node each one leads back to, as far as the search has seen. */
  const earliest = new Map<T, number>();
  /** The nodes seen that are in no group yet. */
  const open: T[] = [];
  const path: Visit<T>[] = [];

  const enter = (node: T): void => {
    order.set(node, order.size);
    earliest.set(node, order.size - 1);
    open.push(node);
    path.push({ node, left: next(node)[Symbol.iterator]() });
  };
  const leadsBackTo = (node: T, place: number): void => {
    earliest.set(node, Math.min(earliest.get(node) ?? place, place));
  };
  const leave = ({ node }: Visit<T>): void => {
    const place = earliest.get(node) as number;
    const from = path.at(-1);
    if (from !== undefined) {
      leadsBackTo(from.node, place);
    }
    if (place === order.get(node)) {
      const group = open.splice(open.lastIndexOf(node));
      group.forEach((one) => grouped.add(one));
      groups.push(group);
    }
  };

  for (const start of starts) {
    if (!order.has(start)) {
      enter(start);
    }
    for (let at = path.at(-1); at !== undefined; at = path.at(-1)) {
      const step = at.left.next();
      if (step.done === true) {
        path.pop();
        leave(at);
        continue;
      }

      const seen = order.get(step.value);
      if (seen === undefined) {
        enter(step.value);
        continue;
      }
      if (!grouped.has(step.value)) {
        leadsBackTo(at.node, seen);
      }
    }
  }
  return groups;
}
