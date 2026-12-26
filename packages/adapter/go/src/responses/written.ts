/**
 * Which status a response sends, given what its path did before it. A
 * helper is read without its caller, so a status can be left open here
 * and filled in at the call.
 */

import { factSourceOf } from "../factSource.js";
import {
  bareTerminal,
  bodyOfValue,
  handedOnTerminal,
  statusDoubtOf,
  statusOfValue,
  terminalOf,
  writtenStatusRule,
} from "../terminals.js";
import { hasSent, isSent, isStatus, readAt, valueByCaller } from "./state.js";
import { openText, openValueIn } from "./values.js";

import type { RawTerminal, TerminalPattern } from "@suss/extractor";
import type { GoRun } from "../paths/bodyPaths.js";
import type {
  GoResponseScope,
  GoTerminalCall,
  StatusCode,
  WrittenStatus,
  WrittenStatusRule,
} from "../terminals.js";
import type {
  Followed,
  Mark,
  PathState,
  StatusMark,
  UnreadMark,
} from "./state.js";
import type { OpenValue, SentValue } from "./values.js";

/** The response of a path whose status write already sent it, or null for a path without one. */
export function sentTerminal(marks: readonly Mark[]): RawTerminal | null {
  const sent = marks.find(isSent);
  if (sent === undefined) {
    return null;
  }
  const { status, doubt } = keptStatus(marks, {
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

/** The status the path's earlier writes leave a terminal of the pattern whose own status is `own`. */
export function writtenFor(
  pattern: TerminalPattern,
  own: StatusCode,
  marks: readonly Mark[],
): WrittenStatus {
  return keptStatus(marks, writtenStatusRule(pattern, own));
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
 * The status the rule keeps out of the ones the path wrote, or the rule's
 * own where it wrote none. Whoever called the function may have written
 * one before it, which counts unless the library keeps the last.
 */
function keptStatus(
  marks: readonly Mark[],
  rule: WrittenStatusRule,
): WrittenStatus {
  const written = writtenOnPath(marks, rule);
  const isLast = rule.keeps === "last" && marks.some(countsFor(rule));
  return isLast
    ? written
    : { ...written, status: orEarlier(rule, written.status) };
}

/**
 * The status the path itself wrote, or the rule's own where it wrote
 * none. Code suss didn't read puts it in doubt wherever a status that code
 * set would be the one sent: before the kept write when the library keeps
 * the first, after it when it keeps the last, and anywhere when the path
 * wrote none.
 */
export function writtenOnPath(
  marks: readonly Mark[],
  rule: WrittenStatusRule,
): WrittenStatus {
  if (!rule.onlySent && marks.some(isSent)) {
    return writtenOnPath(marks, {
      keeps: "first",
      otherwise: rule.otherwise,
      onlySent: true,
    });
  }
  const counts = countsFor(rule);
  const writes = marks.flatMap((mark, index) =>
    counts(mark) ? [{ mark, index }] : [],
  );
  const kept = rule.keeps === "first" ? writes[0] : writes.at(-1);
  const status = kept === undefined ? rule.otherwise : kept.mark[rule.keeps];
  const outranksKept = (index: number) =>
    kept === undefined ||
    (rule.keeps === "first" ? index < kept.index : index > kept.index);
  const unread = marks.find(
    (mark, index): mark is UnreadMark =>
      mark.kind === "unread" && outranksKept(index),
  );
  return unread === undefined ? { status } : { status, doubt: doubtOf(unread) };
}

function doubtOf({ call, why }: UnreadMark): string {
  return why ?? statusDoubtOf(call);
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

function filledBody(
  body: RawTerminal["body"],
  { run, value }: Fill,
): RawTerminal["body"] {
  const open = openValueIn(body?.typeText);
  return open === null ? body : bodyOfValue(value(open), factSourceOf(run.db));
}

export function filledTerminal(terminal: RawTerminal, fill: Fill): RawTerminal {
  return {
    ...terminal,
    statusCode: filledStatus(terminal.statusCode, fill),
    body: filledBody(terminal.body, fill),
  };
}

/** Fills in what a function left open from the fields its own builders have at a point of a path. */
export function fillOn(state: PathState, scope: GoResponseScope): Fill {
  const fill: Fill = {
    run: scope.run,
    value: (open) => readAt(open, state.fields, scope),
    earlier: (open) => orEarlier(open, filledStatus(open.otherwise, fill)),
  };
  return fill;
}

/** Fills in what a called function left open, from what its caller, read in `scope`, passed and had done by then. */
export function fillAtCall(
  followed: Followed,
  before: PathState,
  scope: GoResponseScope,
): Fill {
  const fill: Fill = {
    run: scope.run,
    value: (open) => valueByCaller(open, followed, before.fields, scope),
    earlier: (open) => {
      const otherwise = filledStatus(open.otherwise, fill);
      return keptStatus(before.marks, { ...open, otherwise }).status;
    },
  };
  return fill;
}

/** A terminal the functions that call this one can still change. */
export interface OpenTerminal extends RawTerminal {
  /** Set for an error on its way back to the framework, which the calls a function deferred run ahead of. */
  readonly isError?: true;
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
  const filled: OpenTerminal = filledTerminal(terminal, fill);
  const { statusDoubt, isError: _wasError, ...settled } = filled;
  return statusDoubt === undefined || settled.statusCode?.type !== "literal"
    ? settled
    : { ...settled, statusDoubt };
}

/** What a terminal sends on a path. Its own status is read now, and one the path wrote was read when it was written. */
export function terminalOn(
  state: PathState,
  { pattern, call, status, body, isError }: GoTerminalCall,
  scope: GoResponseScope,
): OpenTerminal {
  if (pattern.kind === "delegate") {
    return sentTerminal(state.marks) ?? handedOnTerminal(call);
  }
  const fill = fillOn(state, scope);
  const written = writtenFor(pattern, filledStatus(status, fill), state.marks);
  const terminal = terminalOf(pattern, call, filledBody(body, fill), written);
  return isError === true && !hasSent(state.marks)
    ? { ...terminal, isError }
    : terminal;
}
