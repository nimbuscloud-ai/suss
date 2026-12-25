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
import { allStoredCells } from "./storedVerdicts.js";
import {
  STORED_LANGUAGES,
  STORED_WAYS,
  storedColumnName,
} from "./storedWays.js";
import { cellsOf, columnName } from "./verdicts.js";

import type { CallerLanguage } from "./languages.js";
import type { StoredCell } from "./storedVerdicts.js";
import type { CallerCell } from "./verdicts.js";

const WRITE = "--write";
const ROWS = Object.values(WAYS);
const STORED_ROWS = Object.values(STORED_WAYS);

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

function storedTable(cells: readonly StoredCell[]): string[] {
  const columns = STORED_LANGUAGES.map(storedColumnName);
  const text = (column: string, row: string) => {
    const cell = cells.find((one) => one.column === column && one.row === row);
    return cell === undefined ? "" : ONE_CELL[cell.outcome](cell.what);
  };
  return [
    "",
    "## Callers through stored functions",
    "",
    ...table(
      [
        "How the function reaches its call",
        ...STORED_LANGUAGES.map((lang) => LANGUAGE_TITLES[lang]),
      ],
      STORED_ROWS.map((row) => [
        row,
        ...columns.map((column) => text(column, row)),
      ]),
    ),
  ];
}

const args = process.argv.slice(2);
const names = args.filter((arg) => arg !== WRITE);
const known = new Set<string>([
  ...ROWS,
  ...STORED_ROWS,
  ...STORED_LANGUAGES.map(storedColumnName),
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
const stored = await allStoredCells();

const all: Array<CallerCell | StoredCell> = [
  ...byLanguage.flatMap(([, cells]) => cells),
  ...stored,
];
const gaps = gapsAmong(all);
const outcomes = (cells: ReadonlyArray<{ outcome: CallerCell["outcome"] }>) =>
  cells.map(({ outcome }) => outcome);
const text = [
  ...totalsTable("Language", [
    ...byLanguage.map(
      ([{ name }, cells]) => [LANGUAGE_TITLES[name], outcomes(cells)] as const,
    ),
    ["Stored callers", outcomes(stored)],
    ["All", outcomes(all)],
  ]),
  ...byLanguage.flatMap(([language, cells]) => languageTable(language, cells)),
  ...storedTable(stored),
  ...gapLists(gaps),
];
console.log(text.join("\n"));
if (args.includes(WRITE)) {
  CALLER_GAPS.writeOver(gaps, names);
}
