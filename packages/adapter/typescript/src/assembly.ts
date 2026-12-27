/**
 * Turns one function into the list of branches a summary is built from.
 *
 * Terminal matching, path-condition enumeration, predicate parsing and
 * effect capture each live in their own module. This one runs them over
 * the same function and lines the results up: every terminal gets the
 * conditions on each path that reaches it, and the calls in the body get
 * attached to the branch they fire on.
 */

import {
  type CallExpression,
  type NewExpression,
  Node,
  type ReturnStatement,
  SyntaxKind,
} from "ts-morph";

import {
  carryRethrows,
  classTestsOn,
  firesOn,
  handOffAt,
  pathsThatRespond,
  runsBefore,
  skippedBy,
  splitAtHandOffs,
  throwHandedOn,
  withSettledCondition,
} from "@suss/extractor";

import { walkBodyOnce } from "./bodyWalks.js";
import {
  type ConditionInfo,
  type ConditionNode,
  conditionInfoToRawCondition,
} from "./conditions.js";
import { lineRangeOf, startLineOf } from "./lines.js";
import {
  computePathConditions,
  type DoneWhereWritten,
  type PathConditionsResult,
  type TerminalPaths,
} from "./paths/pathConditions.js";
import { recordProvenance } from "./provenance.js";
import {
  caughtTestOf,
  type HandlersIn,
  handlersIn,
  rethrownTry,
  rethrowsWhatCallsRaise,
} from "./resolve/caughtBy.js";
import { raisedClassOf } from "./resolve/exceptionClasses.js";
import {
  extractInvocationEffects,
  invokedCallee,
  runAccessRecognizers,
  runInvocationRecognizers,
} from "./resolve/invocationEffects.js";
import { helperPathsFor, responseHandedAt } from "./responseHandOff.js";
import { responseHelperCalls } from "./responseHelpers.js";
import { settledConditionOf } from "./settledConditions.js";
import { pathCanRun } from "./terminals/boundConditions.js";
import { branchCanRun } from "./terminals/helperResolution.js";
import {
  coversFallthrough,
  type FoundTerminal,
  findTerminals,
  functionMayFallThrough,
  isDoneWhereWritten,
  makeFallthroughTerminal,
} from "./terminals/index.js";
import { isOnParameter, parameterNameAt } from "./terminals/shared.js";
import {
  findStatusWrites,
  type StatusWriteSite,
  type WrittenStatus,
} from "./terminals/statusWrites.js";
import { isThrowingCall } from "./terminals/throwingCall.js";
import { findUnreadSendSites } from "./terminals/unreadSendSites.js";
import {
  lastUnfollowedText,
  pathsWithNothingSent,
  settlingMarks,
} from "./unreadSends.js";
import {
  type DescentBarriers,
  isDescentStop,
  NO_BARRIERS,
  OWN_SCOPE_KINDS,
  startsItsOwnScope,
} from "./walk/descent.js";
import { forEachDescendantOfKinds } from "./walk/rawDescent.js";
import { peelValue } from "./walk/unwrap.js";

import type { Effect, HandedError } from "@suss/behavioral-ir";
import type {
  AccessRecognizer,
  BodyContent,
  BranchOnPath,
  CaughtThrow,
  EffectSite,
  HandOffCall,
  InvocationRecognizer,
  KeepsArms,
  RawBranch,
  RawCondition,
  RawEffect,
  RawTerminal,
  SettledCondition,
  StatusWritePattern,
  TerminalPattern,
  UnreadSendPattern,
} from "@suss/extractor";
import type { FunctionRoot } from "./conditions.js";
import type { ResolutionStore } from "./facts/store.js";
import type { Endings } from "./paths/bodyQuestions.js";
import type {
  AnchorCallsOf,
  InvocationEffectLocation,
  OriginatesFrom,
  RecognizedEffectLocation,
} from "./resolve/invocationEffects.js";
import type {
  HelperReader,
  ResponseHandOffOptions,
} from "./responseHandOff.js";
import type { StatusFromError } from "./terminals/errorStatus.js";
import type { ResolveCallee } from "./terminals/helperResolution.js";
import type { HelperCall } from "./terminals/returnedHelper.js";

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Main exported function
// ---------------------------------------------------------------------------

/** Only an invocation records what had to be true before it ran. */
const preconditionsOf = (effect: RawEffect): RawCondition[] | undefined =>
  effect.type === "invocation" ? effect.preconditions : undefined;

/**
 * The class a throw throws, and the handlers around it. A throw of what a
 * catch caught is marked where the calls in its `try` pass on what they
 * raise, and so is a call of a function that always throws.
 */
function underHandlers(
  {
    node,
    terminal,
    raised: raisedThere,
    raisedAtCalls,
  }: Pick<FoundTerminal, "node" | "terminal" | "raised" | "raisedAtCalls">,
  handlers: HandlersIn,
  func: FunctionRoot,
): Pick<RawBranch, "raised" | "caughtBy" | "raisedAtCalls" | "handedOn"> {
  if (terminal.kind !== "throw") {
    // The framework throws this one after the function returned, so no `catch` in it applies.
    return raisedThere === undefined ? {} : { raised: raisedThere };
  }
  const caughtBy = handlers.around(node);
  const under = caughtBy.length === 0 ? {} : { caughtBy: [caughtBy] };
  const raised = Node.isThrowStatement(node)
    ? raisedClassOf(node.getExpression())
    : (raisedThere ?? null);
  const thrown: Pick<RawBranch, "raised"> =
    raised === null
      ? {}
      : {
          raised: {
            ...raised,
            ...(terminal.statusFields === undefined
              ? {}
              : { statusFields: terminal.statusFields }),
            ...(terminal.statusUnread === undefined
              ? {}
              : { statusUnread: terminal.statusUnread }),
          },
        };
  const passedToNext =
    caughtBy.length > 0 && throwHandedOn({ terminal, ...thrown }, [caughtBy]);
  const handedOn = passedToNext ? { handedOn: true as const } : {};
  const hasStatus =
    terminal.statusCode !== null || terminal.statusWhenUncaught !== undefined;
  if (raisedAtCalls || (!hasStatus && rethrowsWhatCallsRaise(node, func))) {
    return { raisedAtCalls: true, ...under, ...handedOn };
  }
  return { ...thrown, ...under, ...handedOn };
}

/** Which parameter an error handler takes the error in, from the terminals the adapter reads it with. */
function handedErrorPosition(
  patterns: readonly TerminalPattern[],
): number | undefined {
  for (const { match } of patterns) {
    if (
      match.type === "parameterMethodCall" &&
      match.errorParameterPosition !== undefined
    ) {
      return match.errorParameterPosition;
    }
  }
  return undefined;
}

/** The name an error handler gives the error the framework hands it. */
function handedErrorName(
  func: FunctionRoot,
  patterns: readonly TerminalPattern[],
): string | null {
  return parameterNameAt(func, handedErrorPosition(patterns));
}

/**
 * What one path through an error handler asks of the error it was handed:
 * the class tests on the way, and the fields its status is read from.
 * Null for a path that asks neither, which runs for any error.
 */
function handedErrorOn(
  infos: readonly ConditionInfo[],
  errorName: string,
  fromError: StatusFromError | undefined,
): HandedError | null {
  const tests = classTestsOn(infos, (condition) =>
    caughtTestOf(condition, errorName),
  );
  if (tests.length === 0 && fromError === undefined) {
    return null;
  }
  return { tests, ...fromError };
}

/** Where the call behind a plain invocation is written, for the shared branch test. */
function invocationSite(call: InvocationEffectLocation): EffectSite {
  return {
    line: call.line,
    preconditions: preconditionsOf(call.effect),
    cleansUpFrom: call.cleansUpFrom,
  };
}

/**
 * Whether `call` is a terminal the reader matched, or a link in the
 * receiver chain of one: `res.status(404)` inside
 * `res.status(404).json(body)`. The chain is one write, and the
 * terminal already records what each link contributed. A call written
 * as the terminal's argument is not a link and stays an effect.
 */
function writesTerminal(call: Node, terminalNodes: ReadonlySet<Node>): boolean {
  let current: Node = call;
  for (;;) {
    if (terminalNodes.has(current)) {
      return true;
    }
    const parent = current.getParent();
    if (parent === undefined || !isReceiverOf(current, parent)) {
      return false;
    }
    current = parent;
  }
}

/** False for a call of a project function that throws, which is an effect as well as the end of its path. */
const isWholeTerminal = (
  found: Pick<FoundTerminal, "raisedAtCalls">,
): boolean => found.raisedAtCalls !== true;

/** Whether `parent` reads `node` as the thing it calls or accesses. */
function isReceiverOf(node: Node, parent: Node): boolean {
  return (
    (Node.isPropertyAccessExpression(parent) ||
      Node.isElementAccessExpression(parent) ||
      Node.isCallExpression(parent)) &&
    parent.getExpression() === node
  );
}

const isDefaultConditionList = (conditions: ConditionInfo[]): boolean =>
  conditions.length === 0 ||
  conditions.every(
    (c) => c.source === "earlyReturn" || c.source === "earlyThrow",
  );

/**
 * Whether this unit has a body, and whether that body does anything. A
 * declaration with nothing behind it and a body with nothing in it both
 * produce an empty summary, and the confidence we put on that summary
 * is different in each case.
 */
export function bodyContentOf(func: FunctionRoot): BodyContent {
  const body = func.getBody?.();
  if (body === undefined) {
    return "absent";
  }
  // A concise arrow has an expression where the block would be, and
  // evaluating that expression is work, so it is never "empty".
  if (!Node.isBlock(body)) {
    return "statements";
  }
  return body.getStatements().length === 0 ? "empty" : "statements";
}

/**
 * How many return statements no terminal pattern matched. A return
 * inside a nested scope belongs to that scope and is not counted here,
 * which is the same rule the terminal search follows.
 */
export function countUnmatchedReturns(
  func: FunctionRoot,
  terminals: FoundTerminal[],
  barriers: DescentBarriers = NO_BARRIERS,
  handOffs: ReadonlySet<Node> = new Set(),
  resolution?: ResolutionStore,
): number {
  const body = func.getBody?.();
  if (body === undefined) {
    return 0;
  }
  const matched = new Set(terminals.map(({ node }) => node));
  // A returned call can be the terminal itself, as in `return notFound()`,
  // and then no terminal has the return statement as its source.
  const isRead = (value: Node): boolean =>
    matched.has(value) ||
    handOffs.has(value) ||
    wasMatchedEarlier(value, matched, resolution);

  const claimed = new Set<Node>();
  for (const { source } of terminals) {
    if (source !== undefined) {
      claimed.add(source);
    }
  }

  // A concise arrow has no return statement to look for, so the body
  // expression itself is the one thing a terminal either matched or not.
  if (Node.isArrowFunction(func) && Node.isExpression(body)) {
    return claimed.has(body) || isRead(peelValue(body)) ? 0 : 1;
  }

  let unmatched = 0;
  forEachDescendantOfKinds(body, RETURNS_AND_SCOPES, (node) => {
    if (isDescentStop(node, func, barriers)) {
      return true;
    }
    // A return in a nested scope is that scope's, and it gets its own
    // summary if anything discovers it, so counting it here would
    // report the same return twice.
    if (startsItsOwnScope(node)) {
      return true;
    }
    // A bare `return;` produces the same result as falling off the end
    // of the function, so nothing was missed by not matching it.
    const value = (node as ReturnStatement).getExpression();
    if (value === undefined) {
      return false;
    }
    if (!claimed.has(node) && !isRead(peelValue(value))) {
      unmatched++;
    }
    return false;
  });
  return unmatched;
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

/** Every function `isDescentStop` stops at also starts its own scope. */
const RETURNS_AND_SCOPES: ReadonlySet<SyntaxKind> = new Set([
  ...OWN_SCOPE_KINDS,
  SyntaxKind.ReturnStatement,
]);

/**
 * Where one call the invocation walk visited ended up. `terminal` is a
 * call folded into a terminal's own shape (`res.json(body)`).
 * `invocation` is a call that fires as an effect on at least one
 * branch. `unreachable` is a call no branch's terminal runs at or
 * after, so nothing on any path can reach it: dead code below a
 * `return`, not a gap. `unrecorded` is everything else: a call the
 * walk saw, that wrote no terminal, and that fires on no branch
 * despite sitting before one. That last case is a call this pass
 * dropped.
 */
export type CallAccountingOutcome =
  | "invocation"
  | "terminal"
  | "unreachable"
  | "unrecorded";

/** One call the invocation walk visited, and where it ended up. */
export interface CallAccountingEntry {
  readonly node: CallExpression | NewExpression;
  readonly callee: string;
  readonly line: number;
  readonly outcome: CallAccountingOutcome;
}

/**
 * The branches a function produces, alongside the terminals they came
 * from. A caller that wants to know which returns went unclaimed needs
 * the terminals, and searching for them a second time costs about as
 * much as this whole pass. `callAccounting` is present only when a
 * caller asked for it: a test wanting to assert that every call the
 * walk visited landed somewhere, rather than a value every run pays for.
 */
export interface RawBranchResult {
  branches: RawBranch[];
  terminals: FoundTerminal[];
  callAccounting?: CallAccountingEntry[];
  /** The calls that hand the response object to a helper whose sends were read. */
  handOffs: Node[];
  /** The calls that hand the response object to code suss can't follow. */
  unfollowed: Node[];
}

/** The terminals a helper can reach with what its caller passed it. */
function reachableWith(
  within: HelperCall | undefined,
  found: FoundTerminal[],
): FoundTerminal[] {
  return within === undefined
    ? found
    : found.filter(({ node }) => branchCanRun(node, within.substitutions));
}

/**
 * The kinds of terminal a path goes no further than. In a handler that
 * sends its own response, a path that sent one is settled, so a return
 * or the end of the body after it doesn't send a second one that suss
 * didn't read. A helper read for a caller that handed it the response
 * object ends its path at a send too, since the client has its response.
 */
function pathEndingKinds(
  patterns: readonly TerminalPattern[],
  readForCaller: boolean,
): ReadonlySet<RawTerminal["kind"]> {
  return readForCaller ||
    patterns.some((pattern) => pattern.extraction.unreadSend !== undefined)
    ? new Set(["exit", "response"])
    : new Set(["exit"]);
}

/**
 * The responses a handler gets at a return, or at the end of its body,
 * on a path that handed its response object to code suss can't follow
 * and sent nothing suss read. A pack that already reads such paths as
 * unread, as Nest's does for `@Res()`, keeps its own. Null when the
 * handler sends through no parameter.
 */
function unreadFloorOf(
  func: FunctionRoot,
  patterns: readonly TerminalPattern[],
): { atReturn: TerminalPattern; atEnd: TerminalPattern } | null {
  const [response] = patterns.flatMap(({ kind, match }) =>
    kind === "response" && isOnParameter(match) ? [match] : [],
  );
  if (
    response === undefined ||
    patterns.some((pattern) => pattern.extraction.unreadSend !== undefined)
  ) {
    return null;
  }
  const statusText =
    parameterNameAt(func, response.parameterPosition) ?? "response";
  const extraction = { unreadSend: { statusText } };
  return {
    atReturn: {
      kind: "response",
      match: { type: "returnStatement" },
      extraction,
    },
    atEnd: {
      kind: "response",
      match: { type: "functionFallthrough" },
      extraction,
    },
  };
}

/**
 * The ways to an unread response, each with the last call suss couldn't
 * follow that it passed. One on the floor keeps only the ways that passed
 * such a call.
 */
function unreadWays(
  ways: TerminalPaths,
  passed: readonly (readonly Node[])[],
  caught: readonly (readonly CaughtThrow<Node>[])[],
  unfollowed: ReadonlySet<Node>,
  onFloor: boolean,
): UnreadWays {
  const kept = ways
    .map((way, at) => ({
      way,
      text: lastUnfollowedText(passed[at] ?? [], unfollowed),
      caughtThrows: [...(caught[at] ?? [])],
    }))
    .filter(({ text }) => !onFloor || text !== null);
  return {
    ways: kept.map(({ way }) => way),
    texts: kept.map(({ text }) => text),
    caughtThrows: kept.map(({ caughtThrows }) => caughtThrows),
  };
}

interface UnreadWays {
  ways: TerminalPaths;
  texts: (string | null)[];
  caughtThrows: (readonly CaughtThrow<Node>[])[];
}

/** The ways off the end of a function, and into a loop that never ends. */
function waysOffTheEnd(
  result: PathConditionsResult,
  { kind }: RawTerminal,
): UnreadWays {
  const { fallthrough, fallthroughCaughtThrows } =
    kind === "response" ? pathsThatRespond(result) : result;
  return {
    ways: fallthrough,
    texts: [],
    caughtThrows: fallthroughCaughtThrows ?? [],
  };
}

/** Which of the statuses a path writes a terminal sends, when it writes more than one. */
type WriteKept = NonNullable<FoundTerminal["sendsWrittenStatus"]>;

/** What decides whether a status a terminal took from its path is in doubt. */
interface WrittenStatusReading {
  /** The calls that hand the response object to code suss can't follow. */
  handedOn: readonly InvocationEffectLocation[];
  /** The write the status came from, or none when it is the default. */
  kept: Node | undefined;
  keeps: WriteKept;
}

/**
 * The branch, with the reason its status may be another one when a call
 * suss can't follow is handed the response on the way to it, at a point
 * where a status that call sets would be the one sent.
 */
function withStatusDoubt(
  placed: BranchOnPath<Node>,
  reading: WrittenStatusReading,
): BranchOnPath<Node> {
  const { branch } = placed;
  if (branch.terminal.statusCode?.type !== "literal") {
    return placed;
  }
  const call = reading.handedOn.find(
    (one) =>
      firesOn(invocationSite(one), branch) && outranksKept(one.node, reading),
  );
  if (call === undefined) {
    return placed;
  }
  const text = lastUnfollowedText([call.node], new Set([call.node]));
  const statusDoubt = `${text} is handed the response before it is sent, and suss didn't read whether it sets the status`;
  return {
    ...placed,
    branch: { ...branch, terminal: { ...branch.terminal, statusDoubt } },
  };
}

/** Whether a status the call sets would be sent over the write the terminal's status came from. */
function outranksKept(call: Node, reading: WrittenStatusReading): boolean {
  const { kept, keeps } = reading;
  if (kept === undefined) {
    return true;
  }
  return keeps === "last"
    ? call.getStart() > kept.getStart()
    : call.getStart() < kept.getStart();
}

/** The text of the value `return reply` gives back, which becomes the status of the response it leaves unread. */
function returnedValueText(node: Node): string | null {
  const value = Node.isReturnStatement(node) ? node.getExpression() : undefined;
  return value === undefined ? null : peelValue(value).getText();
}

/**
 * Every branch a function produces: one per path that reaches a
 * terminal, with the conditions on that path and the effects that fire
 * along it. A branch is `isDefault` when it has no conditions at all,
 * or when every condition on it came from an early return or throw,
 * since those are the paths that run when no guard fired.
 */
export function extractRawBranches(
  func: FunctionRoot,
  terminalPatterns: TerminalPattern[],
  invocationRecognizers: InvocationRecognizer[] = [],
  accessRecognizers: AccessRecognizer[] = [],
  barriers: DescentBarriers = NO_BARRIERS,
  resolution?: ResolutionStore,
  originatesFrom?: OriginatesFrom,
  anchorCallsOf?: AnchorCallsOf,
  resolveCallee?: ResolveCallee,
  collectCallAccounting = false,
  keepsArmsIn?: KeepsArmsIn,
  handOff?: ResponseHandOffOptions,
  statusWrites: readonly StatusWritePattern[] = [],
  within?: HelperCall,
  continuations: readonly number[] = [],
  unreadSends: readonly UnreadSendPattern[] = [],
): RawBranchResult {
  const keepsArms = keepsArmsIn?.(func);
  const walk = () => ({
    terminals: reachableWith(
      within,
      findTerminals(
        func,
        terminalPatterns,
        barriers,
        resolution,
        originatesFrom,
        resolveCallee,
        within,
      ),
    ),
    invocations: extractInvocationEffects(func, barriers),
    recognized: [
      ...runInvocationRecognizers(
        func,
        invocationRecognizers,
        barriers,
        resolution,
        originatesFrom,
        anchorCallsOf,
      ),
      ...runAccessRecognizers(
        func,
        accessRecognizers,
        barriers,
        resolution,
        originatesFrom,
        anchorCallsOf,
      ),
    ],
  });
  // A helper read for one call depends on what that call passed, so its
  // walk isn't kept for the next reader of the same body.
  const walked =
    within === undefined
      ? walkBodyOnce(
          func,
          {
            terminalPatterns,
            invocationRecognizers,
            accessRecognizers,
            barriers,
            resolution,
            callbacks: [
              originatesFrom !== undefined,
              anchorCallsOf !== undefined,
              resolveCallee !== undefined,
            ],
          },
          walk,
        )
      : walk();
  const { invocations, recognized } = walked;
  const elsewhere = findUnreadSendSites(
    func,
    within === undefined ? unreadSends : [],
  );
  // `return reply` hands the response on, so it is never a returned value.
  const found = walked.terminals.filter(
    ({ node }) => !elsewhere.returns.has(node),
  );
  // `res.status(404)` inside `res.status(404).json(body)` is part of the
  // terminal, which reads its status already.
  const matched = new Set(
    found.filter(isWholeTerminal).map(({ node }) => node),
  );
  const reading: HelperReading = {
    terminalPatterns,
    resolution,
    originatesFrom,
    anchorCallsOf,
    resolveCallee,
    keepsArmsIn,
  };
  const helperCalls = responseHelperCalls(func, invocations, matched, {
    patterns: terminalPatterns,
    statusWrites,
    resolveCallee,
    within,
    continuations,
    readHelper: (helper, patterns, writes, call) => {
      const read = extractRawBranches(
        helper,
        patterns,
        [],
        [],
        NO_BARRIERS,
        resolution,
        originatesFrom,
        anchorCallsOf,
        resolveCallee,
        false,
        keepsArmsIn,
        undefined,
        writes,
        call,
      );
      return { branches: read.branches, unfollowed: read.unfollowed };
    },
    siteOf: invocationSite,
  });
  const throughWrapper =
    handOff === undefined
      ? []
      : [
          ...wrapperHandOff(invocations, handOff),
          ...handOffSites(invocations, matched, handOff, reading),
        ];
  const handOffs = inOrderRun([...throughWrapper, ...helperCalls.handOffs]);
  // A helper that was handed the response may have sent it before it threw.
  const handedOver = new Set(handOffs.map(({ call }) => call));
  const terminals = found.filter(
    (one) => isWholeTerminal(one) || !handedOver.has(one.node),
  );

  // One condition list per path from entry to terminal. Anything the
  // path engine cannot enumerate comes back as the enclosing conditions
  // plus an opaque conjunct, so there is no second code path here.
  const endsPath = pathEndingKinds(terminalPatterns, within !== undefined);
  const endings: Endings = new Map([
    ...terminals
      .filter(({ terminal }) => endsPath.has(terminal.kind))
      .map(
        ({ node, terminal }) =>
          [node, terminal.kind === "exit" ? "quit" : "return"] as const,
      ),
    ...terminals
      .filter(isThrowingCall)
      .map(({ node }) => [node, "throw"] as const),
  ]);
  // What a `finally` that returns can't undo. A helper that was given the
  // response object sends it, unless the pack's calls only make a response.
  const done: DoneWhereWritten = new Map([
    ...throughWrapper.map(({ call }) => [call, "ran"] as const),
    ...(terminalPatterns.some(isDoneWhereWritten)
      ? helperCalls.handOffs.map(({ call }) => [call, "responded"] as const)
      : []),
    ...terminals
      .filter((found) => found.done)
      .map(({ node }) => [node, "responded"] as const),
  ]);
  const unfollowed = [...helperCalls.unfollowed, ...elsewhere.marks];
  // A helper read for a caller lists the calls it can't follow, and its
  // caller gives the unread response for them.
  const floor =
    within === undefined &&
    (unfollowed.length > 0 || elsewhere.returns.size > 0)
      ? unreadFloorOf(func, terminalPatterns)
      : null;
  const errorName = handedErrorName(func, terminalPatterns);
  const errorPosition = handedErrorPosition(terminalPatterns);
  const writes = findStatusWrites(func, statusWrites, {
    barriers,
    resolution,
    errorParameter:
      errorPosition === undefined ? null : { func, position: errorPosition },
    ...(within === undefined ? {} : { substitutions: within.substitutions }),
  }).filter((site) => !writesTerminal(site.node, matched));
  const paths = computePathConditions(
    func,
    [...terminals.map(({ node }) => node), ...handOffs.map(({ call }) => call)],
    barriers,
    endings,
    keepsArms,
    writes.map(({ node }) => node),
    done,
  );
  const { byTerminal, placement, marks, conditionalMarks } = paths;
  const caughtOn = paths.caughtThrows ?? new Map<Node, CaughtThrow<Node>[][]>();
  // A path that a send suss read settled doesn't also send one it didn't
  // read. Its unread response is named after the last call that handed
  // the response object to code suss can't follow.
  const settling = settlingMarks(terminals, invocations, continuations, func);
  const unfollowedAt = new Set(unfollowed);
  const nothingSentOn = (unread: Node[]) =>
    pathsWithNothingSent(
      unread,
      settling,
      unfollowed,
      (marks) =>
        computePathConditions(
          func,
          unread,
          barriers,
          endings,
          keepsArms,
          marks,
          done,
        ),
      func,
    );
  const unreadText = new Map<Node, (string | null)[]>();
  const floorReturns =
    floor === null
      ? []
      : findTerminals(
          func,
          [floor.atReturn],
          barriers,
          resolution,
          originatesFrom,
          resolveCallee,
        ).filter(({ node }) => !matched.has(node));
  const unreadFound = [
    ...terminals.filter(({ terminal }) => terminal.unreadSend === true),
    ...floorReturns,
  ];
  if (unreadFound.length > 0) {
    const result = nothingSentOn(unreadFound.map(({ node }) => node));
    for (const found of unreadFound) {
      const added = floorReturns.includes(found);
      // `return reply` sends nothing suss read on any path, while another
      // return does so only on a path that handed the response on. It
      // stays a terminal on a path that sent already, which gives it none.
      const handsOn = elsewhere.returns.has(found.node);
      const kept = unreadWays(
        result.byTerminal.get(found.node) ?? [],
        result.marks.get(found.node) ?? [],
        result.caughtThrows?.get(found.node) ?? [],
        unfollowedAt,
        added && !handsOn,
      );
      byTerminal.set(found.node, kept.ways);
      unreadText.set(
        found.node,
        handsOn
          ? kept.texts.map((text) => text ?? returnedValueText(found.node))
          : kept.texts,
      );
      caughtOn.set(found.node, kept.caughtThrows);
      const placed = result.placement.get(found.node);
      if (added && (kept.ways.length > 0 || handsOn)) {
        terminals.push(found);
      }

      if (added && placed !== undefined) {
        placement.set(found.node, placed);
      }
    }
  }

  const statusSetAt = new Map(writes.map((site) => [site.node, site]));
  // The write a path's status comes from, or none when the path set none
  // and the terminal keeps its default.
  const writeKept = (
    passed: readonly Node[],
    keeps: WriteKept,
  ): StatusWriteSite | undefined => {
    const write = keeps === "first" ? passed[0] : passed.at(-1);
    return write === undefined ? undefined : statusSetAt.get(write);
  };
  const statusesOf = (site: StatusWriteSite | undefined): WrittenStatus[] => {
    if (site === undefined) {
      return [];
    }
    return conditionalMarks.has(site.node)
      ? [{ statusCode: { type: "dynamic", sourceText: site.node.getText() } }]
      : site.statuses;
  };
  const unfollowedHelpers = new Set(helperCalls.unfollowed);
  const handedOn = invocations.filter(({ node }) =>
    unfollowedHelpers.has(node),
  );

  // Synthesise a fall-through terminal when (a) the pack opted in by
  // including `{ type: "functionFallthrough" }` in its terminals,
  // (b) no existing terminal covers the default-path exit, and
  // (c) some path through the body runs off its end, or stays in an
  // endless loop, as a worker's does.
  //
  // Fall-through is a JS language fact (every function implicitly
  // returns `undefined`) but whether it counts as a *terminal* is
  // pack-specific: HTTP handlers treat no-response as a bug (no
  // synthetic terminal: `no matching terminals` stays empty so
  // downstream gap detection flags the handler); React event
  // handlers treat implicit return as normal (synthesised default
  // transition records the body's side effects). Pack opt-in via
  // the `functionFallthrough` match keeps the decision close to
  // where the semantics are declared.
  const fallthroughPattern =
    terminalPatterns.find(coversFallthrough) ?? floor?.atEnd;
  if (
    fallthroughPattern !== undefined &&
    (functionMayFallThrough(func) ||
      paths.fallthroughEnds.some((end) => end !== "endOfBody"))
  ) {
    const hasDefaultTerminal = terminals.some(({ node }) =>
      (byTerminal.get(node) ?? []).some(isDefaultConditionList),
    );
    if (!hasDefaultTerminal) {
      const synthetic = makeFallthroughTerminal(func, fallthroughPattern);
      // The synthetic terminal anchors at the body itself; its
      // condition lists are the paths that fall through the body's end.
      const unreadOffTheEnd = (): UnreadWays => {
        const result = nothingSentOn([synthetic.node]);
        return unreadWays(
          result.fallthrough,
          result.fallthroughMarks,
          result.fallthroughCaughtThrows ?? [],
          unfollowedAt,
          fallthroughPattern === floor?.atEnd,
        );
      };
      const kept =
        synthetic.terminal.unreadSend === true
          ? unreadOffTheEnd()
          : waysOffTheEnd(
              computePathConditions(
                func,
                [synthetic.node],
                barriers,
                endings,
                keepsArms,
              ),
              synthetic.terminal,
            );
      // An `if` whose arms both return is the last statement and isn't a
      // return, yet no path reaches the end of the body.
      if (kept.ways.length > 0) {
        terminals.push(synthetic);
        byTerminal.set(synthetic.node, kept.ways);
        unreadText.set(synthetic.node, kept.texts);
        caughtOn.set(synthetic.node, kept.caughtThrows);
      }
    }
  }

  const settled = new Map<Node, SettledCondition | null>();
  const handlers = handlersIn(func);
  const neverReturning = new Set(
    terminals.filter((one) => !isWholeTerminal(one)).map(({ node }) => node),
  );
  const endingCalls = new Map<Node, RawEffect>(
    invocations
      .filter((site) => neverReturning.has(site.node))
      .map((site) => [site.node, site.effect] as const),
  );
  const placedAt = (
    found: Omit<FoundTerminal, "source">,
  ): BranchOnPath<Node>[] => {
    const { node, terminal, whenAlso, sendsWrittenStatus, notDefault } = found;
    // A terminal that no path from the entry reaches doesn't make a
    // branch, since a terminal that cannot fire is not behavior.
    const conditionLists = byTerminal.get(node) ?? [];
    const marksOnPaths = marks.get(node) ?? [];
    const caughtOnPaths = caughtOn.get(node) ?? [];
    const loopAround = placement.get(node)?.loopAround;
    const raise = underHandlers(found, handlers, func);
    const endedBy = endingCalls.get(node);
    const branchOn = (
      infos: ConditionInfo[],
      caughtThrows: readonly CaughtThrow<Node>[],
      sent: RawTerminal,
      alsoWhen: readonly (RawCondition | undefined)[],
    ): BranchOnPath<Node> => {
      const fromError =
        sent.statusCode?.type === "dynamic"
          ? sent.statusCode.fromError
          : undefined;
      const handed =
        errorName === null ? null : handedErrorOn(infos, errorName, fromError);
      // When two terminals share a node, `whenAlso` is the only thing
      // that tells them apart. The path conditions cannot, because
      // both were reached exactly the same way.
      const conditions: RawCondition[] = [
        ...infos.map((info) =>
          withSettledCondition(
            conditionInfoToRawCondition(info, func),
            info.expression,
            settled,
            () =>
              info.expression === null
                ? null
                : settledConditionOf(info.expression, resolution),
          ),
        ),
        ...alsoWhen.flatMap((one) => (one === undefined ? [] : [one])),
      ];
      const branch: RawBranch = {
        conditions,
        terminal: sent,
        effects: [] as RawEffect[],
        location: sent.location,
        ...(loopAround === undefined ? {} : { loopAround }),
        ...skippedBy(caughtThrows),
        isDefault: notDefault !== true && isDefaultConditionList(infos),
        ...raise,
        ...(endedBy === undefined ? {} : { endedBy }),
        ...(handed === null ? {} : { handedError: handed }),
      };
      return { branch, terminal: node, caughtThrows };
    };
    const unreadOn = unreadText.get(node) ?? [];
    return conditionLists.flatMap((infos, at): BranchOnPath<Node>[] => {
      if (within !== undefined && !pathCanRun(infos, within.substitutions)) {
        return [];
      }
      const caughtThrows = caughtOnPaths[at] ?? [];
      const text = unreadOn[at] ?? null;
      const here: RawTerminal =
        text === null
          ? terminal
          : { ...terminal, statusCode: { type: "dynamic", sourceText: text } };
      if (sendsWrittenStatus === undefined) {
        return [branchOn(infos, caughtThrows, here, [whenAlso])];
      }
      const kept = writeKept(marksOnPaths[at] ?? [], sendsWrittenStatus);
      const sentAs = (
        sent: RawTerminal,
        alsoWhen: readonly (RawCondition | undefined)[],
      ): BranchOnPath<Node> =>
        withStatusDoubt(branchOn(infos, caughtThrows, sent, alsoWhen), {
          handedOn,
          kept: kept?.node,
          keeps: sendsWrittenStatus,
        });
      const written = statusesOf(kept);
      if (written.length === 0) {
        return [sentAs(here, [whenAlso])];
      }
      return written.map((status) =>
        sentAs({ ...here, statusCode: status.statusCode }, [
          whenAlso,
          status.whenAlso,
        ]),
      );
    });
  };
  const branchesAt = (node: Node, terminal: RawTerminal): RawBranch[] =>
    placedAt({ node, terminal }).map(({ branch }) => branch);
  const rawBranches = carryRethrows(terminals.flatMap(placedAt), (node) =>
    rethrownTry(node, func),
  );

  // Two branches with the same conditions, terminal and location are
  // one behaviour, however many paths the walk arrived by. Without
  // this, a status written as a choice repeats every arm on every path.
  const seenBranches = new Set<string>();
  const distinctBranches = rawBranches.filter((branch) => {
    const key = [
      branch.terminal.kind,
      JSON.stringify(branch.terminal.statusCode),
      branch.location.start,
      branch.location.end,
      branch.conditions.map((c) => `${c.polarity}:${c.sourceText}`).join(";"),
    ].join("\u001f");
    if (seenBranches.has(key)) {
      return false;
    }
    seenBranches.add(key);
    return true;
  });

  // The paths to each hand-off call, which a helper's endings are built
  // from. They skip the dedup, so two calls on one line stay apart.
  const reaching = handOffs.flatMap(({ call, site }) =>
    branchesAt(call, site.ending),
  );
  const placed = [...distinctBranches, ...reaching];

  // A call the terminal reader itself matched, `res.json(body)`, is the
  // terminal and would otherwise count twice. So is a status write that
  // passes nothing but the status, which the terminal sends.
  const terminalNodes = new Set([
    ...terminals.filter(isWholeTerminal).map(({ node }) => node),
    ...writes.filter((site) => !site.passesMore).map(({ node }) => node),
  ]);

  if (invocations.length > 0) {
    const sideEffects = invocations.filter(
      (i) => !writesTerminal(i.node, terminalNodes),
    );
    for (const branch of placed) {
      branch.effects = sideEffects
        .filter((i) => firesOn(invocationSite(i), branch))
        .map((i) => i.effect);
    }
  }

  // A recognized effect is additive to the invocation effect from the
  // same call, so it skips the terminal dedup and only takes the two
  // branch tests.
  const firing = new Map<RawBranch, RecognizedEffectLocation[]>();
  for (const branch of placed) {
    const located = recognized.filter((r) => firesOn(r, branch));
    const extra: Effect[] = located.map((r) => r.effect);
    if (extra.length > 0) {
      branch.extraEffects = [...(branch.extraEffects ?? []), ...extra];
    }
    firing.set(branch, located);
  }
  if (resolution !== undefined) {
    recordProvenance(func, firing, resolution);
  }

  return {
    branches: splitAtHandOffs(
      placed,
      handOffs.map(({ site }) => site),
    ),
    terminals,
    handOffs: handOffs.flatMap(({ call, site }) =>
      site.writesResponse === true ? [call] : [],
    ),
    unfollowed,
    ...(collectCallAccounting
      ? {
          callAccounting: invocations.map((site) =>
            accountFor(site, terminalNodes, distinctBranches),
          ),
        }
      : {}),
  };
}

/** Which of the tests in a function go on as separate paths. */
type KeepsArmsIn = (unit: FunctionRoot) => KeepsArms<ConditionNode>;

/** What the caller's own paths were read with, so a helper's are read the same way. */
interface HelperReading {
  terminalPatterns: TerminalPattern[];
  resolution: ResolutionStore | undefined;
  originatesFrom: OriginatesFrom | undefined;
  anchorCallsOf: AnchorCallsOf | undefined;
  resolveCallee: ResolveCallee | undefined;
  keepsArmsIn: KeepsArmsIn | undefined;
}

/** The calls that hand a helper the response, with the helper's paths, as the shared splitter takes them. */
function handOffSites(
  invocations: readonly InvocationEffectLocation[],
  terminalNodes: ReadonlySet<Node>,
  handOff: ResponseHandOffOptions,
  reading: HelperReading,
): HandOffCall<Node>[] {
  const sites: HandOffCall<Node>[] = [];
  const reader: HelperReader = {
    patterns: reading.terminalPatterns,
    branchesOf: (helper) => readHelper(helper, reading),
  };
  for (const site of invocations) {
    if (
      !Node.isCallExpression(site.node) ||
      writesTerminal(site.node, terminalNodes)
    ) {
      continue;
    }
    const handed = responseHandedAt(site.node, handOff);
    const helper =
      handed === null ? null : helperPathsFor(handed, reader, handOff);
    if (helper === null) {
      continue;
    }
    sites.push(
      handOffAt(
        site.node,
        invocationSite(site),
        helper,
        lineRangeOf(site.node),
      ),
    );
  }
  return sites;
}

/** The hand-off at the request call itself, when the call runs a project wrapper that tests the status. */
function wrapperHandOff(
  invocations: readonly InvocationEffectLocation[],
  handOff: ResponseHandOffOptions,
): HandOffCall<Node>[] {
  const paths = handOff.responseCallPaths;
  if (paths === undefined) {
    return [];
  }
  const call = handOff.responseCall;
  const invoked = invocations.find((one) => one.node === call);
  return [
    handOffAt(
      call,
      invoked === undefined
        ? { line: startLineOf(call) }
        : invocationSite(invoked),
      paths,
      lineRangeOf(call),
    ),
  ];
}

/** A call finishes after the calls written in its arguments, so it hands off after them. */
function inOrderRun(calls: HandOffCall<Node>[]): HandOffCall<Node>[] {
  return [...calls].sort((a, b) => a.call.getEnd() - b.call.getEnd());
}

/** A helper's paths, with none of its own effects or hand-offs. */
function readHelper(helper: FunctionRoot, reading: HelperReading): RawBranch[] {
  return extractRawBranches(
    helper,
    reading.terminalPatterns,
    [],
    [],
    NO_BARRIERS,
    reading.resolution,
    reading.originatesFrom,
    reading.anchorCallsOf,
    reading.resolveCallee,
    false,
    reading.keepsArmsIn,
  ).branches;
}

/**
 * Where one call the invocation walk visited ended up, read back from
 * the same predicates the branch pass above classifies a call with, so
 * the accounting can never disagree with what the pass actually did.
 */
function accountFor(
  site: InvocationEffectLocation,
  terminalNodes: ReadonlySet<Node>,
  branches: readonly RawBranch[],
): CallAccountingEntry {
  const { node, line } = site;
  const callee = invokedCallee(node);
  if (writesTerminal(node, terminalNodes)) {
    return { node, callee, line, outcome: "terminal" };
  }
  const call = invocationSite(site);
  if (branches.some((branch) => firesOn(call, branch))) {
    return { node, callee, line, outcome: "invocation" };
  }
  // A branch whose terminal runs at or after this call makes the call
  // reachable; firing on none of them despite that is a dropped call,
  // not dead code.
  const reachable = branches.some((branch) =>
    runsBefore(call.cleansUpFrom ?? line, branch.terminal.location.end),
  );
  return {
    node,
    callee,
    line,
    outcome: reachable ? "unrecorded" : "unreachable",
  };
}
