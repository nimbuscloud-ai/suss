/**
 * The rules of a program that can derive anything from the facts there are.
 *
 * A rule needs a row for every positive literal of its body. When a
 * literal's relation has no rows, and no other rule can derive one, the
 * rule can't either. The demand rewrite can't tell: it asks for the
 * literals in front of the empty one, and all that work leads nowhere.
 * So a caller leaves such rules out before the rewrite.
 */

import { onlyFilters } from "./comparison.js";

import type { Rule } from "./index.js";

export interface LiveRules {
  readonly live: readonly Rule[];
  /**
   * The relations a rule was left out for, sorted. A row in any of them
   * makes some rule live again.
   */
  readonly empty: readonly string[];
}

/** Splits off the rules that need a relation with no rows. `hasRows` says which relations have some, or may get some later. */
export function liveRules(
  rules: readonly Rule[],
  hasRows: (relation: string) => boolean,
): LiveRules {
  const filled = new Map<string, boolean>();
  const isFilled = (relation: string): boolean => {
    let known = filled.get(relation);
    if (known === undefined) {
      known = hasRows(relation);
      filled.set(relation, known);
    }
    return known;
  };
  const isLive = (one: Rule): boolean =>
    one.body.every((l) => onlyFilters(l) || isFilled(l.relation));

  let waiting = rules;
  let grew = true;
  while (grew) {
    grew = false;
    const still: Rule[] = [];
    for (const one of waiting) {
      if (!isLive(one)) {
        still.push(one);
        continue;
      }

      if (!isFilled(one.head.relation)) {
        filled.set(one.head.relation, true);
        grew = true;
      }
    }
    waiting = still;
  }

  const left = new Set(waiting);
  const empty = waiting
    .flatMap(({ body }) => body.filter((l) => !onlyFilters(l)))
    .map(({ relation }) => relation)
    .filter((relation) => !isFilled(relation));
  return {
    live: rules.filter((one) => !left.has(one)),
    empty: [...new Set(empty)].sort(),
  };
}
