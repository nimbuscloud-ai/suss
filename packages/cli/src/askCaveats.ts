/**
 * Warnings printed under an answer to `suss ask`. Most are one line per
 * unit that recorded a gap, in a compiler's `warning: file:line` format,
 * so the reader can jump to the place where the answer may be incomplete.
 * The full gap records appear only in --json output.
 */

import { unreadClause } from "@suss/behavioral-ir";

import type { BehavioralSummary, Gap, UnreadRecord } from "@suss/behavioral-ir";

const MOST_WARNINGS = 8;

const phraseOf: Record<Gap["type"], (gap: Gap) => string> = {
  unfollowedCall: (gap) =>
    gap.callee !== undefined
      ? `unfollowed call to ${gap.callee}`
      : "an unfollowed call",
  unreadOutcome: () => "an outcome this run did not read",
  unhandledCase: () => "an unhandled case",
};

function warningLine(summary: BehavioralSummary): string {
  const phrases = [
    ...new Set(summary.gaps.map((gap) => phraseOf[gap.type](gap))),
  ];
  const where = `${summary.location.file}:${summary.location.range.start}`;
  return `warning: ${where} ${summary.identity.name}: ${phrases.join(", ")}`;
}

export function gapCaveats(
  summaries: ReadonlyArray<BehavioralSummary>,
): string[] {
  const withGaps = [...new Set(summaries)].filter(
    (summary) => summary.gaps.length > 0,
  );
  if (withGaps.length === 0) {
    return [];
  }

  const lines = withGaps.map(warningLine);
  if (lines.length <= MOST_WARNINGS) {
    return lines;
  }
  const hidden = lines.length - MOST_WARNINGS;
  return [
    ...lines.slice(0, MOST_WARNINGS),
    `warning: ${hidden} more unit${hidden === 1 ? "" : "s"} record gaps. Run with --json to see every gap.`,
  ];
}

/**
 * Says which tests weren't read, under an answer that lists what uses the
 * subject, since a test that uses it isn't in the list. `languages` has
 * the ones that could use it, and null means any of them could.
 */
export function unreadTestCaveats(
  subject: string,
  unread: UnreadRecord,
  languages: ReadonlySet<string> | null,
): string[] {
  return unread
    .filter(
      (part) =>
        part.kind === "testFilesNotRead" &&
        (languages === null ||
          part.language === undefined ||
          languages.has(part.language)),
    )
    .map(
      (part) =>
        `${unreadClause(part)}. A test that uses ${subject} isn't listed here.`,
    );
}
