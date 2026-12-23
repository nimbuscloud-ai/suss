/** Reads and writes a file of known gaps, which only gets shorter unless somebody says what to add. */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

/** The outcomes that are a gap, the worst one first. */
export const GAPS = ["wrong", "missing", "noted"] as const;

type Gap = (typeof GAPS)[number];

/** What suss gets wrong, by the column of the table and then by the row. */
type Differences = Record<string, Record<string, string>>;

/** The programs suss doesn't read right today. */
export interface Gaps extends Record<Gap, Differences> {
  missingDirectly?: Record<string, readonly string[]>;
}

/** The rewrites suss doesn't read like the direct program today. */
export interface KnownGaps extends Gaps {
  /** What the run on the direct program leaves out, so no rewrite can lose it. */
  missingDirectly: Record<string, readonly string[]>;
}

/** One program of a table, and what suss does with it. */
export interface Cell {
  readonly column: string;
  readonly row: string;
  readonly outcome: string;
  readonly what: string;
}

/** The gaps among these cells, leaving out a column that has none of a kind. */
export function gapsAmong(cells: readonly Cell[]): Gaps {
  const gaps: Gaps = { wrong: {}, missing: {}, noted: {} };
  for (const { column, row, outcome, what } of cells) {
    const kind = GAPS.find((gap) => gap === outcome);
    if (kind !== undefined) {
      gaps[kind][column] = { ...gaps[kind][column], [row]: what };
    }
  }
  return gaps;
}

/** How many gaps of each kind there are. */
export function countsOf(gaps: Gaps): Record<string, number> {
  const kinds: Array<[string, Record<string, object>]> = Object.entries(gaps);
  return Object.fromEntries(
    kinds.map(([kind, columns]) => [
      kind,
      Object.values(columns).flatMap((one) => Object.values(one)).length,
    ]),
  );
}

interface ListedGap {
  readonly column: string;
  /** The row, or null for what the direct program's run leaves out. */
  readonly row: string | null;
  readonly what: string;
  /** Its place in `GAPS`, so a lower one is worse. */
  readonly badness: number;
}

function listed(gaps: Gaps): ListedGap[] {
  const cells = GAPS.flatMap((kind, badness) =>
    Object.entries(gaps[kind]).flatMap(([column, differences]) =>
      Object.entries(differences).map(([row, what]) => ({
        column,
        row,
        what,
        badness,
      })),
    ),
  );
  const direct = Object.entries(gaps.missingDirectly ?? {}).flatMap(
    ([column, parts]) =>
      parts.map((what) => ({ column, row: null, what, badness: 0 })),
  );
  return [...cells, ...direct];
}

function isKnown(gap: ListedGap, known: readonly ListedGap[]): boolean {
  return known.some(
    (one) =>
      one.column === gap.column &&
      one.row === gap.row &&
      one.badness <= gap.badness &&
      (gap.row !== null || one.what === gap.what),
  );
}

/** Whether a row is about this kind of rewrite. A row has the rewritten object in front when a pack has several. */
function isRowFor(row: string | null, title: string): boolean {
  return row === title || row?.endsWith(`: ${title}`) === true;
}

/**
 * The gaps in `found` that `known` doesn't have, or has as something less
 * bad. `added` has the columns and the rows that are new.
 */
export function newGaps(
  found: Gaps,
  known: Gaps,
  added: readonly string[],
): string[] {
  const before = listed(known);
  return listed(found)
    .filter((gap) => !isKnown(gap, before))
    .filter(
      ({ column, row }) =>
        !added.includes(column) && !added.some((title) => isRowFor(row, title)),
    )
    .map(({ column, row, what }) => `${column}, ${row ?? "direct"}: ${what}`);
}

/** A file of known gaps next to the tests that read it. */
export class GapFile<Known extends Gaps> {
  constructor(private readonly file: URL) {}

  read(): Known {
    return JSON.parse(fs.readFileSync(this.file, "utf8")) as Known;
  }

  /** Writes what a run found, unless suss read some of it before and nobody said it's new. */
  writeOver(found: Known, added: readonly string[]): void {
    const refused = newGaps(found, this.read(), added);
    if (refused.length > 0) {
      console.error(
        `suss read these before, so the file wasn't written:\n${refused.join("\n")}`,
      );
      process.exitCode = 1;
      return;
    }

    fs.writeFileSync(this.file, `${JSON.stringify(found, null, 2)}\n`);
    const { status } = spawnSync(
      "npx",
      ["biome", "format", "--write", fileURLToPath(this.file)],
      { stdio: "ignore" },
    );
    if (status !== 0) {
      throw new Error("Biome couldn't format knownGaps.json.");
    }

    console.error(`knownGaps.json has ${JSON.stringify(countsOf(found))}`);
  }
}

export const REWRITE_GAPS = new GapFile<KnownGaps>(
  new URL("knownGaps.json", import.meta.url),
);
