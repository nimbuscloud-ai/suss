/**
 * typecheckProjects.mjs: the workspace packages that `npm run typecheck`
 * passes over.
 *
 * The typecheck is one `tsc --build` over the projects the root
 * tsconfig.typecheck.json refers to, and tsc says nothing about a package
 * that isn't among them. The package's build still checks the code it
 * publishes. Nothing checks the types in its tests.
 */

import fs from "node:fs";
import path from "node:path";

import { ROOT } from "./workspacePackages.mjs";

const PROJECT = "tsconfig.typecheck.json";

function readJson(...segments) {
  return JSON.parse(fs.readFileSync(path.join(...segments), "utf8"));
}

/**
 * Every folder npm installs as a workspace, tools and plugins included.
 * `npm ci` fails while the lockfile leaves one out, so a new one is here.
 */
function workspaceFolders(root) {
  return Object.keys(readJson(root, "package-lock.json").packages).filter(
    (folder) => folder !== "" && !folder.split("/").includes("node_modules"),
  );
}

/** One sentence for each package with TypeScript that the typecheck leaves out. */
export function typecheckProblems(root = ROOT) {
  const listed = new Set(
    readJson(root, PROJECT).references.map((one) => path.dirname(one.path)),
  );
  const has = (folder, file) => fs.existsSync(path.join(root, folder, file));

  return workspaceFolders(root)
    .filter((folder) => has(folder, "tsconfig.json") && !listed.has(folder))
    .map((folder) =>
      has(folder, PROJECT)
        ? `${folder} isn't in the root ${PROJECT}, so the typecheck passes over it. Add it to "references" there.`
        : `${folder} has no ${PROJECT}, so the typecheck passes over it. Write one like the package beside it, and add it to "references" in the root ${PROJECT}.`,
    );
}
