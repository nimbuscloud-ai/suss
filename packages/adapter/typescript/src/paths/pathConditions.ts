/**
 * The conditions on each path from the start of a function to each of its
 * terminals, and off its end.
 *
 * The shared path engine walks the statements made from the function's
 * body. A test inside an expression, as in `return found ? json(found) :
 * none()`, isn't one of its branches, so it's added here from the syntax
 * around the terminal.
 *
 * Nothing is guessed where the engine can't follow the code, as for a
 * function with too many paths. Every terminal then has the conditions it's
 * written under, and one more that says why the rest is unknown.
 */

import { Node } from "ts-morph";

import {
  type CaughtThrow,
  enumerateStructuredPaths,
  type KeepsArms,
  PathBudgetExceeded,
  type PathEnd,
  placeTerminals,
  type StructuredPathConditionsInput,
  type StructuredPathConditionsResult,
  type StructuredStatement,
  type TerminalPlacement,
  UnmodeledFlow,
  unmodeledFlowCondition,
} from "@suss/extractor";

import {
  type ConditionInfo,
  type ConditionNode,
  collectAncestorConditionInfosBelow,
  type FunctionRoot,
} from "../conditions.js";
import {
  type DescentBarriers,
  NO_BARRIERS,
  runsInline,
} from "../walk/descent.js";
import {
  NO_ENDINGS,
  type StatementsIn,
  statementsOfFunction,
} from "./statementsIn.js";

import type { Endings } from "./bodyQuestions.js";

/** Paths for one terminal: each entry is one path's condition list. */
export type TerminalPaths = ConditionInfo[][];

export interface PathConditionsResult {
  /** Per-terminal paths, keyed by terminal node. */
  byTerminal: Map<Node, TerminalPaths>;
  /** The marks each path in `byTerminal` passed, in order, at the same index. */
  marks: Map<Node, Node[][]>;
  /**
   * Condition lists for paths that fall through the end of the body,
   * the synthetic `functionFallthrough` terminal's branches.
   */
  fallthrough: TerminalPaths;
  /** How each path in `fallthrough` ends, at the same index. */
  fallthroughEnds: PathEnd[];
  /** The marks each path in `fallthrough` passed, in order, at the same index. */
  fallthroughMarks: Node[][];
  /** The throws a handler caught on each path, at the same place as the path. */
  caughtThrows?: Map<Node, (readonly CaughtThrow<Node>[])[]>;
  fallthroughCaughtThrows?: (readonly CaughtThrow<Node>[])[];
  /** The loop around each terminal written in one, keyed by terminal node. */
  placement: Map<Node, TerminalPlacement>;
  /**
   * The marks written under a test inside their own statement, as in
   * `missing && res.status(404)`, which run on some of the paths through
   * that statement and not others, each with the tests it is under there.
   */
  conditionalMarks: ReadonlyMap<Node, readonly ConditionInfo[]>;
}

const NO_MARKS: ReadonlyMap<Node, readonly ConditionInfo[]> = new Map();

/**
 * The terminals a `finally` that returns can't take back: a call that has
 * run by then, and one that has responded. What a function returns or
 * throws isn't here, since the `finally` replaces it.
 */
export type DoneWhereWritten = ReadonlyMap<Node, "ran" | "responded">;

/**
 * The paths to every terminal in `terminalNodes`, whatever the function
 * looks like. `marks` are nodes each path remembers passing, and the
 * result says which ones. `done` says which terminals a `finally` that
 * returns can't take back.
 */
export function computePathConditions(
  func: FunctionRoot,
  terminalNodes: readonly Node[],
  barriers: DescentBarriers = NO_BARRIERS,
  endings: Endings = NO_ENDINGS,
  keepsArms?: KeepsArms<ConditionNode>,
  marks: readonly Node[] = [],
  done: DoneWhereWritten = new Map(),
): PathConditionsResult {
  const body = func.getBody();
  if (body === undefined) {
    // Ambient declaration, nothing to enumerate, nothing terminates.
    return {
      byTerminal: new Map(),
      marks: new Map(),
      fallthrough: [],
      fallthroughEnds: [],
      fallthroughMarks: [],
      placement: new Map(),
      conditionalMarks: NO_MARKS,
    };
  }

  // A caller passes the body itself to ask about the end of the function.
  // The body of an arrow without braces is a terminal like any other.
  const placed = [...terminalNodes, ...marks].filter(
    (node) => node !== body || !Node.isBlock(body),
  );
  let read: StatementsIn | undefined;
  try {
    read = statementsOfFunction(func, placed, {
      barriers,
      endings,
      keepsArms,
    });
    const split = withMarksApart(read, marks);
    const result = enumerateStructuredPaths({
      statements: read.statements,
      terminalsByStmt: split.terminalsByStmt,
      marksByStmt: split.marksByStmt,
      isResult: (node) => !done.has(node),
      sendsResponse: (node) => done.get(node) === "responded",
      ...(keepsArms === undefined ? {} : { keepsArms }),
    });
    const { homes } = read;
    return {
      ...withTestsInside(func, result, homes),
      conditionalMarks: new Map(
        marks.flatMap((mark) => {
          const tests = collectAncestorConditionInfosBelow(
            mark,
            homes.get(mark) ?? func,
          );
          return tests.length > 0 ? [[mark, tests] as const] : [];
        }),
      ),
    };
  } catch (error) {
    const placement = read === undefined ? new Map() : placeTerminals(read);
    if (error instanceof PathBudgetExceeded) {
      return degradedResult(
        func,
        terminalNodes,
        error.message === "" ? "path budget exceeded" : error.message,
        placement,
      );
    }
    if (error instanceof UnmodeledFlow) {
      return degradedResult(func, terminalNodes, error.message, placement);
    }
    throw error;
  }
}

/** The terminals with the marks taken out into a map of their own. */
function withMarksApart(
  read: StatementsIn,
  marks: readonly Node[],
): Required<
  Pick<
    StructuredPathConditionsInput<ConditionNode, Node>,
    "terminalsByStmt" | "marksByStmt"
  >
> {
  if (marks.length === 0) {
    return { terminalsByStmt: read.terminalsByStmt, marksByStmt: new Map() };
  }
  const isMark = new Set(marks);
  const terminalsByStmt = new Map<
    StructuredStatement<ConditionNode>,
    readonly Node[]
  >();
  const marksByStmt = new Map<
    StructuredStatement<ConditionNode>,
    readonly Node[]
  >();
  for (const [statement, found] of read.terminalsByStmt) {
    const own = found.filter((node) => !isMark.has(node));
    const passed = found.filter((node) => isMark.has(node));
    if (own.length > 0) {
      terminalsByStmt.set(statement, own);
    }
    if (passed.length > 0) {
      marksByStmt.set(statement, passed);
    }
  }
  return { terminalsByStmt, marksByStmt };
}

/**
 * The tests inside statements that a path has to pass to get to a node. In
 * `found && found.forEach((one) => { send(one); })` the callback's own
 * statement has none, and `found` is around the callback.
 */
function testsInside(
  node: Node,
  home: Node,
  func: FunctionRoot,
): ConditionInfo[] {
  const tests = collectAncestorConditionInfosBelow(node, home);
  if (home === func) {
    return tests;
  }
  const callback = home.getFirstAncestor(
    (one) => one === func || runsInline(one),
  );
  if (callback === undefined || callback === func) {
    return tests;
  }
  const statement = callback.getFirstAncestor(
    (one) => one === func || Node.isStatement(one),
  );
  return [...testsInside(callback, statement ?? func, func), ...tests];
}

/** Adds the tests inside statements after the ones on the path. */
function withTestsInside(
  func: FunctionRoot,
  result: StructuredPathConditionsResult<ConditionNode, Node>,
  homes: ReadonlyMap<Node, Node>,
): Omit<PathConditionsResult, "conditionalMarks"> {
  const byTerminal = new Map<Node, TerminalPaths>();
  for (const [terminal, paths] of result.byTerminal) {
    const reason = result.unread.get(terminal);
    if (reason !== undefined) {
      byTerminal.set(terminal, [conditionsAround(terminal, func, reason)]);
      continue;
    }
    const inside = testsInside(terminal, homes.get(terminal) ?? func, func);
    byTerminal.set(
      terminal,
      paths.map((onPath) => [...onPath, ...inside]),
    );
  }
  return {
    byTerminal,
    marks: result.marks,
    fallthrough: result.fallthrough,
    fallthroughEnds: result.fallthroughEnds,
    fallthroughMarks: result.fallthroughMarks,
    caughtThrows: result.caughtThrows,
    fallthroughCaughtThrows: result.fallthroughCaughtThrows,
    placement: result.placement,
  };
}

/**
 * For a function the engine can't follow. A terminal inside `if (a)` needs
 * `a` whatever the rest of the function does, so the conditions around it
 * are right. One more condition says that there may be others.
 */
const conditionsAround = (
  terminal: Node,
  func: FunctionRoot,
  reason: string,
): ConditionInfo[] => [
  ...collectAncestorConditionInfosBelow(terminal, func),
  unmodeledFlowCondition(reason),
];

function degradedResult(
  func: FunctionRoot,
  terminalNodes: readonly Node[],
  reason: string,
  placement: Map<Node, TerminalPlacement> = new Map(),
): PathConditionsResult {
  const body = func.getBody();
  const byTerminal = new Map<Node, TerminalPaths>();
  for (const terminal of terminalNodes) {
    if (body !== undefined && terminal === body) {
      continue; // synthetic fallthrough terminal
    }
    byTerminal.set(terminal, [conditionsAround(terminal, func, reason)]);
  }
  return {
    byTerminal,
    marks: new Map(),
    fallthrough: [[unmodeledFlowCondition(reason)]],
    fallthroughEnds: ["endOfBody"],
    fallthroughMarks: [[]],
    placement,
    conditionalMarks: NO_MARKS,
  };
}
