/**
 * Node loads this before the CLI in `rowOrder.test.ts`. An adapter that
 * reads the rows of an answer then gets them backwards.
 *
 * The engine keeps the rows of a relation in the order the rules derived
 * them, and that depends on what a run asked before. The rows of a fact
 * come in the order the files were read, so those stay as they are, and
 * so does everything the engine itself reads.
 *
 * With `TURNED_ROUND` set, it writes to that file how many answers it
 * turned round, those with one row included. This replaces methods of the engine
 * by name, so without the count a renamed field would go unnoticed.
 */

import fs from "node:fs";

import { Database } from "@suss/datalog";

/**
 * Relations whose order comes from the source and means something: the
 * order a walk reaches functions in, and a TypeScript file's exports,
 * which the store derives again in the order of the file's statements.
 */
const IN_SOURCE_ORDER = new Set(["reachable", "wantedModuleExport"]);

const derivedIn = new WeakMap();
let turnedRound = 0;

const { addToRelation, facts, lookup } = Database.prototype;

Database.prototype.addToRelation = function (relation, ...rest) {
  if (this.derivingDepth > 0 && !IN_SOURCE_ORDER.has(relation.name)) {
    const derived = derivedIn.get(this) ?? new Set();
    derivedIn.set(this, derived.add(relation.name));
  }
  return addToRelation.call(this, relation, ...rest);
};

function backwards(read) {
  return function (relation, ...rest) {
    const rows = read.call(this, relation, ...rest);
    if (this.derivingDepth !== 0 || !derivedIn.get(this)?.has(relation)) {
      return rows;
    }

    turnedRound += rows.length > 0 ? 1 : 0;
    return [...rows].reverse();
  };
}

Database.prototype.facts = backwards(facts);
Database.prototype.lookup = backwards(lookup);

process.on("exit", () => {
  // The CLI can start itself again with a larger heap, and the first process reads nothing.
  if (process.env.TURNED_ROUND !== undefined && turnedRound > 0) {
    fs.writeFileSync(process.env.TURNED_ROUND, String(turnedRound));
  }
});
