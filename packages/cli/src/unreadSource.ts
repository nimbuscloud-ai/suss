/**
 * The source under a repository that no read will read, and why, so a
 * user does not take a quiet report for a full one.
 *
 * Three kinds are found. A project deeper than init looks for projects,
 * whose dependencies match packs that would read it. Files in a format
 * no adapter reads, such as Vue components. And folders suss can't list.
 *
 * A folder a read covers is left out, so the list never says code is
 * unread when it may not be. `init` counts a folder as covered by the
 * commands it would print, and a read of the whole project by the reads
 * that ran. A deep folder whose manifest matches no pack is left out
 * too, since that is usually tooling.
 */

import path from "node:path";

import { UNREAD_FORMATS } from "@suss/behavioral-ir";
import { isSameOrUnder, pathInProject } from "@suss/behavioral-ir/files";

import {
  declaredPacks,
  inspectProject,
  languageOf,
  readCommands,
} from "./init.js";
import { LANGUAGES } from "./language.js";
import { hasProjectSource } from "./projectSource.js";
import { hasManifest, manifestsBelow } from "./projectsBelow.js";
import { foldersBelow } from "./unreadFormats.js";

import type { InitTarget } from "./initTargets.js";
import type { Language } from "./language.js";
import type { FormatCount } from "./unreadFormats.js";

export interface UnreadSource {
  /** Relative to the directory init ran in, or "." for that directory. */
  directory: string;
  /** Why, a few words each. */
  reasons: string[];
}

/** Whether a read covers a folder in a language, so its code there is not unread. */
export type CoveredBy = (directory: string, language: Language) => boolean;

export interface UnreadSourceFacts {
  /** Projects deeper than init looks, with the packs that would read each. */
  deeper: Array<{ directory: string; packs: string[] }>;
  formats: FormatCount[];
  /** Folders suss couldn't list, by where they are. A read that covers one reports it itself. */
  refused: Array<{ directory: string; message: string }>;
}

/** `owners` are folders that count the files in unread formats under them, as `foldersBelow` takes them. */
export async function unreadSourceFacts(
  root: string,
  covered: CoveredBy,
  owners?: ReadonlySet<string>,
): Promise<UnreadSourceFacts> {
  const walked = foldersBelow(root, owners);
  const looked = foldersInitLooksAt(root);
  const deeper: UnreadSourceFacts["deeper"] = [];
  for (const directory of walked.projects.filter((one) => !looked.has(one))) {
    const packs = await packsThatWouldRead(root, directory, covered);
    if (packs.length > 0) {
      deeper.push({ directory, packs });
    }
  }
  const refused = walked.refused
    .map(({ file, message }) => ({
      directory: pathInProject(file, root),
      message,
    }))
    .filter(
      ({ directory }) =>
        !LANGUAGES.some((language) => covered(directory, language)),
    );
  return { deeper, formats: walked.formats, refused };
}

export async function unreadSourceUnder(
  root: string,
  targets: readonly InitTarget[],
): Promise<UnreadSource[]> {
  const facts = await unreadSourceFacts(root, coveredByTargets(targets));
  const reasons = new Map<string, string[]>();
  const add = (directory: string, reason: string): void => {
    reasons.set(directory, [...(reasons.get(directory) ?? []), reason]);
  };

  for (const { directory, packs } of facts.deeper) {
    add(
      directory,
      `init does not look for projects this deep, and ${packs.join(", ")} would read it; run \`suss init ${directory}\``,
    );
  }

  for (const { directory, message } of facts.refused) {
    add(directory, `this folder couldn't be opened: ${message}`);
  }

  for (const { directory, format, count } of facts.formats) {
    const name = UNREAD_FORMATS[format] as { one: string; many: string };
    add(
      directory,
      `${count} ${count === 1 ? name.one : name.many}, a format suss does not read`,
    );
  }

  return [...reasons]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([directory, said]) => ({ directory, reasons: said }));
}

/**
 * The packs init would run on a folder it did not look at, in each
 * language the folder has a manifest and source for that no read
 * covers.
 */
async function packsThatWouldRead(
  root: string,
  directory: string,
  covered: CoveredBy,
): Promise<string[]> {
  const full = path.join(root, directory);
  const languages = LANGUAGES.filter(
    (language) =>
      hasManifest(full, language) &&
      !covered(directory, language) &&
      hasProjectSource(full, language),
  );
  if (languages.length === 0) {
    return [];
  }

  const report = await inspectProject(full);
  return declaredPacks(report)
    .filter(
      (suggestion) =>
        suggestion.kind !== "contract" &&
        languages.includes(languageOf(suggestion)),
    )
    .map((suggestion) => suggestion.name);
}

/**
 * A folder is covered in a language when init reports on that folder
 * itself, whose own lines say what happens to it, or when a project at
 * or above it has an extract in that language.
 */
export function coveredByTargets(targets: readonly InitTarget[]): CoveredBy {
  return (directory, language) =>
    targets.some(
      (target) =>
        target.directory === directory ||
        (isSameOrUnder(directory, target.directory) &&
          readCommands(target.report, target.directory).some(
            (command) => command.language === language && !command.effectsOnly,
          )),
    );
}

/** The folders below the root that init inspects as projects of their own. */
function foldersInitLooksAt(root: string): Set<string> {
  return new Set(
    LANGUAGES.flatMap((language) => manifestsBelow(root, language)).map(
      (manifest) => path.dirname(manifest),
    ),
  );
}
