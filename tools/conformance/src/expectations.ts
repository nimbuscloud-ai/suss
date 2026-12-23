/**
 * What one language's copy of an app is expected to produce: the rows in
 * `expect.json`, changed by the entries for that language in
 * `known.json` (what the framework does differently) and `bugs.json`
 * (what suss reads wrongly today). Both kinds of entry change the
 * expected rows the same way. The copy has to match the rows they add
 * up to, so an entry that stops being true fails the test as surely as
 * a difference nobody listed.
 */

import fs from "node:fs";
import path from "node:path";

import { rowKey, sortedRows, sortedSet } from "./rows.js";

import type { Language } from "./languages.js";
import type { ConformanceRow } from "./rows.js";

/** A partial row. It matches every row whose columns equal the ones it gives. */
export type RowMatch = Partial<ConformanceRow> & {
  kind: ConformanceRow["kind"];
};

type ListValue = Array<string | number> | Record<string, string[]>;

/** How the rows suss gives differ from the expected ones. */
export interface RowChange {
  /** The expected rows the entry changes. */
  row?: RowMatch;
  /** Values suss has in a list column beyond the expected ones. */
  adds?: Record<string, ListValue>;
  /** Values suss lacks from a list column. */
  removes?: Record<string, ListValue>;
  /** Columns suss gives other values for. */
  instead?: Record<string, unknown>;
  /** suss doesn't produce the rows the match finds. */
  missing?: true;
  /** A whole row suss produces that is not expected. */
  extra?: ConformanceRow;
}

export interface Adjustment extends RowChange {
  language: Language;
}

export interface KnownDifference extends Adjustment {
  /** What the framework does, in a sentence its documentation or source backs. */
  reason: string;
  /** Where the reason can be checked. */
  source: string;
}

export interface KnownBug extends Adjustment {
  /** What suss reads wrongly, and what it should read. */
  bug: string;
}

export interface AppFiles {
  name: string;
  dir: string;
  expect: ConformanceRow[];
  known: KnownDifference[];
  bugs: KnownBug[];
}

export function readJson<T>(file: string, fallback: T): T {
  if (!fs.existsSync(file)) {
    return fallback;
  }

  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

export function readApp(dir: string): AppFiles {
  return {
    name: path.basename(dir),
    dir,
    expect: readJson<{ rows: ConformanceRow[] }>(
      path.join(dir, "expect.json"),
      { rows: [] },
    ).rows,
    known: readJson<{ differences: KnownDifference[] }>(
      path.join(dir, "known.json"),
      { differences: [] },
    ).differences,
    bugs: readJson<{ bugs: KnownBug[] }>(path.join(dir, "bugs.json"), {
      bugs: [],
    }).bugs,
  };
}

export function readApps(appsDir: string): AppFiles[] {
  return fs
    .readdirSync(appsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => readApp(path.join(appsDir, entry.name)))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

export function sameValue(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

/** JSON with every object's keys in order, so two values that differ only in key order print alike. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : inner,
  );
}

export function rowMatches(row: ConformanceRow, match: RowMatch): boolean {
  const columns = row as unknown as Record<string, unknown>;
  return Object.entries(match).every(([column, value]) =>
    sameValue(columns[column], value),
  );
}

type Values = Array<string | number>;

/**
 * A list column changed value by value. A column like `responds` is a
 * list per status, and changes per status, with a status whose list
 * ends up empty left out.
 */
function changedList(
  current: unknown,
  change: ListValue,
  apply: (had: Values, change: Values) => Values,
): ListValue {
  if (Array.isArray(change)) {
    return sortedSet(apply(Array.isArray(current) ? current : [], change));
  }

  const record = { ...((current ?? {}) as Record<string, string[]>) };
  for (const [key, values] of Object.entries(change)) {
    const next = changedList(record[key], values, apply) as string[];
    delete record[key];
    if (next.length > 0) {
      record[key] = next;
    }
  }
  return record;
}

function added(had: Values, change: Values): Values {
  return [...had, ...change];
}

function removed(had: Values, change: Values): Values {
  return had.filter((value) => !change.includes(value));
}

function withChanges(row: ConformanceRow, entry: RowChange): ConformanceRow {
  const columns = { ...(row as unknown as Record<string, unknown>) };
  for (const [column, change] of Object.entries(entry.adds ?? {})) {
    columns[column] = changedList(columns[column], change, added);
  }

  for (const [column, change] of Object.entries(entry.removes ?? {})) {
    columns[column] = changedList(columns[column], change, removed);
  }

  for (const [column, value] of Object.entries(entry.instead ?? {})) {
    columns[column] = value;
  }

  return columns as unknown as ConformanceRow;
}

export interface Expected<Entry extends RowChange> {
  rows: ConformanceRow[];
  /** Entries that change nothing, because their match doesn't find a row or every row it finds already reads that way. */
  idle: Entry[];
}

/**
 * The rows after each entry's change, applied in order. The entries for
 * one row can add up: a framework may add a value and a bug may take it
 * away again, which is why an entry is never checked against the copy's
 * rows on its own.
 */
export function expectedRows<Entry extends RowChange>(
  expect: readonly ConformanceRow[],
  entries: readonly Entry[],
): Expected<Entry> {
  let rows = [...expect];
  const idle: Entry[] = [];
  for (const entry of entries) {
    const extra = entry.extra;
    if (extra !== undefined) {
      if (rows.some((row) => rowKey(row) === rowKey(extra))) {
        idle.push(entry);
        continue;
      }

      rows.push(extra);
      continue;
    }

    const next = changedRows(rows, entry);
    if (sameValue(next, rows)) {
      idle.push(entry);
      continue;
    }

    rows = next;
  }
  return { rows: sortedRows(rows), idle };
}

function changedRows(
  rows: readonly ConformanceRow[],
  entry: RowChange,
): ConformanceRow[] {
  const match = entry.row;
  if (match === undefined) {
    return [...rows];
  }

  return rows.flatMap((row) => {
    if (!rowMatches(row, match)) {
      return [row];
    }

    return entry.missing === true ? [] : [withChanges(row, entry)];
  });
}

/** The keys of the rows an entry changes. */
export function keysTouched(
  entry: RowChange,
  rows: readonly ConformanceRow[],
): Set<string> {
  const extra = entry.extra;
  if (extra !== undefined) {
    return new Set([rowKey(extra)]);
  }

  const match = entry.row;
  return new Set(
    match === undefined
      ? []
      : rows.filter((row) => rowMatches(row, match)).map(rowKey),
  );
}
