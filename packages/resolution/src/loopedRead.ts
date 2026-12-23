/**
 * What a value inside a loop reads off the element the loop is on.
 *
 * `routes.forEach((r) => app.use(r.path, r.route))` mounts one router
 * per entry, and which prefix goes with which router is only known when
 * both come from the same entry. So a reader asks this of each argument,
 * checks that they read off one collection, and then takes the arguments
 * entry by entry.
 */

import type { Database } from "@suss/datalog";

/** A read off the element a loop or a callback is given. */
export interface LoopedRead {
  /** The collection the loop goes over, as the key the facts give it. */
  over: string;
  /** The keys read off the element, outermost first. Empty for the element itself. */
  path: readonly string[];
}

/**
 * The read a value makes off a loop's element, followed through the
 * names it is kept in, or null when it reads none. `r.path`, a name set
 * to it and the `path` of `({ path }) =>` all give the same read.
 */
export function loopedReadOf(db: Database, key: string): LoopedRead | null {
  const seen = new Set<string>();
  const path: string[] = [];
  let at: string | null = key;
  while (at !== null && !seen.has(at)) {
    seen.add(at);
    const whole = onlyRow(db, "elementOf", at);
    if (whole !== null) {
      return { over: String(whole[1]), path };
    }

    const part = onlyRow(db, "elementPartOf", at);
    if (part !== null) {
      return { over: String(part[1]), path: [String(part[2]), ...path] };
    }

    const read = onlyRow(db, "readsProperty", at);
    if (read !== null) {
      path.unshift(String(read[2]));
      at = String(read[1]);
      continue;
    }

    const bound = onlyRow(db, "binds", at);
    at = bound === null ? null : String(bound[1]);
  }
  return null;
}

/** The one row a relation has for the key, or null for none and for several. */
function onlyRow(
  db: Database,
  relation: string,
  key: string,
): readonly unknown[] | null {
  const rows = [...db.lookup(relation, 0, key)];
  return rows.length === 1 ? (rows[0] ?? null) : null;
}
