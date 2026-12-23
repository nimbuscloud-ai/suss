/**
 * The comparison a copy has to pass, written out as lines a person can
 * act on: which row is missing, which is extra, which column differs,
 * and which `known.json` or `bugs.json` entry looks out of date. An
 * empty list means the copy reads the way the three files say.
 */

import {
  canonical,
  expectedRows,
  keysTouched,
  sameValue,
} from "./expectations.js";
import { rowKey, sortedRows } from "./rows.js";

import type {
  Adjustment,
  AppFiles,
  KnownBug,
  KnownDifference,
  RowChange,
} from "./expectations.js";
import type { Language } from "./languages.js";
import type { ConformanceRow } from "./rows.js";

interface Difference {
  key: string;
  line: string;
}

function columnsOf(row: ConformanceRow): Record<string, unknown> {
  return row as unknown as Record<string, unknown>;
}

/** A value on one line, with a space after each comma, for a person to read. */
function printed(value: unknown): string {
  if (value === undefined) {
    return "nothing";
  }

  return JSON.stringify(JSON.parse(canonical(value)), null, 1).replace(
    /\n\s*/g,
    " ",
  );
}

function otherColumns(row: ConformanceRow): string {
  const { kind: _, ...columns } = columnsOf(row);
  return printed(columns);
}

/** One line per row that is missing or extra, and one per column that differs. */
function differences(
  expected: readonly ConformanceRow[],
  actual: readonly ConformanceRow[],
): Difference[] {
  const byKey = new Map(actual.map((row) => [rowKey(row), row] as const));
  const expectedKeys = new Set(expected.map(rowKey));
  const found: Difference[] = [];
  for (const want of sortedRows(expected)) {
    const key = rowKey(want);
    const got = byKey.get(key);
    if (got === undefined) {
      found.push({ key, line: `missing  ${key}: ${otherColumns(want)}` });
      continue;
    }

    const wanted = columnsOf(want);
    const gave = columnsOf(got);
    const columns = new Set([...Object.keys(wanted), ...Object.keys(gave)]);
    for (const column of [...columns].sort()) {
      if (!sameValue(wanted[column], gave[column])) {
        found.push({
          key,
          line: `differs  ${key}: ${column} is ${printed(gave[column])}, expected ${printed(wanted[column])}`,
        });
      }
    }
  }

  for (const got of sortedRows(actual)) {
    const key = rowKey(got);
    if (!expectedKeys.has(key)) {
      found.push({ key, line: `extra    ${key}: ${otherColumns(got)}` });
    }
  }
  return found;
}

/** What an entry changes, on one line. */
export function whatEntrySays(entry: RowChange): string {
  const { row, adds, removes, instead, missing, extra } = entry;
  return printed({ row, adds, removes, instead, missing, extra });
}

/** Whether an entry is about rows of this kind. */
export function changesKind(
  entry: RowChange,
  kind: ConformanceRow["kind"],
): boolean {
  return (entry.row?.kind ?? entry.extra?.kind) === kind;
}

function isBug(entry: Adjustment): entry is KnownBug {
  return "bug" in entry;
}

function outOfDate(entry: KnownBug | KnownDifference): string {
  if (isBug(entry)) {
    return `bugs.json lists this bug, and the copy now reads as if it were fixed: ${entry.bug} Take the entry out.`;
  }

  return `known.json says the framework does this, and the copy now reads as if it did not: ${entry.reason} Check the copy against ${entry.source}.`;
}

/**
 * The entries whose change alone explains the differences on the rows
 * they touch: with one left out, those rows match. That is how a fixed
 * bug looks, so the line says which entry to take out.
 */
function explainedBy<Entry extends RowChange>(
  entries: readonly Entry[],
  expect: readonly ConformanceRow[],
  actual: readonly ConformanceRow[],
  found: readonly Difference[],
): Entry[] {
  return entries.filter((entry) => {
    const touched = keysTouched(entry, expect);
    if (!found.some((one) => touched.has(one.key))) {
      return false;
    }

    const without = expectedRows(
      expect,
      entries.filter((other) => other !== entry),
    ).rows;
    return !differences(without, actual).some((one) => touched.has(one.key));
  });
}

/** What to print about an entry that no longer matches what suss reads. */
interface EntryLines<Entry> {
  outOfDate: (entry: Entry) => string;
  idle: (entry: Entry) => string;
}

/** Every way the rows suss gave differ from the expected rows with each entry's change made. */
export function rowProblems<Entry extends RowChange>(
  expect: readonly ConformanceRow[],
  entries: readonly Entry[],
  actual: readonly ConformanceRow[],
  lines: EntryLines<Entry>,
): string[] {
  const expected = expectedRows(expect, entries);
  const found = differences(expected.rows, actual);
  return [
    ...found.map((one) => one.line),
    ...explainedBy(entries, expect, actual, found).map(lines.outOfDate),
    ...expected.idle.map(lines.idle),
  ];
}

/**
 * Every problem with one language's copy, for the rows of one kind,
 * given every row the copy gave.
 */
export function copyProblems(
  app: AppFiles,
  language: Language,
  kind: ConformanceRow["kind"],
  rows: readonly ConformanceRow[],
): string[] {
  const forThisCopy = (entry: Adjustment) =>
    entry.language === language && changesKind(entry, kind);
  return rowProblems<KnownBug | KnownDifference>(
    app.expect.filter((row) => row.kind === kind),
    [...app.known.filter(forThisCopy), ...app.bugs.filter(forThisCopy)],
    rows.filter((row) => row.kind === kind),
    {
      outOfDate,
      idle: (entry) =>
        `An entry for ${language} changes nothing in expect.json, because its row is not there or already reads that way: ${whatEntrySays(entry)}`,
    },
  );
}

/** The message a failing comparison prints above its lines. */
export function failureHeading(
  app: string,
  language: Language,
  kind: string,
): string {
  return `The ${language} copy of ${app} gives ${kind} rows other than the ones expect.json, known.json and bugs.json add up to. A difference the framework makes goes in known.json, with a reason its documentation or source backs. A difference suss gets wrong goes in bugs.json until it is fixed.`;
}
