/**
 * Rows a caller states only once something looks for them.
 *
 * Working out a row can cost more than everything the rules do with it. A
 * caller that can find the rows with a given value in a column hands the
 * database a `LateRows` in place of the rows. `evaluate` then has the
 * rows stated that its rules look for, and runs them again until no row
 * is new. `Database.lookup` has them stated before it reads.
 */

import { type LookedFor, lookedForBy } from "./onDemand.js";

import type { Atom, Database, Rule } from "./index.js";
import type { Relation } from "./relation.js";

export interface LateRows {
  /** The base relations whose rows can still be missing. */
  relations: ReadonlySet<string>;
  /**
   * States every row of `relation` with `value` at `column`, and says
   * whether one was new. `evaluate` may ask for a value only once, so the
   * caller states a row that turns up later as soon as it does. A caller
   * that can't tell yet returns null, and is asked again after the rules
   * have run next.
   */
  state(relation: string, column: number, value: Atom): boolean | null;
}

/** How much of one relation that says what is looked for has been gone through. */
export interface GoneThrough {
  /** The relation's list by then. A removal gives it a new one, where rows can be anywhere, so all of them are new. */
  tuples: Relation["tuples"];
  upTo: number;
  /** The values the caller couldn't tell about yet. */
  undecided: Atom[];
}

/**
 * Has every row stated that `rules` look for, and says whether one was
 * new. Rules that read one of the relations have to come from
 * `deriveOnDemand` with it in `statedLate`, or this throws: other rules
 * would leave out what a missing row leads to, and nothing would say so.
 */
export function stateLookedFor(
  db: Database,
  rules: Rule[],
  late: LateRows,
): boolean {
  let stated = false;
  for (const lookedFor of lookedForBy(rules, late.relations)) {
    const from = db.relationOf(lookedFor.from);
    if (from === undefined) {
      continue;
    }
    const column = lookedFor.columns.findIndex((at) => at !== null);
    const at = lookedFor.columns[column] as number;
    const gone = goneThrough(db, lookedFor, from);
    const again = gone.undecided;
    gone.undecided = [];
    const ask = (value: Atom): void => {
      const isNew = late.state(lookedFor.relation, column, value);
      if (isNew === null) {
        gone.undecided.push(value);
      }
      stated = isNew === true || stated;
    };
    again.forEach(ask);
    for (; gone.upTo < from.tuples.length; gone.upTo++) {
      ask(from.tuples[gone.upTo][at]);
    }
  }
  return stated;
}

function goneThrough(
  db: Database,
  lookedFor: LookedFor,
  { tuples }: Relation,
): GoneThrough {
  const known = db.goneThrough.get(lookedFor);
  if (known?.tuples === tuples) {
    return known;
  }
  const fresh = { tuples, upTo: 0, undecided: [] };
  db.goneThrough.set(lookedFor, fresh);
  return fresh;
}
