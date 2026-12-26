/**
 * What a Go handler responds with, one branch per path through its body.
 * A call a pack's terminal pattern matches ends a path with the response
 * it sends, and a path that already sent one sends nothing more. A call
 * of the next handler ends one that hands the request on. A call that
 * passes the response object, or a builder with it in a field, to a
 * function of the run is followed into it, up to eight calls deep. Code
 * suss can't follow leaves a path with a response suss didn't read.
 *
 * A function is read without its caller. A status it takes from a
 * parameter, or from a builder it was given, stays open until the call
 * fills it in. DESIGN.md says how each case is read.
 */

import { heldAt, joined, receiverIn } from "./builders.js";
import { factSourceOf } from "./factSource.js";
import { receiverTypeName } from "./facts/items.js";
import { isWithin } from "./handlerReads.js";
import { bodyReadingIn } from "./paths/bodyPaths.js";
import { goExitsOf } from "./paths/exits.js";
import { readBody } from "./responses/body.js";
import { onePerOutcome, withoutCopies } from "./responses/conditions.js";
import { receiverNameOf } from "./responses/handing.js";
import { newTrail } from "./responses/helperReads.js";
import { followingScope } from "./responses/helpers.js";
import { errorsSentByUnit } from "./responses/passedOn.js";
import { firstUnread, hasSent, hasStopped } from "./responses/state.js";
import {
  sentTerminal,
  settledTerminal,
  writtenFor,
} from "./responses/written.js";
import {
  addressKey,
  addressOfMethod,
  bareTerminal,
  endingPattern,
  parameterKey,
  parameterSlots,
  statusWritePatternsOf,
  statusWriteRulesOf,
  terminalOf,
  unitObjects,
  unreadSendTerminal,
} from "./terminals.js";

import type {
  ParameterAddress,
  RawBranch,
  RawCondition,
  RawParameter,
  RawTerminal,
  TerminalPattern,
} from "@suss/extractor";
import type { Held } from "./builders.js";
import type { GoNode } from "./parser.js";
import type { GoRun } from "./paths/bodyPaths.js";
import type { Ending, FollowingScope, ScopeToRead } from "./responses/state.js";
import type {
  GoResponsePatterns,
  GoStatusWritePattern,
  ResponseAddresses,
} from "./terminals.js";
import type { NextParameter } from "./wrappers.js";

/** What the response reader needs of the unit a route serves. */
export interface GoResponseReading {
  readonly run: GoRun;
  /** The file the handler is written in. */
  readonly file: string;
  readonly patterns: GoResponsePatterns;
  /** The handler's parameters, with the roles its route gave them. */
  readonly parameters: readonly RawParameter[];
  /** For middleware, the parameter it is handed the next handler in. A path that calls that handler hands the request on. */
  readonly next?: NextParameter | null;
  /** Set for middleware that is a handler itself, which hands the request on by returning when the pack lists what stops the chain. */
  readonly isListed?: boolean;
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
  const { run, file, patterns, parameters, next = null } = reading;
  const around = next === null ? null : middlewareScope(next, reading);
  const objects = unitObjects(fn, file, parameters, addressesOf(patterns));
  const scope = scopeOf(fn, file, reading, {
    given: new Map([...objects, ...receiverGiven(fn, file, around)]),
    errorsSent: errorsSentByUnit(fn),
    ...(around !== null && isWithin(fn, around.fn) ? { outer: around } : {}),
  });
  if (scope === null) {
    return null;
  }
  const read = readBody(scope);
  const handsOn =
    reading.isListed === true && patterns.stopsChain !== undefined;
  const unmatched: (readonly RawCondition[])[] = [];
  const returned: ReturnedBranch[] = [];
  for (const { branch, ending } of read.returned) {
    const terminals = handsOn
      ? listedEndings(ending, patterns)
      : [unitEnding(ending, patterns) ?? []].flat();
    if (terminals.length === 0 && ending.statement !== null) {
      unmatched.push(branch.conditions);
    }
    for (const terminal of terminals) {
      const settled = settledTerminal(terminal, run);
      returned.push({
        branch: { ...branch, terminal: settled, location: settled.location },
        flushedAfterSend: ending.state.flushedAfterSend === true,
      });
    }
  }
  const ended = read.ended.map((branch) => ({
    ...branch,
    terminal: settledTerminal(branch.terminal, run),
  }));
  const others = [...ended.map(({ conditions }) => conditions), ...unmatched];
  return {
    branches: withoutCopies([...ended, ...lateFlushesJoined(returned, others)]),
    unmatchedReturns: unmatched.length,
  };
}

/** A branch for a path that ends in a return, and whether it flushed a response it had already sent. */
interface ReturnedBranch {
  readonly branch: RawBranch;
  readonly flushedAfterSend: boolean;
}

/**
 * The returned branches, with the ones that differ only in a flush after
 * the response was sent made into one. `others` are the conditions of the
 * handler's other paths.
 */
function lateFlushesJoined(
  returned: readonly ReturnedBranch[],
  others: readonly (readonly RawCondition[])[],
): RawBranch[] {
  const keyed = returned.map((one) => ({
    ...one,
    key: outcomeKeyOf(one.branch.terminal),
  }));
  const flushed = new Set(
    keyed.filter((one) => one.flushedAfterSend).map((one) => one.key),
  );
  const rest = keyed
    .filter(({ key }) => !flushed.has(key))
    .map(({ branch }) => branch);
  if (flushed.size === 0) {
    return rest;
  }
  const joined = onePerOutcome(
    keyed
      .filter(({ key }) => flushed.has(key))
      .map(({ branch, key }) => ({
        path: branch,
        conditions: branch.conditions,
        text: key,
      })),
    [...others, ...rest.map(({ conditions }) => conditions)],
  );
  return [
    ...joined.map(([branch, conditions]) => ({
      ...branch,
      conditions,
      isDefault: conditions.length === 0,
    })),
    ...rest,
  ];
}

function outcomeKeyOf(terminal: RawTerminal): string {
  const { statusDoubt, ...sent } = terminal;
  return JSON.stringify([sent, statusDoubt !== undefined]);
}

/** The scope a function is read in when no function of the run calls it, or null when the run didn't read its file. */
function scopeOf(
  fn: GoNode,
  file: string,
  { run, patterns }: GoResponseReading,
  around: Pick<ScopeToRead, "given" | "errorsSent" | "outer">,
): FollowingScope | null {
  const body = bodyReadingIn(run, file);
  if (body === null || body.functionsOf === undefined) {
    return null;
  }
  const scope = {
    run,
    fn,
    file,
    names: body.names,
    source: factSourceOf(run.db),
    functionsOf: body.functionsOf,
    patterns,
    passed: new Map(),
    ...around,
  };
  return followingScope(scope, newTrail());
}

/** The function that is handed the next handler, for what the unit it returns uses of it. */
function middlewareScope(
  { fn, file, position }: NextParameter,
  reading: GoResponseReading,
): FollowingScope | null {
  const key = parameterKey(file, fn, parameterSlots(fn)[position] ?? null);
  const next: Held = { kind: "next", position };
  return key === null
    ? null
    : scopeOf(fn, file, reading, {
        given: new Map([[key, next]]),
        errorsSent: "never",
      });
}

/**
 * What a method's receiver has when middleware returns the struct, as the
 * `ServeHTTP` of `&logger{next: next}` runs with the next handler in
 * `next`. It has nothing suss can use when two returns make a struct each.
 */
function receiverGiven(
  fn: GoNode,
  file: string,
  middleware: FollowingScope | null,
): Map<string, Held> {
  const type = receiverTypeName(fn);
  const key = parameterKey(file, fn, receiverNameOf(fn));
  if (middleware === null || type === null || key === null) {
    return new Map();
  }
  const structs = goExitsOf(middleware.fn, middleware.names).flatMap(
    ({ kind, statement }) =>
      kind === "return"
        ? (structWithin(statement, type, middleware) ?? [])
        : [],
  );
  const struct = joined(structs);
  return struct?.kind === "builder" ? new Map([[key, struct]]) : new Map();
}

/** The struct of the type that an expression is, or calls a method of, as `http.HandlerFunc(l.serve)` does. */
function structWithin(
  node: GoNode,
  type: string,
  scope: FollowingScope,
): Held | null {
  const held = heldAt(node, scope);
  if (held !== null) {
    const struct = held.kind === "builder" ? receiverIn(held, type) : null;
    return struct?.kind === "builder" ? struct : null;
  }
  for (const child of node.namedChildren) {
    const found = structWithin(child, type, scope);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/**
 * The addresses a pack's patterns find the response object at, and the
 * ones among them that can send. chi's `render.Status(r, 404)` keeps a
 * status on the request, which never sends anything.
 */
function addressesOf(patterns: GoResponsePatterns): ResponseAddresses {
  const sending = keysOf([
    ...patterns.terminals.map((pattern) => pattern.match),
    ...statusWriteRulesOf(patterns)
      .filter((rule) => rule.sends)
      .map((rule) => rule.pattern),
    ...(patterns.flushes ?? []).map(addressOfMethod),
  ]);
  return {
    addressed: new Set([
      ...sending,
      ...keysOf(statusWritePatternsOf(patterns)),
    ]),
    sending: new Set(sending),
  };
}

function keysOf(
  items: readonly (
    | TerminalPattern["match"]
    | GoStatusWritePattern
    | ParameterAddress
  )[],
): string[] {
  return items.flatMap((item) => {
    const key =
      "parameterPosition" in item || "parameterRole" in item
        ? addressKey(item)
        : null;
    return key === null ? [] : [key];
  });
}

/**
 * What middleware that hands the request on by returning does where a
 * path ends: it hands it on, unless the path stopped the chain. A path
 * that may have stopped it, or that handed the response to code suss
 * didn't read, may also be the response.
 */
function listedEndings(
  ending: Ending,
  patterns: GoResponsePatterns,
): RawTerminal[] {
  const { marks } = ending.state;
  const stopped = hasStopped(marks);
  const own = unitEnding(ending, patterns);
  const responds = own === null ? [] : [own];
  if (stopped === "always" || hasSent(marks)) {
    return responds;
  }
  const mayRespond = stopped === "sometimes" || firstUnread(marks) !== null;
  const handsOn = bareTerminal("delegate", ending.at);
  return mayRespond ? [...responds, handsOn] : [handsOn];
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
  const sent = sentTerminal(marks);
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
