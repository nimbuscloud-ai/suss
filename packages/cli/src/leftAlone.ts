import fs from "node:fs";
import path from "node:path";

import { linkOutOnTheWayTo, obstacleOnTheWay } from "@suss/extractor";

import { shownPath } from "./shownPath.js";

/**
 * What to print when suss can't write `file`, given relative to `root`,
 * because the file or one of its folders is a link that leads out of the
 * repository, or because one of its folders can't be opened. Null when
 * suss can write it.
 */
export function whyLeftAlone(root: string, file: string): string | null {
  const shown = path.normalize(file);
  const obstacle = obstacleOnTheWay(root, shown.split(path.sep));
  return obstacle === null
    ? null
    : leftAlone(shown, path.relative(root, obstacle.at) || root, obstacle.why);
}

/**
 * The same for a draft, which a flag can put anywhere. Each link on the way
 * counts for the repository it's in, so a folder in another repository is
 * fine when the path goes there without one.
 */
export function whyDraftLeftAlone(file: string): string | null {
  const obstacle = linkOutOnTheWayTo(file);
  return obstacle === null
    ? null
    : leftAlone(
        shownPath(path.resolve(file)),
        shownPath(obstacle.at),
        obstacle.why,
      );
}

function leftAlone(file: string, at: string, why: string): string {
  return `Left ${file} alone, because ${at === file ? "it" : at} ${why}.`;
}

/** Writes drafts into `dir`, after saying on stderr which ones it leaves alone, and returns how many it wrote. */
export function writeDrafts(
  dir: string,
  drafts: readonly { file: string; yaml: string }[],
): number {
  const allowed = drafts.filter(
    (draft) => !saysLeftAlone(path.join(dir, draft.file)),
  );
  for (const draft of allowed) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, draft.file), draft.yaml);
  }
  return allowed.length;
}

/** Whether suss can't write this draft, after saying why on stderr. */
export function saysLeftAlone(file: string): boolean {
  const why = whyDraftLeftAlone(file);
  if (why !== null) {
    process.stderr.write(`${why}\n`);
  }
  return why !== null;
}
