#!/usr/bin/env node
/**
 * generateCoverage.mjs: write the tables on the coverage page from what
 * each pack declares, the `--from` sources the CLI accepts, and the rows
 * in coverageRows.mjs.
 *
 * Usage: `node scripts/generateCoverage.mjs` writes them, and
 * `node scripts/generateCoverage.mjs --check` fails when they are out of
 * date. Either one fails when a pack, a `--from` source, or a library
 * `suss init` reports as unread has no row. `npm run check:pack-tables`
 * runs the check.
 */

import fs from "node:fs";
import path from "node:path";

import { declaredContractSources } from "./contractSources.mjs";
import {
  CONTRACT_ROWS,
  GROUPS,
  OTHER_ROWS,
  PACK_ROWS,
} from "./coverageRows.mjs";
import { builtinPacks } from "./packTables.mjs";
import { PACKAGES_DIR } from "./workspacePackages.mjs";

const ROOT = path.join(PACKAGES_DIR, "..");
const PAGE = path.join(ROOT, "docs", "reference", "coverage.md");
const START = "<!-- generated: coverage tables -->";
const END = "<!-- end: coverage tables -->";
const PACKAGE_TREE = "https://github.com/nimbuscloud-ai/suss/tree/main";
const ASK_FOR_A_PACK = "/packs/catalog#asking-for-a-pack";

const STATUS = {
  reads: "Reads it",
  part: "Reads part of it",
  works: "Works with it",
  no: "Not yet",
};

const LANGUAGE_BY_ECOSYSTEM = {
  npm: "TypeScript, JavaScript",
  pypi: "Python",
  rubygems: "Ruby",
};

const LANGUAGE_SHIPPED_WITH = {
  typescript: "TypeScript, JavaScript",
  python: "Python",
  ruby: "Ruby",
};

const problems = [];

/** The language a pack reads, from what it depends on or ships with. */
function languageOfPack(declares) {
  if (declares.shippedWith !== undefined) {
    return LANGUAGE_SHIPPED_WITH[declares.shippedWith];
  }

  const ecosystem = declares.dependencies[0]?.ecosystem;
  return ecosystem === undefined ? undefined : LANGUAGE_BY_ECOSYSTEM[ecosystem];
}

function packRows() {
  const packs = builtinPacks();
  const names = new Set(packs.map((pack) => pack.name));
  for (const name of Object.keys(PACK_ROWS)) {
    if (!names.has(name)) {
      problems.push(
        `coverageRows.mjs has a row for -f ${name}, which the CLI does not ship.`,
      );
    }
  }

  return packs.flatMap((pack) => {
    const entry = PACK_ROWS[pack.name];
    if (entry === undefined) {
      problems.push(
        `-f ${pack.name} has no row in PACK_ROWS in coverageRows.mjs.`,
      );
      return [];
    }

    const languages = languageOfPack(pack.declares) ?? entry.languages;
    if (languages === undefined) {
      problems.push(
        `-f ${pack.name} lists no dependency, so its row needs languages.`,
      );
      return [];
    }

    return [
      {
        technology: entry.technology,
        group: entry.group,
        languages,
        status: entry.status ?? "reads",
        reads: [pack.declares.reads, entry.part].filter(Boolean).join(" "),
        link: `${PACKAGE_TREE}/${pack.directory}`,
        reader: `\`${pack.name}\``,
      },
    ];
  });
}

function contractRows() {
  const sources = declaredContractSources();
  for (const source of sources) {
    if (!CONTRACT_ROWS.some((row) => row.from === source)) {
      problems.push(
        `--from ${source} has no row in CONTRACT_ROWS in coverageRows.mjs.`,
      );
    }
  }

  return CONTRACT_ROWS.flatMap((row) => {
    if (!sources.includes(row.from)) {
      problems.push(
        `${row.technology} reads --from ${row.from}, which suss contract does not accept.`,
      );
      return [];
    }

    return [
      {
        ...row,
        status: row.status ?? "reads",
        link: row.link ?? `/packs/contract-sources#${row.from}`,
        reader: `\`--from ${row.from}\``,
      },
    ];
  });
}

function otherRows() {
  const packs = new Map(builtinPacks().map((pack) => [pack.name, pack]));
  return OTHER_ROWS.flatMap((row) => {
    const pack = row.pack === undefined ? undefined : packs.get(row.pack);
    if (row.pack !== undefined && pack === undefined) {
      problems.push(
        `${row.technology} names -f ${row.pack}, which the CLI does not ship.`,
      );
      return [];
    }

    return [
      {
        ...row,
        link: row.link ?? linkFor(row, pack),
        reader: pack === undefined ? "" : `\`${pack.name}\``,
      },
    ];
  });
}

function linkFor(row, pack) {
  if (pack !== undefined) {
    return `${PACKAGE_TREE}/${pack.directory}`;
  }

  return row.status === "no" ? ASK_FOR_A_PACK : "/packs/catalog";
}

/** The text between `start` and the `close` that follows it in a CLI source file. */
function sourceBetween(file, start, close) {
  const source = fs.readFileSync(
    path.join(PACKAGES_DIR, "cli", "src", file),
    "utf8",
  );
  const from = source.indexOf(start);
  if (from < 0) {
    throw new Error(`${file} has no ${start} any more.`);
  }
  return source.slice(from, source.indexOf(close, from));
}

/**
 * Every library, file format and code generator `suss init` reports as
 * unread needs a row, so the page says no wherever init does.
 */
function checkInitUnread() {
  const expected = [
    ...[
      ...sourceBetween(
        "init.ts",
        "const RECOGNIZED_WITHOUT_A_PACK",
        "];",
      ).matchAll(/dependency: "([^"]+)"/g),
    ].map(([, name]) => ({ key: "dependency", value: name })),
    ...[
      ...sourceBetween(
        "unreadSource.ts",
        "const UNREAD_FORMATS",
        "};",
      ).matchAll(/"(\.\w+)":/g),
    ].map(([, format]) => ({ key: "format", value: format })),
    ...[
      ...sourceBetween(
        "unreadSource.ts",
        "const UNREAD_GENERATED_CLIENTS",
        "];",
      ).matchAll(/tool: "([^"]+)"/g),
    ].map(([, tool]) => ({ key: "generator", value: tool })),
  ];
  for (const { key, value } of expected) {
    if (!OTHER_ROWS.some((row) => row[key] === value)) {
      problems.push(
        `suss init reports ${value} as unread, and no row in OTHER_ROWS has ${key}: "${value}".`,
      );
    }
  }
}

function cell(text) {
  return text.replaceAll("|", "\\|");
}

function table(rows) {
  const sorted = [...rows].sort(
    (one, other) =>
      one.technology.localeCompare(other.technology, "en", {
        sensitivity: "base",
      }) || one.languages.localeCompare(other.languages),
  );
  return [
    "| Technology | Languages | Status | What suss reads | Read with |",
    "|---|---|---|---|---|",
    ...sorted.map(
      (row) =>
        `| [${cell(row.technology)}](${row.link}) | ${cell(row.languages)} | ${STATUS[row.status]} | ${cell(row.reads)} | ${row.reader} |`,
    ),
  ].join("\n");
}

const rows = [...packRows(), ...contractRows(), ...otherRows()];
checkInitUnread();

const groupKeys = new Set(GROUPS.map((group) => group.key));
for (const row of rows) {
  if (!groupKeys.has(row.group)) {
    problems.push(
      `${row.technology} is in group ${row.group}, which GROUPS does not list.`,
    );
  }
  if (STATUS[row.status] === undefined) {
    problems.push(
      `${row.technology} has status ${row.status}, which is not one of ${Object.keys(STATUS).join(", ")}.`,
    );
  }
}

if (problems.length > 0) {
  process.stderr.write(`${problems.join("\n")}\n`);
  process.exit(1);
}

const sections = GROUPS.map((group) =>
  [
    `## ${group.title}`,
    table(rows.filter((row) => row.group === group.key)),
  ].join("\n\n"),
);

const before = fs.readFileSync(PAGE, "utf8");
const between = new RegExp(`${START}[\\s\\S]*?${END}`);
if (!between.test(before)) {
  process.stderr.write(
    `docs/reference/coverage.md has no ${START} and ${END} to write between.\n`,
  );
  process.exit(1);
}
const after = before.replace(
  between,
  `${START}\n\n${sections.join("\n\n")}\n\n${END}`,
);

if (after === before) {
  process.stdout.write(
    `The coverage page matches the packs: ${rows.length} rows.\n`,
  );
  process.exit(0);
}

if (process.argv.includes("--check")) {
  process.stderr.write(
    "docs/reference/coverage.md is out of date with the packs and coverageRows.mjs. Run `npm run docs:packs`.\n",
  );
  process.exit(1);
}

fs.writeFileSync(PAGE, after);
process.stdout.write(
  `Wrote ${rows.length} rows to docs/reference/coverage.md.\n`,
);
