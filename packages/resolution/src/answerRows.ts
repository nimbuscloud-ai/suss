/**
 * Reads the rows of an answer in an order that only depends on the source.
 *
 * The engine keeps rows in the order the rules derived them, which
 * depends on what a run asked before. A list or a map in a summary would
 * show that, and so would whatever takes the first of several. A reader
 * that gives such a thing to an adapter goes through here. One that only
 * counts the rows, or looks for one, can read the database directly.
 */

import { byFileAndPlace } from "./nodeKey.js";

import type { Database } from "@suss/datalog";

/** Every row whose first column is `key`, one file after another, by the keys in the other columns. */
export function answerRows(
  db: Database,
  relation: string,
  key: string,
): string[][] {
  return inOrder(db.lookup(relation, 0, key).map((row) => row.map(String)));
}

/** The second column of those rows. */
export function answersIn(
  db: Database,
  relation: string,
  key: string,
): string[] {
  return answerRows(db, relation, key).map(([, answer = ""]) => answer);
}

/** The answers of a `[key, site, answer]` relation under one allocation site. */
export function answersUnderSite(
  db: Database,
  relation: string,
  key: string,
  site: string,
): string[] {
  // A class built in 300 places has rows for each. Only this one's are sorted.
  const answers = db
    .lookup(relation, 0, key)
    .filter((row) => String(row[1]) === site)
    .map((row) => [String(row[2])]);
  return inOrder(answers).map(([answer = ""]) => answer);
}

function inOrder(rows: string[][]): string[][] {
  return rows.length < 2 ? rows : rows.sort(byColumns);
}

function byColumns(a: readonly string[], b: readonly string[]): number {
  for (const [at, value] of a.entries()) {
    const other = b[at] ?? "";
    const order = value === other ? 0 : byFileAndPlace(value, other);
    if (order !== 0) {
      return order;
    }
  }
  return 0;
}
