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

const loopCompletedCond = <Cond>(
  headerText: string,
  exit: ExitKind,
): PathCond<Cond> =>
  fixedCond<Cond>(
    {
      sourceText: `loop exited via ${exit ?? "return"}: ${headerText}`,
      expression: null,
    },
    "negative",
    exit === "throw" ? "earlyThrow" : "earlyReturn",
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
 * callback body counts, so a terminal inside one is found and has this
 * statement as an ancestor.
 */
function childrenOf<Cond>(
  stmt: StructuredStatement<Cond>,
): StatementBlock<Cond> {
  return [...ownBlocksOf(stmt), ...(stmt.callbacks ?? []).flat()];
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
  if (stmt.kind === "loop") {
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

function exitKindOfList<Cond>(stmts: StatementBlock<Cond>): ExitKind {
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
  pathCount: number;
  /** The callback bodies and try bodies being walked, innermost last. */
  open: OpenBody<Cond>[];
}

/**
 * A body a path can leave by something other than its end. A return or a
 * throw inside a callback leaves the callback and not the unit, so its
 * path goes to `exits`, and the enclosing flow picks it up again once the
 * callback is done. A throw in a try body that one of the try's handlers
 * may catch goes to that handler's list in `caught`.
 */
type OpenBody<Cond> =
  | { readonly kind: "callback"; readonly exits: PathCond<Cond>[][] }
  | {
      readonly kind: "try";
      readonly site: unknown;
      readonly caught: PathCond<Cond>[][][];
    };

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

/** Whether a throw in the statement may go into a handler, which then runs from that throw's path. */
function containsCaughtThrow<Cond>(stmt: StructuredStatement<Cond>): boolean {
  if (stmt.kind === "exit" && (stmt.caughtIn?.length ?? 0) > 0) {
    return true;
  }
  return childrenOf(stmt).some(containsCaughtThrow);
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
  stmt: Extract<StructuredStatement<Cond>, { kind: "loop" }>,
  path: PathCond<Cond>[],
  ctx: Ctx<Cond, Terminal>,
): PathCond<Cond>[][] {
  const bodyExit = exitKindOfList(stmt.body);

  if (containsTerminal(ctx, stmt) || containsCaughtThrow(stmt)) {
    // A terminal in the body, or a handler a throw there goes into, gets the
    // path so far, an opaque "some iteration" condition (the loop may never
    // run), and its own branching. The continuations are dropped here.
    enumerate(ctx, stmt.body, [
      ...path,
      loopIterationCond(stmt.condition.sourceText),
    ]);
  }

  if (bodyExit !== null) {
    return [[...path, loopCompletedCond(stmt.condition.sourceText, bodyExit)]];
  }
  return [path];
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
  const finallyEnds =
    stmt.finallyBody !== null &&
    (exitKindOfList(stmt.finallyBody) !== null ||
      stmt.finallyBody.some((s) => containsTerminal(ctx, s)));
  // How a return from a finally interleaves with an earlier one would be a
  // guess. When nothing before it ends, every path runs it last.
  if (
    finallyEnds &&
    (mayLeave(clauses) || clauses.some((s) => containsTerminal(ctx, s)))
  ) {
    throw new UnmodeledFlow("finally block with exits or terminals");
  }

  const open: Extract<OpenBody<Cond>, { kind: "try" }> = {
    kind: "try",
    site: stmt.site,
    caught: stmt.handlers.map(() => []),
  };
  ctx.state.open.push(open);
  let tried: PathCond<Cond>[][];
  try {
    tried = enumerate(ctx, stmt.tryBody, path);
  } finally {
    ctx.state.open.pop();
  }
  // The handlers don't cover the else body, so it runs with the try closed.
  const unraised =
    stmt.elseBody === null ? tried : enumerateFrom(ctx, stmt.elseBody, tried);
  const catchPath = [...path, catchEntryCond<Cond>(stmt.lines)];
  const handled = stmt.handlers.flatMap((handler, at) =>
    enumerateFrom(ctx, handler, [catchPath, ...(open.caught[at] ?? [])]),
  );
  const ran = [...unraised, ...withoutRepeats(handled)];
  if (!finallyEnds || stmt.finallyBody === null) {
    return ran;
  }
  const { finallyBody } = stmt;
  return ran.flatMap((before) => enumerate(ctx, finallyBody, before));
}

/**
 * Whether a return or a throw anywhere in these statements, or a break or
 * a continue outside a loop of their own, can leave them early.
 */
function mayLeave<Cond>(nodes: StatementBlock<Cond>, inLoop = false): boolean {
  return nodes.some((node) => {
    if (node.kind === "exit") {
      return node.exit === "return" || node.exit === "throw" || !inLoop;
    }
    if (node.exitKind !== null) {
      return true;
    }
    return mayLeave(ownBlocksOf(node), inLoop || node.kind === "loop");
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

/**
 * Return, throw, break, and continue all end their path. Inside a
 * callback, a return or a throw ends the callback rather than the unit,
 * so the path goes to the callback's collector and the enclosing flow
 * resumes from it. A throw a handler may catch goes into that handler
 * with its path, and goes no further out when one surely catches it.
 */
function stepExit<Cond, Terminal>(
  stmt: Extract<StructuredStatement<Cond>, { kind: "exit" }>,
  path: PathCond<Cond>[],
  ctx: Ctx<Cond, Terminal>,
): PathCond<Cond>[][] {
  const leaves = stmt.exit === "return" || stmt.exit === "throw";
  for (const body of [...ctx.state.open].reverse()) {
    if (body.kind === "callback") {
      if (leaves) {
        body.exits.push(path);
      }
      return [];
    }

    const caught = stmt.caughtIn?.find((one) => one.site === body.site);
    if (stmt.exit !== "throw" || caught === undefined) {
      continue;
    }

    for (const handler of caught.handlers) {
      body.caught[handler]?.push([...path, caughtThrowStep(stmt, caught, ctx)]);
    }
    if (caught.surely) {
      return [];
    }
  }
  return [];
}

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
  ctx.state.open.push({ kind: "callback", exits });
  let fellThrough: PathCond<Cond>[][];
  try {
    fellThrough = enumerate(ctx, body, path);
  } finally {
    ctx.state.open.pop();
  }
  const out = [...fellThrough, ...exits];
  return out.length === 0 ? [path] : out;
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
  // A terminal in the same statement counts as written after its marks.
  const marks = (ctx.marksByStmt.get(stmt) ?? []).map((mark) =>
    markStep(ctx, mark),
  );
  if (marks.length > 0) {
    paths = paths.map((each) => [...each, ...marks]);
  }

  const ownTerminals = ctx.terminalsByStmt.get(stmt) ?? [];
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
  try {
    const { fallthrough } = enumerateStructuredPaths<Cond, never>({
      statements,
      terminalsByStmt: new Map(),
    });
    return fallthrough.length === 0;
  } catch (error) {
    if (reasonToDegrade(error) === null) {
      throw error;
    }
    return false;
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
  /** Condition lists for paths that fall through the end of the body. */
  fallthrough: ConditionInfo<Cond>[][];
  /** The marks each path in `fallthrough` passed, at the same index. */
  fallthroughMarks: Terminal[][];
  /** The throws a handler caught on each path in `fallthrough`, at the same index. */
  fallthroughCaughtThrows: (readonly CaughtThrow<Terminal>[])[];
  /** Where each terminal is written, for the terminals inside a loop or a cleanup body. */
  placement: Map<Terminal, TerminalPlacement>;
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
    child = parent;
    parent = parentOf.get(parent) ?? null;
  }
  return {
    ...(loopAround === undefined
      ? {}
      : { loopAround: { start: loopAround.start, end: loopAround.end } }),
    ...(cleansUpFrom === undefined ? {} : { cleansUpFrom }),
    ...(otherClauses.length === 0 ? {} : { otherClauses }),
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
    pathCount: 0,
    open: [],
  };
  const ctx: Ctx<Cond, Terminal> = {
    terminalsByStmt: input.terminalsByStmt,
    keepsArms: input.keepsArms ?? KEEPS_NO_ARMS,
    marksByStmt: input.marksByStmt ?? new Map(),
    markSteps: new Map(),
    caughtThrowSteps: new Map(),
    state,
    isAncestorOrSelf,
  };

  const continuations = withRejoined(enumerate(ctx, input.statements, []));
  const fallthroughMarks: Terminal[][] = [];
  const fallthroughCaughtThrows: (readonly CaughtThrow<Terminal>[])[] = [];
  for (const path of continuations) {
    chargeBudget(state);
    state.fallthrough.push(classify(path, null, isAncestorOrSelf));
    fallthroughMarks.push(marksOn(path));
    fallthroughCaughtThrows.push(caughtThrowsOn(path, ctx));
  }

  return {
    byTerminal: state.byTerminal,
    marks: state.marks,
    caughtThrows: state.caughtThrows,
    fallthrough: state.fallthrough,
    fallthroughMarks,
    fallthroughCaughtThrows,
    placement: placeTerminals(input, parentOf),
  };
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
): StructuredPathConditionsResult<Cond, Terminal> & {
  /** Why the engine gave up, or null when it read the whole body. */
  degraded: string | null;
} {
  try {
    return { ...enumerateStructuredPaths(input), degraded: null };
  } catch (error) {
    const reason = reasonToDegrade(error);
    if (reason === null) {
      throw error;
    }
    const marker = unmodeledFlowCondition<Cond>(reason);
    // A degraded path records no marks, since which ones it passed is
    // what the engine could not work out.
    const byTerminal = new Map<Terminal, ConditionInfo<Cond>[][]>();
    const marks = new Map<Terminal, Terminal[][]>();
    for (const terminal of terminals) {
      byTerminal.set(terminal, [[marker]]);
      marks.set(terminal, [[]]);
    }
    return {
      byTerminal,
      marks,
      caughtThrows: new Map(),
      fallthrough: [[marker]],
      fallthroughMarks: [[]],
      fallthroughCaughtThrows: [[]],
      placement: placeTerminals(input),
      degraded: reason,
    };
  }
}

/**
 * The paths to the statements an adapter's calls are written in, each
 * statement standing in as a terminal, with where each one is written.
 * A statement in a cleanup body runs on the way out of its try, which
 * the engine does not enumerate, so it gets its placement and no paths.
 * Asking for its paths would make the engine give up on the whole body.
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
  return {
    ...enumerateOrDegrade({ ...input, terminalsByStmt: enumerable }, terminals),
    placement,
  };
}

/** What to say about an error the engine threw, or null when it is not one of its own. */
function reasonToDegrade(error: unknown): string | null {
  if (error instanceof PathBudgetExceeded) {
    return error.message === "" ? "path budget exceeded" : error.message;
  }
  if (error instanceof UnmodeledFlow) {
    return error.message;
  }
  return null;
}
