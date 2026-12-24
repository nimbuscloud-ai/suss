/**
 * Whether the project's copy of a package was installed, or came with
 * the repository because somebody checked it into git.
 *
 * git is asked about every folder the package loads code from: its own,
 * and each `node_modules` above it. One tracked file is enough for the
 * copy to count as checked in.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { foldersUp, repositoryAbove } from "./session.mjs";

/** @typedef {import("./types.js").GitAnswer} GitAnswer */
/** @typedef {import("./types.js").GitMemory} GitMemory */

const GIT_LIMIT_MS = 5_000;

/**
 * Why the plugin should not run this copy, or null when somebody
 * installed it. In a repository only git can say that it was. Outside
 * one, every copy was installed.
 *
 * @param {string} packageDir the package as it was found, before any link is followed
 * @param {string} startIn a folder outside the project, where git starts
 * @param {GitMemory} [memory]
 * @returns {string | null}
 */
export function whyNotInstalled(packageDir, startIn, memory) {
  try {
    const places = byRepository(foldersLoadedFrom(packageDir));
    const askedAt = JSON.stringify(
      places.map(([root, names]) => [root, names, indexState(root)]),
    );
    const before = memory?.gitAnswer() ?? null;
    if (before?.askedAt === askedAt) {
      return before.reason;
    }

    const reason = askGit(places, startIn);
    memory?.setGitAnswer({ askedAt, reason });
    return reason;
  } catch (error) {
    return unsure(error instanceof Error ? error.message : String(error));
  }
}

/** @param {string} why */
function unsure(why) {
  return `git couldn't say whether the project's copy is checked in: ${why}`;
}

/**
 * A package manager can put a link in `node_modules`, and both the link
 * and the folder behind it can be checked in. The native `realpath`
 * returns each name as it is on the disk, which is what git compares.
 *
 * @param {string} packageDir
 */
function foldersLoadedFrom(packageDir) {
  const nodeModules = [
    ...foldersUp(fs.realpathSync.native(packageDir)),
    ...foldersUp(path.resolve(packageDir)),
  ]
    .map((dir) => path.join(dir, "node_modules"))
    .filter((dir) => fs.existsSync(dir));
  return new Set([
    fs.realpathSync.native(packageDir),
    ...nodeModules.map((dir) => fs.realpathSync.native(dir)),
    ...nodeModules.map((dir) =>
      path.join(fs.realpathSync.native(path.dirname(dir)), "node_modules"),
    ),
  ]);
}

/**
 * The folders that are in a repository, relative to its root. A package
 * can be in another one than the project, such as a submodule.
 *
 * @param {Iterable<string>} folders
 * @returns {Array<[string, string[]]>}
 */
function byRepository(folders) {
  /** @type {Map<string, string[]>} */
  const names = new Map();
  for (const folder of folders) {
    const root = repositoryAbove(folder);
    if (root !== null) {
      const name = path.relative(root, folder).split(path.sep).join("/");
      names.set(root, [...(names.get(root) ?? []), name === "" ? "." : name]);
    }
  }
  return [...names];
}

/**
 * git writes a new index file whenever it adds a file to the repository
 * or takes one out, so an answer counts as long as this is the same.
 *
 * @param {string} root
 */
function indexState(root) {
  const index = fs.statSync(path.join(gitFolder(root), "index"), {
    throwIfNoEntry: false,
  });
  return index === undefined ? null : [index.ino, index.size, index.mtimeMs];
}

/**
 * In a linked worktree and in a submodule, `.git` is a file that says
 * where the folder is.
 *
 * @param {string} root
 */
function gitFolder(root) {
  const entry = path.join(root, ".git");
  if (fs.statSync(entry).isDirectory()) {
    return entry;
  }
  const text = fs.readFileSync(entry, "utf8").trim();
  return path.resolve(root, text.replace(/^gitdir:\s*/, ""));
}

/**
 * @param {Array<[string, string[]]>} places
 * @param {string} startIn
 * @returns {string | null}
 */
function askGit(places, startIn) {
  for (const [root, names] of places) {
    const run = spawnSync(
      "git",
      [
        ...["-C", root],
        // The folder names are exactly what is on the disk already.
        ...["-c", "core.precomposeunicode=false"],
        ...["-c", "core.fsmonitor=false"],
        ...["ls-files", "--", ...names],
      ],
      {
        cwd: startIn,
        encoding: "utf8",
        env: environmentForGit(),
        timeout: GIT_LIMIT_MS,
        windowsHide: true,
      },
    );
    if (codeOf(run.error) === "ENOENT") {
      return "git wasn't found, and only git can say whether the project's copy is checked in";
    }

    // git is stopped when the list is long, and one file is enough here.
    const [tracked = ""] = (run.stdout ?? "").split("\n");
    if (tracked !== "") {
      return `git tracks files the project's copy loads, such as ${tracked}`;
    }

    if (run.error !== undefined || run.status !== 0) {
      const [said = ""] = (run.stderr ?? "").trim().split("\n");
      return unsure(run.error?.message ?? said);
    }
  }
  return null;
}

/** @param {Error | undefined} error */
function codeOf(error) {
  return /** @type {NodeJS.ErrnoException | undefined} */ (error)?.code;
}

/** A hook that git itself started has variables that point at one repository. */
const ONE_REPOSITORY = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
]);

function environmentForGit() {
  const kept = Object.entries(process.env).filter(
    ([name]) => !ONE_REPOSITORY.has(name),
  );
  return { ...Object.fromEntries(kept), GIT_LITERAL_PATHSPECS: "1" };
}
