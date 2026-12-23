/**
 * randomEdits.mjs: compare cached runs with uncached ones after many
 * random edits. A failure prints the numbers its edit was drawn from,
 * and `--draw` makes that one edit again.
 *
 *   node randomEdits.mjs [edits] [seed]
 *   node randomEdits.mjs --draw '{"program":0,"file":3,"kind":2,"at":5,"other":1}'
 */

import fc from "fast-check";

import { arbEdit, describeStale, runEdits } from "./dist/index.js";

const [first, second] = process.argv.slice(2);
const seed = Number.parseInt(second ?? String(Date.now() % 2 ** 31), 10);
const draws =
  first === "--draw"
    ? [JSON.parse(second ?? "null")]
    : fc.sample(arbEdit, {
        numRuns: Number.parseInt(first ?? "500", 10),
        seed,
      });

const started = performance.now();
const { made, changed, stale } = await runEdits(draws);
const seconds = (performance.now() - started) / 1000;

for (const one of stale) {
  console.log(`\n### ${describeStale(one)}`);
}
console.log(
  `\n${first === "--draw" ? "one draw" : `seed ${seed}`}: ${made} edits in ${seconds.toFixed(0)}s, ${changed} changed what suss says, ${stale.length} stale runs`,
);
process.exitCode = stale.length > 0 ? 1 : 0;
