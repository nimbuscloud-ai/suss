/**
 * The returns of a function that no terminal of its pack describes, such
 * as `return made(order)` in a handler whose pack reads `c.json(order)`.
 *
 * Each one still ends a path, and a summary keeps the calls, reads and
 * writes of a path only when the path has an ending. So it gets one that
 * says suss didn't read what it gives.
 */

import { Node, SyntaxKind } from "ts-morph";

import { oneLineOf } from "./discovery/shared.js";
import { extractShape } from "./shapes/shapes.js";
import { isDoneWhereWritten } from "./terminals/index.js";
import { buildReturnTerminal } from "./terminals/returns.js";
import { callsContinuation } from "./unreadSends.js";
import {
  crossesNestedFunctionScope,
  type DescentBarriers,
  isDescentStop,
  NO_BARRIERS,
  OWN_SCOPE_KINDS,
  startsItsOwnScope,
} from "./walk/descent.js";
import { forEachDescendantOfKinds } from "./walk/rawDescent.js";
import { peelValue } from "./walk/unwrap.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { TerminalPattern } from "@suss/extractor";
import type { ReturnStatement } from "ts-morph";
import type { FunctionRoot } from "./conditions.js";
import type { ResolutionStore } from "./facts/store.js";
import type { FoundTerminal } from "./terminals/index.js";

/** A returned value no terminal describes. */
export interface UnreadReturn {
  value: Node;
  /** Where its path ends: the return statement, a concise arrow's body, or an arm of a choice whose other arm was read. */
  at: Node;
}

/** What counts as read besides a terminal. */
export interface ReturnReading {
  barriers?: DescentBarriers;
  /** The calls that hand the response object to a helper whose sends were read. */
  handOffs?: ReadonlySet<Node>;
  resolution?: ResolutionStore | undefined;
}

/** Every function `isDescentStop` stops at also starts its own scope. */
const RETURNS_AND_SCOPES: ReadonlySet<SyntaxKind> = new Set([
  ...OWN_SCOPE_KINDS,
  SyntaxKind.ReturnStatement,
]);

/**
 * A return inside a nested scope belongs to that scope and is left out,
 * which is the rule the terminal search follows too.
 */
export function unreadReturnsOf(
  func: FunctionRoot,
  terminals: readonly FoundTerminal[],
  {
    barriers = NO_BARRIERS,
    handOffs = new Set(),
    resolution,
  }: ReturnReading = {},
): UnreadReturn[] {
  const body = func.getBody?.();
  if (body === undefined) {
    return [];
  }
  const matched = new Set(terminals.map(({ node }) => node));
  // A returned call can be the terminal itself, as in `return notFound()`,
  // and then no terminal has the return statement as its source.
  const isRead = (value: Node): boolean =>
    matched.has(value) ||
    handOffs.has(value) ||
    wasMatchedEarlier(value, matched, resolution);

  const claimedBy = new Map<Node, Node[]>();
  for (const { source, node } of terminals) {
    if (source !== undefined) {
      claimedBy.set(source, [...(claimedBy.get(source) ?? []), node]);
    }
  }
  const unreadIn = (at: Node, value: Node): UnreadReturn[] => {
    const claims = claimedBy.get(at);
    if (claims === undefined) {
      return isRead(peelValue(value)) ? [] : [{ value, at }];
    }
    // An ending on the return itself is for every arm no other one is for.
    if (claims.some((node) => !isInside(node, value))) {
      return [];
    }
    return unreadArms(
      value,
      (arm) =>
        claims.some((node) => isInside(node, arm)) || isRead(peelValue(arm)),
    );
  };

  // A concise arrow has no return statement to look for, so the body
  // expression itself is the one thing a terminal either matched or not.
  if (Node.isArrowFunction(func) && Node.isExpression(body)) {
    return unreadIn(body, body);
  }

  const unread: UnreadReturn[] = [];
  forEachDescendantOfKinds(body, RETURNS_AND_SCOPES, (node) => {
    // A return in a nested scope is that scope's, and it gets its own
    // summary if anything discovers it, so counting it here would
    // report the same return twice.
    if (isDescentStop(node, func, barriers) || startsItsOwnScope(node)) {
      return true;
    }
    // A bare `return;` produces the same result as falling off the end
    // of the function, so nothing was missed by not matching it.
    const value = (node as ReturnStatement).getExpression();
    if (value !== undefined) {
      unread.push(...unreadIn(node, value));
    }
    return false;
  });
  return unread;
}

/**
 * The arms of a choice that a terminal matched only in part, as in
 * `return found ? c.json(found) : made()`. When neither arm has a
 * terminal in it, the terminal is for the whole value.
 */
function unreadArms(
  value: Node,
  wasRead: (arm: Node) => boolean,
): UnreadReturn[] {
  const choice = peelValue(value);
  if (!Node.isConditionalExpression(choice)) {
    return [];
  }
  const arms = [choice.getWhenTrue(), choice.getWhenFalse()];
  if (!arms.some(wasRead)) {
    return [];
  }
  return arms.flatMap((arm) =>
    wasRead(arm) ? unreadArms(arm, wasRead) : [{ value: arm, at: arm }],
  );
}

function isInside(node: Node, code: Node): boolean {
  return node.getStart() >= code.getStart() && node.getEnd() <= code.getEnd();
}

/**
 * Whether a name is returned that only ever gets a value some terminal
 * matched, as in
 *
 *   const response = NextResponse.json(body);
 *   response.cookies.set("seen", "1");
 *   return response;
 */
function wasMatchedEarlier(
  value: Node,
  matched: ReadonlySet<Node>,
  resolution: ResolutionStore | undefined,
): boolean {
  if (!Node.isIdentifier(value) || resolution === undefined) {
    return false;
  }
  const sources =
    resolution.sourcesOf([value], "wantedInputRead").get(value) ?? [];
  return (
    sources.length > 0 &&
    sources.every(
      ({ leaf, node }) =>
        leaf.path.length === 0 && node !== null && matched.has(peelValue(node)),
    )
  );
}

/**
 * The ending of a path that gives a value suss didn't read. It is a
 * response with an unread status, unless the pack also takes a plain
 * value from the unit, as from a queue consumer or a component.
 */
export function unreadEnding(
  { value, at }: UnreadReturn,
  func: FunctionRoot,
  patterns: readonly TerminalPattern[],
): FoundTerminal {
  const text = oneLineOf(value);
  // A concise arrow's ending goes on the arrow, so a call it returns stays an effect.
  const node = at === func.getBody?.() ? func : at;
  const responds = patterns.some(({ kind }) => kind === "response");
  if (responds && !patterns.some(takesAnyValue)) {
    return buildReturnTerminal(
      node,
      { kind: "response", extraction: { unreadSend: { statusText: text } } },
      null,
    );
  }

  const shape = extractShape(value);
  const { terminal, ...found } = buildReturnTerminal(
    node,
    { kind: "return", extraction: {} },
    shape === null ? null : { typeText: null, shape },
  );
  return {
    ...found,
    terminal:
      shape !== null && WRITTEN_OUT.has(shape.type)
        ? terminal
        : { ...terminal, statusDoubt: unreadReason(text) },
  };
}

/** The shapes of a value the source writes out, such as the `null` of a component that renders nothing. */
const WRITTEN_OUT: ReadonlySet<TypeShape["type"]> = new Set([
  "null",
  "undefined",
  "literal",
]);

/** Whether an ending from here still leaves out what the path gives. */
export const isStillUnread = ({ terminal }: FoundTerminal): boolean =>
  terminal.kind !== "return" || terminal.statusDoubt !== undefined;

/**
 * Whether one of `calls`, which hand the request on, is in a callback in
 * the returned value, as in `return allowed(user).then(() => next())`.
 */
export function handsOnLater(value: Node, calls: ReadonlySet<Node>): boolean {
  return [...calls].some(
    (call) => isInside(call, value) && crossesNestedFunctionScope(call, value),
  );
}

/**
 * The ending of a path that returns a call with the continuation in it.
 * `return next(error)` hands the request on, and `return check(c, next)`
 * may, or may respond itself.
 */
export function handingOnEnding(
  { value, at }: UnreadReturn,
  func: FunctionRoot,
  continuations: readonly number[],
): FoundTerminal {
  const call = peelValue(value);
  const handsOn =
    Node.isCallExpression(call) && callsContinuation(call, func, continuations);
  const found = buildReturnTerminal(
    at === func.getBody?.() ? func : at,
    { kind: "delegate", extraction: {} },
    null,
  );
  const terminal = {
    ...found.terminal,
    delegateTarget: func.getParameters()[continuations[0]]?.getName() ?? null,
  };
  return {
    ...found,
    terminal: handsOn
      ? terminal
      : { ...terminal, statusDoubt: unreadReason(oneLineOf(value)) },
  };
}

const unreadReason = (text: string): string =>
  `suss didn't read what \`${text}\` gives`;

/** Whether the pattern takes what a unit returns as a value, with no property that has to be in it. */
function takesAnyValue({ kind, match }: TerminalPattern): boolean {
  return (
    kind === "return" &&
    (match.type !== "returnShape" || match.requiredProperties === undefined)
  );
}

/** Whether a response goes out where the pack's call is written, so a return after it doesn't send another. */
export function sendsWhereWritten(
  patterns: readonly TerminalPattern[],
): boolean {
  return patterns.some(
    (pattern) => pattern.kind === "response" && isDoneWhereWritten(pattern),
  );
}
