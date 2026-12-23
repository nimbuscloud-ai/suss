/**
 * Prints which value suss gives each caller, as Markdown:
 *
 *   npm run -w @suss/metamorphic callers
 *
 * `callers:write` takes the gaps that are gone out of the file of known
 * gaps. It adds gaps for the columns and the rows it is given, such as
 * "ruby, a route", and fails on any other new one.
 */

import { gapsAmong } from "../indirection/knownGaps.js";
import {
  gapLists,
  LANGUAGE_TITLES,
  ONE_CELL,
  table,
  totalsTable,
} from "../indirection/markdown.js";
import { CALLER_GAPS } from "./knownGaps.js";
import { CALLER_LANGUAGES } from "./languages.js";
import { THING_KEYS, THINGS, WAYS } from "./program.js";
import { cellsOf, columnName } from "./verdicts.js";

import type { CallerLanguage } from "./languages.js";
import type { CallerCell } from "./verdicts.js";

const WRITE = "--write";
const ROWS = Object.values(WAYS);

function languageTable(
  language: CallerLanguage,
  cells: readonly CallerCell[],
): string[] {
  const columns = THING_KEYS.map((thing) => columnName(language, { thing }));
  const text = (column: string, row: string) => {
    const cell = cells.find((one) => one.column === column && one.row === row);
    return cell === undefined ? "" : ONE_CELL[cell.outcome](cell.what);
  };
  return [
    "",
    `## ${LANGUAGE_TITLES[language.name]}`,
    "",
    ...table(
      ["The value comes from", ...Object.values(THINGS)],
      ROWS.map((row) => [row, ...columns.map((column) => text(column, row))]),
    ),
  ];
}

const args = process.argv.slice(2);
const names = args.filter((arg) => arg !== WRITE);
const known = new Set<string>([
  ...ROWS,
  ...CALLER_LANGUAGES.flatMap((language) =>
    THING_KEYS.map((thing) => columnName(language, { thing })),
  ),
]);
const unknown = names.filter((name) => !known.has(name));
if (unknown.length > 0) {
  console.error(`There is no column or row called ${unknown.join(" or ")}.`);
  process.exit(1);
}

const byLanguage: Array<readonly [CallerLanguage, CallerCell[]]> = [];
for (const language of CALLER_LANGUAGES) {
  byLanguage.push([language, await cellsOf(language)]);
}

const all = byLanguage.flatMap(([, cells]) => cells);
const gaps = gapsAmong(all);
const outcomes = (cells: readonly CallerCell[]) =>
  cells.map(({ outcome }) => outcome);
const text = [
  ...totalsTable("Language", [
    ...byLanguage.map(
      ([{ name }, cells]) => [LANGUAGE_TITLES[name], outcomes(cells)] as const,
    ),
    ["All", outcomes(all)],
  ]),
  ...byLanguage.flatMap(([language, cells]) => languageTable(language, cells)),
  ...gapLists(gaps),
];
console.log(text.join("\n"));
if (args.includes(WRITE)) {
  CALLER_GAPS.writeOver(gaps, names);
}
