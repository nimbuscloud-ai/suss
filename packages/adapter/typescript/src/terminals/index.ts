// terminals/index.ts: orchestrator for the per-matcher terminal-finding
// passes. Each matcher (returns/jsx/throws/functionCall) lives in its
// own sibling file; this file walks every descendant of the function
// being analysed and dispatches each node through the matchers in
// pattern order.

import { Node, SyntaxKind } from "ts-morph";

import { endLineOf } from "../lines.js";
import {
  crossesNestedFunctionScope,
  type DescentBarriers,
  isDescentStop,
  NO_BARRIERS,
} from "../walk/descent.js";
import { forEachDescendantOfKinds } from "../walk/rawDescent.js";
import { tryMatchParameterArgumentCall } from "./argumentCall.js";
import { tryMatchCallThatThrows } from "./callThatThrows.js";
import { tryMatchParameterCall } from "./continuation.js";
import { declaredStatusCode, unreadSendMark } from "./extract.js";
import { tryMatchJsxReturn } from "./jsx.js";
import { tryMatchParameterPropertyWrite } from "./propertyWrite.js";
import { refusalAt, tryMatchReturnedDecision } from "./returnedDecision.js";
import { tryMatchReturnedHelper } from "./returnedHelper.js";
import {
  tryMatchFunctionCall,
  tryMatchParameterMethodCall,
  tryMatchReturnedChoice,
  tryMatchReturnShape,
  tryMatchReturnStatement,
} from "./returns.js";
import {
  callsToThrowerIn,
  isThrowingCall,
  tryMatchThrowingCall,
  withoutReturnedThrows,
} from "./throwingCall.js";
import { tryMatchThrowExpression } from "./throws.js";

import type { TerminalPattern } from "@suss/extractor";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";
import type { OriginatesFrom } from "../resolve/invocationEffects.js";
import type { ResolveCallee } from "./helperResolution.js";
import type {
  HelperCall,
  HelperLookups,
  ReadHelper,
} from "./returnedHelper.js";
import type { FoundTerminal } from "./shared.js";

export type { FoundTerminal } from "./shared.js";

/**
 * Terminal match types whose output goes through a channel the
 * enclosing unit owns rather than through a nested function's return
 * value. `res.json(...)` writes to a response object the unit received
 * as a parameter, so it stays matchable inside a nested function.
 * Value-returning terminals (`return`, a returned object, a JSX render)
 * do not, because a `return` inside a callback produces the callback's
 * value and not the unit's.
 */
const NESTED_ESCAPING_MATCH_TYPES: ReadonlySet<
  TerminalPattern["match"]["type"]
> = new Set([
  "parameterMethodCall",
  "parameterArgumentCall",
  "parameterPropertyWrite",
]);

/**
 * Whether a match has happened once its call has run, so nothing later in
 * the unit undoes it: a response sent through a parameter, or the end of
 * the process. What a unit returns or throws is only final once it leaves.
 */
export function isDoneWhereWritten(pattern: TerminalPattern): boolean {
  return (
    pattern.kind === "exit" ||
    pattern.match.type === "parameterCall" ||
    (NESTED_ESCAPING_MATCH_TYPES.has(pattern.match.type) &&
      pattern.sentOnceReturned !== true)
  );
}

type TerminalMatch = TerminalPattern["match"];

/** The terminals a pattern of each match type finds at a node, none when it doesn't match there. */
type Matchers = {
  [K in TerminalMatch["type"]]: (
    node: Node,
    pattern: TerminalPattern & { match: Extract<TerminalMatch, { type: K }> },
  ) => FoundTerminal[];
};

type MatchAny = (node: Node, pattern: TerminalPattern) => FoundTerminal[];

const foundOrNone = (found: FoundTerminal | null): FoundTerminal[] =>
  found === null ? [] : [found];

/**
 * The kinds a matcher below can match, and the functions the walk stops
 * at. A matcher that starts accepting another kind has to be listed here.
 */
const TERMINAL_KINDS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.ObjectLiteralExpression,
  SyntaxKind.ReturnStatement,
  SyntaxKind.ThrowStatement,
  SyntaxKind.CallExpression,
  SyntaxKind.NewExpression,
  SyntaxKind.ArrowFunction,
  SyntaxKind.FunctionExpression,
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.Constructor,
]);

/** The kinds above with assignments, walked only for a pack that sends by assigning. */
const TERMINAL_AND_ASSIGNMENT_KINDS: ReadonlySet<SyntaxKind> = new Set([
  ...TERMINAL_KINDS,
  SyntaxKind.BinaryExpression,
]);

function terminalKindsFor(
  patterns: readonly TerminalPattern[],
): ReadonlySet<SyntaxKind> {
  return patterns.some(({ match }) => match.type === "parameterPropertyWrite")
    ? TERMINAL_AND_ASSIGNMENT_KINDS
    : TERMINAL_KINDS;
}

/**
 * Walk every descendant of `func` and try each pattern in order (first match
 * wins per node). Returns all matched terminals across the whole function.
 *
 * Descends into nested function expressions / arrows so a unit whose
 * terminal output is produced inside a Promise executor or `.then`
 * callback (`res.json(data)` on the unit's own `res` parameter) is still
 * discovered. Inside a nested function only escaping terminals are
 * matched: see `NESTED_ESCAPING_MATCH_TYPES`.
 */
export function findTerminals(
  func: FunctionRoot,
  patterns: TerminalPattern[],
  barriers: DescentBarriers = NO_BARRIERS,
  resolution?: ResolutionStore,
  originatesFrom?: OriginatesFrom,
  resolveCallee?: ResolveCallee,
  within?: HelperCall,
  skipReturnedNodes?: ReadonlySet<Node>,
  skipTerminalShapes = false,
): FoundTerminal[] {
  const results: FoundTerminal[] = [];
  const substitutions = within?.substitutions;
  const lookups: HelperLookups = {
    resolution,
    originatesFrom,
    resolveCallee,
    ...(within === undefined ? {} : { within }),
  };
  const readHelper: ReadHelper = (helper, helperPatterns, call) =>
    findTerminals(
      helper,
      helperPatterns,
      NO_BARRIERS,
      resolution,
      originatesFrom,
      resolveCallee,
      call,
      undefined,
      skipTerminalShapes,
    );
  const callsThrower = callsToThrowerIn(func.getSourceFile(), originatesFrom);
  const matchers: Matchers = {
    // A handler returning through a helper that branches gets one
    // terminal per branch that helper can take at this call site.
    returnShape: (node, pattern) =>
      tryMatchReturnShape(
        node,
        pattern,
        pattern.match,
        resolution,
        resolveCallee,
      ),
    // A status written as a choice fires once per arm.
    parameterMethodCall: (node, pattern) =>
      tryMatchParameterMethodCall(
        node,
        func,
        pattern,
        pattern.match,
        resolution,
        substitutions,
      ),
    returnStatement: (node, pattern) => {
      const arms = tryMatchReturnedChoice(
        node,
        pattern,
        func,
        patterns,
        resolution,
      );
      return arms.length > 0
        ? arms
        : foundOrNone(
            tryMatchReturnStatement(
              node,
              pattern,
              func,
              patterns,
              resolution,
              skipTerminalShapes,
            ),
          );
    },
    jsxReturn: (node, pattern) =>
      foundOrNone(tryMatchJsxReturn(node, pattern, resolution)),
    throwExpression: (node, pattern) =>
      foundOrNone(
        tryMatchThrowExpression(node, pattern, pattern.match, resolution) ??
          tryMatchCallThatThrows(node, resolution),
      ),
    throwingCall: (node, pattern) =>
      foundOrNone(
        tryMatchThrowingCall(
          node,
          pattern,
          pattern.match,
          callsThrower,
          resolution,
        ),
      ),
    functionCall: (node, pattern) =>
      foundOrNone(
        tryMatchFunctionCall(
          node,
          pattern,
          pattern.match,
          resolution,
          originatesFrom,
          substitutions,
        ),
      ),
    parameterCall: (node, pattern) =>
      foundOrNone(tryMatchParameterCall(node, func, pattern, pattern.match)),
    parameterPropertyWrite: (node, pattern) =>
      foundOrNone(
        tryMatchParameterPropertyWrite(
          node,
          func,
          pattern,
          pattern.match,
          resolution,
          substitutions,
        ),
      ),
    parameterArgumentCall: (node, pattern) =>
      foundOrNone(
        tryMatchParameterArgumentCall(
          node,
          func,
          pattern,
          pattern.match,
          lookups,
        ),
      ),
    returnedDecision: (node, pattern) =>
      tryMatchReturnedDecision(node, func, pattern.match, resolution),
    // Assembly adds a fallthrough to a path that ends with no terminal.
    functionFallthrough: () => [],
  };

  forEachDescendantOfKinds(func, terminalKindsFor(patterns), (node) => {
    if (isDescentStop(node, func, barriers)) {
      return true;
    }
    if (skipReturnedNodes?.has(node)) {
      return false;
    }

    const nested = crossesNestedFunctionScope(node, func);

    // Ahead of the patterns, since a pack's catch-all return would take
    // the helper's call as the response without reading what it builds.
    const throughHelper = nested
      ? []
      : tryMatchReturnedHelper(node, func, patterns, lookups, readHelper);
    if (throughHelper.length > 0) {
      results.push(...throughHelper);
      return false;
    }

    for (const pattern of patterns) {
      if (nested && !NESTED_ESCAPING_MATCH_TYPES.has(pattern.match.type)) {
        continue;
      }
      const matched = (matchers[pattern.match.type] as MatchAny)(node, pattern);
      if (matched.length > 0) {
        results.push(
          ...(isDoneWhereWritten(pattern)
            ? matched.map((found) => ({ ...found, done: true as const }))
            : matched),
        );
        break;
      }
    }
    return false;
  });

  // Fallback for expression-body arrows (`(v) => setValue(v)`, `() => <X />`):
  // the function IS its own implicit return, but `forEachDescendant` doesn't
  // include `func` itself, and the descendant walk's matchers target
  // ReturnStatement / JsxElement-inside-return. When nothing matched but
  // `func` is an expression-body arrow, give the return + JSX matchers a
  // chance at the arrow node itself. Skipped when the descendant walk found
  // something (e.g. `(args) => ({ status, body })` already matched
  // returnShape on the inner ObjectLiteralExpression). A call that throws
  // in the expression, `id ?? notFound()`, leaves its value to be returned.
  if (results.every(isThrowingCall) && Node.isArrowFunction(func)) {
    const body = func.getBody();
    if (
      body !== undefined &&
      !Node.isBlock(body) &&
      !skipReturnedNodes?.has(body)
    ) {
      for (const pattern of patterns) {
        let found: FoundTerminal | null = null;
        if (pattern.match.type === "parameterMethodCall") {
          const matches = tryMatchParameterMethodCall(
            body,
            func,
            pattern,
            pattern.match,
          );
          if (matches.length > 0) {
            results.push(...matches);
            break;
          }
          continue;
        }

        if (pattern.match.type === "returnedDecision") {
          results.push(
            ...tryMatchReturnedDecision(func, func, pattern.match, resolution),
          );
          break;
        }

        if (pattern.match.type === "returnStatement") {
          found = tryMatchReturnStatement(
            func,
            pattern,
            func,
            patterns,
            resolution,
            skipTerminalShapes,
          );
        } else if (pattern.match.type === "jsxReturn") {
          found = tryMatchJsxReturn(func, pattern, resolution);
        }
        if (found !== null) {
          results.push(found);
          break;
        }
      }
    }
  }

  return withoutReturnedThrows(results);
}

/**
 * Does the function's last statement leave control flow dangling (i.e.
 * no explicit `return` / `throw`)? Used by the assembly pass to decide
 * whether to synthesise a fall-through terminal.
 *
 * Arrow functions with an expression body (`() => expr`) already
 * "return" the expression's value: nothing falls through. Function
 * bodies that are a block fall through when the last statement isn't
 * a terminator.
 */
export function functionMayFallThrough(func: FunctionRoot): boolean {
  const body = func.getBody();
  if (body === undefined) {
    return false;
  }
  if (!Node.isBlock(body)) {
    return false;
  }
  const statements = body.getStatements();
  if (statements.length === 0) {
    return true;
  }
  const last = statements[statements.length - 1];
  if (Node.isReturnStatement(last) || Node.isThrowStatement(last)) {
    return false;
  }
  return true;
}

/** Whether the pattern says what running off the end of a function means. */
export function coversFallthrough({ match }: TerminalPattern): boolean {
  return (
    match.type === "functionFallthrough" || match.type === "returnedDecision"
  );
}

/**
 * Build a synthetic fall-through terminal anchored at the closing of
 * the function body. Used by the assembly pass when no other terminal
 * covers the function's default-path exit.
 *
 * The pack's own `functionFallthrough` pattern says what running off
 * the end means, the same way its `returnStatement` pattern says what
 * `return;` means. Nest sends a 200 with an empty body either way, so
 * both of its patterns declare a response, and a pack that treats
 * falling through as a plain return declares one of those instead.
 */
export function makeFallthroughTerminal(
  func: FunctionRoot,
  pattern: TerminalPattern,
): FoundTerminal {
  const body = func.getBody();
  const anchor: Node = body ?? func;
  const line = endLineOf(anchor);
  if (pattern.match.type === "returnedDecision") {
    return refusalAt(anchor, pattern.match, { start: line, end: line });
  }
  return {
    node: anchor,
    terminal: {
      kind: pattern.kind,
      statusCode: declaredStatusCode(pattern.extraction),
      body: null,
      exceptionType: null,
      message: null,
      component: null,
      delegateTarget: pattern.kind === "delegate" ? "the route" : null,
      emitEvent: null,
      renderTree: null,
      location: { start: line, end: line },
      ...unreadSendMark(pattern.extraction),
    },
  };
}
