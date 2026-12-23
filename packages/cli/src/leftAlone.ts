import path from "node:path";

import { obstacleOnTheWay } from "@suss/extractor";

/**
 * What to print when suss can't write `file`, given relative to `root`,
 * because the file or one of its folders is a link that leads out of the
 * repository, or because one of its folders can't be opened. Null when
 * suss can write it.
 */
export function whyLeftAlone(root: string, file: string): string | null {
  const shown = path.normalize(file);
  const obstacle = obstacleOnTheWay(root, shown.split(path.sep));
  if (obstacle === null) {
    return null;
  }

  const at = path.relative(root, obstacle.at) || root;
  return `Left ${shown} alone, because ${at === shown ? "it" : at} ${obstacle.why}.`;
}
