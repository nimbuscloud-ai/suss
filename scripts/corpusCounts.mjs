/**
 * corpusCounts.mjs: how a target's counts differ from the recorded ones.
 *
 * The Corpus run is red for a rise and for a drop. A rise waits for
 * somebody to read what was added and record it. A drop is a regression,
 * so the release has to tell the two apart, and it reads them from the
 * file the run uploads.
 */

/** The file with the changes, in the artifact the workflow calls `corpus-counts`. */
export const COUNTS_FILE = "corpus-counts.json";

const WHAT_TO_DO = {
  rose: "Read what was added, then record it with --update.",
  dropped: "suss lost something it used to read.",
};

/** Each way `measured` differs from `recorded`, as a kind and a line to print. */
export function changesFrom(name, recorded, measured) {
  if (recorded.pin !== measured.pin) {
    const [from, to] = [recorded.pin, measured.pin].map((p) => p.slice(0, 12));
    return [
      {
        change: "repinned",
        message: `${name}: the baseline was recorded at pin ${from} and the registry now pins ${to}. Re-record with --update.`,
      },
    ];
  }
  return ["summaries", "boundaries"].flatMap((field) => {
    const [from, to] = [recorded[field], measured[field]];
    if (from === to) {
      return [];
    }
    const change = to > from ? "rose" : "dropped";
    return [
      {
        change,
        message: `${name}: ${field} ${change} from ${from} to ${to} on pinned code. ${WHAT_TO_DO[change]}`,
      },
    ];
  });
}
