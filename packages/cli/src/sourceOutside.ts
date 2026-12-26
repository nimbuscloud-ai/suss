/**
 * A folder's own source when only folders below it have a manifest.
 *
 * Some projects keep `package.json` or `requirements.txt` in a folder of
 * its own, such as `install`, with the app beside it. The app shows which
 * manifest it goes by, because its files import a library that manifest
 * lists. The folder above is then the project, goes by that manifest, and
 * its read covers the manifest's folder too.
 *
 * Several projects with some code beside them look alike, so the folder
 * above is the project only when it has more source than all of the
 * folders with a manifest together. Otherwise the source outside is
 * listed as not read.
 */

import path from "node:path";

import { isOutsideWorthSaying } from "@suss/behavioral-ir";
import { isSameOrUnder } from "@suss/behavioral-ir/files";

import { librariesBelow } from "./init.js";
import { projectFilesOf } from "./language.js";
import { firstServingFile, packsUsedIn } from "./libraryUse.js";
import { projectSourceFiles } from "./projectSource.js";
import { manifestsBelow } from "./projectsBelow.js";

import type { ManifestBelow, SourceOutside } from "./init.js";
import type { Language } from "./language.js";
import type { NamedPack } from "./libraryUse.js";

export interface OutsideFound {
  /** Set when the source is worth telling a user about, whether or not a read covers it. */
  outside?: SourceOutside;
  /** The manifests the folder above goes by. Empty when it isn't a project of its own. */
  manifests: ManifestBelow[];
}

/** The source of `root` in `language` that is outside every folder with a manifest, or null when there is none. */
export function sourceOutsideManifests(
  root: string,
  language: Language,
  packs: readonly NamedPack[],
): OutsideFound | null {
  const projects = manifestsBelow(root, language).map((manifest) =>
    path.dirname(manifest),
  );
  if (projects.length === 0) {
    return null;
  }

  const files = filesOutside(root, language, projects);
  const [first] = files;
  if (first === undefined) {
    return null;
  }

  const listed = projects.map((directory) => ({
    directory,
    packs: packsListedIn(root, { language, directory }, packs),
  }));
  const candidates = [...new Set(listed.flatMap((one) => one.packs))];
  // Rails loads its gems in a file under `config`, which isn't source.
  const looked = [
    ...projectFilesOf(root, language).map((name) => path.join(root, name)),
    ...files,
  ];
  const used = packsUsedIn(looked, language, candidates);
  const goesBy = listed
    .filter((one) => one.packs.some((pack) => used.has(pack.name)))
    .map((one) => ({ language, directory: one.directory }));

  const outside = described(
    root,
    {
      language,
      projects,
      count: files.length,
      example: files.find((file) => !isToolFile(file)) ?? first,
    },
    firstServingFile(files, language, candidates),
  );
  const isProject =
    goesBy.length > 0 && files.length > sourceInside(root, language, projects);
  return {
    ...(isOutsideWorthSaying(outside) ? { outside } : {}),
    manifests: isProject ? goesBy : [],
  };
}

/** A file such as `.eslintrc.js` or `jest.config.js`, which doesn't show a reader what was left out. */
function isToolFile(file: string): boolean {
  const name = path.basename(file);
  return name.startsWith(".") || /\.config\.\w+$/.test(name);
}

function described(
  root: string,
  found: SourceOutside,
  serving: { pack: string; file: string } | null,
): SourceOutside {
  if (serving === null) {
    return { ...found, example: path.relative(root, found.example) };
  }

  const file = path.relative(root, serving.file);
  return { ...found, example: file, serves: { pack: serving.pack, file } };
}

function filesOutside(
  root: string,
  language: Language,
  projects: readonly string[],
): string[] {
  const folders = projects.map((directory) => path.join(root, directory));
  return [...projectSourceFiles(root, language)].filter(
    (file) => !folders.some((folder) => isSameOrUnder(file, folder)),
  );
}

/** The packs a manifest leads to that find something to read by themselves, which an effects pack doesn't. */
function packsListedIn(
  root: string,
  manifest: ManifestBelow,
  packs: readonly NamedPack[],
): NamedPack[] {
  const libraries = librariesBelow(root, manifest).filter(
    (library) => library.inLocalPackage !== true,
  );
  return packs.filter(
    ({ declares }) =>
      declares.kind !== "effects" &&
      declares.dependencies.some((dependency) =>
        libraries.some(
          (library) =>
            library.ecosystem === dependency.ecosystem &&
            library.name === dependency.name,
        ),
      ),
  );
}

/** How many source files these folders have together. A file in a folder inside another one counts once. */
function sourceInside(
  root: string,
  language: Language,
  folders: readonly string[],
): number {
  const files = folders.flatMap((directory) => [
    ...projectSourceFiles(path.join(root, directory), language),
  ]);
  return new Set(files).size;
}
