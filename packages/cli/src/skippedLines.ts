/** What a read prints about the files and folders it went on without. */

import { pathInProject } from "@suss/behavioral-ir/files";

import { feedbackFor } from "./feedback/feedbackFor.js";

import type { SkippedFile } from "@suss/extractor";

/** One line for the folders suss couldn't list, one for the files it couldn't open, and one for the files it threw an error on, with the offer a crash ends with. */
export function formatSkippedFiles(
  skipped: readonly SkippedFile[],
  projectRoot: string,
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
    const more = ofCause.length - 1;
    const others =
      more === 0 ? "" : ` and ${more} more ${noun}${more === 1 ? "" : "s"}`;
    return `Skipped ${noun === "folder" ? "the folder " : ""}${at}${others} because ${why(ofCause.length)}: ${first.message}\n`;
  };
  const refused = (count: number): string =>
    `${count === 1 ? "it" : "they"} couldn't be opened`;

  const threw = lineFor("threw", "file", () => "of a bug in suss");
  return [
    lineFor("notListed", "folder", refused),
    lineFor("notOpened", "file", refused),
    threw,
    threw === "" ? "" : `${feedbackFor("crash").offer}\n`,
  ].join("");
}
