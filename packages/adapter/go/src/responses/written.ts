/**
 * Which status a response sends, given what its path did before it. A
 * helper is read without its caller, so a status can be left open here
 * and filled in at the call.
 */

import { openText, openValueIn } from "../builders.js";
import { factSourceOf } from "../factSource.js";
import {
  bareTerminal,
  bodyOfValue,
  statusDoubtOf,
  statusOfValue,
  terminalOf,
  writtenStatusRule,
} from "../terminals.js";
import { isSent, isStatus, resolvedIn, valueByCaller } from "./state.js";

import type { RawTerminal, TerminalPattern } from "@suss/extractor";
import type { OpenValue, SentValue } from "../builders.js";
import type { GoRun } from "../paths/bodyPaths.js";
import type {
  GoResponsePatterns,
  GoResponseScope,
  GoTerminalCall,
  StatusCode,
  WrittenStatus,
  WrittenStatusRule,
} from "../terminals.js";
import type { Followed, Mark, PathState, StatusMark } from "./state.js";

/** The response of a path whose status write already sent it, or null for a path without one. */
export function sentTerminal(marks: readonly Mark[]): RawTerminal | null {
  const sent = marks.find(isSent);
  if (sent === undefined) {
    return null;
  }
  const { status, doubt } = writtenOnPath(marks, {
    keeps: "first",
    otherwise: null,
    onlySent: true,
  });
  return {
    ...bareTerminal("response", sent.at),
    statusCode: status,
    ...(doubt === undefined ? {} : { statusDoubt: doubt }),
  };
}

/** The status the path's earlier writes give a terminal of the pattern whose own status is `own`, or null when none can change it. */
export function writtenFor(
  pattern: TerminalPattern,
  own: StatusCode,
  marks: readonly Mark[],
  patterns: GoResponsePatterns,
): WrittenStatus | null {
  const rule = writtenStatusRule(pattern, own, patterns);
  if (rule === null) {
    return null;
  }
  const written = writtenOnPath(marks, rule);
  return rule.keeps === "last" && marks.some(countsFor(rule))
    ? written
    : { ...written, status: orEarlier(rule, written.status) };
}

/** Whether a mark is a status the rule can keep. */
export function countsFor({
  onlySent,
}: WrittenStatusRule): (mark: Mark) => mark is StatusMark {
  return onlySent ? isSent : isStatus;
}

/** A status that gives way to one written before the function was called. */
function orEarlier(rule: WrittenStatusRule, otherwise: StatusCode): StatusCode {
  const { keeps, onlySent } = rule;
  const open: OpenValue = { kind: "earlier", keeps, onlySent, otherwise };
  return { type: "dynamic", sourceText: openText(open) };
}

/**
 * The status set by the write the library keeps, or the rule's own where
 * the path wrote none. A hand-off to code suss didn't read puts that
 * status in doubt where a status the code set would be the one sent:
 * before the kept write when the library keeps the first, after it when
 * it keeps the last, and anywhere when the path wrote none. A terminal's
 * own status is not in doubt for a hand-off alone.
 */
export function writtenOnPath(
  marks: readonly Mark[],
  rule: WrittenStatusRule,
): WrittenStatus {
  const counts = countsFor(rule);
  const writes = marks.flatMap((mark, index) =>
    counts(mark) ? [{ mark, index }] : [],
  );
  const kept = rule.keeps === "first" ? writes[0] : writes.at(-1);
  if (kept === undefined && rule.onlySent) {
    return { status: rule.otherwise };
  }
  const status = kept === undefined ? rule.otherwise : kept.mark[rule.keeps];
  const outranksKept = (index: number) =>
    kept === undefined ||
    (rule.keeps === "first" ? index < kept.index : index > kept.index);
  const handed = marks.find(
    (mark, index) => mark.kind === "unread" && outranksKept(index),
  );
  return handed?.kind === "unread"
    ? { status, doubt: statusDoubtOf(handed.call) }
    : { status };
}

export type EarlierStatus = Extract<OpenValue, { kind: "earlier" }>;

/** How an open status or body is filled in. */
export interface Fill {
  readonly run: GoRun;
  readonly value: (open: SentValue) => SentValue;
  readonly earlier: (open: EarlierStatus) => StatusCode;
}

export function filledStatus(status: StatusCode, fill: Fill): StatusCode {
  const open = openStatusIn(status);
  if (open === null) {
    return status;
  }
  return open.kind === "earlier"
    ? fill.earlier(open)
    : statusOfValue(fill.value(open), fill.run);
}

export function openStatusIn(status: StatusCode): OpenValue | null {
  return status?.type === "dynamic" ? openValueIn(status.sourceText) : null;
}

export function filledTerminal(terminal: RawTerminal, fill: Fill): RawTerminal {
  const { body } = terminal;
  const open = openValueIn(body?.typeText);
  return {
    ...terminal,
    statusCode: filledStatus(terminal.statusCode, fill),
    body:
      open === null
        ? body
        : bodyOfValue(fill.value(open), factSourceOf(fill.run.db)),
  };
}

/** Fills in what a function left open from the fields its own builders have at a point of a path. */
export function fillOn(state: PathState, run: GoRun): Fill {
  const fill: Fill = {
    run,
    value: (open) => resolvedIn(open, state.fields),
    earlier: (open) => orEarlier(open, filledStatus(open.otherwise, fill)),
  };
  return fill;
}

/** Fills in what a called function left open, from what its caller passed and had done by then. */
export function fillAtCall(
  followed: Followed,
  before: PathState,
  run: GoRun,
): Fill {
  const fill: Fill = {
    run,
    value: (open) => valueByCaller(open, followed, before.fields),
    earlier: (open) =>
      before.marks.some(countsFor(open))
        ? writtenOnPath(before.marks, open).status
        : orEarlier(open, filledStatus(open.otherwise, fill)),
  };
  return fill;
}

/** The terminal with nothing left open, since a handler's caller is outside the run. A doubt only says something about a number. */
export function settledTerminal(
  terminal: RawTerminal,
  run: GoRun,
): RawTerminal {
  const fill: Fill = {
    run,
    value: (open) =>
      open.kind === "field" || open.kind === "parameter"
        ? { kind: "unsettled", text: open.text }
        : open,
    earlier: ({ otherwise }) => filledStatus(otherwise, fill),
  };
  const { statusDoubt, ...settled } = filledTerminal(terminal, fill);
  return statusDoubt === undefined || settled.statusCode?.type !== "literal"
    ? settled
    : { ...settled, statusDoubt };
}

export function terminalOn(
  state: PathState,
  sends: GoTerminalCall,
  { run, patterns }: GoResponseScope,
): RawTerminal {
  const { pattern, status } = sends;
  const written = writtenFor(pattern, status, state.marks, patterns);
  return filledTerminal(
    terminalOf(pattern, sends.call, sends, written),
    fillOn(state, run),
  );
}
