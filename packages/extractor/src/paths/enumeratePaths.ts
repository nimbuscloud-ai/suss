/**
 * The path engine, written against `StructuredStatement` rather than any one
 * language. Every control-flow path from entry to a terminal contributes its
 * own conjunction of conditions, so a terminal you can reach along several
 * paths becomes several entries instead of one branch with an invented
 * conjunction, or none at all.
 *
 * Nothing here touches a language-specific AST node. A language adapter
 * lowers its own tree into `StructuredStatement` and hands that over.
 *
 * On a construct it does not model, or on too many paths, the engine throws
 * `UnmodeledFlow` or `PathBudgetExceeded`, and the caller falls back to
 * enclosure conditions plus an opaque conjunct instead of guessing.
 */

import { CATCH_ENTRY_TEXT } from "@suss/behavioral-ir";

import type {
  CaseGroup,
  CaughtIn,
  ConditionInfo,
  ConditionSource,
  ExitKind,
  LineRange,
  StatementBlock,
  StructuredStatement,
} from "./structuredStatement.js";

/** The cap on how many paths to enumerate. Past it the caller falls back to degraded conditions. */
export const MAX_PATHS = 256;

/** A construct the engine does not model, such as a stray break in a switch clause or a finally that exits. Callers catch this and degrade. */
export class UnmodeledFlow extends Error {}

/** The path budget was exceeded. Callers catch this and degrade. */
export class PathBudgetExceeded extends Error {}

// ---------------------------------------------------------------------------
// Path elements
// ---------------------------------------------------------------------------

/**
 * One condition on a path, before it is classified per terminal. When
 * `branchStmt` is set, how the condition ends up classified (explicit
 * versus earlyReturn or earlyThrow) depends on whether the
 * terminal being recorded is still inside that statement's own subtree.
 * When it is null, the source was already settled when the condition was
 * built: switch groups, catch entry, loop synthesis.
 */
interface PathCond<Cond> {
  readonly info: ConditionInfo<Cond>;
  readonly branchStmt: StructuredStatement<Cond> | null;
  readonly oppositeExit: ExitKind;
  /** For a switch group's test, which switch and which group, so the arms can fold back together. */
  readonly arm?: SwitchArm<Cond>;
  /**
   * Set on a step that records a mark the path passed instead of a
   * condition: the caller's handle for it, from `marksByStmt`.
   */
  readonly mark?: unknown;
  /**
   * Set on a step that records where one of a try's handlers caught a
   * throw on the path. It is left out of the conditions and out of the
   * comparisons that merge paths.
   */
  readonly caughtAt?: CaughtAt<Cond>;
}

interface CaughtAt<Cond> {
  readonly thrown: StructuredStatement<Cond>;
  readonly caught: CaughtIn;
}

/**
 * The step a path gets when a try's handlers catch a throw on it. Each
 * throw has one per try, so two paths with the same caught throw can
 * still merge.
 */
function caughtThrowStep<Cond, Terminal>(
  thrown: StructuredStatement<Cond>,
  caught: CaughtIn,
  ctx: Ctx<Cond, Terminal>,
): PathCond<Cond> {
  const bySite =
    ctx.caughtThrowSteps.get(thrown) ?? new Map<unknown, PathCond<Cond>>();
  ctx.caughtThrowSteps.set(thrown, bySite);
  const known = bySite.get(caught.site);
  if (known !== undefined) {
    return known;
  }
  const step = untestedStep<Cond>({ caughtAt: { thrown, caught } });
  bySite.set(caught.site, step);
  return step;
}

function isCaughtThrow<Cond>(cond: PathCond<Cond>): boolean {
  return cond.caughtAt !== undefined;
}

function withoutCaughtThrows<Cond>(path: PathCond<Cond>[]): PathCond<Cond>[] {
  return path.some(isCaughtThrow)
    ? path.filter((cond) => !isCaughtThrow(cond))
    : path;
}

/** The throws a handler caught on the path, in order. */
function caughtThrowsOn<Cond, Terminal>(
  path: readonly PathCond<Cond>[],
  ctx: Ctx<Cond, Terminal>,
): readonly CaughtThrow<Terminal>[] {
  const found: CaughtThrow<Terminal>[] = [];
  for (const cond of path) {
    if (cond.caughtAt !== undefined) {
      const { thrown, caught } = cond.caughtAt;
      found.push({
        thrown: ctx.terminalsByStmt.get(thrown) ?? [],
        site: caught.site,
        surely: caught.surely,
        ...(caught.skipped === undefined ? {} : { skipped: caught.skipped }),
      });
    }
  }
  return found.length === 0 ? NO_CAUGHT_THROWS : found;
}

const NO_CAUGHT_THROWS: readonly never[] = [];

interface SwitchArm<Cond> {
  readonly switchStmt: StructuredStatement<Cond>;
  readonly group: number;
}

function branchCond<Cond>(
  branchStmt: StructuredStatement<Cond>,
  condition: { sourceText: string; expression: Cond | null },
  polarity: "positive" | "negative",
  oppositeExit: ExitKind,
): PathCond<Cond> {
  return {
    info: {
      sourceText: condition.sourceText,
      polarity,
      source: "explicit",
      expression: condition.expression,
    },
    branchStmt,
    oppositeExit,
  };
}

/** A condition whose source was settled when it was built: switch groups, catch entry, loop synthesis. */
function fixedCond<Cond>(
  condition: { sourceText: string; expression: Cond | null },
  polarity: "positive" | "negative",
  source: ConditionSource,
): PathCond<Cond> {
  return {
    info: {
      sourceText: condition.sourceText,
      polarity,
      source,
      expression: condition.expression,
    },
    branchStmt: null,
    oppositeExit: null,
  };
}

const LOOP_ITERATION_TEXT = "some iteration of: ";

const loopIterationCond = <Cond>(headerText: string): PathCond<Cond> =>
  fixedCond<Cond>(
    { sourceText: `${LOOP_ITERATION_TEXT}${headerText}`, expression: null },
    "positive",
    "explicit",
  );

/** Whether the engine added this condition for a path that enters a handler, or runs a loop's body at least once. */
export function entersHandlerOrLoop<Cond>(info: ConditionInfo<Cond>): boolean {
  return (
    info.expression === null &&
    info.polarity === "positive" &&
    (info.sourceText === CATCH_ENTRY_TEXT ||
      info.sourceText.startsWith(LOOP_ITERATION_TEXT))
  );
}

/** How a loop that something in its body ended is described, for the path where nothing did. */
const NOT_LEFT_BY = {
  return: "earlyReturn",
  throw: "earlyThrow",
  break: "explicit",
} as const satisfies Record<string, ConditionSource>;

const loopCompletedCond = <Cond>(
  headerText: string,
  exit: keyof typeof NOT_LEFT_BY,
): PathCond<Cond> =>
  fixedCond<Cond>(
    { sourceText: `loop exited via ${exit}: ${headerText}`, expression: null },
    "negative",
    NOT_LEFT_BY[exit],
  );

/** The catch entry condition, stable across languages so transition IDs stay stable. */
function catchEntryCond<Cond>(tried: LineRange | undefined): PathCond<Cond> {
  const entered = fixedCond<Cond>(
    { sourceText: CATCH_ENTRY_TEXT, expression: null },
    "positive",
    "catchBlock",
  );
  return tried === undefined
    ? entered
    : { ...entered, info: { ...entered.info, handlerOf: tried } };
}

/**
 * Settle the condition sources for one terminal. A condition whose branch
 * statement encloses the terminal's home statement is an `explicit`
 * ancestor branch. A negative condition passed on the way is an early
 * return or an early throw when the guard it failed would have left the
 * unit; when the other arm ran on and rejoined, nothing returned early
 * and the condition is as explicit as the guard itself.
 */
function classify<Cond>(
  path: PathCond<Cond>[],
  home: StructuredStatement<Cond> | null,
  isAncestorOrSelf: (
    a: StructuredStatement<Cond>,
    b: StructuredStatement<Cond>,
  ) => boolean,
): ConditionInfo<Cond>[] {
  return path.filter(isCondition).map((cond) => {
    if (cond.branchStmt === null) {
      return cond.info;
    }
    const encloses = home !== null && isAncestorOrSelf(cond.branchStmt, home);
    if (
      encloses ||
      cond.info.polarity === "positive" ||
      cond.oppositeExit === null
    ) {
      return { ...cond.info, source: "explicit" as const };
    }
    const source: ConditionSource =
      cond.oppositeExit === "throw" ? "earlyThrow" : "earlyReturn";
    return { ...cond.info, source };
  });
}

const isCondition = <Cond>(step: PathCond<Cond>): boolean =>
  step.mark === undefined && step.caughtAt === undefined;

/** A step with no test of its own, which a path keeps to record what it passed. */
function untestedStep<Cond>(
  what: Pick<PathCond<Cond>, "mark" | "caughtAt">,
): PathCond<Cond> {
  return {
    info: {
      sourceText: "",
      polarity: "positive",
      source: "explicit",
      expression: null,
    },
    branchStmt: null,
    oppositeExit: null,
    ...what,
  };
}

/** The marks a path passed, in the order it passed them. */
function marksOn<Cond, Terminal>(path: PathCond<Cond>[]): Terminal[] {
  return path.flatMap((step) =>
    step.mark === undefined ? [] : [step.mark as Terminal],
  );
}

/**
 * The step that records a mark. A mark has no test, so two paths that
 * passed it share the one step, and paths that differ only in a branch
 * they took before it still merge.
 */
function markStep<Cond, Terminal>(
  ctx: Ctx<Cond, Terminal>,
  mark: Terminal,
): PathCond<Cond> {
  const known = ctx.markSteps.get(mark);
  if (known !== undefined) {
    return known;
  }
  const step = untestedStep<Cond>({ mark });
  ctx.markSteps.set(mark, step);
  return step;
}

// ---------------------------------------------------------------------------
// Structural helpers over the lowered tree
// ---------------------------------------------------------------------------

/**
 * Every direct statement child, across every construct that has one. A
 * body of a function in it counts, so a terminal inside one is found and has
 * this statement as an ancestor.
 */
function childrenOf<Cond>(
  stmt: StructuredStatement<Cond>,
): StatementBlock<Cond> {
  return [
    ...ownBlocksOf(stmt),
    ...(stmt.callbacks ?? []).flat(),
    ...(stmt.stored ?? []).flat(),
    ...(stmt.later ?? []).flat(),
  ];
}

function ownBlocksOf<Cond>(
  stmt: StructuredStatement<Cond>,
): StatementBlock<Cond> {
  if (stmt.kind === "if") {
    return stmt.elseBody === null
      ? stmt.thenBody
      : [...stmt.thenBody, ...stmt.elseBody];
  }
  if (stmt.kind === "switch") {
    return stmt.groups.flatMap((g) => g.body);
  }
  if (stmt.kind === "loop" || stmt.kind === "block") {
    return stmt.body;
  }
  if (stmt.kind === "try") {
    return [
      ...stmt.tryBody,
      ...(stmt.elseBody ?? []),
      ...stmt.handlers.flat(),
      ...(stmt.finallyBody ?? []),
    ];
  }
  return [];
}

/**
 * Does this statement's subtree contain a bare `break` that does not belong
 * to a nested loop or switch, since those own their own breaks? Every clause
 * in a switch or match must either end its own path or be the case this
 * check clears, or the whole switch degrades rather than guess where the
 * jump goes.
 */
function hasStrayBreak<Cond>(nodes: StatementBlock<Cond>): boolean {
  return nodes.some((node) => {
    if (node.kind === "exit" && node.exit === "break") {
      return true;
    }
    if (node.kind === "switch" || node.kind === "loop") {
      return false;
    }
    return hasStrayBreak(ownBlocksOf(node));
  });
}

export function exitKindOfList<Cond>(stmts: StatementBlock<Cond>): ExitKind {
  let sawReturn = false;
  for (const stmt of stmts) {
    if (stmt.exitKind === "throw") {
      return "throw";
    }
    if (stmt.exitKind === "return") {
      sawReturn = true;
    }
  }
  return sawReturn ? "return" : null;
}

// ---------------------------------------------------------------------------
// Enumeration state
// ---------------------------------------------------------------------------

interface EngineState<Cond, Terminal> {
  byTerminal: Map<Terminal, ConditionInfo<Cond>[][]>;
  /** The marks on each path in `byTerminal`, at the same index. */
  marks: Map<Terminal, Terminal[][]>;
  /** The throws a handler caught on each path in `byTerminal`, at the same index. */
  caughtThrows: Map<Terminal, (readonly CaughtThrow<Terminal>[])[]>;
  fallthrough: ConditionInfo<Cond>[][];
  staying: StayingPath<Cond>[];
  unread: Map<Terminal, string>;
  pathCount: number;
  /** The callback bodies, try bodies, loops and blocks being walked, innermost last. */
  open: OpenBody<Cond, Terminal>[];
}

/**
 * A body a path can leave by something other than its end. A return or a
 * throw inside a callback leaves the callback and not the unit, so its
 * path goes to `exits`, and the enclosing flow picks it up again once the
 * callback is done. A throw in a try body that one of the try's handlers
 * may catch goes to that handler's list in `caught`. A path that jumps out
 * of a block goes to `left`, and on from the end of the block. A path that
 * leaves a try with a cleanup waits in `leaving` until the cleanup ran.
 * One that jumps out of an endless loop waits in `jumps`. That's null for
 * a loop that can end by itself.
 */
type OpenBody<Cond, Terminal> =
  | { readonly kind: "callback"; readonly exits: PathCond<Cond>[][] }
  | {
      readonly kind: "loop";
      readonly jumps: WayOut<Cond, Terminal>[] | null;
    }
  | {
      readonly kind: "block";
      readonly site: unknown;
      readonly left: PathCond<Cond>[][];
    }
  | {
      readonly kind: "try";
      readonly site: unknown;
      readonly caught: PathCond<Cond>[][][];
    }
  | {
      readonly kind: "cleanup";
      readonly leaving: WayOut<Cond, Terminal>[];
    };

type ExitStatement<Cond> = Extract<StructuredStatement<Cond>, { kind: "exit" }>;

type LoopStatement<Cond> = Extract<StructuredStatement<Cond>, { kind: "loop" }>;

/** A path that gets to an endless loop and doesn't leave it again. */
interface StayingPath<Cond> {
  readonly path: PathCond<Cond>[];
  readonly loop: LoopStatement<Cond>;
}

/** A path from an exit to where the exit goes. */
interface WayOut<Cond, Terminal> {
  readonly exit: ExitStatement<Cond>;
  readonly path: PathCond<Cond>[];
  /** What the path ends with once it's out, unless a cleanup on the way ends it. */
  readonly results: readonly Terminal[];
}

interface Ctx<Cond, Terminal> {
  readonly terminalsByStmt: ReadonlyMap<
    StructuredStatement<Cond>,
    readonly Terminal[]
  >;
  readonly keepsArms: KeepsArms<Cond>;
  readonly marksByStmt: ReadonlyMap<
    StructuredStatement<Cond>,
    readonly Terminal[]
  >;
  readonly markSteps: Map<Terminal, PathCond<Cond>>;
  /** The step a path gets when a try catches each throw, per try. */
  readonly caughtThrowSteps: Map<
    StructuredStatement<Cond>,
    Map<unknown, PathCond<Cond>>
  >;
  /** Null when the caller doesn't say. See `StructuredPathConditionsInput`. */
  readonly isResult: ((terminal: Terminal) => boolean) | null;
  readonly sendsResponse: (terminal: Terminal) => boolean;
  readonly state: EngineState<Cond, Terminal>;
  readonly isAncestorOrSelf: (
    a: StructuredStatement<Cond>,
    b: StructuredStatement<Cond>,
  ) => boolean;
}

function chargeBudget(
  state: Pick<EngineState<unknown, unknown>, "pathCount">,
): void {
  state.pathCount++;
  if (state.pathCount > MAX_PATHS) {
    throw new PathBudgetExceeded(
      `path budget exceeded, more than ${MAX_PATHS} paths`,
    );
  }
}

/** Throws once more paths are open at one point than the budget allows. */
function limitOpenPaths(paths: readonly unknown[]): void {
  if (paths.length > MAX_PATHS) {
    throw new PathBudgetExceeded(
      `path budget exceeded, more than ${MAX_PATHS} paths`,
    );
  }
}

function recordTerminal<Cond, Terminal>(
  ctx: Ctx<Cond, Terminal>,
  terminal: Terminal,
  home: StructuredStatement<Cond>,
  path: PathCond<Cond>[],
): void {
  chargeBudget(ctx.state);
  const info = classify(path, home, ctx.isAncestorOrSelf);
  const existing = ctx.state.byTerminal.get(terminal) ?? [];
  existing.push(info);
  ctx.state.byTerminal.set(terminal, existing);
  const marks = ctx.state.marks.get(terminal) ?? [];
  marks.push(marksOn(path));
  ctx.state.marks.set(terminal, marks);
  const caughtThrows = ctx.state.caughtThrows.get(terminal) ?? [];
  caughtThrows.push(caughtThrowsOn(path, ctx));
  ctx.state.caughtThrows.set(terminal, caughtThrows);
}

/** Whether this statement's subtree contains any of the caller's terminals. */
function containsTerminal<Cond, Terminal>(
  ctx: Ctx<Cond, Terminal>,
  stmt: StructuredStatement<Cond>,
): boolean {
  if ((ctx.terminalsByStmt.get(stmt)?.length ?? 0) > 0) {
    return true;
  }
  return childrenOf(stmt).some((child) => containsTerminal(ctx, child));
}

/** Whether a path through the statement can pass one of the caller's marks. */
function containsMark<Cond, Terminal>(
  ctx: Ctx<Cond, Terminal>,
  stmt: StructuredStatement<Cond>,
): boolean {
  return (
    ctx.marksByStmt.has(stmt) ||
    childrenOf(stmt).some((child) => containsMark(ctx, child))
  );
}

/** Whether a throw in the statement may go into a handler, which then runs from that throw's path. */
function containsCaughtThrow<Cond>(stmt: StructuredStatement<Cond>): boolean {
  if (stmt.kind === "exit" && (stmt.caughtIn?.length ?? 0) > 0) {
    return true;
  }
  return childrenOf(stmt).some(containsCaughtThrow);
}

/** The blocks around these statements that something in them jumps out of. */
function blocksLeftBy<Cond>(stmts: StatementBlock<Cond>): Set<unknown> {
  const left = new Set<unknown>();
  for (const stmt of stmts) {
    if (stmt.kind === "exit") {
      if (stmt.exit === "leave" && stmt.site !== undefined) {
        left.add(stmt.site);
      }
      continue;
    }
    for (const site of blocksLeftBy(childrenOf(stmt))) {
      if (stmt.kind !== "block" || site !== stmt.site) {
        left.add(site);
      }
    }
  }
  return left;
}

// ---------------------------------------------------------------------------
// Per-kind step handlers
// ---------------------------------------------------------------------------

function stepIf<Cond, Terminal>(
  stmt: Extract<StructuredStatement<Cond>, { kind: "if" }>,
  path: PathCond<Cond>[],
  ctx: Ctx<Cond, Terminal>,
): PathCond<Cond>[][] {
  const thenExit = exitKindOfList(stmt.thenBody);
  const elseExit =
    stmt.elseBody === null ? null : exitKindOfList(stmt.elseBody);

  const thenPath = [
    ...path,
    branchCond(stmt, stmt.condition, "positive", elseExit),
  ];
  // With a written else, failing the test runs that arm, so it is never
  // an early return.
  const elsePath = [
    ...path,
    branchCond(
      stmt,
      stmt.condition,
      "negative",
      stmt.elseBody === null ? thenExit : null,
    ),
  ];

  const out: PathCond<Cond>[][] = [];
  out.push(...enumerate(ctx, stmt.thenBody, thenPath));
  if (stmt.elseBody !== null) {
    out.push(...enumerate(ctx, stmt.elseBody, elsePath));
  } else {
    out.push(elsePath);
  }
  return out;
}

function stepSwitch<Cond, Terminal>(
  stmt: Extract<StructuredStatement<Cond>, { kind: "switch" }>,
  path: PathCond<Cond>[],
  ctx: Ctx<Cond, Terminal>,
): PathCond<Cond>[][] {
  const out: PathCond<Cond>[][] = [];
  const negations: PathCond<Cond>[] = [];
  let defaultRanBody = false;

  for (let i = 0; i < stmt.groups.length; i++) {
    const group: CaseGroup<Cond> = stmt.groups[i] as CaseGroup<Cond>;
    const fallthroughSafe = i === stmt.groups.length - 1;

    if (hasStrayBreak(group.body)) {
      throw new UnmodeledFlow("non-trailing break in switch clause");
    }

    const arm: SwitchArm<Cond> = { switchStmt: stmt, group: i };
    const groupPath =
      group.condition === null
        ? [...path, ...negations]
        : [
            ...path,
            { ...fixedCond(group.condition, "positive", "explicit"), arm },
          ];
    const conts = enumerate(ctx, group.body, groupPath);
    if (conts.length > 0) {
      if (!group.hasTrailingBreak && !fallthroughSafe) {
        throw new UnmodeledFlow("fallthrough into a non-empty switch clause");
      }
      out.push(...conts);
    }

    if (group.condition === null) {
      defaultRanBody = true;
    } else {
      const exit = exitKindOfList(group.body);
      const negationSource: ConditionSource =
        exit === "throw"
          ? "earlyThrow"
          : exit === "return"
            ? "earlyReturn"
            : "explicit";
      negations.push({
        ...fixedCond(group.condition, "negative", negationSource),
        arm,
      });
    }
  }

  if (!defaultRanBody) {
    // No default body ran: values matching no bodied group fall
    // through the switch unchanged.
    out.push([...path, ...negations]);
  }
  return out;
}

function stepLoop<Cond, Terminal>(
  stmt: LoopStatement<Cond>,
  path: PathCond<Cond>[],
  ctx: Ctx<Cond, Terminal>,
): PathCond<Cond>[][] {
  const header = stmt.condition.sourceText;
  const bodyExit = exitKindOfList(stmt.body);
  const leavesBlock = blocksLeftBy(stmt.body).size > 0;
  const jumps: WayOut<Cond, Terminal>[] | null =
    stmt.isEndless === true ? [] : null;

  if (
    containsTerminal(ctx, stmt) ||
    containsCaughtThrow(stmt) ||
    leavesBlock ||
    (bodyExit !== null && isInCleanedUpTry(ctx))
  ) {
    // Whatever a path gets to from inside the body has the path so far, an
    // opaque "some iteration" condition (the loop may never run), and its
    // own branching. The paths to the end of a round are dropped here.
    inside(ctx, { kind: "loop", jumps }, () =>
      enumerate(ctx, stmt.body, [...path, loopIterationCond(header)]),
    );
  }

  const notEnded = [
    ...path,
    ...(bodyExit === null ? [] : [loopCompletedCond<Cond>(header, bodyExit)]),
  ];
  if (jumps === null) {
    const past = leavesBlock ? [loopCompletedCond<Cond>(header, "break")] : [];
    return [[...notEnded, ...past]];
  }

  // The tests on the way to a `break` are about the last round, and the
  // rounds before it ran too. So only the marks the path passed are kept.
  for (const { exit, path: jumped } of jumps) {
    const marks = jumped.filter(({ mark }) => mark !== undefined);
    const before = path.filter(({ mark }) => mark !== undefined).length;
    const passed = [...notEnded, ...marks.slice(before)];
    goOut({ exit, path: passed, results: [] }, ctx);
  }

  if (jumps.length === 0) {
    stayIn({ path: notEnded, loop: stmt }, ctx);
  }
  return [];
}

/**
 * Keeps a path that stays in an endless loop, as in a worker. Without it,
 * what the loop does would be on no path of the unit. The flow around a
 * callback goes on whatever the callback does, and a loop around this one
 * has a path of its own that covers it.
 */
function stayIn<Cond, Terminal>(
  staying: StayingPath<Cond>,
  { state }: Ctx<Cond, Terminal>,
): void {
  const around = [...state.open]
    .reverse()
    .find(({ kind }) => kind === "callback" || kind === "loop");
  if (around?.kind === "callback") {
    around.exits.push(staying.path);
  } else if (around === undefined) {
    state.staying.push(staying);
  }
}

/** The paths that got to the end of the block, and the ones that jumped out of it. */
function stepBlock<Cond, Terminal>(
  stmt: Extract<StructuredStatement<Cond>, { kind: "block" }>,
  path: PathCond<Cond>[],
  ctx: Ctx<Cond, Terminal>,
): PathCond<Cond>[][] {
  const left: PathCond<Cond>[][] = [];
  const ran = inside(ctx, { kind: "block", site: stmt.site, left }, () =>
    enumerate(ctx, stmt.body, path),
  );

  const after = [...ran, ...left];
  // A loop's rounds aren't a branch that paths can be merged over. When
  // nothing in the block ends the unit, every path gets here anyway.
  const isOnePath =
    after.length > 0 &&
    exitKindOfList(stmt.body) === null &&
    isLeftByALoop(stmt.body, stmt.site) &&
    after.every((each) => onlyTests(each.slice(path.length), ctx.keepsArms));
  return isOnePath ? [path] : after;
}

function isLeftByALoop<Cond>(
  stmts: StatementBlock<Cond>,
  site: unknown,
): boolean {
  return stmts.some((stmt) =>
    stmt.kind === "loop"
      ? blocksLeftBy(stmt.body).has(site)
      : isLeftByALoop(childrenOf(stmt), site),
  );
}

/** Whether these steps are all tests, and none of them is one whose arms the caller keeps apart. */
function onlyTests<Cond>(
  steps: readonly PathCond<Cond>[],
  keepsArms: KeepsArms<Cond>,
): boolean {
  return steps.every(
    (step) =>
      isCondition(step) &&
      (step.info.expression === null || !keepsArms(step.info.expression)),
  );
}

function stepTry<Cond, Terminal>(
  stmt: Extract<StructuredStatement<Cond>, { kind: "try" }>,
  path: PathCond<Cond>[],
  ctx: Ctx<Cond, Terminal>,
): PathCond<Cond>[][] {
  const clauses = [
    ...stmt.tryBody,
    ...(stmt.elseBody ?? []),
    ...stmt.handlers.flat(),
  ];
  const { finallyBody } = stmt;
  if (finallyBody === null) {
    return stepClauses(stmt, path, ctx);
  }

  const finallyEnds =
    exitKindOfList(finallyBody) !== null ||
    finallyBody.some((s) => containsTerminal(ctx, s));
  const changesTheWay = finallyEnds || mayLeave(finallyBody);
  if (ctx.isResult !== null && changesTheWay) {
    const leaving: WayOut<Cond, Terminal>[] = [];
    const ran = inside(ctx, { kind: "cleanup", leaving }, () =>
      stepClauses(stmt, path, ctx),
    );
    return stepCleanup(finallyBody, ran, leaving, ctx);
  }

  // Without knowing what a return in the finally takes the place of, how it
  // interleaves with an earlier one would be a guess. When nothing before it
  // ends, every path runs it last.
  if (
    finallyEnds &&
    (mayLeave(clauses) || clauses.some((s) => containsTerminal(ctx, s)))
  ) {
    throw new UnmodeledFlow("finally block with exits or terminals");
  }

  const ran = stepClauses(stmt, path, ctx);
  return changesTheWay
    ? ran.flatMap((before) => enumerate(ctx, finallyBody, before))
    : ran;
}

/** The paths that got to the end of the try body, the else body or a handler. */
function stepClauses<Cond, Terminal>(
  stmt: Extract<StructuredStatement<Cond>, { kind: "try" }>,
  path: PathCond<Cond>[],
  ctx: Ctx<Cond, Terminal>,
): PathCond<Cond>[][] {
  const caught: PathCond<Cond>[][][] = stmt.handlers.map(() => []);
  const tried = inside(ctx, { kind: "try", site: stmt.site, caught }, () =>
    enumerate(ctx, stmt.tryBody, path),
  );
  // The handlers don't cover the else body, so it runs with the try closed.
  const unraised =
    stmt.elseBody === null ? tried : enumerateFrom(ctx, stmt.elseBody, tried);
  const catchPath = [...path, catchEntryCond<Cond>(stmt.lines)];
  const handled = stmt.handlers.flatMap((handler, at) => {
    const thrown = caught[at] ?? [];
    const isCovered = stmt.throwsFirst === true && thrown.length > 0;
    return enumerateFrom(
      ctx,
      handler,
      isCovered ? thrown : [catchPath, ...thrown],
    );
  });
  return [...unraised, ...withoutRepeats(handled)];
}

/**
 * Walks a cleanup after every way out of its try. A path that gets to the
 * end of it goes on to where it was going. One that ends in it never gets
 * there, so what it was about to return or throw is lost.
 */
function stepCleanup<Cond, Terminal>(
  cleanup: StatementBlock<Cond>,
  ran: PathCond<Cond>[][],
  leaving: readonly WayOut<Cond, Terminal>[],
  ctx: Ctx<Cond, Terminal>,
): PathCond<Cond>[][] {
  // A path that sent a response has its outcome, whatever is returned later.
  const responded = withoutResults(ctx);
  const ctxFor = (exit: ExitStatement<Cond>) =>
    hasResponded(ctx, exit) ? responded : ctx;

  if (leavesOnEveryPath(cleanup)) {
    const pathsIn = (one: Ctx<Cond, Terminal>) =>
      leaving
        .filter(({ exit }) => ctxFor(exit) === one)
        .map(({ path }) => path);
    enumerateFrom(responded, cleanup, pathsIn(responded));
    return enumerateFrom(ctx, cleanup, [...ran, ...pathsIn(ctx)]);
  }

  const byExit = new Map<ExitStatement<Cond>, WayOut<Cond, Terminal>[]>();
  for (const way of leaving) {
    byExit.set(way.exit, [...(byExit.get(way.exit) ?? []), way]);
  }

  for (const [exit, ways] of byExit) {
    const starts = ways.map(({ path }) => path);
    const results = ways[0]?.results ?? [];
    for (const path of enumerateFrom(ctxFor(exit), cleanup, starts)) {
      goOut({ exit, path, results }, ctx);
    }
  }
  return enumerateFrom(ctx, cleanup, ran);
}

function hasResponded<Cond, Terminal>(
  ctx: Ctx<Cond, Terminal>,
  exit: ExitStatement<Cond>,
): boolean {
  return (ctx.terminalsByStmt.get(exit) ?? []).some(ctx.sendsResponse);
}

/** Records what runs on a path and none of the results it ends with. */
function withoutResults<Cond, Terminal>(
  ctx: Ctx<Cond, Terminal>,
): Ctx<Cond, Terminal> {
  return {
    ...ctx,
    terminalsByStmt: new Map(
      [...ctx.terminalsByStmt].map(([stmt, terminals]) => [
        stmt,
        terminals.filter((terminal) => ctx.isResult?.(terminal) !== true),
      ]),
    ),
  };
}

/** Walks something with one more body open around it. */
function inside<Cond, Terminal, Result>(
  ctx: Ctx<Cond, Terminal>,
  body: OpenBody<Cond, Terminal>,
  walk: () => Result,
): Result {
  ctx.state.open.push(body);
  try {
    return walk();
  } finally {
    ctx.state.open.pop();
  }
}

/** Whether a cleanup that the engine walks is still to come on the way out. */
const isInCleanedUpTry = <Cond, Terminal>({
  state,
}: Ctx<Cond, Terminal>): boolean =>
  state.open.some(({ kind }) => kind === "cleanup");

/**
 * Whether a return or a throw anywhere in these statements, a jump out of a
 * block around them, or a break or a continue outside a loop of their own,
 * can leave them early.
 */
function mayLeave<Cond>(nodes: StatementBlock<Cond>): boolean {
  return blocksLeftBy(nodes).size > 0 || mayEnd(nodes, false);
}

function mayEnd<Cond>(nodes: StatementBlock<Cond>, inLoop: boolean): boolean {
  return nodes.some((node) => {
    if (node.kind === "exit" && node.exit === "leave") {
      return node.site === undefined && !inLoop;
    }
    if (node.kind === "exit") {
      return ENDS_THE_UNIT.has(node.exit) || !inLoop;
    }
    if (node.exitKind !== null) {
      return true;
    }
    return mayEnd(ownBlocksOf(node), inLoop || node.kind === "loop");
  });
}

/**
 * The paths with each different one once. Handlers that run to their end
 * without a test of their own all leave the same path behind, so a try
 * with several of them opens as many paths as a try with one.
 */
function withoutRepeats<Cond>(paths: PathCond<Cond>[][]): PathCond<Cond>[][] {
  if (paths.length < 2) {
    return paths;
  }
  const kept: PathCond<Cond>[][] = [];
  for (const path of paths) {
    const repeats = kept.some((other) => samePath(other, path));
    if (!repeats) {
      kept.push(path);
    }
  }
  return kept;
}

const ENDS_THE_UNIT: ReadonlySet<ExitStatement<unknown>["exit"]> = new Set([
  "return",
  "throw",
  "quit",
]);

/** Every exit ends its path here. `goOut` decides where the path turns up again. */
function stepExit<Cond, Terminal>(
  stmt: ExitStatement<Cond>,
  path: PathCond<Cond>[],
  ctx: Ctx<Cond, Terminal>,
): PathCond<Cond>[][] {
  const results = (ctx.terminalsByStmt.get(stmt) ?? []).filter((terminal) =>
    waitsForCleanup(ctx, stmt, terminal),
  );
  goOut({ exit: stmt, path, results }, ctx);
  return [];
}

/** Whether a cleanup may still end the path before the function gives this back. */
const waitsForCleanup = <Cond, Terminal>(
  ctx: Ctx<Cond, Terminal>,
  stmt: StructuredStatement<Cond>,
  terminal: Terminal,
): boolean =>
  stmt.kind === "exit" &&
  (stmt.exit === "return" || stmt.exit === "throw") &&
  ctx.isResult?.(terminal) === true &&
  isInCleanedUpTry(ctx);

/** Takes a path outward through the bodies around it, up to the one its exit goes to. */
function goOut<Cond, Terminal>(
  way: WayOut<Cond, Terminal>,
  ctx: Ctx<Cond, Terminal>,
): void {
  const last = [...ctx.state.open].reverse().find((body) => {
    const stops = stopsAt[body.kind] as (
      body: OpenBody<unknown, unknown>,
      way: WayOut<unknown, unknown>,
      ctx: AnyCtx,
    ) => boolean;
    return stops(body, way, ctx as AnyCtx);
  });
  if (last?.kind === "cleanup") {
    return;
  }

  for (const result of way.results) {
    recordTerminal(ctx, result, way.exit, way.path);
  }
}

type StopsAt = {
  readonly [Kind in OpenBody<unknown, unknown>["kind"]]: (
    body: Extract<OpenBody<unknown, unknown>, { readonly kind: Kind }>,
    way: WayOut<unknown, unknown>,
    ctx: AnyCtx,
  ) => boolean;
};

/** What each body around an exit does with the path, and whether the path goes no further out. */
const stopsAt: StopsAt = {
  // A callback ends without ending the unit, so the flow around it goes on.
  callback: ({ exits }, { exit, path }) => {
    if (isJump(exit)) {
      return false;
    }

    if (ENDS_THE_UNIT.has(exit.exit)) {
      exits.push(path);
    }
    return true;
  },
  block: ({ site, left }, { exit, path }) => {
    const isLeft = isJump(exit) && exit.site === site;
    if (isLeft) {
      left.push(path);
    }
    return isLeft;
  },
  loop: ({ jumps }, way) => {
    if (!isJump(way.exit)) {
      return !ENDS_THE_UNIT.has(way.exit.exit);
    }
    jumps?.push(way);
    return jumps !== null;
  },
  try: ({ site, caught }, { exit, path }, ctx) => {
    const taken =
      exit.exit === "throw"
        ? exit.caughtIn?.find((one) => one.site === site)
        : undefined;
    if (taken === undefined) {
      return false;
    }

    for (const handler of taken.handlers) {
      caught[handler]?.push([...path, caughtThrowStep(exit, taken, ctx)]);
    }
    return taken.surely;
  },
  cleanup: ({ leaving }, way) => {
    const runs = way.exit.exit !== "quit";
    if (runs) {
      leaving.push(way);
    }
    return runs;
  },
};

/** A jump to the end of a block, which can be outside a callback, as for a `break` in a Ruby block. */
const isJump = ({ exit, site }: ExitStatement<unknown>): boolean =>
  exit === "leave" && site !== undefined;

/** Anything else is a pass-through, because it does not branch the path. */
function stepOpaque<Cond, Terminal>(
  _stmt: Extract<StructuredStatement<Cond>, { kind: "opaque" }>,
  path: PathCond<Cond>[],
  _ctx: Ctx<Cond, Terminal>,
): PathCond<Cond>[][] {
  return [path];
}

// The step handlers are generic, so the table is typed against `unknown` and
// cast at its one call site. Cond and Terminal are erased at runtime, so the
// cast is exact.
type AnyStructuredStatement = StructuredStatement<unknown>;
type AnyPathCond = PathCond<unknown>;
type AnyCtx = Ctx<unknown, unknown>;

type StepHandlers = {
  [K in AnyStructuredStatement["kind"]]: (
    stmt: Extract<AnyStructuredStatement, { kind: K }>,
    path: AnyPathCond[],
    ctx: AnyCtx,
  ) => AnyPathCond[][];
};

const stepHandlers: StepHandlers = {
  if: stepIf,
  switch: stepSwitch,
  loop: stepLoop,
  block: stepBlock,
  try: stepTry,
  exit: stepExit,
  opaque: stepOpaque,
};

/**
 * Walk one callback body and give back every path through it: the ones
 * that ran off its end, plus the ones a return or a throw ended, since
 * neither ends the unit. An empty result would mean nothing gets past
 * the statement, which is never true of a callback.
 */
function stepCallback<Cond, Terminal>(
  ctx: Ctx<Cond, Terminal>,
  body: StatementBlock<Cond>,
  path: PathCond<Cond>[],
): PathCond<Cond>[][] {
  const exits: PathCond<Cond>[][] = [];
  const fellThrough = inside(ctx, { kind: "callback", exits }, () =>
    enumerate(ctx, body, path),
  );
  const out = [...fellThrough, ...exits];
  return out.length === 0 ? [path] : out;
}

/**
 * Walks a function that is only stored. Its tests say nothing about the
 * function around it, unless it passes a mark there. A middleware that stores
 * `(err) => { if (err) return next(err); ... }` does go on through it.
 */
function stepStored<Cond, Terminal>(
  ctx: Ctx<Cond, Terminal>,
  body: StatementBlock<Cond>,
  paths: PathCond<Cond>[][],
): PathCond<Cond>[][] {
  if (!body.some((stmt) => containsMark(ctx, stmt))) {
    stepLater(ctx, body, paths);
    return paths;
  }
  const through = paths.flatMap((path) => stepCallback(ctx, body, path));
  limitOpenPaths(through);
  return through;
}

/**
 * Walks a function that runs later. It has a path budget of its own, and
 * when it can't be read, only its own terminals are given up. The function
 * around it doesn't depend on what this one does.
 */
function stepLater<Cond, Terminal>(
  ctx: Ctx<Cond, Terminal>,
  body: StatementBlock<Cond>,
  paths: PathCond<Cond>[][],
): void {
  const { state } = ctx;
  const { pathCount } = state;
  state.pathCount = 0;
  try {
    for (const path of paths) {
      stepCallback(ctx, body, path);
    }
  } catch (error) {
    const reason = reasonToDegrade(error);
    if (reason === null) {
      throw error;
    }
    giveUpOn(ctx, body, reason);
  } finally {
    state.pathCount = pathCount;
  }
}

/** Leaves each terminal in these statements with one path, under the opaque condition. */
function giveUpOn<Cond, Terminal>(
  ctx: Ctx<Cond, Terminal>,
  stmts: StatementBlock<Cond>,
  reason: string,
): void {
  const { state } = ctx;
  for (const stmt of stmts) {
    for (const terminal of ctx.terminalsByStmt.get(stmt) ?? []) {
      state.byTerminal.set(terminal, [[unmodeledFlowCondition(reason)]]);
      state.marks.set(terminal, [[]]);
      state.caughtThrows.set(terminal, [[]]);
      state.unread.set(terminal, reason);
    }
    giveUpOn(ctx, childrenOf(stmt), reason);
  }
}

function stepStatement<Cond, Terminal>(
  ctx: Ctx<Cond, Terminal>,
  stmt: StructuredStatement<Cond>,
  path: PathCond<Cond>[],
): PathCond<Cond>[][] {
  // The callbacks run first, so `return chain.then(cb)` still gets what the
  // callback decided. Each one multiplies the paths, so a long chain is
  // checked after every link instead of once the statement is done.
  let paths: PathCond<Cond>[][] = [path];
  for (const body of stmt.callbacks ?? []) {
    paths = paths.flatMap((each) => stepCallback(ctx, body, each));
    limitOpenPaths(paths);
  }
  for (const body of stmt.stored ?? []) {
    paths = stepStored(ctx, body, paths);
  }
  for (const body of stmt.later ?? []) {
    stepLater(ctx, body, paths);
  }
  // A terminal in the same statement counts as written after its marks.
  const marks = (ctx.marksByStmt.get(stmt) ?? []).map((mark) =>
    markStep(ctx, mark),
  );
  if (marks.length > 0) {
    paths = paths.map((each) => [...each, ...marks]);
  }

  const ownTerminals = (ctx.terminalsByStmt.get(stmt) ?? []).filter(
    (terminal) => !waitsForCleanup(ctx, stmt, terminal),
  );
  for (const each of withRejoined(paths)) {
    for (const terminal of ownTerminals) {
      recordTerminal(ctx, terminal, stmt, each);
    }
  }

  const handler = stepHandlers[stmt.kind] as (
    stmt: AnyStructuredStatement,
    path: AnyPathCond[],
    ctx: AnyCtx,
  ) => AnyPathCond[][];
  return paths.flatMap(
    (each) =>
      handler(
        stmt as AnyStructuredStatement,
        each as AnyPathCond[],
        ctx as AnyCtx,
      ) as PathCond<Cond>[][],
  );
}

/**
 * The one position where two paths disagree about the same branch, or null
 * when they disagree about nothing or about more than that. Conditions from a
 * shared prefix are the same objects, so this compares by identity.
 */
function soleDisagreement<Cond>(
  left: PathCond<Cond>[],
  right: PathCond<Cond>[],
  keepsArms: KeepsArms<Cond>,
): number | null {
  if (left.length !== right.length) {
    return null;
  }
  let found: number | null = null;
  for (let at = 0; at < left.length; at++) {
    const one = left[at];
    const other = right[at];
    if (one === other) {
      continue;
    }
    if (found !== null) {
      return null;
    }
    if (
      one === undefined ||
      other === undefined ||
      one.branchStmt === null ||
      one.branchStmt !== other.branchStmt ||
      one.info.polarity === other.info.polarity
    ) {
      return null;
    }
    found = at;
  }
  const test = found === null ? null : (left[found]?.info.expression ?? null);
  return test !== null && keepsArms(test) ? null : found;
}

/**
 * Two paths that reach the next statement differing only over one branch
 * reach it whether that branch fired or not, so the two become one path
 * without it. The arms recorded their own terminals on the way through
 * and keep their conditions. This keeps a run of guards from multiplying:
 * nine that each rejoin are one path into the next statement rather than
 * five hundred and twelve. It is not applied to the paths a body returns,
 * since no statement follows those. A test whose arms the caller keeps
 * is not merged over, so each arm goes on as a path of its own.
 */
function mergeRejoined<Cond>(
  paths: PathCond<Cond>[][],
  keepsArms: KeepsArms<Cond> = KEEPS_NO_ARMS,
): PathCond<Cond>[][] {
  if (!paths.some((path) => path.some(isCaughtThrow))) {
    return mergeConditions(paths, keepsArms);
  }
  // A path merged from several, or the same as another, also covers one
  // that ran what a caught throw skipped, so only a path left as it was
  // keeps its caught throws.
  const marked = new Map<PathCond<Cond>[], PathCond<Cond>[]>();
  const conditions = paths.map((path) => {
    const only = withoutCaughtThrows(path);
    if (only !== path) {
      marked.set(only, path);
    }
    return only;
  });
  return mergeConditions(conditions, keepsArms).map((path) => {
    const original = marked.get(path);
    return original === undefined ||
      conditions.some((other) => other !== path && samePath(other, path))
      ? path
      : original;
  });
}

function samePath<Cond>(
  one: readonly PathCond<Cond>[],
  other: readonly PathCond<Cond>[],
): boolean {
  return (
    one.length === other.length && one.every((cond, at) => cond === other[at])
  );
}

function mergeConditions<Cond>(
  paths: PathCond<Cond>[][],
  keepsArms: KeepsArms<Cond>,
): PathCond<Cond>[][] {
  // Every pass that merges leaves fewer paths, so this ends. One merge can
  // make the next possible, as in an else-if chain merging from its last
  // arm up, so it runs until a pass merges nothing.
  let current = paths;
  for (;;) {
    const next =
      mergePairs(current, keepsArms) ?? foldSwitchArms(current, keepsArms);
    if (next === null) {
      return withoutRepeats(current);
    }
    current = next;
  }
}

/** One pass of the pairwise merge, or null when no two paths merge. */
function mergePairs<Cond>(
  current: PathCond<Cond>[][],
  keepsArms: KeepsArms<Cond>,
): PathCond<Cond>[][] | null {
  const out: PathCond<Cond>[][] = [];
  const taken = new Set<number>();
  let mergedAny = false;
  for (let i = 0; i < current.length; i++) {
    if (taken.has(i)) {
      continue;
    }
    let combined = current[i] as PathCond<Cond>[];
    for (let j = i + 1; j < current.length; j++) {
      if (taken.has(j)) {
        continue;
      }
      const at = soleDisagreement(
        combined,
        current[j] as PathCond<Cond>[],
        keepsArms,
      );
      if (at === null) {
        continue;
      }
      combined = [...combined.slice(0, at), ...combined.slice(at + 1)];
      taken.add(j);
      mergedAny = true;
      break;
    }
    out.push(combined);
  }
  return mergedAny ? out : null;
}

/**
 * A switch's arms rejoin the way an else-if chain's do. The path that
 * matched none of the groups and the path through the last group reach
 * the next statement whichever ran, so they become one path without that
 * group's negation, and then the group before it, as far up as the arms
 * all run on. A group's own path has only its own test, where an else-if
 * arm also has the negations of the arms before it, so folding from the
 * last group up is the order that matches the chain. A switch whose
 * unmatched path does not reach the next statement does not fold, as an
 * else-if chain ending in a return does not. Null when no switch folds.
 */
function foldSwitchArms<Cond>(
  paths: PathCond<Cond>[][],
  keepsArms: KeepsArms<Cond>,
): PathCond<Cond>[][] | null {
  for (const [at, unmatched] of paths.entries()) {
    for (const negations of unmatchedSegments(unmatched)) {
      const arms = foldableArms(paths, unmatched, negations, keepsArms);
      if (arms.length === 0) {
        continue;
      }
      const folded = [
        ...unmatched.slice(0, negations.end - arms.length),
        ...unmatched.slice(negations.end),
      ];
      const gone = new Set([at, ...arms]);
      const first = Math.min(...gone);
      return paths.flatMap((path, index) => {
        if (index === first) {
          return [folded];
        }
        return gone.has(index) ? [] : [path];
      });
    }
  }
  return null;
}

/** Where a path records that it matched none of a switch's groups, one negation per group in group order. */
interface UnmatchedSegment {
  readonly start: number;
  readonly end: number;
}

/** Each run of one switch's negated group tests on the path. */
function unmatchedSegments<Cond>(path: PathCond<Cond>[]): UnmatchedSegment[] {
  const segments: UnmatchedSegment[] = [];
  let at = 0;
  while (at < path.length) {
    const arm = negatedArmAt(path, at);
    if (arm === null) {
      at++;
      continue;
    }
    let end = at + 1;
    while (negatedArmAt(path, end)?.switchStmt === arm.switchStmt) {
      end++;
    }
    segments.push({ start: at, end });
    at = end;
  }
  return segments;
}

function negatedArmAt<Cond>(
  path: PathCond<Cond>[],
  at: number,
): SwitchArm<Cond> | null {
  const cond = path[at];
  return cond?.arm !== undefined && cond.info.polarity === "negative"
    ? cond.arm
    : null;
}

/**
 * The paths through the last groups of the unmatched path's switch that
 * agree with it everywhere else, from the last group up. It stops at the
 * first group with no such path, and at a group whose arms the caller
 * keeps.
 */
function foldableArms<Cond>(
  paths: PathCond<Cond>[][],
  unmatched: PathCond<Cond>[],
  negations: UnmatchedSegment,
  keepsArms: KeepsArms<Cond>,
): number[] {
  const found: number[] = [];
  for (let at = negations.end - 1; at >= negations.start; at--) {
    const negation = unmatched[at] as PathCond<Cond>;
    const test = negation.info.expression;
    if (test !== null && keepsArms(test)) {
      break;
    }
    const arm = paths.findIndex((path) =>
      isArmOf(path, unmatched, negations, negation),
    );
    if (arm === -1) {
      break;
    }
    found.push(arm);
  }
  return found;
}

/** Whether `path` went through the group `negation` tests, and agrees with the unmatched path before and after the switch. */
function isArmOf<Cond>(
  path: PathCond<Cond>[],
  unmatched: PathCond<Cond>[],
  negations: UnmatchedSegment,
  negation: PathCond<Cond>,
): boolean {
  const taken = path[negations.start];
  if (
    taken?.info.polarity !== "positive" ||
    taken.arm?.switchStmt !== negation.arm?.switchStmt ||
    taken.arm?.group !== negation.arm?.group
  ) {
    return false;
  }
  const expected = [
    ...unmatched.slice(0, negations.start),
    taken,
    ...unmatched.slice(negations.end),
  ];
  return (
    path.length === expected.length &&
    path.every((cond, at) => cond === expected[at])
  );
}

/**
 * The paths as walked, and, when some of them rejoined, what they come
 * to with the branch they disagreed over taken back off. Both are true
 * of the code: each arm of a closing `if`/`else` says what it did, and
 * the rejoined path says the unit got here whichever arm ran, so it is
 * the default path. Nothing is added when nothing rejoined,
 * so a guard that ended one arm early leaves no such claim behind.
 */
function withRejoined<Cond>(paths: PathCond<Cond>[][]): PathCond<Cond>[][] {
  const walked = withoutRepeats(paths);
  const merged = mergeRejoined(walked);
  if (merged.length === walked.length) {
    return walked;
  }
  const rejoined = merged.filter(
    (path) => !walked.some((one) => samePath(one, path)),
  );
  return [...rejoined, ...walked];
}

/** Whether every path through these statements ends before what is written after them. */
export function leavesOnEveryPath<Cond>(
  statements: StatementBlock<Cond>,
): boolean {
  const paths = pathsUnlessUnread<Cond, never>(statements, new Map());
  return paths !== null && !paths.fallthroughEnds.includes("endOfBody");
}

/** Whether every path through the statements of a function ends in an error that leaves the function. */
export function throwsOnEveryPath<Cond>(
  statements: StatementBlock<Cond>,
): boolean {
  const comesBack = new Map(
    endsWithoutError(statements).map((end) => [end, [end]] as const),
  );
  const paths = pathsUnlessUnread(statements, comesBack);
  return (
    paths !== null &&
    paths.fallthrough.length === 0 &&
    [...paths.byTerminal.values()].every((ways) => ways.length === 0)
  );
}

/** Every `return` of a function and every call that ends the process, without the ones in its callbacks. */
function endsWithoutError<Cond>(
  statements: StatementBlock<Cond>,
): StructuredStatement<Cond>[] {
  return statements.flatMap((one) =>
    one.kind === "exit"
      ? one.exit === "return" || one.exit === "quit"
        ? [one]
        : []
      : endsWithoutError(ownBlocksOf(one)),
  );
}

/** The paths to these ends, or null for statements that the engine can't follow or that have too many paths. */
function pathsUnlessUnread<Cond, Terminal>(
  statements: StatementBlock<Cond>,
  terminalsByStmt: ReadonlyMap<StructuredStatement<Cond>, readonly Terminal[]>,
): StructuredPathConditionsResult<Cond, Terminal> | null {
  try {
    return enumerateStructuredPaths({
      statements,
      terminalsByStmt,
      isResult: () => true,
    });
  } catch (error) {
    if (reasonToDegrade(error) === null) {
      throw error;
    }
    return null;
  }
}

/**
 * Enumerate paths through a statement list. Returns the condition prefixes
 * of every path that falls through past the end, which are the continuations
 * the caller resumes from.
 */
function enumerate<Cond, Terminal>(
  ctx: Ctx<Cond, Terminal>,
  stmts: StatementBlock<Cond>,
  prefix: PathCond<Cond>[],
): PathCond<Cond>[][] {
  return enumerateFrom(ctx, stmts, [[...prefix]]);
}

/** The same, for several paths that reach the statements at once. */
function enumerateFrom<Cond, Terminal>(
  ctx: Ctx<Cond, Terminal>,
  stmts: StatementBlock<Cond>,
  starts: PathCond<Cond>[][],
): PathCond<Cond>[][] {
  let frontiers = starts;

  for (const stmt of stmts) {
    const nextFrontiers: PathCond<Cond>[][] = [];
    for (const path of mergeRejoined(frontiers, ctx.keepsArms)) {
      nextFrontiers.push(...stepStatement(ctx, stmt, path));
    }
    frontiers = nextFrontiers;
    limitOpenPaths(frontiers);
    if (frontiers.length === 0) {
      break; // every path exited, the rest is unreachable
    }
  }
  return frontiers;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export interface StructuredPathConditionsInput<Cond, Terminal> {
  /** The unit's top-level statements, in source order. */
  statements: StatementBlock<Cond>;
  /**
   * Every StructuredStatement reachable from `statements`, mapped to the
   * caller's terminals found directly at that node: at its own position
   * (a return, throw, or opaque leaf) or, for a branching construct, in
   * its header or test expression. A lowering builds this at the same
   * time as the tree, so the engine never walks a raw source AST to find
   * where a terminal is.
   */
  terminalsByStmt: ReadonlyMap<StructuredStatement<Cond>, readonly Terminal[]>;
  /**
   * The tests whose arms go on as separate paths after they rejoin, so
   * a terminal later in the body is reached once under each arm. A
   * client's caller keeps the arms of a test on the response status,
   * since which statuses it handles is the point of reading it, even
   * when neither arm returns. Every other test is merged away as usual.
   */
  keepsArms?: KeepsArms<Cond>;
  /**
   * Statements that change what a later terminal does without ending
   * the path, each mapped to the caller's handles for them: a status
   * set on the response before it is sent. A path remembers each mark
   * it passed, in order, and the result says which. Two paths that
   * passed different marks stay apart, so a mark in one arm of an `if`
   * gives a terminal after it one path through each arm.
   */
  marksByStmt?: ReadonlyMap<StructuredStatement<Cond>, readonly Terminal[]>;
  /**
   * Whether a terminal is what the function gives back or throws, and not
   * something that's done where it's written, like sending a response. A
   * `finally` on the way out may return something else in its place. Without
   * this, a body is given up when a path ends before a cleanup that does so.
   */
  isResult?: (terminal: Terminal) => boolean;
  /**
   * Whether a terminal sends the response where it's written, as in
   * `return res.json(order)`. What a `finally` returns after it isn't an
   * outcome of that path. Left out, no terminal does.
   */
  sendsResponse?: (terminal: Terminal) => boolean;
}

/** Whether the arms of the test written as this condition go on as separate paths. */
export type KeepsArms<Cond> = (condition: Cond) => boolean;

const KEEPS_NO_ARMS = (): boolean => false;

export interface StructuredPathConditionsResult<Cond, Terminal> {
  /** The paths to each terminal, keyed by the caller's own terminal handle. */
  byTerminal: Map<Terminal, ConditionInfo<Cond>[][]>;
  /** The marks each path in `byTerminal` passed, in order, at the same index. */
  marks: Map<Terminal, Terminal[][]>;
  /**
   * The throws a handler caught on each path, at the same index as the
   * path in `byTerminal`. What a throw skipped in its try body did not run
   * on that path.
   */
  caughtThrows: Map<Terminal, (readonly CaughtThrow<Terminal>[])[]>;
  /** Condition lists for paths that fall through the end of the body, and last the ones that stay in an endless loop. */
  fallthrough: ConditionInfo<Cond>[][];
  /** How each path in `fallthrough` ends, at the same index. */
  fallthroughEnds: PathEnd[];
  /** The marks each path in `fallthrough` passed, at the same index. */
  fallthroughMarks: Terminal[][];
  /**
   * The throws a handler caught on each path in `fallthrough`, at the same
   * index. A path that stays in a loop has one more entry, without a throw,
   * for the lines after the loop.
   */
  fallthroughCaughtThrows: (readonly CaughtThrow<Terminal>[])[];
  /** Where each terminal is written, for the terminals inside a loop or a cleanup body. */
  placement: Map<Terminal, TerminalPlacement>;
  /**
   * The terminals in a function that is given back and that the engine gave
   * up on, with the reason. Each has the opaque condition as its only path,
   * and a caller that can find the conditions around it should add those.
   */
  unread: Map<Terminal, string>;
}

/**
 * A path gets to the end of the body, or it stays in an endless loop. A
 * return or a throw in a `loopWithExits` has a path of its own, which
 * runs what the loop does as well.
 */
export type PathEnd = "endOfBody" | "loop" | "loopWithExits";

type OffTheEnd<Cond, Terminal> = Pick<
  StructuredPathConditionsResult<Cond, Terminal>,
  "fallthrough" | "fallthroughEnds" | "fallthroughMarks"
> & { fallthroughCaughtThrows?: (readonly CaughtThrow<Terminal>[])[] };

/**
 * The paths on which a handler gives the response of its end. A request
 * gets none while the handler stays in a loop. So when a return or a throw
 * can end the loop, only the path to that one is kept.
 */
export function pathsThatRespond<Cond, Terminal>(
  paths: OffTheEnd<Cond, Terminal>,
): OffTheEnd<Cond, Terminal> {
  const responds = (_: unknown, at: number) =>
    paths.fallthroughEnds[at] !== "loopWithExits";
  const caught = paths.fallthroughCaughtThrows;
  return {
    fallthrough: paths.fallthrough.filter(responds),
    fallthroughEnds: paths.fallthroughEnds.filter(responds),
    fallthroughMarks: paths.fallthroughMarks.filter(responds),
    ...(caught === undefined
      ? {}
      : { fallthroughCaughtThrows: caught.filter(responds) }),
  };
}

/** A throw that one of a try's handlers caught, and so went into that handler with its path. */
export interface CaughtThrow<Terminal> {
  /** The caller's terminals at the throw. */
  readonly thrown: readonly Terminal[];
  /** The `site` of the try. */
  readonly site: unknown;
  /** Whether one of its handlers surely caught it, so it went no further out. */
  readonly surely: boolean;
  /** The lines of the try body the throw jumped over, from its `CaughtIn`. */
  readonly skipped?: LineRange;
}

/** Which loop and which try a terminal is written in, as effect placement reads them. */
export interface TerminalPlacement {
  /**
   * The lines of the outermost loop the terminal is in. Anything else
   * written in those lines may have run on an earlier pass.
   */
  loopAround?: { start: number; end: number };
  /**
   * For a terminal in a `finally` or `ensure` body, the first line of the
   * outermost try it cleans up after. It runs on every path that got
   * that far, including one that left the try early.
   */
  cleansUpFrom?: number;
  /**
   * For a terminal in a handler or an else body, the lines of the other
   * clauses of each try it is in. Only one clause of a try runs.
   */
  otherClauses?: readonly LineRange[];
  /** The lines of each try whose body the terminal is in. */
  triedIn?: readonly LineRange[];
}

function buildParentMap<Cond>(
  statements: StatementBlock<Cond>,
): Map<StructuredStatement<Cond>, StructuredStatement<Cond> | null> {
  const parentOf = new Map<
    StructuredStatement<Cond>,
    StructuredStatement<Cond> | null
  >();
  const visit = (
    stmt: StructuredStatement<Cond>,
    parent: StructuredStatement<Cond> | null,
  ): void => {
    parentOf.set(stmt, parent);
    for (const child of childrenOf(stmt)) {
      visit(child, stmt);
    }
  };
  for (const stmt of statements) {
    visit(stmt, null);
  }
  return parentOf;
}

type ParentMap<Cond> = ReadonlyMap<
  StructuredStatement<Cond>,
  StructuredStatement<Cond> | null
>;

/**
 * Which loop and which try each terminal is written in. A lowering that
 * gave its loops and tries no `lines` gets no placement for them.
 */
export function placeTerminals<Cond, Terminal>(
  input: Pick<
    StructuredPathConditionsInput<Cond, Terminal>,
    "statements" | "terminalsByStmt"
  >,
  parentOf: ParentMap<Cond> = buildParentMap(input.statements),
): Map<Terminal, TerminalPlacement> {
  const placement = new Map<Terminal, TerminalPlacement>();
  for (const [home, terminals] of input.terminalsByStmt) {
    const placed = placementOf(home, parentOf);
    if (Object.keys(placed).length === 0) {
      continue;
    }
    for (const terminal of terminals) {
      placement.set(terminal, placed);
    }
  }
  return placement;
}

/** Going outward, so the last loop and the last try seen are the outermost. */
function placementOf<Cond>(
  home: StructuredStatement<Cond>,
  parentOf: ParentMap<Cond>,
): TerminalPlacement {
  let loopAround = home.kind === "loop" ? home.lines : undefined;
  let cleansUpFrom: number | undefined;
  const otherClauses: LineRange[] = [];
  const triedIn: LineRange[] = [];
  let child = home;
  let parent = parentOf.get(home) ?? null;
  while (parent !== null) {
    if (parent.kind === "loop" && parent.lines !== undefined) {
      loopAround = parent.lines;
    }
    if (
      parent.kind === "try" &&
      parent.lines !== undefined &&
      (parent.finallyBody ?? []).includes(child)
    ) {
      cleansUpFrom = parent.lines.start;
    }
    if (parent.kind === "try") {
      otherClauses.push(...clausesBesides(child, parent));
    }
    if (
      parent.kind === "try" &&
      parent.lines !== undefined &&
      parent.tryBody.includes(child)
    ) {
      triedIn.push(parent.lines);
    }
    child = parent;
    parent = parentOf.get(parent) ?? null;
  }
  return {
    ...(loopAround === undefined
      ? {}
      : { loopAround: { start: loopAround.start, end: loopAround.end } }),
    ...(cleansUpFrom === undefined ? {} : { cleansUpFrom }),
    ...(otherClauses.length === 0 ? {} : { otherClauses }),
    ...(triedIn.length === 0 ? {} : { triedIn }),
  };
}

/** The lines of a try's other clauses, for a statement of one of them. Empty for a statement of the try body or the cleanup. */
function clausesBesides<Cond>(
  child: StructuredStatement<Cond>,
  tried: Extract<StructuredStatement<Cond>, { kind: "try" }>,
): LineRange[] {
  const clauses = [...tried.handlers, tried.elseBody ?? []];
  const own = clauses.findIndex((clause) => clause.includes(child));
  return own === -1
    ? []
    : (tried.clauseLines ?? []).filter((_lines, at) => at !== own);
}

/**
 * Work out the conditions on each path, for every StructuredStatement
 * reachable from `input.statements`. Throws `PathBudgetExceeded` when the
 * path count crosses the cap, or `UnmodeledFlow` when a switch or match
 * turns up that the enumeration does not cover (a stray break, an unsafe
 * fallthrough). The caller catches both and degrades to enclosure conditions
 * plus an opaque conjunct, rather than claiming something it did not read.
 */
export function enumerateStructuredPaths<Cond, Terminal>(
  input: StructuredPathConditionsInput<Cond, Terminal>,
): StructuredPathConditionsResult<Cond, Terminal> {
  const parentOf = buildParentMap(input.statements);
  const isAncestorOrSelf = (
    a: StructuredStatement<Cond>,
    b: StructuredStatement<Cond>,
  ): boolean => {
    let current: StructuredStatement<Cond> | null = b;
    while (current !== null) {
      if (current === a) {
        return true;
      }
      current = parentOf.get(current) ?? null;
    }
    return false;
  };

  const state: EngineState<Cond, Terminal> = {
    byTerminal: new Map(),
    marks: new Map(),
    caughtThrows: new Map(),
    fallthrough: [],
    staying: [],
    unread: new Map(),
    pathCount: 0,
    open: [],
  };
  const ctx: Ctx<Cond, Terminal> = {
    terminalsByStmt: input.terminalsByStmt,
    keepsArms: input.keepsArms ?? KEEPS_NO_ARMS,
    marksByStmt: input.marksByStmt ?? new Map(),
    markSteps: new Map(),
    caughtThrowSteps: new Map(),
    isResult: input.isResult ?? null,
    sendsResponse: input.sendsResponse ?? (() => false),
    state,
    isAncestorOrSelf,
  };

  const continuations = withRejoined(enumerate(ctx, input.statements, []));
  const fallthroughEnds: PathEnd[] = [];
  const fallthroughMarks: Terminal[][] = [];
  const fallthroughCaughtThrows: (readonly CaughtThrow<Terminal>[])[] = [];
  const endWith = (
    path: PathCond<Cond>[],
    end: PathEnd,
    skipped: readonly CaughtThrow<Terminal>[],
  ): void => {
    chargeBudget(state);
    state.fallthrough.push(classify(path, null, isAncestorOrSelf));
    fallthroughEnds.push(end);
    fallthroughMarks.push(marksOn(path));
    fallthroughCaughtThrows.push([...caughtThrowsOn(path, ctx), ...skipped]);
  };
  for (const path of continuations) {
    endWith(path, "endOfBody", []);
  }

  for (const { path, loop } of state.staying) {
    const hasExits = exitKindOfList(loop.body) !== null;
    endWith(path, hasExits ? "loopWithExits" : "loop", neverAfter(loop));
  }

  return {
    byTerminal: state.byTerminal,
    marks: state.marks,
    caughtThrows: state.caughtThrows,
    fallthrough: state.fallthrough,
    fallthroughEnds,
    fallthroughMarks,
    fallthroughCaughtThrows,
    placement: placeTerminals(input, parentOf),
    unread: state.unread,
  };
}

/** What a path that stays in this loop skips: everything written after it. */
function neverAfter<Cond>({
  lines,
}: LoopStatement<Cond>): readonly CaughtThrow<never>[] {
  if (lines === undefined) {
    return [];
  }
  const skipped = { start: lines.end + 1, end: Number.POSITIVE_INFINITY };
  return [{ thrown: [], site: undefined, surely: true, skipped }];
}

/**
 * The one opaque condition on a path whose conditions suss couldn't work
 * out in full, so the transition under it abstains instead of claiming a
 * complete set. Every adapter uses this one, and readers treat them alike.
 */
export function unmodeledFlowCondition<Cond>(
  reason: string,
): ConditionInfo<Cond> {
  return {
    sourceText: `unmodeled control flow (${reason})`,
    polarity: "positive",
    source: "explicit",
    expression: null,
  };
}

/**
 * Enumerate, and when the engine gives up, report why instead of throwing.
 * Each terminal comes back reachable under one opaque marker condition, so
 * no terminal is lost. A caller that can walk a terminal's own ancestors
 * for the conditions that enclose it should use those instead.
 */
export function enumerateOrDegrade<Cond, Terminal>(
  input: StructuredPathConditionsInput<Cond, Terminal>,
  terminals: Iterable<Terminal>,
): PathsOrReason<Cond, Terminal> {
  try {
    return { ...enumerateStructuredPaths(input), degraded: null };
  } catch (error) {
    const reason = reasonToDegrade(error);
    if (reason === null) {
      throw error;
    }
    return degradedPaths(reason, terminals, placeTerminals(input));
  }
}

export type PathsOrReason<Cond, Terminal> = StructuredPathConditionsResult<
  Cond,
  Terminal
> & {
  /** Why the engine gave up, or null when it read the whole body. */
  degraded: string | null;
};

/** What `enumerateOrDegrade` gives for a body that can't be read, for this reason. */
export function degradedPaths<Cond, Terminal>(
  reason: string,
  terminals: Iterable<Terminal>,
  placement: Map<Terminal, TerminalPlacement> = new Map(),
): PathsOrReason<Cond, Terminal> {
  const marker = unmodeledFlowCondition<Cond>(reason);
  // A degraded path records no marks, since which ones it passed is
  // what the engine could not work out.
  const byTerminal = new Map<Terminal, ConditionInfo<Cond>[][]>();
  const marks = new Map<Terminal, Terminal[][]>();
  const unread = new Map<Terminal, string>();
  for (const terminal of terminals) {
    byTerminal.set(terminal, [[marker]]);
    marks.set(terminal, [[]]);
    unread.set(terminal, reason);
  }
  return {
    byTerminal,
    marks,
    caughtThrows: new Map(),
    fallthrough: [[marker]],
    fallthroughEnds: ["endOfBody"],
    fallthroughMarks: [[]],
    fallthroughCaughtThrows: [[]],
    placement,
    unread,
    degraded: reason,
  };
}

/**
 * The paths to the statements an adapter's calls are written in, each
 * statement standing in as a terminal, with where each one is written.
 * A statement in a cleanup body runs whichever way a path left the try,
 * so it gets its placement and no paths.
 */
export function enumerateCallStatements<Cond, Terminal>(
  input: StructuredPathConditionsInput<Cond, Terminal>,
  terminals: Iterable<Terminal>,
): StructuredPathConditionsResult<Cond, Terminal> & {
  degraded: string | null;
} {
  const placement = placeTerminals(input);
  const enumerable = new Map(
    [...input.terminalsByStmt].filter(([, found]) =>
      found.every(
        (terminal) => placement.get(terminal)?.cleansUpFrom === undefined,
      ),
    ),
  );
  // The call in `return save(order)` has run before a cleanup starts.
  const isResult = (): boolean => false;
  return {
    ...enumerateOrDegrade(
      { ...input, terminalsByStmt: enumerable, isResult },
      terminals,
    ),
    placement,
  };
}

/** What to say about an error the engine threw, or null when it is not one of its own. */
export function reasonToDegrade(error: unknown): string | null {
  if (error instanceof PathBudgetExceeded) {
    return error.message === "" ? "path budget exceeded" : error.message;
  }
  if (error instanceof UnmodeledFlow) {
    return error.message;
  }
  return null;
}
