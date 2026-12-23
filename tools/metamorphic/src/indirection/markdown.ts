/** Writes the outcomes of the rewrites as Markdown tables and lists. */

import { FORMS } from "./forms.js";
import { GAPS } from "./outcomes.js";
import { seedName } from "./verdicts.js";

import type { Form } from "./forms.js";
import type { Language } from "./language.js";
import type { KnownGaps, SeedOutcomes } from "./outcomes.js";
import type { Change } from "./program.js";
import type { Verdict } from "./verdicts.js";

const LANGUAGE_TITLES: Record<Language["name"], string> = {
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

function table(head: readonly string[], rows: readonly string[][]): string[] {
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

/** How many of a kind of pack are the same, wrong, missing and noted. */
function totalsRow(name: string, judged: readonly Judged[]): string[] {
  return [
    name,
    String(judged.length),
    ...["same", ...GAPS].map((outcome) => String(countOf(judged, outcome))),
  ];
}

const TOTALS_HEAD = (first: string) => [
  first,
  "Rewrites",
  "Same",
  "Wrong",
  "Missing",
  "Noted",
];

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
  const rows = (parts: ReadonlyArray<readonly [string, readonly Judged[]]>) =>
    parts
      .filter(([, some]) => some.length > 0)
      .map(([name, some]) => totalsRow(name, some));
  return [
    ...table(TOTALS_HEAD("Packs"), [
      ...rows(groups.map(([name, group]) => [name, judgedIn(group)])),
      totalsRow("All", judged),
    ]),
    "",
    ...table(
      TOTALS_HEAD("Language"),
      rows(byLanguage(all).map(([name, some]) => [name, judgedIn(some)])),
    ),
    "",
    ...table(
      TOTALS_HEAD("Rewrite"),
      rows(
        FORMS.map((form) => [
          form,
          judged.filter(({ change }) => change.form === form),
        ]),
      ),
    ),
  ];
}

const ONE_CELL: Record<Verdict["outcome"], (what: string) => string> = {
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
export function gapLists(gaps: KnownGaps): string[] {
  const lists = GAPS.flatMap((gap) => [
    "",
    `## ${GAP_TITLES[gap]}`,
    "",
    ...Object.entries(gaps[gap]).flatMap(([seed, differences]) =>
      Object.entries(differences).map(
        ([change, what]) => `- ${seed}, ${change}: ${what}`,
      ),
    ),
  ]);
  return [
    ...lists,
    "",
    "## Not read in the direct program",
    "",
    ...Object.entries(gaps.missingDirectly).map(
      ([seed, missing]) => `- ${seed}: ${missing.join(", ")}`,
    ),
  ];
}
