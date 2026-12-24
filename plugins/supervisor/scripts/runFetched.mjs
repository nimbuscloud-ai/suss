/**
 * Runs the suss that npx fetched, in the project:
 *
 *   npx --package=<package>@<version> node runFetched.mjs <package> <bin> [arguments]
 *
 * npx starts in the plugin's folder, so this goes to the project first.
 * It loads the package in this process instead of starting another one,
 * so a signal sent to npx still reaches suss.
 */

import path from "node:path";
import { pathToFileURL } from "node:url";

import { findPackage, PROJECT_VARIABLE } from "./suss.mjs";

const [pkg = "", bin = "", ...args] = process.argv.slice(2);
const project = process.env[PROJECT_VARIABLE];
const fetched = fetchedPackage();

if (project === undefined || fetched === null) {
  process.stderr.write(
    project === undefined
      ? `${PROJECT_VARIABLE} has to say which folder to run ${bin} in.\n`
      : `npx didn't fetch ${pkg}, so ${bin} can't run.\n`,
  );
  process.exitCode = 1;
} else {
  process.chdir(project);
  // suss reads its arguments from here, and starts itself again with them.
  process.argv.splice(1, process.argv.length, fetched.file, ...args);
  await import(pathToFileURL(fetched.file).href);
}

/** npx puts the `.bin` folder beside the package first on the path. */
function fetchedPackage() {
  const [first = ""] = (process.env.PATH ?? "").split(path.delimiter);
  return findPackage(pkg, bin, path.resolve(first, "..", ".."));
}
