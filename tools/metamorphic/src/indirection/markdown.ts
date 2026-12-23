/** Writes the outcomes of the rewrites as Markdown tables and lists. */

import { FORMS } from "./forms.js";
import { GAPS } from "./knownGaps.js";
import { seedName } from "./verdicts.js";

import type { Form } from "./forms.js";
import type { Gaps } from "./knownGaps.js";
import type { Language } from "./language.js";
import type { SeedOutcomes } from "./outcomes.js";
import type { Change } from "./program.js";
import type { Verdict } from "./verdicts.js";

export const LANGUAGE_TITLES: Record<Language["name"], string> = {
  typescript: "TypeScript",
  commonjs: "JavaScript with require",
  python: "Python",
  ruby: "Ruby",
};

interface Judged {
  readonly change: Change;
  readonly verdict: Verdict;
}

const row = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;

export function table(
  head: readonly string[],
  rows: readonly string[][],
): string[] {
  return [row(head), row(head.map(() => ":-")), ...rows.map(row)];
}

/** The rewrites that could be compared with something. */
function judgedIn(outcomes: readonly SeedOutcomes[]): Judged[] {
  return outcomes
    .flatMap((one) => one.verdicts)
    .filter(({ verdict }) => verdict.outcome !== "not read directly");
}

function countOf(judged: readonly Judged[], outcome: string): number {
  return judged.filter(({ verdict }) => verdict.outcome === outcome).length;
}

/** Some programs of a table with their outcomes, under the name their row gets. */
type Part = readonly [name: string, outcomes: readonly string[]];

/** How many of each part are right, wrong, missing and noted. */
export function totalsTable(title: string, parts: readonly Part[]): string[] {
  const rows = parts
    .filter(([, outcomes]) => outcomes.length > 0)
    .map(([name, outcomes]) => [
      name,
      String(outcomes.length),
      ...["same", ...GAPS].map((outcome) =>
        String(outcomes.filter((one) => one === outcome).length),
      ),
    ]);
  return table([title, "Programs", "Right", "Wrong", "Missing", "Noted"], rows);
}

function byLanguage(
  outcomes: readonly SeedOutcomes[],
): Array<[string, SeedOutcomes[]]> {
  return Object.entries(LANGUAGE_TITLES).map(([language, title]) => [
    title,
    outcomes.filter(({ seed }) => seed.parts.language.name === language),
  ]);
}

/** The counts, by kind of pack, by language and by rewrite. */
export function totals(
  groups: ReadonlyArray<readonly [string, readonly SeedOutcomes[]]>,
): string[] {
  const all = groups.flatMap(([, group]) => group);
  const judged = judgedIn(all);
  const part = (name: string, some: readonly Judged[]): Part => [
    name,
    some.map(({ verdict }) => verdict.outcome),
  ];
  return [
    ...totalsTable("Packs", [
      ...groups.map(([name, group]) => part(name, judgedIn(group))),
      part("All", judged),
    ]),
    "",
    ...totalsTable(
      "Language",
      byLanguage(all).map(([name, some]) => part(name, judgedIn(some))),
    ),
    "",
    ...totalsTable(
      "Rewrite",
      FORMS.map((form) =>
        part(
          form,
          judged.filter(({ change }) => change.form === form),
        ),
      ),
    ),
  ];
}

export const ONE_CELL: Record<Verdict["outcome"], (what: string) => string> = {
  same: () => "ok",
  wrong: (what) => `**wrong: ${what}**`,
  missing: (what) => what,
  noted: (what) => `${what} (noted)`,
  "not read directly": () => "",
};

/** What one rewrite gives for a pack: the difference, or how many of the pack's objects are read right. */
function cellFor(outcomes: SeedOutcomes, form: Form): string {
  const judged = judgedIn([outcomes]).filter(
    ({ change }) => change.form === form,
  );
  const [first] = judged;
  if (first === undefined) {
    return "";
  }

  if (judged.length === 1) {
    return ONE_CELL[first.verdict.outcome](first.verdict.what);
  }

  const gaps = GAPS.map((gap) => [gap, countOf(judged, gap)] as const)
    .filter(([, count]) => count > 0)
    .map(([gap, count]) =>
      gap === "wrong" ? `**${count} ${gap}**` : `${count} ${gap}`,
    );
  return gaps.length === 0
    ? "ok"
    : `${countOf(judged, "same")} of ${judged.length}, ${gaps.join(", ")}`;
}

/** One row per rewrite, and one column per pack. */
export function packTable(group: readonly SeedOutcomes[]): string[] {
  return table(
    ["Rewrite", ...group.map((one) => seedName(one.seed))],
    FORMS.map((form) => [form, ...group.map((one) => cellFor(one, form))]),
  );
}

const GAP_TITLES: Record<(typeof GAPS)[number], string> = {
  wrong: "Wrong",
  missing: "Missing, and nothing says so",
  noted: "Missing, with a note",
};

/** Every gap, the worst kind first. */
export function gapLists(gaps: Gaps): string[] {
  const lists = GAPS.flatMap((gap) => [
    "",
    `## ${GAP_TITLES[gap]}`,
    "",
    ...Object.entries(gaps[gap]).flatMap(([column, differences]) =>
      Object.entries(differences).map(
        ([row, what]) => `- ${column}, ${row}: ${what}`,
      ),
    ),
  ]);
  const { missingDirectly } = gaps;
  return missingDirectly === undefined
    ? lists
    : [
        ...lists,
        "",
        "## Not read in the direct program",
        "",
        ...Object.entries(missingDirectly).map(
          ([seed, missing]) => `- ${seed}: ${missing.join(", ")}`,
        ),
      ];
}
