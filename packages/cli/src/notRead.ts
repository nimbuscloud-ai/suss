/**
 * The "Not read" block `check` prints before its run findings: one line
 * per part of the run that was not read, from the notes the reads wrote.
 * Two parts that word the same share a line.
 *
 * A line can say how many findings are low confidence because of it.
 * The count is of distinct findings, since one finding can be marked by
 * more than one part on the same line.
 */

import { isUnreadShown, unreadLine } from "@suss/behavioral-ir";

import type { UnreadPart, UnreadRecord } from "@suss/behavioral-ir";

/** The identities of the findings a part marked low confidence. */
export type MarkedBy = (part: UnreadPart) => readonly string[];

export interface NotReadLine {
  line: string;
  parts: UnreadPart[];
  /** How many distinct findings the line's parts marked low confidence. */
  markedLow: number;
}

const NOTHING_MARKED: MarkedBy = () => [];

export function notReadLines(
  record: UnreadRecord,
  markedBy: MarkedBy = NOTHING_MARKED,
): NotReadLine[] {
  const byLine = new Map<string, UnreadPart[]>();
  for (const part of record.filter(isUnreadShown)) {
    const line = unreadLine(part);
    byLine.set(line, [...(byLine.get(line) ?? []), part]);
  }
  return [...byLine].map(([line, parts]) => ({
    line,
    parts,
    markedLow: new Set(parts.flatMap(markedBy)).size,
  }));
}

export function renderNotRead(lines: readonly NotReadLine[]): string {
  if (lines.length === 0) {
    return "";
  }
  const shown = lines.map(
    ({ line, parts, markedLow }) =>
      `  ${line}${lowLine(markedLow, parts.length)}`,
  );
  return `\nNot read (${lines.length}):\n${shown.join("\n")}\n`;
}

/** How many findings are low confidence because of the line's parts, or nothing when none are. */
function lowLine(count: number, parts: number): string {
  if (count === 0) {
    return "";
  }
  const findings = count === 1 ? "1 finding is" : `${count} findings are`;
  return ` ${findings} low confidence because of ${parts === 1 ? "it" : "them"}.`;
}
