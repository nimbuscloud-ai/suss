// paths/pathConditions.ts, CFG-semantics path conditions.
//
// This file used to contain the whole enumeration engine, written
// directly against ts-morph nodes. It now has only what is
// TypeScript-specific: the
// function-body special cases (an ambient declaration, an
// expression-bodied arrow), the labeled-statement bail, and the
// degrade-on-catch wrapper. The enumeration itself (entry-to-terminal
// path walking, case-group lowering, loop opacification, the
// unmodeled-shape degradation) is `enumerateStructuredPaths` in
// @suss/extractor, operating on the StructuredStatement `lowering.ts`
// produces from this function's ts-morph AST. See
// design/roadmap-second-language.md, "Path engine: abstract it
// once".
//
// Replaces the legacy `collectEarlyReturns` + `collectAncestorBranches`
// pair with per-path enumeration: every entry-to-terminal control-flow
// path contributes its own condition conjunction, so a terminal reached
// along several paths becomes several RawBranches instead of one
// branch with a fabricated (or missing) conjunction. This is
// correctness principle #1, "every path maps to exactly one branch",
// implemented literally, and it closes the documented nested-guard and
// loop-return soundness gaps by construction:
//
//   - a guard nested one block deep contributes its own per-path
//     conditions (`if (a) { if (b) return; } T` sends T down the two
//     paths `[¬a]` and `[a, ¬b]`, never `[]` or `[¬a ∧ ¬b]`);
//   - paths that cross a loop whose body can exit the function get an
//     explicit opaque condition. Quantified-over-iterations facts are
//     not statically decidable, so the engine under-specifies rather
//     than fabricating one.
//
// Scope: the enumeration models if/else, switch (trailing-break
// bodies), loops (opaque-quantified), try/catch (opaque catch entry,
// a finally that may leave), break/continue (path enders), and
// expression-bodied arrows. Shapes it declines, labeled statements,
// switch fallthrough into a non-empty clause, a break before the end of
// a switch clause, and the path-count
// budget, degrade instead of falling back to the unsound legacy
// collectors: every terminal gets its enclosure conditions (ancestor
// branches are true gating facts regardless of flow shape) plus one
// opaque "unmodeled control flow" conjunct, so the transition abstains
// rather than over- or under-claiming. Under-specify freely; never
// fabricate.
//
// Expression-level branching below a statement (ternaries, `&&`/`||`,
// case clauses inside nested callbacks) still comes from the scoped
// ancestor walker, appended after the statement-level path conditions,
// the same composition order as the legacy pipeline, so condition
// lists (and therefore transition IDs) are byte-identical on shapes
// the legacy pipeline handled soundly.

import { Node, SyntaxKind } from "ts-morph";

import {
  type CaughtThrow,
  enumerateStructuredPaths,
  type KeepsArms,
  PathBudgetExceeded,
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
  isDescentStop,
  NO_BARRIERS,
  withDescentStops,
} from "../walk/descent.js";
import { forEachDescendantWhere } from "../walk/rawDescent.js";
import {
  type Endings,
  type LoweredFunctionBody,
  lowerExpressionBodyCallbacks,
  lowerFunctionBody,
  NO_ENDINGS,
} from "./lowering.js";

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

// ---------------------------------------------------------------------------
// Bail scan: constructs the enumeration doesn't model at the statement-flow level
// ---------------------------------------------------------------------------

/**
 * True when the unit-level statement flow contains a construct the
 * enumeration doesn't model. Labeled statements are TypeScript/
 * JavaScript syntax with no analogue this engine's other constructs
 * cover, so they stay a blanket bail here rather than a shape
 * `lowering.ts` has to represent. Nested function bodies don't count,
 * their control flow is not the unit's statement flow.
 */
function containsUnmodeledFlow(
  body: Node,
  func: Node,
  barriers: DescentBarriers,
): boolean {
  let found = false;
  forEachDescendantWhere(
    body,
    (raw) => !found && LABELS_AND_STOPS.has(raw.kind),
    (node) => {
      if (isDescentStop(node, func, barriers)) {
        return true;
      }
      found = Node.isLabeledStatement(node);
      return found;
    },
  );
  return found;
}

const LABELS_AND_STOPS = withDescentStops(SyntaxKind.LabeledStatement);

/**
 * An arrow written without braces has no statement flow, so its whole
 * body is one statement and every terminal in it lives there. The
 * callbacks written in the expression branch that statement the way they
 * would anywhere else, which is what a `.then` chain in this position
 * needs.
 */
function loweredExpressionBody(
  body: Node,
  terminalNodes: readonly Node[],
  func: Node,
  barriers: DescentBarriers,
): LoweredFunctionBody {
  const statement: StructuredStatement<ConditionNode> = {
    kind: "opaque",
    exitKind: null,
    callbacks: lowerExpressionBodyCallbacks(body, func, barriers),
  };
  return {
    statements: [statement],
    terminalsByStmt: new Map([[statement, terminalNodes]]),
    terminalHomeRaw: new Map(),
  };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Compute per-path conditions for every terminal in `terminalNodes`.
 * Total: shapes the enumeration declines (and budget blowouts) come
 * back as the degraded result, enclosure conditions plus an opaque
 * "unmodeled control flow" conjunct, never as an absence. `marks` are
 * nodes each path remembers passing, and the result says which ones.
 * `done` says which terminals a `finally` that returns can't take back.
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
      fallthroughMarks: [],
      placement: new Map(),
      conditionalMarks: NO_MARKS,
    };
  }
  if (containsUnmodeledFlow(body, func, barriers)) {
    return degradedResult(func, terminalNodes, "labeled statement");
  }

  let lowered: LoweredFunctionBody | undefined;
  try {
    const placed = [...terminalNodes, ...marks];
    lowered = Node.isBlock(body)
      ? lowerFunctionBody(body, placed, func, barriers, endings)
      : loweredExpressionBody(body, placed, func, barriers);
    const split = withMarksApart(lowered, marks);
    const result = enumerateStructuredPaths({
      statements: lowered.statements,
      terminalsByStmt: split.terminalsByStmt,
      marksByStmt: split.marksByStmt,
      isResult: (node) => !done.has(node),
      sendsResponse: (node) => done.get(node) === "responded",
      ...(keepsArms === undefined ? {} : { keepsArms }),
    });
    const homes = lowered.terminalHomeRaw;
    return {
      ...composeExpressionLevel(func, result, homes),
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
    const placement =
      lowered === undefined ? new Map() : placeTerminals(lowered);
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

/** The lowering's terminals with the marks taken out into a map of their own. */
function withMarksApart(
  lowered: LoweredFunctionBody,
  marks: readonly Node[],
): Required<
  Pick<
    StructuredPathConditionsInput<ConditionNode, Node>,
    "terminalsByStmt" | "marksByStmt"
  >
> {
  if (marks.length === 0) {
    return { terminalsByStmt: lowered.terminalsByStmt, marksByStmt: new Map() };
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
  for (const [statement, found] of lowered.terminalsByStmt) {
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
 * Append the expression-level walk (ternaries, &&/||, case clauses
 * inside nested callbacks) after the generic engine's statement-level
 * conditions for each terminal, the same composition order as the
 * legacy pipeline. `terminalHomeRaw` is the raw statement `lowering.ts`
 * found enclosing each terminal, the boundary the walk stops at.
 */
function composeExpressionLevel(
  func: FunctionRoot,
  result: StructuredPathConditionsResult<ConditionNode, Node>,
  terminalHomeRaw: ReadonlyMap<Node, Node>,
): Omit<PathConditionsResult, "conditionalMarks"> {
  const byTerminal = new Map<Node, TerminalPaths>();
  for (const [terminal, paths] of result.byTerminal) {
    const home = terminalHomeRaw.get(terminal) ?? func;
    const expressionLevel = collectAncestorConditionInfosBelow(terminal, home);
    byTerminal.set(
      terminal,
      paths.map((statementLevel) => [...statementLevel, ...expressionLevel]),
    );
  }
  return {
    byTerminal,
    marks: result.marks,
    fallthrough: result.fallthrough,
    fallthroughMarks: result.fallthroughMarks,
    caughtThrows: result.caughtThrows,
    fallthroughCaughtThrows: result.fallthroughCaughtThrows,
    placement: result.placement,
  };
}

/**
 * Sound degradation for shapes the enumeration declines. Enclosure
 * conditions (the ancestor walk: if-arms, catch clauses, ternary and
 * logical operands, case clauses) are true gating facts no matter how
 * unusual the surrounding flow is, a terminal inside `if (a)` is gated
 * on `a` regardless. What the walk cannot see (guards passed on the
 * way, labeled jumps, budget-truncated paths) is covered by one
 * opaque conjunct, so the transition abstains instead of claiming a
 * complete condition set. This replaced the legacy collectors as the
 * decline behavior: they produced claims on these shapes (missing or
 * over-conjoined guard negations); degradation trades that
 * unsoundness for a stated, sound under-specification.
 */
function degradedResult(
  func: FunctionRoot,
  terminalNodes: readonly Node[],
  reason: string,
  placement: Map<Node, TerminalPlacement> = new Map(),
): PathConditionsResult {
  const marker: ConditionInfo = unmodeledFlowCondition(reason);
  const body = func.getBody();
  const byTerminal = new Map<Node, TerminalPaths>();
  for (const terminal of terminalNodes) {
    if (body !== undefined && terminal === body) {
      continue; // synthetic fallthrough terminal
    }
    byTerminal.set(terminal, [
      [...collectAncestorConditionInfosBelow(terminal, func), marker],
    ]);
  }
  return {
    byTerminal,
    marks: new Map(),
    fallthrough: [[marker]],
    fallthroughMarks: [[]],
    placement,
    conditionalMarks: NO_MARKS,
  };
}
