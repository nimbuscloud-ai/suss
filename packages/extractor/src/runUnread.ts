/**
 * What a run could not read that only its walk of the files can tell:
 * files whose exports could not be followed, pack hooks that threw, and
 * registration helpers no call matched. The cache keeps it with the
 * entry, so a run served from the cache reports it again.
 */

import type { PackFailure, PackTally } from "./extractionReport.js";

/** Every path is absolute. */
export interface RunUnread {
  filesWithUnreadableExports: string[];
  failures: Array<PackFailure & { pack: string }>;
  helpersUnmatched: Array<{ pack: string; helper: string }>;
}

export const NOTHING_UNREAD: RunUnread = {
  filesWithUnreadableExports: [],
  failures: [],
  helpersUnmatched: [],
};

/**
 * What the run could not read, from each pack's tally and what the
 * adapter kept beside them. A hook that throws at one node can be run
 * there more than once, and it is listed once. The lists come out in an
 * order that does not depend on which files the run walked first.
 */
export function runUnreadOf(args: {
  tallies: ReadonlyMap<string, PackTally>;
  filesWithUnreadableExports?: readonly string[];
  helpersUnmatched?: readonly { pack: string; helper: string }[];
}): RunUnread {
  return {
    filesWithUnreadableExports: distinctInOrder(
      args.filesWithUnreadableExports ?? [],
      (file) => file,
    ),
    failures: distinctInOrder(
      [...args.tallies].flatMap(([pack, tally]) =>
        tally.failures.map((failure) => ({ pack, ...failure })),
      ),
      ({ file, line, pack, hook, message }) =>
        JSON.stringify([
          file,
          String(line ?? 0).padStart(8, "0"),
          pack,
          hook,
          message,
        ]),
    ),
    helpersUnmatched: distinctInOrder(
      args.helpersUnmatched ?? [],
      ({ pack, helper }) => JSON.stringify([pack, helper]),
    ),
  };
}

/**
 * The files a partial run reads again although nothing in them changed.
 * A hook that threw on a file left its summaries short, and reading it
 * again is what finds out whether the hook still throws.
 */
export function filesToReadAgain(unread: RunUnread): Set<string> {
  return new Set([
    ...unread.filesWithUnreadableExports,
    ...unread.failures.map((failure) => failure.file),
  ]);
}

function distinctInOrder<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): T[] {
  const byKey = new Map(items.map((item) => [keyOf(item), item]));
  return [...byKey]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, item]) => item);
}
