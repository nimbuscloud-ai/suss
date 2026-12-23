import path from "node:path";

import { linkLeadingOut } from "@suss/extractor";

/**
 * What to print when suss can't write `file`, given relative to `root`,
 * because the file or one of its folders is a link that leads out of the
 * repository. Null when suss can write it.
 */
export function whyLeftAlone(root: string, file: string): string | null {
  const shown = path.normalize(file);
  const link = linkLeadingOut(root, shown.split(path.sep));
  if (link === null) {
    return null;
  }

  const at = path.relative(root, link);
  return `Left ${shown} alone, because ${at === shown ? "it" : at} is a link that leads out of the repository.`;
}
