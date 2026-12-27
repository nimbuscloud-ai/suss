/**
 * Which writes a name of a run has its value from.
 *
 * The engine doesn't decide which writes can reach a read. The lowering
 * says that. What a run adds is which of them it went through, and which
 * ones a condition it could settle ruled out. A value the run has for a
 * name counts at a read when that covers every write the lowering lists.
 * A write the run doesn't know how to do, such as the target of a loop,
 * is never gone through, so nothing here has to list the kinds of writes.
 */

/** A write by its id. A parameter that a call filled is the first write of its name. */
export type WriteId = unknown;

/**
 * The ids a run came by, each step pointing at the ones before it. A
 * function can have a thousand conditions in a row, so one more of them
 * doesn't copy what was there before.
 */
export interface Trail {
  readonly own: readonly unknown[];
  readonly before: readonly Trail[];
}

export const EMPTY_TRAIL: Trail = { own: [], before: [] };

export function trailWith(before: Trail, own: readonly unknown[]): Trail {
  if (own.length === 0) {
    return before;
  }
  return { own, before: before === EMPTY_TRAIL ? [] : [before] };
}

/** The trail where two paths meet. */
export function trailWhereMet(a: Trail, b: Trail): Trail {
  if (a === b || b === EMPTY_TRAIL || a.before.includes(b)) {
    return a;
  }
  if (a === EMPTY_TRAIL || b.before.includes(a)) {
    return b;
  }
  return { own: [], before: [a, b] };
}

/**
 * Which of these the trail doesn't have any id of, given with the ids
 * that count for each. It looks at the newest steps first and stops when
 * nothing is missing, since a read mostly asks about those.
 */
export function missingIn<T>(
  trail: Trail,
  wanted: ReadonlyMap<T, readonly unknown[]>,
): ReadonlySet<T> {
  const missing = new Set(wanted.keys());
  const byId = new Map<unknown, T[]>();
  for (const [one, ids] of wanted) {
    for (const id of ids) {
      const known = byId.get(id) ?? [];
      known.push(one);
      byId.set(id, known);
    }
  }
  const trails = new Set([trail]);
  // A set gives what is added to it while it is being read.
  for (const { own, before } of trails) {
    if (missing.size === 0) {
      break;
    }
    for (const id of own) {
      byId.get(id)?.forEach((one) => missing.delete(one));
    }
    before.forEach((one) => trails.add(one));
  }
  return missing;
}

export interface NameWrites {
  /** Where the name may have its value from now. */
  readonly last: readonly WriteId[];
  /** Every write of the name the run went through, those included. */
  readonly ran: Trail;
}

/** The run never gave the name a value. No read lists this, so where it may be the last, the run doesn't know. */
export const NOT_WRITTEN: NameWrites = {
  last: [Symbol("not written")],
  ran: EMPTY_TRAIL,
};

/** The writes of a name after one more, which replaces the value it had. */
export function afterWrite(before: NameWrites, write: WriteId): NameWrites {
  const last = [write];
  return { last, ran: trailWith(before.ran, last) };
}

/** The writes of a name where two paths meet. */
export function writesWhereMet(
  left: NameWrites,
  right: NameWrites,
): NameWrites {
  return left === right
    ? left
    : {
        last: [...new Set([...left.last, ...right.last])],
        ran: trailWhereMet(left.ran, right.ran),
      };
}
