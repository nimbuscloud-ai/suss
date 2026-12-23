/**
 * Reads every rewrite of every seed, and prints what suss gives for each
 * as Markdown. To read some of the packs, list them:
 *
 *   npm run -w @suss/metamorphic indirection express redis
 *
 * `indirection:write` takes the gaps that are gone out of the file of
 * known gaps. It adds gaps for the seeds and the rewrites it is given,
 * and fails on any other new one, because that is something suss read
 * before and doesn't any more.
 */

import { FORMS } from "./forms.js";
import {
  countsOf,
  newGaps,
  readKnownGaps,
  writeKnownGaps,
} from "./knownGaps.js";
import { gapLists, packTable, totals } from "./markdown.js";
import { gapsIn, outcomesOf } from "./outcomes.js";
import { PROGRAM_SEEDS, SEED_GROUPS } from "./seeds.js";
import { seedName } from "./verdicts.js";

import type { KnownGaps, SeedOutcomes } from "./outcomes.js";

const WRITE = "--write";

const args = process.argv.slice(2);
const isWritten = args.includes(WRITE);
const names = args.filter((arg) => arg !== WRITE);
const known = new Set<string>([...PROGRAM_SEEDS.map(seedName), ...FORMS]);
const unknown = names.filter((name) => !known.has(name));
if (unknown.length > 0) {
  console.error(`There is no seed or rewrite called ${unknown.join(" or ")}.`);
  process.exit(1);
}

/** The file has every seed, so a run that writes it reads them all. */
function isRead(name: string): boolean {
  return isWritten || names.length === 0 || names.includes(name);
}

const groups: Array<[string, SeedOutcomes[]]> = [];
for (const [title, seeds] of Object.entries(SEED_GROUPS)) {
  const group: SeedOutcomes[] = [];
  for (const seed of seeds.filter((one) => isRead(seedName(one)))) {
    group.push(await outcomesOf(seed));
  }
  if (group.length > 0) {
    groups.push([title, group]);
  }
}

const gaps = gapsIn(groups.flatMap(([, group]) => group));
const tables = groups.flatMap(([title, group]) => [
  "",
  `## ${title}`,
  "",
  ...packTable(group),
]);
console.log([...totals(groups), ...tables, ...gapLists(gaps)].join("\n"));
if (isWritten) {
  writeOver(gaps);
}

function writeOver(found: KnownGaps): void {
  const refused = newGaps(found, readKnownGaps(), names);
  if (refused.length > 0) {
    console.error(
      `suss read these before, so the file wasn't written:\n${refused.join("\n")}`,
    );
    process.exitCode = 1;
    return;
  }

  writeKnownGaps(found);
  console.error(`knownGaps.json has ${JSON.stringify(countsOf(found))}`);
}
