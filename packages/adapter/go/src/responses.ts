/**
 * What a Go handler responds with, one branch per path through its body.
 * A call a pack's terminal pattern matches ends a path with the response
 * it sends, and a path that already sent one sends nothing more. A call
 * that passes the response object, or a builder with it in a field, to a
 * function of the run is followed into it, up to eight calls deep. A
 * call that hands either one to code suss can't follow leaves a path
 * that then returns with a response suss didn't read.
 *
 * A function is read without its caller. A status it takes from a
 * parameter, or from a builder it was given, stays open until the call
 * fills it in. DESIGN.md says how each case is read.
 */

import { factSourceOf } from "./factSource.js";
import { bodyReadingIn } from "./paths/bodyPaths.js";
import { readBody } from "./responses/body.js";
import { withoutCopies } from "./responses/conditions.js";
import { newTrail } from "./responses/helperReads.js";
import { followingScope } from "./responses/helpers.js";
import { errorsSentByUnit } from "./responses/passedOn.js";
import { firstUnread, hasSent } from "./responses/state.js";
import {
  sentTerminal,
  settledTerminal,
  writtenFor,
} from "./responses/written.js";
import {
  addressKey,
  endingPattern,
  statusWritePatternsOf,
  terminalOf,
  unitObjects,
  unreadSendTerminal,
} from "./terminals.js";

import type { RawBranch, RawParameter, RawTerminal } from "@suss/extractor";
import type { GoNode } from "./parser.js";
import type { GoRun } from "./paths/bodyPaths.js";
import type { Ending } from "./responses/state.js";
import type { GoResponsePatterns } from "./terminals.js";

/** What the response reader needs of the unit a route serves. */
export interface GoResponseReading {
  readonly run: GoRun;
  /** The file the handler is written in. */
  readonly file: string;
  readonly patterns: GoResponsePatterns;
  /** The handler's parameters, with the roles its route gave them. */
  readonly parameters: readonly RawParameter[];
}

export interface GoResponses {
  readonly branches: RawBranch[];
  /**
   * Returns on paths that sent nothing, when the pack declares no
   * terminal for a return. A summary counts them, so a handler the pack
   * can't describe doesn't look like one that sends nothing.
   */
  readonly unmatchedReturns: number;
}

/** One branch per path through the handler, or null when the run didn't read its file. */
export function goResponseBranches(
  fn: GoNode,
  reading: GoResponseReading,
): GoResponses | null {
  const { run, file, patterns, parameters } = reading;
  const body = bodyReadingIn(run, file);
  if (body === null || body.functionsOf === undefined) {
    return null;
  }
  const scope = followingScope(
    {
      run,
      fn,
      file,
      names: body.names,
      source: factSourceOf(run.db),
      functionsOf: body.functionsOf,
      patterns,
      given: unitObjects(fn, file, parameters, addressesOf(patterns)),
      passed: new Map(),
      errorsSent: errorsSentByUnit(fn),
    },
    newTrail(),
  );
  const read = readBody(scope);
  let unmatchedReturns = 0;
  const returned = read.returned.flatMap(({ branch, ending }): RawBranch[] => {
    const terminal = unitEnding(ending, patterns);
    if (terminal === null) {
      unmatchedReturns += ending.statement === null ? 0 : 1;
      return [];
    }
    return [{ ...branch, terminal, location: terminal.location }];
  });
  const branches = [...read.ended, ...returned].map((branch) => ({
    ...branch,
    terminal: settledTerminal(branch.terminal, run),
  }));
  return { branches: withoutCopies(branches), unmatchedReturns };
}

/** The addresses a pack's patterns find the response object at. */
function addressesOf(patterns: GoResponsePatterns): Set<string> {
  const addresses = [
    ...patterns.terminals.map((pattern) => pattern.match),
    ...statusWritePatternsOf(patterns),
  ].flatMap((addressed) =>
    "parameterPosition" in addressed || "parameterRole" in addressed
      ? [addressKey(addressed)]
      : [],
  );
  return new Set(addresses.flatMap((one) => (one === null ? [] : [one])));
}

/** What the unit sends where a path ends without a terminal, or null when the pack reads nothing there. */
function unitEnding(
  ending: Ending,
  patterns: GoResponsePatterns,
): RawTerminal | null {
  const { marks } = ending.state;
  const pattern = endingPattern(
    ending.statement === null ? "functionFallthrough" : "returnStatement",
    patterns,
  );
  const sent = pattern === null ? sentTerminal(marks) : null;
  if (sent !== null) {
    return sent;
  }
  const unread = firstUnread(marks);
  if (unread !== null && !hasSent(marks)) {
    return unreadSendTerminal(ending.at, unread);
  }
  return pattern === null
    ? null
    : terminalOf(pattern, ending.at, null, writtenFor(pattern, null, marks));
}
