/**
 * Prints how many helper conformance programs are right per kind and language,
 * reading only `helpers/<kind>/recorded.json` and `helpers/<kind>/bugs.json`
 * without running `suss`.
 *
 * Usage:
 *   npm run -w @suss/conformance helpers:counts
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { HELPER_KINDS } from "./helpers.js";
import { LANGUAGE_NAMES } from "./languages.js";

import type { HelperBugEntry, HelperKind } from "./helpers.js";
import type { Language } from "./languages.js";

export type CountedHelperKind = HelperKind | "response";

export const COUNTED_HELPER_KINDS: readonly CountedHelperKind[] = [
  ...HELPER_KINDS,
  "response",
];

export interface PairCount {
  readonly right: number;
  readonly total: number;
}

export interface KindCounts {
  readonly kind: CountedHelperKind;
  readonly byLanguage: Readonly<Record<Language, PairCount>>;
  readonly total: PairCount;
}

export interface HelperCountsSummary {
  readonly kinds: readonly KindCounts[];
  readonly byLanguage: Readonly<Record<Language, PairCount>>;
  readonly total: PairCount;
}

const DEFAULT_HELPERS_DIR = path.resolve(import.meta.dirname, "../helpers");

function readBugs(file: string): readonly HelperBugEntry[] {
  if (!fs.existsSync(file)) {
    return [];
  }
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as {
    bugs?: HelperBugEntry[];
  };
  return parsed.bugs ?? [];
}

/** Counts right and total programs per kind and language from recorded.json and bugs.json. */
export function countHelpers(
  helpersDir: string = DEFAULT_HELPERS_DIR,
  kinds: readonly CountedHelperKind[] = COUNTED_HELPER_KINDS,
): HelperCountsSummary {
  const langTotals: Record<Language, { right: number; total: number }> = {
    typescript: { right: 0, total: 0 },
    python: { right: 0, total: 0 },
    ruby: { right: 0, total: 0 },
    rust: { right: 0, total: 0 },
    go: { right: 0, total: 0 },
  };
  let allRight = 0;
  let allTotal = 0;

  const rows: KindCounts[] = kinds.map((kind) => {
    const dir = path.join(helpersDir, kind);
    const recorded = JSON.parse(
      fs.readFileSync(path.join(dir, "recorded.json"), "utf8"),
    ) as Record<string, Partial<Record<Language, unknown>>>;
    const bugIds = new Set(
      readBugs(path.join(dir, "bugs.json")).map(
        (entry) => `${entry.case}/${entry.language}`,
      ),
    );

    const byLanguage = {} as Record<Language, PairCount>;
    let kindRight = 0;
    let kindTotal = 0;

    for (const language of LANGUAGE_NAMES) {
      let right = 0;
      let total = 0;
      for (const [caseName, perLanguage] of Object.entries(recorded)) {
        if (perLanguage[language] === undefined) {
          continue;
        }
        total += 1;
        if (!bugIds.has(`${caseName}/${language}`)) {
          right += 1;
        }
      }
      byLanguage[language] = { right, total };
      langTotals[language].right += right;
      langTotals[language].total += total;
      kindRight += right;
      kindTotal += total;
    }

    allRight += kindRight;
    allTotal += kindTotal;
    return {
      kind,
      byLanguage,
      total: { right: kindRight, total: kindTotal },
    };
  });

  return {
    kinds: rows,
    byLanguage: langTotals,
    total: { right: allRight, total: allTotal },
  };
}

function cell(count: PairCount): string {
  return count.total === 0 ? "-" : `${count.right}/${count.total}`;
}

/** Formats helper counts as a compact aligned table. */
export function formatHelperCounts(summary: HelperCountsSummary): string {
  const headers = ["kind", ...LANGUAGE_NAMES, "total"];
  const body = [
    ...summary.kinds.map((row) => [
      row.kind,
      ...LANGUAGE_NAMES.map((lang) => cell(row.byLanguage[lang])),
      cell(row.total),
    ]),
    [
      "total",
      ...LANGUAGE_NAMES.map((lang) => cell(summary.byLanguage[lang])),
      cell(summary.total),
    ],
  ];
  const allRows = [headers, ...body];
  const widths = headers.map((_, col) =>
    Math.max(...allRows.map((row) => (row[col] ?? "").length)),
  );
  return allRows
    .map((row) =>
      row
        .map((value, col) =>
          col === 0
            ? value.padEnd(widths[col] ?? 0)
            : value.padStart(widths[col] ?? 0),
        )
        .join("  "),
    )
    .join("\n");
}

const invokedPath = process.argv[1];
if (
  invokedPath !== undefined &&
  path.resolve(invokedPath) === fileURLToPath(import.meta.url)
) {
  process.stdout.write(`${formatHelperCounts(countHelpers())}\n`);
}
