#!/usr/bin/env node
// checkFindingsCatalog.mjs: every finding kind suss can emit has an entry
// and a row in the catalog's tables, and each one is a kind that exists.
//
// A field tester read the catalog, found the behavioural kinds covered
// and all eight intent kinds missing, and had to guess at what those
// meant. Nothing had noticed, because the catalog is prose and the
// kinds are enums in two different packages. This reads both.

import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const CATALOG = path.join(ROOT, "docs/reference/findings.md");

/** The kinds a zod `z.enum([...])` literal declares. */
function enumMembers(source, schemaName) {
  const start = source.indexOf(`${schemaName} = z.enum([`);
  if (start < 0) {
    throw new Error(`${schemaName} is not a z.enum literal any more.`);
  }
  const body = source
    .slice(start, source.indexOf("]);", start))
    // A doc comment can quote a value ("read" in the aspect note), and
    // that is not a member of this enum.
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");
  return [...body.matchAll(/"([a-zA-Z]+)"/g)].map((m) => m[1]);
}

const declared = [
  ...enumMembers(
    fs.readFileSync(
      path.join(ROOT, "packages/behavioral-ir/src/schemas.ts"),
      "utf8",
    ),
    "export const FindingKindSchema",
  ),
  ...enumMembers(
    fs.readFileSync(
      path.join(ROOT, "packages/behavioral-ir/src/schemas.ts"),
      "utf8",
    ),
    "export const RunFindingKindSchema",
  ),
  ...enumMembers(
    fs.readFileSync(
      path.join(ROOT, "packages/intent-ir/src/findings.ts"),
      "utf8",
    ),
    "export const IntentFindingKindSchema",
  ),
];

const catalog = fs.readFileSync(CATALOG, "utf8");
// A shipped kind gets its own heading. A reserved one, with no emitter
// to describe, is a bullet in the reserved list.
const documented = new Set([
  ...[...catalog.matchAll(/^### `([a-zA-Z]+)`/gm)].map((m) => m[1]),
  ...[...catalog.matchAll(/^- `([a-zA-Z]+)`: (?:error|warning|info)\./gm)].map(
    (m) => m[1],
  ),
]);

/** The anchor a heading gets, or the reserved list for a kind without one. */
function anchorFor(kind) {
  if (catalog.includes(`### \`${kind}\``)) {
    return kind.toLowerCase();
  }
  return "reserved-kinds";
}

/** The severities a piece of text mentions. */
function severitiesIn(text) {
  return [...text.matchAll(/\b(error|warning|info)\b/gi)].map((m) =>
    m[1].toLowerCase(),
  );
}

/** Each kind's severity line under its heading, or its reserved bullet. */
const entrySeverity = new Map([
  ...[
    ...catalog.matchAll(/^### `([a-zA-Z]+)`\n\n\*\*Severity:\*\* ([^\n]+)/gm),
  ].map((m) => [m[1], m[2]]),
  ...[...catalog.matchAll(/^- `([a-zA-Z]+)`: (error|warning|info)\./gm)].map(
    (m) => [m[1], m[2]],
  ),
]);

const rows = new Map(
  [
    ...catalog.matchAll(/^\| \[`([a-zA-Z]+)`\]\(#([a-z-]+)\) \| ([^|]+) \|/gm),
  ].map((m) => [m[1], { anchor: m[2], severity: m[3] }]),
);

const missing = declared.filter((kind) => !documented.has(kind));
const unknown = [...documented, ...rows.keys()].filter(
  (kind) => !declared.includes(kind),
);
const unlisted = declared.filter((kind) => !rows.has(kind));
// A reader scans the table first, so a row cannot give a severity its
// entry does not, or link to another kind's entry.
const rowProblems = [...rows]
  .filter(([kind]) => declared.includes(kind))
  .flatMap(([kind, row]) => {
    const problems = [];
    if (row.anchor !== anchorFor(kind)) {
      problems.push(
        `The row for ${kind} links to #${row.anchor}, and its entry is at #${anchorFor(kind)}.`,
      );
    }
    const entry = severitiesIn(entrySeverity.get(kind) ?? "");
    for (const severity of severitiesIn(row.severity)) {
      if (!entry.includes(severity)) {
        problems.push(
          `The row for ${kind} says ${severity}, and its entry's severity line does not.`,
        );
      }
    }
    return problems;
  });

if (
  missing.length > 0 ||
  unknown.length > 0 ||
  unlisted.length > 0 ||
  rowProblems.length > 0
) {
  for (const kind of missing) {
    console.error(
      `${kind} can be emitted and the catalog has no entry for it.`,
    );
  }
  for (const kind of new Set(unknown)) {
    console.error(`The catalog documents ${kind}, which no schema declares.`);
  }
  for (const kind of unlisted) {
    console.error(
      `${kind} has no row in the tables at the top of the catalog.`,
    );
  }
  for (const problem of rowProblems) {
    console.error(problem);
  }
  console.error(
    "\nEvery kind needs a heading in docs/reference/findings.md, or a bullet in the reserved list, and a row in the tables at the top.",
  );
  process.exit(1);
}

console.log(
  `Every one of the ${declared.length} finding kinds has a catalog entry and a row in its tables.`,
);
