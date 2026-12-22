#!/usr/bin/env node
/**
 * checkPacks.mjs: adding a pack takes four edits, and three of them
 * fail quietly.
 *
 * A pack ships inside `@suss/packs`, so it needs an entry file under
 * `packages/packs/src`, a subpath in that package's exports, a
 * devDependency so turbo builds it first, and `private: true` on its
 * own manifest. Miss the exports entry and `-f <name>` resolves to
 * nothing at run time, on the published package alone. Miss the
 * devDependency and CI typechecks against declarations nothing built.
 * Miss `private` and the release publishes the same code twice.
 *
 * Usage: `node scripts/checkPacks.mjs`
 */

import fs from "node:fs";
import path from "node:path";

import { packDirectories, runnablePackNames } from "./packInventory.mjs";
import { findManifests, PACKAGES_DIR } from "./workspacePackages.mjs";

const PACKS_DIR = path.join(PACKAGES_DIR, "packs");
const problems = [];

/** The `-f` names, which are what everything else is compared against. */
const builtins = [
  ...fs
    .readFileSync(path.join(PACKAGES_DIR, "cli", "src", "extract.ts"), "utf8")
    .matchAll(/^\s*"?([\w-]+)"?:\s*"(@suss\/packs\/[\w-]+)",$/gm),
].map(([, name, specifier]) => ({ name, specifier }));

if (builtins.length === 0) {
  problems.push(
    "No built-in packs found in extract.ts, so either the list moved or its shape changed and this check is reading nothing.",
  );
}

const packs = JSON.parse(
  fs.readFileSync(path.join(PACKS_DIR, "package.json"), "utf8"),
);
const manifestByName = new Map(
  findManifests().map((file) => [
    JSON.parse(fs.readFileSync(file, "utf8")).name,
    file,
  ]),
);

for (const { name, specifier } of builtins) {
  if (specifier !== `@suss/packs/${name}`) {
    problems.push(
      `-f ${name} points at ${specifier}, and a pack's subpath is its own name.`,
    );
  }

  const entry = path.join(PACKS_DIR, "src", `${name}.ts`);
  if (!fs.existsSync(entry)) {
    problems.push(
      `-f ${name} has no entry file. Add packages/packs/src/${name}.ts re-exporting the factory.`,
    );
    continue;
  }

  if (packs.exports[`./${name}`] === undefined) {
    problems.push(
      `-f ${name} is missing from the exports of @suss/packs, so the subpath resolves inside this workspace and nowhere else.`,
    );
  }

  const entryText = fs.readFileSync(entry, "utf8");
  // The formatter breaks a long export list across lines, so the match
  // allows any whitespace between the names.
  const reexported = entryText.match(
    /export \{[\w,\s]*\bdefault\b[\w,\s]*\} from "(@suss\/[\w-]+)"/,
  );
  if (reexported === null) {
    problems.push(
      `packages/packs/src/${name}.ts re-exports no default, and the default is the factory the CLI loads.`,
    );
    continue;
  }

  const bundled = reexported[1];
  if (packs.devDependencies?.[bundled] === undefined) {
    problems.push(
      `${bundled} is bundled into @suss/packs and is not one of its devDependencies, so turbo builds it after the package that needs it.`,
    );
  }

  const manifest = manifestByName.get(bundled);
  if (manifest === undefined) {
    problems.push(`${bundled} is re-exported by @suss/packs and is not here.`);
    continue;
  }

  if (JSON.parse(fs.readFileSync(manifest, "utf8")).private !== true) {
    problems.push(
      `${bundled} ships inside @suss/packs and is not private, so a release publishes the same code under two names.`,
    );
  }

  // The CLI reads a pack's options declaration through this entry, so a
  // pack that exports one and does not re-export it here goes back to
  // accepting a misspelled key in silence.
  const packSource = path.join(path.dirname(manifest), "src", "index.ts");
  const declaresOptions =
    fs.existsSync(packSource) &&
    /^export const optionsSchema\b/m.test(fs.readFileSync(packSource, "utf8"));
  if (declaresOptions && !entryText.includes("optionsSchema")) {
    problems.push(
      `${bundled} exports optionsSchema and packages/packs/src/${name}.ts does not re-export it, so the CLI validates nothing for -f ${name}.`,
    );
  }

  // `suss init` and the packages page are built from what the packs
  // declare, so a pack that declares nothing is one nobody is offered
  // and one the docs leave out.
  const packText = fs.existsSync(packSource)
    ? fs.readFileSync(packSource, "utf8")
    : "";
  const declaration = packText.match(
    /export const declares: PackDeclaration = \{[\s\S]*?\n\};/,
  );
  if (declaration === null) {
    problems.push(
      `${bundled} exports no \`declares\`, so init cannot suggest it and the packages page cannot list it.`,
    );
  } else {
    if (!declaration[0].includes(`package: "${bundled}"`)) {
      problems.push(
        `${bundled} declares a different package name than its own manifest, so init would tell somebody to install the wrong one.`,
      );
    }

    if (!entryText.includes("declares")) {
      problems.push(
        `${bundled} declares itself and packages/packs/src/${name}.ts does not re-export \`declares\`, so the CLI never reads it.`,
      );
    }
  }

  // Somebody deciding whether -f <name> reads their code has the pack's
  // own source and nothing else without this.
  if (!fs.existsSync(path.join(path.dirname(manifest), "README.md"))) {
    problems.push(
      `${bundled} has no README.md, so what it recognizes is written down only in its source.`,
    );
  }
}

// A pack directory nobody registered builds, tests and ships, and no
// run can ask for it.
const bundledPackages = new Set(
  fs
    .readdirSync(path.join(PACKS_DIR, "src"))
    .filter((file) => file.endsWith(".ts"))
    .flatMap((file) => {
      const text = fs.readFileSync(path.join(PACKS_DIR, "src", file), "utf8");
      return [...text.matchAll(/from "(@suss\/[\w-]+)"/g)].map(
        ([, name]) => name,
      );
    }),
);
for (const group of ["framework", "client", "runtime"]) {
  for (const directory of packDirectories(group)) {
    const manifest = path.join(PACKAGES_DIR, group, directory, "package.json");
    if (!fs.existsSync(manifest)) {
      continue;
    }
    const { name } = JSON.parse(fs.readFileSync(manifest, "utf8"));
    if (!bundledPackages.has(name)) {
      problems.push(
        `${name} is a pack and no entry under packages/packs/src re-exports it, so no -f name reaches it.`,
      );
    }
  }
}

const named = new Set(builtins.map((builtin) => builtin.name));
for (const file of fs.readdirSync(path.join(PACKS_DIR, "src"))) {
  const entry = file.replace(/\.ts$/, "");
  if (file.endsWith(".ts") && !named.has(entry)) {
    problems.push(
      `packages/packs/src/${file} has no -f name in BUILTIN_FRAMEWORKS, so nothing reaches it.`,
    );
  }
}

// The README says what suss reads, and a pack somebody can run without a
// mention there makes a drift-detection tool with drifting docs. How
// many it claims is checked in checkPackCounts.mjs.
const readme = fs.readFileSync(
  path.join(PACKAGES_DIR, "..", "README.md"),
  "utf8",
);
const unmentioned = runnablePackNames().filter(
  (name) => !readme.includes(`\`${name}\``),
);
if (unmentioned.length > 0) {
  problems.push(
    `README.md never mentions ${unmentioned.join(", ")}, so somebody reading it does not know suss can read that.`,
  );
}

if (problems.length > 0) {
  process.stderr.write(
    `${problems.length} pack wiring problem(s):\n${problems
      .map((line) => `  ${line}\n`)
      .join("")}`,
  );
  process.exit(1);
}

process.stdout.write(
  `Every one of the ${builtins.length} packs has an entry, a subpath, a build edge, and stays inside @suss/packs.\n`,
);
