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
import { type Needs, needsOf } from "./waitingRules.js";

import type { Rule, Tuple } from "./index.js";

/** One stratum of a rule set, with what its rounds look up worked out once. */
export interface Stratum {
  rules: readonly Rule[];
  /** Compiled join plan per rule in `rules`, indexed identically. */
  plans: readonly JoinPlan[];
  /** Per rule, bitmask over `plan.positives` marking literals whose relation is in `derived`. */
  derivedPositives: Uint32Array;
  /** The relations this stratum's rules derive. */
  derived: ReadonlySet<string>;
  /**
   * Per relation, the positions in `rules` of the rules that read it in
   * a positive literal, ascending and each listed once.
   */
  readers: ReadonlyMap<string, readonly number[]>;
  /**
   * One flag per rule, which `rulesReading` sets and clears again before
   * it returns. A round's rules come to a few dozen out of hundreds, and
   * marking them costs less than sorting them.
   */
  marked: Uint8Array;
  /** The relations each rule has to wait for before it can fire. */
  needs: Needs;
}

/** A stratum's lookups, worked out once for every round that runs it. */
export function planStratum(rules: readonly Rule[]): Stratum {
  const derived = new Set<string>();
  const readers = new Map<string, number[]>();
  const plans: JoinPlan[] = new Array(rules.length);
  for (let at = 0; at < rules.length; at++) {
    const r = rules[at];
    plans[at] = joinPlanOf(r);
    derived.add(r.head.relation);
    for (const literal of r.body) {
      if (literal.negated) {
        continue;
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
    readers,
    marked: new Uint8Array(rules.length),
    needs: needsOf(rules, derived),
  };
}

const NONE: readonly number[] = [];

/**
 * The positions of the rules that read a relation with facts in `seed`,
 * ascending. With `derivedOnly`, only the relations this stratum derives
 * count, as in the round loop after a stratum's first round. A caller
 * that knows which rules still wait passes `readers` without them.
 */
export function rulesReading(
  stratum: Stratum,
  seed: ReadonlyMap<string, readonly Tuple[]>,
  derivedOnly: boolean,
  readers: Stratum["readers"] = stratum.readers,
): readonly number[] {
  const lists: (readonly number[])[] = [];
  for (const [relation, tuples] of seed) {
    if (tuples.length === 0) {
      continue;
    }
    if (derivedOnly && !stratum.derived.has(relation)) {
      continue;
    }
    const positions = readers.get(relation);
    if (positions !== undefined) {
      lists.push(positions);
    }
  }
  if (lists.length === 0) {
    return NONE;
  }
  if (lists.length === 1) {
    return lists[0];
  }
  return unionInOrder(lists, stratum.marked);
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
