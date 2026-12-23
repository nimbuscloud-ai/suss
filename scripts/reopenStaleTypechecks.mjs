/**
 * reopenStaleTypechecks.mjs: makes `tsc --build` look at a project again when
 * a file it was checked against has changed since.
 *
 * tsc doesn't open a project while its own files and its references are the
 * same. So it misses a change in the built types of a package without a
 * reference, in a type that a referenced package only passes on, and in
 * node_modules. A fresh checkout doesn't have the problem, because its config
 * files are newer than the state, and tsc then opens every project.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import { ROOT } from "./workspacePackages.mjs";

const PROJECT = "tsconfig.typecheck.json";
const STATE = path.join(".tsbuild", "tsconfig.tsbuildinfo");
const LONG_AGO = new Date(0);

/** Hashes files the way tsc does, each one once. Null for a file that is gone. */
function fileHashes() {
  const known = new Map();
  return (file) => {
    if (!known.has(file)) {
      const text = ts.sys.readFile(file);
      known.set(
        file,
        text === undefined
          ? null
          : ts.getSourceFileVersionAsHashFromText(ts.sys, text),
      );
    }
    return known.get(file);
  };
}

/** Whether every file the state lists is still the same on disk. */
function stillFits(state, hashOf) {
  const { fileNames, fileInfos } = JSON.parse(fs.readFileSync(state, "utf8"));
  return fileNames.every((name, i) => {
    const file = path.resolve(path.dirname(state), name);
    return hashOf(file) === (fileInfos[i].version ?? fileInfos[i]);
  });
}

/** Gives back the folders of the projects that tsc will look at again. */
export function reopenStaleTypechecks(root = ROOT) {
  const hashOf = fileHashes();
  const reopened = [];
  const { references } = JSON.parse(
    fs.readFileSync(path.join(root, PROJECT), "utf8"),
  );
  for (const reference of references) {
    const project = path.dirname(reference.path);
    const state = path.join(root, project, STATE);
    if (!fs.existsSync(state)) {
      continue;
    }

    try {
      if (stillFits(state, hashOf)) {
        continue;
      }

      // Older than its inputs, the state makes tsc open the project, and tsc
      // still knows from it which files it doesn't have to check again.
      fs.utimesSync(state, LONG_AGO, LONG_AGO);
    } catch {
      // Another TypeScript version may write it differently. tsc starts over
      // without a state, so that only costs time.
      fs.rmSync(state);
    }
    reopened.push(project);
  }
  return reopened;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { length } = reopenStaleTypechecks();
  if (length > 0) {
    console.log(
      `Looking at ${length} projects again, because files they use have changed.`,
    );
  }
}
