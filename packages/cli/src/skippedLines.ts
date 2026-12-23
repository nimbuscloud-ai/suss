/** What a read prints about the files, folders and functions it went on without. */

import { pathInProject } from "@suss/behavioral-ir/files";

import { feedbackFor } from "./feedback/feedbackFor.js";

import type { SkippedFile, UnreadFunction } from "@suss/extractor";

/**
 * One line for the folders suss couldn't list, one for the files it
 * couldn't open, one for the files it threw an error on and one for the
 * functions it threw on. An error suss threw ends with the offer a crash
 * ends with.
 */
export function formatSkippedFiles(
  skipped: readonly SkippedFile[],
  projectRoot: string,
  functions: readonly UnreadFunction[] = [],
): string {
  const lineFor = (
    cause: SkippedFile["cause"],
    noun: "file" | "folder",
    why: (count: number) => string,
  ): string => {
    const ofCause = skipped.filter((one) => one.cause === cause);
    const [first] = ofCause;
    if (first === undefined) {
      return "";
    }

    const at = pathInProject(first.file, projectRoot);
    return `Skipped ${noun === "folder" ? "the folder " : ""}${at}${andMore(ofCause.length, noun)} because ${why(ofCause.length)}: ${first.message}\n`;
  };
  const refused = (count: number): string =>
    `${count === 1 ? "it" : "they"} couldn't be opened`;

  const threw = [
    lineFor("threw", "file", () => "of a bug in suss"),
    functionsLine(functions, projectRoot),
  ].join("");
  return [
    lineFor("notListed", "folder", refused),
    lineFor("notOpened", "file", refused),
    threw,
    threw === "" ? "" : `${feedbackFor("crash").offer}\n`,
  ].join("");
}

function functionsLine(
  functions: readonly UnreadFunction[],
  projectRoot: string,
): string {
  const [first] = functions;
  if (first === undefined) {
    return "";
  }

  const at = `${pathInProject(first.file, projectRoot)}:${first.line}`;
  return `Read only part of ${first.name} (${at})${andMore(functions.length, "function")} because of a bug in suss: ${first.message}\n`;
}

/** How many there are after the first one, for a line that gives the first one. */
function andMore(count: number, noun: string): string {
  const more = count - 1;
  return more === 0 ? "" : ` and ${more} more ${noun}${more === 1 ? "" : "s"}`;
}
