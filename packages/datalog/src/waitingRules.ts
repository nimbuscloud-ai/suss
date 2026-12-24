/**
 * Which rules of a stratum cannot fire yet, because a relation they need
 * has no row. A rule set has rules for code patterns a given project never
 * uses, and a round would match each of them again whenever one of its
 * other relations gains a fact. So a rule waits until every base relation
 * in its body has a row, and the lookup a round picks its rules from leaves
 * it out until then.
 *
 * A demand rule can also wait for relations its own body does not read,
 * which `Rule.waitsFor` lists. Facts it skipped while it waited are not new
 * any more when it wakes, so it has to look at every row once.
 */

import type { Database, Rule } from "./index.js";
import type { ReadLog } from "./reads.js";

/** Per relation, the positions of the rules that read it, ascending. */
type Readers = ReadonlyMap<string, readonly number[]>;

/** One set of relations that lets a rule fire once each of them has a row. */
interface Way {
  /** The rule's position in its stratum. */
  at: number;
  /** Positions in `Needs.relations`. */
  needs: readonly number[];
  /** Whether the rule's body reads every one of them, so the first row reaches it as a new fact. */
  inBody: boolean;
}

/** What the rules of one stratum need, worked out once. */
export interface Needs {
  relations: readonly string[];
  /** Per relation, the ways that need it. */
  neededBy: readonly (readonly Way[])[];
  /** Per rule, its ways. A rule that needs nothing has one way with no needs. */
  ways: readonly (readonly Way[])[];
}

/** How far the rules of one stratum have come over one database. */
export interface WaitingRules {
  /** One flag per rule. */
  awake: Uint8Array;
  /** The stratum's readers with the rules that still wait left out. */
  readers: Readers;
  /** One flag per relation in `Needs.relations`. */
  hasRow: Uint8Array;
}

/** `derived` is what the stratum derives itself, which can fill up in the middle of a round. */
export function needsOf(
  rules: readonly Rule[],
  derived: ReadonlySet<string>,
): Needs {
  const relations: string[] = [];
  const positions = new Map<string, number>();
  const neededBy: Way[][] = [];
  const positionOf = (relation: string): number => {
    const known = positions.get(relation);
    if (known !== undefined) {
      return known;
    }
    const position = relations.push(relation) - 1;
    positions.set(relation, position);
    neededBy.push([]);
    return position;
  };
  const ways = rules.map((r, at) => {
    const body = r.body
      .filter((literal) => !literal.negated && !derived.has(literal.relation))
      .map((literal) => literal.relation);
    return (r.waitsFor ?? [[]]).map((others) => {
      const outside = others.filter(
        (relation) => !derived.has(relation) && !body.includes(relation),
      );
      const needs = [...new Set([...body, ...outside])].map(positionOf);
      const way: Way = { at, needs, inBody: outside.length === 0 };
      for (const need of needs) {
        neededBy[need]?.push(way);
      }
      return way;
    });
  });
  return { relations, neededBy, ways };
}

/** The state before any relation was looked at, with only the rules awake that need nothing. */
export function startWaiting(
  { relations, ways }: Needs,
  readers: Readers,
): WaitingRules {
  const awake = Uint8Array.from(ways, (those) =>
    those.some(({ needs }) => needs.length === 0) ? 1 : 0,
  );
  return {
    awake,
    readers: awakeReaders(readers, awake),
    hasRow: new Uint8Array(relations.length),
  };
}

/**
 * Wake the rules whose relations have all got a row since the last call,
 * and list the ones that have to look at every row once.
 */
export function wakeRules(
  db: Database,
  { relations, neededBy }: Needs,
  readers: Readers,
  waiting: WaitingRules,
): readonly number[] {
  const { awake, hasRow } = waiting;
  const reached = new Set<Way>();
  for (let at = 0; at < relations.length; at++) {
    if (hasRow[at] === 1) {
      continue;
    }
    const relation = db.relationOf(relations[at] as string);
    if (relation !== undefined && relation.tuples.length > 0) {
      hasRow[at] = 1;
      for (const way of neededBy[at] ?? []) {
        reached.add(way);
      }
    }
  }
  const lookAgain: number[] = [];
  let woke = false;
  for (const { at, needs, inBody } of reached) {
    if (awake[at] === 1 || needs.some((need) => hasRow[need] === 0)) {
      continue;
    }
    awake[at] = 1;
    woke = true;
    if (!inBody) {
      lookAgain.push(at);
    }
  }
  if (woke) {
    waiting.readers = awakeReaders(readers, awake);
  }
  return lookAgain;
}

function awakeReaders(readers: Readers, awake: Uint8Array): Readers {
  const left = new Map<string, readonly number[]>();
  for (const [relation, positions] of readers) {
    const up = positions.filter((at) => awake[at] === 1);
    if (up.length > 0) {
      left.set(relation, up);
    }
  }
  return left;
}

/**
 * Note why a rule still waits. A first row in one of these relations could
 * wake it, so an answer worked out without the rule depends on them.
 */
export function noteWaiting(
  log: ReadLog,
  { relations, ways }: Needs,
  { hasRow }: WaitingRules,
  at: number,
): void {
  for (const { needs } of ways[at] ?? []) {
    const empty = needs.find((need) => hasRow[need] === 0);
    if (empty !== undefined) {
      log.readWhole(relations[empty] as string);
    }
  }
}
