/**
 * The JavaScript in a folder that the folder's tsconfig doesn't include.
 *
 * TypeScript leaves JavaScript out unless `allowJs` is on, so an app
 * written in JavaScript with a tsconfig for a few typed files reads as
 * those few files. The run doesn't fail, and nothing in the summaries
 * shows it. An extract, a check and `init` each say what was left out.
 *
 * Only JavaScript a person wrote for the app counts. Tests, tooling and
 * bundles are left out the way `init` leaves them out, and compiled code
 * is left out by the tsconfig's `outDir` and by the TypeScript beside it.
 */

import path from "node:path";

import {
  findNearestTsconfig,
  readTsconfig,
} from "@suss/adapter-typescript/project-files";
import { isSameOrUnder } from "@suss/behavioral-ir/files";

import { firstServingFile } from "./libraryUse.js";
import { filesOfProject, isProjectSourcePath } from "./projectSource.js";
import { readJson } from "./workspaces.js";

import type { TsconfigRead } from "@suss/adapter-typescript/project-files";
import type { JavaScriptLeftOut } from "@suss/behavioral-ir";
import type { NamedPack } from "./libraryUse.js";

const JAVASCRIPT = /\.[cm]?jsx?$/;

/** Scripts that run the app, such as `start`, `dev:api`, `serve` and `worker`. */
const RUNS_THE_APP = /^(start|dev|serve|worker)/;

/**
 * What `tsconfig` leaves out of `folder`, with its paths written by
 * `spell`, or null when the folder has no JavaScript outside it.
 */
export function javascriptLeftOut(
  tsconfig: string,
  folder: string,
  spell: (file: string) => string = (file) => path.relative(folder, file),
  read: TsconfigRead = readTsconfig(tsconfig),
  /** The packs the folder is read with, to tell whether a file left out serves requests. */
  packs: readonly NamedPack[] = [],
): JavaScriptLeftOut | null {
  const included = read.fileNames
    .map((file) => path.resolve(file))
    .filter((file) => isSameOrUnder(file, folder));
  const left = writtenJavaScript(folder, compiledFolders(read, folder));
  for (const file of included) {
    left.delete(file);
  }

  const [first] = left;
  if (first === undefined) {
    return null;
  }

  const entry = entriesOf(folder).find(({ file }) => left.has(file));
  const serving = firstServingFile([...left], "typescript", packs);
  return {
    tsconfig: spell(tsconfig),
    included: included.length,
    count: left.size,
    example: spell(entry?.file ?? first),
    ...(entry === undefined ? {} : { entry: entry.from }),
    ...(serving === null
      ? {}
      : { serves: { pack: serving.pack, file: spell(serving.file) } }),
  };
}

/** What an extract of `root` given no tsconfig would leave out, through the one it finds, with paths relative to `root`. */
export function javascriptLeftOutOfRead(
  root: string,
  packs: readonly NamedPack[] = [],
): JavaScriptLeftOut | null {
  const tsconfig = findNearestTsconfig(root);
  return tsconfig === null
    ? null
    : javascriptLeftOut(tsconfig, root, undefined, undefined, packs);
}

/** An `outDir` at or above the folder has the source in it too, so it says nothing about which files are compiled. */
function compiledFolders(read: TsconfigRead, folder: string): string[] {
  return read.outputDirectories
    .map((directory) => path.resolve(directory))
    .filter((directory) => !isSameOrUnder(folder, directory));
}

function writtenJavaScript(
  folder: string,
  compiled: readonly string[],
): Set<string> {
  const files = new Set(filesOfProject(folder, "typescript"));
  return new Set(
    [...files].filter(
      (file) =>
        JAVASCRIPT.test(file) &&
        !path.basename(file).startsWith(".") &&
        isProjectSourcePath(path.relative(folder, file)) &&
        !compiled.some((directory) => isSameOrUnder(file, directory)) &&
        !hasTypeScriptBeside(file, files),
    ),
  );
}

function hasTypeScriptBeside(file: string, files: Set<string>): boolean {
  const typescript = file.replace(/jsx?$/, "ts");
  return files.has(typescript) || files.has(`${typescript}x`);
}

interface Entry {
  file: string;
  from: NonNullable<JavaScriptLeftOut["entry"]>;
}

/** The files package.json could mean, with the ones only `bin` lists after every other. */
function entriesOf(folder: string): Entry[] {
  const manifest = readJson(path.join(folder, "package.json"));
  if (manifest === null) {
    return [];
  }

  const filesOf = (written: readonly string[], from: Entry["from"]): Entry[] =>
    written.flatMap((one) => {
      const file = path.resolve(folder, one);
      return [file, `${file}.js`, path.join(file, "index.js")].map(
        (candidate) => ({ file: candidate, from }),
      );
    });
  return [
    ...filesOf(
      [
        // Node loads index.js when a package has no `main`.
        ...stringsIn(manifest.main ?? "index.js"),
        ...stringsIn(manifest.exports),
        ...wordsOfScripts(manifest.scripts),
      ],
      "app",
    ),
    ...filesOf(stringsIn(manifest.bin), "bin"),
  ];
}

/** `bin` and `exports` are a path or nested objects of them. */
function stringsIn(value: unknown): string[] {
  if (typeof value === "string") {
    return [value];
  }
  return typeof value === "object" && value !== null
    ? Object.values(value).flatMap(stringsIn)
    : [];
}

function wordsOfScripts(scripts: unknown): string[] {
  if (typeof scripts !== "object" || scripts === null) {
    return [];
  }
  return Object.entries(scripts)
    .filter(([name]) => RUNS_THE_APP.test(name))
    .flatMap(([, command]) => String(command).split(/[\s"']+/))
    .filter((word) => word !== "");
}
