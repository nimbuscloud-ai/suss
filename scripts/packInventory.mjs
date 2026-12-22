/**
 * packInventory.mjs: what this repo ships as packs, read from the code
 * that decides it.
 *
 * The `-f` names come from BUILTIN_FRAMEWORKS in the CLI and the
 * `--from` names from CONTRACT_LOADERS beside it, so a check reads the
 * same list a run does. checkPacks.mjs asserts each name is bundled;
 * this module is what everything else counts.
 */

import fs from "node:fs";
import path from "node:path";

import { findManifests, PACKAGES_DIR } from "./workspacePackages.mjs";

const cliSource = (file) =>
  fs.readFileSync(path.join(PACKAGES_DIR, "cli", "src", file), "utf8");

/** The text of a list or table in the CLI's source, from `start` to the `close` after it. */
function tableIn(source, start, close) {
  const from = source.indexOf(start);
  if (from === -1) {
    throw new Error(`The CLI's source has no \`${start}\` any more.`);
  }
  return source.slice(from, source.indexOf(close, from));
}

/** Every name `-f` takes, in the order the CLI writes them. */
export function packNames(extract = cliSource("extract.ts")) {
  return [
    ...extract.matchAll(/^\s*"?([\w-]+)"?:\s*"@suss\/packs\/[\w-]+",$/gm),
  ].map(([, name]) => name);
}

/**
 * The names a run can use today. The CLI also lists packs in a language
 * it doesn't run yet, and asking for one of those stops the run. The docs
 * leave them out until the CLI runs their language.
 */
export function runnablePackNames(
  extract = cliSource("extract.ts"),
  language = cliSource("language.ts"),
) {
  const run = new Set(
    [
      ...tableIn(language, "export const LANGUAGES", "];").matchAll(/"(\w+)"/g),
    ].map(([, name]) => name),
  );
  const languageOf = new Map(
    [
      ...tableIn(extract, "const PACK_LANGUAGE", "\n};").matchAll(
        /^\s*"?([\w-]+)"?:\s*"(\w+)",$/gm,
      ),
    ].map(([, name, belongs]) => [name, belongs]),
  );
  return packNames(extract).filter((name) =>
    run.has(languageOf.get(name) ?? "typescript"),
  );
}

/** Every name `--from` takes. */
export function contractSources() {
  const source = cliSource("contract.ts");
  const table = source.slice(source.indexOf("const CONTRACT_LOADERS"));
  const body = table.slice(0, table.indexOf("\n};"));
  return [...body.matchAll(/^ {2}"?([\w-]+)"?:\s*async/gm)].map(
    ([, name]) => name,
  );
}

/** Every package a release puts on the registry. */
export function publishedPackages() {
  return findManifests()
    .map((file) => JSON.parse(fs.readFileSync(file, "utf8")))
    .filter((manifest) => manifest.private !== true)
    .map((manifest) => manifest.name)
    .sort();
}

/** The pack directories in one group of the workspace. */
export function packDirectories(group) {
  const dir = path.join(PACKAGES_DIR, group);
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "node_modules")
    .map((entry) => entry.name)
    .sort();
}
