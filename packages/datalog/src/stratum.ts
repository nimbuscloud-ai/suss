/**
 * Which rules of a stratum a semi-naive round runs. A round joins a rule
 * once for each positive literal with facts new since the last round, so
 * a rule with nothing new under any of its positive literals has nothing
 * to join. A rule set can have hundreds of rules while a round's new facts
 * are in a few relations. Each stratum therefore lists, per relation, the
 * rules that read it, and a round looks its rules up there instead of
 * checking every rule in the stratum.
 *
 * The rules come back in the order they were written, which is the order
 * a round that checked every rule ran them in. The rows a round reads and
 * the facts it derives stay the same.
 */

import { type JoinPlan, joinPlanOf } from "./joinPlan.js";
import { relationNameId } from "./relation.js";

import type { Atom, Rule, Tuple } from "./index.js";

/** One round's newly added or derived facts, indexed by `relationNameId` without hashing relation names. */
export interface Delta {
  readonly rows: (readonly Tuple[] | undefined)[];
  readonly ids: number[];
  readonly buckets: (Map<Atom, Tuple[]> | undefined)[];
}

export const createDelta = (): Delta => ({
  rows: [],
  ids: [],
  buckets: [],
});

export function addToDelta(
  delta: Delta,
  relationId: number,
  tuple: Tuple,
): void {
  const existing = delta.rows[relationId] as Tuple[] | undefined;
  if (existing === undefined) {
    delta.rows[relationId] = [tuple];
    delta.ids.push(relationId);
  } else {
    existing.push(tuple);
  }
}

export function setDeltaRows(
  delta: Delta,
  relationId: number,
  tuples: readonly Tuple[],
): void {
  if (delta.rows[relationId] === undefined) {
    delta.ids.push(relationId);
  }
  delta.rows[relationId] = tuples;
}

/** One stratum of a rule set, with what its rounds look up worked out once. */
export interface Stratum {
  rules: readonly Rule[];
  /** Compiled join plan per rule in `rules`, indexed identically. */
  plans: readonly JoinPlan[];
  /** Per rule, bitmask over `plan.positives` marking literals whose relation is in `derived`. */
  derivedPositives: Uint32Array;
  /** The relations this stratum's rules derive. */
  derived: ReadonlySet<string>;
  /** 1 at `relationNameId(rel)` for every relation in `derived`, for O(1) delta checks. */
  derivedById: Uint8Array;
  /**
   * Per relation, the positions in `rules` of the rules that read it in
   * a positive literal, ascending and each listed once.
   */
  readers: ReadonlyMap<string, readonly number[]>;
  /** `readers` indexed directly by `relationNameId(rel)`. */
  readersById: readonly (readonly number[] | undefined)[];
  /**
   * One flag per rule, which `rulesReading` sets and clears again before
   * it returns. A round's rules come to a few dozen out of hundreds, and
   * marking them costs less than sorting them.
   */
  marked: Uint8Array;
}

/** A stratum's lookups, worked out once for every round that runs it. */
export function planStratum(rules: readonly Rule[]): Stratum {
  const derived = new Set<string>();
  const readers = new Map<string, number[]>();
  const plans: JoinPlan[] = new Array(rules.length);
  let maxId = 0;
  for (let at = 0; at < rules.length; at++) {
    const r = rules[at];
    plans[at] = joinPlanOf(r);
    derived.add(r.head.relation);
    const headId = relationNameId(r.head.relation);
    if (headId > maxId) {
      maxId = headId;
    }
    for (const literal of r.body) {
      if (literal.negated) {
        continue;
      }
      const litId = relationNameId(literal.relation);
      if (litId > maxId) {
        maxId = litId;
      }
      const positions = readers.get(literal.relation);
      if (positions === undefined) {
        readers.set(literal.relation, [at]);
        continue;
      }
      if (positions[positions.length - 1] !== at) {
        positions.push(at);
      }
    }
  }
  const derivedById = new Uint8Array(maxId + 1);
  for (const name of derived) {
    derivedById[relationNameId(name)] = 1;
  }
  const readersById: (readonly number[] | undefined)[] = new Array(maxId + 1);
  for (const [name, positions] of readers) {
    readersById[relationNameId(name)] = positions;
  }
  const derivedPositives = new Uint32Array(rules.length);
  for (let at = 0; at < rules.length; at++) {
    const r = rules[at];
    const positives = plans[at].positives;
    let mask = 0;
    for (let i = 0; i < positives.length; i++) {
      if (derived.has(r.body[positives[i]].relation)) {
        mask |= 1 << i;
      }
    }
    derivedPositives[at] = mask;
  }
  return {
    rules,
    plans,
    derivedPositives,
    derived,
    derivedById,
    readers,
    readersById,
    marked: new Uint8Array(rules.length),
  };
}

const NONE: readonly number[] = [];

function mergePositionLists(
  lists: readonly (readonly number[])[],
  marked: Uint8Array,
): readonly number[] {
  if (lists.length === 0) {
    return NONE;
  }
  if (lists.length === 1) {
    return lists[0] as readonly number[];
  }
  return unionInOrder(lists, marked);
}

/**
 * The positions of the rules that read a relation with facts in `seed`,
 * ascending. With `derivedOnly`, only the relations this stratum derives
 * count, as in the round loop after a stratum's first round.
 */
export function rulesReading(
  stratum: Stratum,
  seed: ReadonlyMap<string, readonly Tuple[]>,
  derivedOnly: boolean,
): readonly number[] {
  const lists: (readonly number[])[] = [];
  for (const [relation, tuples] of seed) {
    if (tuples.length === 0) {
      continue;
    }
    if (derivedOnly && !stratum.derived.has(relation)) {
      continue;
    }
    const positions = stratum.readers.get(relation);
    if (positions !== undefined) {
      lists.push(positions);
    }
  }
  return mergePositionLists(lists, stratum.marked);
}

/** `rulesReading` over an integer-indexed `Delta`. */
export function rulesReadingDelta(
  stratum: Stratum,
  delta: Delta,
  derivedOnly: boolean,
): readonly number[] {
  const lists: (readonly number[])[] = [];
  const ids = delta.ids;
  const rows = delta.rows;
  const derivedById = stratum.derivedById;
  const readersById = stratum.readersById;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i] as number;
    const tuples = rows[id];
    if (tuples === undefined || tuples.length === 0) {
      continue;
    }
    if (derivedOnly && derivedById[id] !== 1) {
      continue;
    }
    const positions = readersById[id];
    if (positions !== undefined) {
      lists.push(positions);
    }
  }
  return mergePositionLists(lists, stratum.marked);
}

/** The positions in any of `lists`, ascending and each once. */
function unionInOrder(
  lists: readonly (readonly number[])[],
  marked: Uint8Array,
): number[] {
  let first = marked.length;
  let last = -1;
  for (const positions of lists) {
    for (const at of positions) {
      marked[at] = 1;
    }
    first = Math.min(first, positions[0]);
    last = Math.max(last, positions[positions.length - 1]);
  }
  const union: number[] = [];
  for (let at = first; at <= last; at++) {
    if (marked[at] === 1) {
      marked[at] = 0;
      union.push(at);
    }
  }
  return union;
}
