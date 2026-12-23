/**
 * randomFactEdits.mjs: make many random edits, and print each one that
 * changes the facts about an import without the cache noticing.
 *
 *   node randomFactEdits.mjs [edits] [seed]
 *   node randomFactEdits.mjs --draw '{"program":0,"file":3,"kind":2,"at":5,"other":1}'
 */

import fc from "fast-check";

import { arbEdit, describeMissed, runFactEdits } from "./dist/index.js";

const [first, second] = process.argv.slice(2);
const seed = Number.parseInt(second ?? String(Date.now() % 2 ** 31), 10);
const draws =
  first === "--draw"
    ? [JSON.parse(second ?? "null")]
    : fc.sample(arbEdit, {
        numRuns: Number.parseInt(first ?? "5000", 10),
        seed,
      });

const started = performance.now();
const { changed, missed } = runFactEdits(draws);
const seconds = (performance.now() - started) / 1000;

for (const one of missed) {
  console.log(`\n### ${describeMissed(one)}`);
}
console.log(
  `\n${first === "--draw" ? "one draw" : `seed ${seed}`}: ${draws.length} edits in ${seconds.toFixed(0)}s changed the facts for ${changed} imports, and the cache missed ${missed.length}`,
);
process.exitCode = missed.length > 0 ? 1 : 0;
