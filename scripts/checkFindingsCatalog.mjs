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
const CATALOG_DIR = path.join(ROOT, "docs/reference/findings");
const INDEX = path.join(CATALOG_DIR, "index.md");
const REDIRECTS = path.join(ROOT, "docs/.vitepress/theme/findingsRedirect.ts");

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

const indexText = fs.readFileSync(INDEX, "utf8");
const categoryFiles = fs
  .readdirSync(CATALOG_DIR)
  .filter((name) => name.endsWith(".md") && name !== "index.md")
  .sort();

/** Map each documented kind to its page slug (null for reserved bullets on index.md). */
const entryPage = new Map();
/** Each kind's severity line under its heading, or its reserved bullet. */
const entrySeverity = new Map();

for (const file of categoryFiles) {
  const slug = file.slice(0, -".md".length);
  const text = fs.readFileSync(path.join(CATALOG_DIR, file), "utf8");
  for (const match of text.matchAll(/^### `([a-zA-Z]+)`/gm)) {
    entryPage.set(match[1], slug);
  }
  for (const match of text.matchAll(
    /^### `([a-zA-Z]+)`\n\n\*\*Severity:\*\* ([^\n]+)/gm,
  )) {
    entrySeverity.set(match[1], match[2]);
  }
}

// A shipped kind gets its own heading in a category page. A reserved one,
// with no emitter to describe, is a bullet in the reserved list on index.md.
for (const match of indexText.matchAll(
  /^- `([a-zA-Z]+)`: (error|warning|info)\./gm,
)) {
  entryPage.set(match[1], null);
  entrySeverity.set(match[1], match[2]);
}

const documented = new Set(entryPage.keys());

/** The link target a row in index.md should use for a kind. */
function targetFor(kind) {
  const slug = entryPage.get(kind);
  if (slug) {
    return `/reference/findings/${slug}#${kind.toLowerCase()}`;
  }
  return "#reserved-kinds";
}

/** The severities a piece of text mentions. */
function severitiesIn(text) {
  return [...text.matchAll(/\b(error|warning|info)\b/gi)].map((m) =>
    m[1].toLowerCase(),
  );
}

const rows = new Map(
  [
    ...indexText.matchAll(/^\| \[`([a-zA-Z]+)`\]\(([^)]+)\) \| ([^|]+) \|/gm),
  ].map((m) => [m[1], { target: m[2], severity: m[3] }]),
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
    const expected = targetFor(kind);
    if (row.target !== expected) {
      problems.push(
        `The row for ${kind} links to ${row.target}, and its entry is at ${expected}.`,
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

// Legacy single-page anchors (`/reference/findings#<kind>`) forward through
// findingsRedirect.ts; verify every non-reserved kind maps to its page.
const redirectText = fs.readFileSync(REDIRECTS, "utf8");
const redirectStart = redirectText.indexOf("export const FINDING_PAGES");
const redirectBody = redirectText.slice(
  redirectStart,
  redirectText.indexOf("};", redirectStart),
);
const redirectMap = new Map(
  [...redirectBody.matchAll(/^\s*([a-z]+):\s*"([a-z-]+)",/gm)].map((m) => [
    m[1],
    m[2],
  ]),
);
for (const [kind, slug] of entryPage) {
  if (slug === null) {
    continue;
  }
  const actual = redirectMap.get(kind.toLowerCase());
  if (actual !== slug) {
    rowProblems.push(
      `findingsRedirect.ts maps ${kind.toLowerCase()} to ${actual ?? "nothing"}, expected "${slug}".`,
    );
  }
}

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
    "\nEvery kind needs a heading in docs/reference/findings/*.md, or a bullet in the reserved list, and a row in docs/reference/findings/index.md.",
  );
  process.exit(1);
}

console.log(
  `Every one of the ${declared.length} finding kinds has a catalog entry and a row in its tables.`,
);
