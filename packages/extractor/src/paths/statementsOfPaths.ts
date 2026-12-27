/**
 * Turns the steps of a body into the statements the path engine walks, for
 * every language. What a body doesn't say comes from `PathQuestions`.
 *
 * A step nobody wrote, such as the branch in `name ?? "none"`, only becomes
 * a branch when a path can end in it. Otherwise it's a part of the
 * statement around it, so a summary has the branches that the source has.
 *
 * A jump costs the engine a path, and most jumps don't need one. A `break`
 * at the end of an arm goes where the arm goes anyway, and the engine goes
 * on after a loop however the loop ended. Only a jump that skips something
 * becomes a `leave` with a block around it.
 */

import {
  type Visitor,
  visitExpression,
  visitStep,
  visitTarget,
  visitTest,
} from "@suss/resolution/body";

import {
  exitKindOfList,
  leavesOnEveryPath,
  UnmodeledFlow,
} from "./enumeratePaths.js";
import {
  AskedPlaces,
  type Home,
  type PlacedStatement,
  type Span,
  StatementPlaces,
} from "./statementPlaces.js";

import type {
  Arm,
  Block,
  Body,
  Call,
  Expression,
  FunctionValue,
  Handler,
  If,
  Leave,
  Loop,
  Step,
  Steps,
} from "@suss/resolution/body";
import type {
  Catches,
  ErrorInstead,
  FunctionArm,
  FunctionRuns,
  PathQuestions,
  StopsErrors,
  TakenErrors,
  Thrown,
} from "./pathQuestions.js";
import type {
  CaseGroup,
  CaughtIn,
  ConditionHandle,
  ExitKind,
  LineRange,
  StatementBlock,
  StructuredStatement,
} from "./structuredStatement.js";

export interface PathStatements<Cond> {
  readonly statements: StatementBlock<Cond>;
  /** The statement a node of the source is in, or null when it's in none. */
  homeOf(node: Span): Home<Cond> | null;
  /** The statement that throws an error in place of another one, or null when no path of this body gets it. */
  homeOfError(error: ErrorInstead): Home<Cond> | null;
  /** The offset where a statement starts in the source, or null for one that isn't made from it. */
  startOf(statement: StructuredStatement<Cond>): number | null;
}

/**
 * The statements of one body. `asked` has the places of everything the
 * caller will look for with `homeOf`. A step with nothing asked about in it
 * may be left out.
 */
export function statementsOfPaths<Cond>(
  unit: Body,
  asked: readonly Span[],
  questions: PathQuestions<Cond>,
): PathStatements<Cond> {
  return new Reading(asked, questions).read(unit.steps, startOf(unit));
}

/** The same for some steps of a body, such as a handler's, as if they were all there is in it. */
export function statementsOfSteps<Cond>(
  unit: Body,
  steps: Steps,
  asked: readonly Span[],
  questions: PathQuestions<Cond>,
): PathStatements<Cond> {
  return new Reading(asked, questions).read(steps, startOf(unit));
}

export interface PlacedTerminals<Cond, Terminal> {
  readonly terminalsByStmt: ReadonlyMap<
    StructuredStatement<Cond>,
    readonly Terminal[]
  >;
  readonly homes: ReadonlyMap<Terminal, Home<Cond>>;
}

/** The terminals by the statement each one is in. One that isn't in any means the paths can't be trusted. */
export function terminalsByStatement<Cond, Terminal>(
  terminals: Iterable<Terminal>,
  homeOf: (terminal: Terminal) => Home<Cond> | null,
): PlacedTerminals<Cond, Terminal> {
  const terminalsByStmt = new Map<StructuredStatement<Cond>, Terminal[]>();
  const homes = new Map<Terminal, Home<Cond>>();
  for (const terminal of terminals) {
    const home = homeOf(terminal);
    if (home === null) {
      throw new UnmodeledFlow("terminal outside the statement flow");
    }

    homes.set(terminal, home);
    const known = terminalsByStmt.get(home.statement) ?? [];
    terminalsByStmt.set(home.statement, [...known, terminal]);
  }
  return { terminalsByStmt, homes };
}

/** What a jump goes to the end of: a block, or the body of a function that runs in place. */
type Target = Block | Body;

/** Where some steps are, as far as a jump or an error out of them needs it. */
interface Around {
  /** What ends where these steps end, so jumping there is the same as running on. */
  readonly endsHere: ReadonlySet<Target>;
  /** What a jump to ends the path, because it ends a round of the innermost loop or that loop. */
  readonly endsPath: ReadonlySet<Target>;
  /** Whether a round of a loop ends where these steps end. */
  readonly endsRound: boolean;
  readonly outer: Outer | null;
  /** Whether an object that suss doesn't know is taken to stop errors. See `EntersOn`. */
  readonly unknownStops: boolean;
}

/** The loops and tries around some steps, innermost first. */
type Outer = OuterLoop | OuterTry;

interface OuterLoop {
  readonly kind: "loop";
  readonly end: number;
  readonly outer: Outer | null;
}

interface OuterTry {
  readonly kind: "try";
  readonly site: unknown;
  /** Where the steps end that the handlers cover. */
  readonly end: number;
  /** First the handlers that throw another error, in the order of `instead`, and then the others. */
  readonly handlers: readonly StopsErrors[];
  readonly instead: readonly ErrorInstead[];
  /** Set once something is thrown to one of the others. */
  isReached: boolean;
  readonly outer: Outer | null;
}

const NOTHING: ReadonlySet<Target> = new Set();

const ALONE: Around = {
  endsHere: NOTHING,
  endsPath: NOTHING,
  endsRound: false,
  outer: null,
  unknownStops: false,
};

const startOf = (body: Body): Around => ({
  ...ALONE,
  endsHere: new Set([body]),
});

/** The same place with something after it, so running on goes to that first. */
const withMoreAfter = (around: Around): Around => ({
  ...around,
  endsHere: NOTHING,
  endsRound: false,
});

/** A function that keeps its errors and returns to itself, and where it's written. */
interface Callback<Cond> {
  readonly start: number;
  readonly statements: StatementBlock<Cond>;
}

/** What the expressions of a step do besides giving a value. */
interface Ran<Cond> {
  /** Functions that run in place, and calls that end the path, in the order they run. */
  readonly statements: StructuredStatement<Cond>[];
  readonly callbacks: Callback<Cond>[];
  /** Functions the step stores, without passing them to a call. */
  readonly stored: Callback<Cond>[];
  /** Functions the step gives back. */
  readonly later: Callback<Cond>[];
  /** The earlier parts of the statement that the step is in. */
  readonly places: PlacedStatement<Cond>[];
  /** The exit that every path takes before the step is done, or null. */
  ended: StructuredStatement<Cond> | null;
}

const nothingRan = <Cond>(): Ran<Cond> => ({
  statements: [],
  callbacks: [],
  stored: [],
  later: [],
  places: [],
  ended: null,
});

const hasFunctions = <Cond>({ callbacks, stored, later }: Ran<Cond>): boolean =>
  callbacks.length + stored.length + later.length > 0;

type OfKind<Kind extends Step["kind"]> = Extract<Step, { readonly kind: Kind }>;

type StepReaders<Cond> = {
  readonly [Kind in Step["kind"]]: (
    step: OfKind<Kind>,
    around: Around,
  ) => StructuredStatement<Cond>[];
};

class Reading<Cond> {
  /** What was asked about in the function that is being read right now. */
  private asked: AskedPlaces;
  private readonly places = new StatementPlaces<Cond>();
  /** The bodies of functions that run in place. A return from one goes on after its call. */
  private readonly inPlace = new Set<Body>();
  /** What a jump can go to the end of right now, and what some jump did. */
  private readonly open = new Set<Target>();
  private readonly left = new Set<Target>();
  /** The blocks that `retry` and `redo` leave to start again. */
  private readonly restarts = new Set<Target>();
  /**
   * What the parts of a statement did, until the step comes that the
   * statement is made for. `row(found ?? none, () => save())` has the branch
   * in a step of its own, and it's one statement in the source.
   */
  private unfinished: Ran<Cond> = nothingRan();
  /** Statements that are only there because a written step comes after a branch. */
  private readonly fillers = new Set<StructuredStatement<Cond>>();
  /** Where each error is thrown that comes in place of another one. */
  private readonly instead = new Map<ErrorInstead, Home<Cond>>();
  /** How often an object that suss doesn't know was taken to stop nothing. */
  private unknownPassed = 0;

  constructor(
    asked: readonly Span[],
    private readonly questions: PathQuestions<Cond>,
  ) {
    this.asked = new AskedPlaces(asked);
  }

  read(steps: Steps, around: Around): PathStatements<Cond> {
    const statements = this.list(steps, around);
    return {
      statements,
      homeOf: (node) => this.places.homeOf(node),
      homeOfError: (error) => this.instead.get(error) ?? null,
      startOf: (statement) => this.places.startOf(statement),
    };
  }

  // ---------------------------------------------------------------------------
  // Lists of steps
  // ---------------------------------------------------------------------------

  private list(steps: Steps, around: Around): StructuredStatement<Cond>[] {
    const made: StructuredStatement<Cond>[] = [];
    let last = steps.length - 1;
    while (last > 0 && this.isQuiet(steps[last] as Step, around)) {
      last -= 1;
    }
    steps.forEach((step, index) => {
      const isLast = index >= last;
      const here = isLast ? around : withMoreAfter(around);
      for (const statement of [
        ...this.finishedBefore(step),
        ...this.inList(step, here, isLast),
      ]) {
        // The engine merges paths before a statement, and once is enough.
        if (!this.fillers.has(statement) || !isPlain(made.at(-1))) {
          made.push(statement);
        }
      }
    });
    return [...made, ...this.finished()];
  }

  /** The start of a step, with what the parts before it did. */
  private started(): Ran<Cond> {
    const { callbacks, stored, later, places } = this.unfinished;
    this.unfinished = nothingRan();
    return {
      ...nothingRan(),
      callbacks: [...callbacks],
      stored: [...stored],
      later: [...later],
      places: [...places],
    };
  }

  /** A statement of their own for parts that no step comes after. */
  private finished(): StructuredStatement<Cond>[] {
    return this.apart(this.started());
  }

  /**
   * The same when the next step belongs to another statement, because
   * they're written outside of it. Nobody uses the value of `paid or save()`,
   * so that statement ends with its parts.
   */
  private finishedBefore({
    start,
    end,
    isWritten,
  }: Step): StructuredStatement<Cond>[] {
    const { places } = this.unfinished;
    const isApart = places.some((one) => one.end <= start || one.start >= end);
    return isWritten && isApart ? this.finished() : [];
  }

  private apart(ran: Ran<Cond>): StructuredStatement<Cond>[] {
    if (!hasFunctions(ran) && ran.places.length === 0) {
      return [];
    }
    const statement: StructuredStatement<Cond> = {
      kind: "opaque",
      exitKind: null,
      ...functionsIn(ran),
    };
    belongTo(statement, ran.places);
    return [statement];
  }

  /** Whether nothing happens in a step that a path has to know about, so the one before it is the last. */
  private isQuiet(step: Step, { endsHere }: Around): boolean {
    if (step.isWritten || this.isAsked(step)) {
      return false;
    }
    if (step.kind === "leave") {
      return endsHere.has(step.block);
    }
    const isValue =
      step.kind === "return" ? endsHere.has(step.from) : VALUES.has(step.kind);
    return isValue && !hasCalls(step);
  }

  private isAsked(step: Step): boolean {
    return isEndOfFunction(step)
      ? this.asked.has(step)
      : this.asked.touches(step);
  }

  private isBranch(step: If): boolean {
    return this.questions.isBranch?.(step) ?? step.isWritten;
  }

  /** Whether a step is a statement and not a part of one. `list?.clear();` is one because of the call in its arm. */
  private isStatement(step: Step): boolean {
    if (step.kind !== "if") {
      return step.isWritten;
    }
    return (
      this.isBranch(step) ||
      [...step.steps, ...step.otherwise].some((one) => this.isStatement(one))
    );
  }

  /**
   * When every path leaves a step although something comes after it, an
   * unknown object in it has to stop errors, or that code could never run.
   */
  private inList(
    step: Step,
    around: Around,
    isLast: boolean,
  ): StructuredStatement<Cond>[] {
    const [passed, placed] = [this.unknownPassed, this.places.count];
    const { unfinished } = this;
    const made = this.step(step, around);
    if (
      isLast ||
      this.unknownPassed === passed ||
      !leavesOnEveryPath<Cond>(made)
    ) {
      return made;
    }
    this.places.keepFirst(placed);
    this.unfinished = unfinished;
    return this.step(step, { ...around, unknownStops: true });
  }

  private step(step: Step, around: Around): StructuredStatement<Cond>[] {
    const read = this.steps[step.kind] as (
      step: Step,
      around: Around,
    ) => StructuredStatement<Cond>[];
    return read(step, around);
  }

  private readonly steps: StepReaders<Cond> = {
    declare: (step, around) => this.value(step, around, null),
    write: (step, around) => this.value(step, around, step.value),
    unset: (step, around) => this.value(step, around, null),
    run: (step, around) => this.value(step, around, step.value),
    giveOut: (step, around) => this.value(step, around, null),
    unknown: (step) => {
      if (this.hasWayOut(step)) {
        throw new UnmodeledFlow("a path ends in syntax without steps");
      }
      return this.folded(step);
    },
    if: (step, around) => this.branch(step, around),
    switch: (step, around) => this.arms(step, around),
    loop: (step, around) => this.loop(step, around),
    block: (step, around) => this.until(step, step.steps, around),
    leave: (step, around) => {
      const place = this.places.add(step, true);
      return this.ending(
        step,
        place,
        this.started(),
        this.exitTo(step.block, around),
      );
    },
    return: (step, around) => this.returns(step, around),
    throw: (step, around) => this.throws(step, around),
    try: (step, around) => [...this.finished(), ...this.tries(step, around)],
  };

  // ---------------------------------------------------------------------------
  // Steps without a branch
  // ---------------------------------------------------------------------------

  /** `last` is what runs last in the step, so a function in it ends where the step ends. */
  private value(
    step: Step,
    around: Around,
    last: Expression | null,
  ): StructuredStatement<Cond>[] {
    const place = this.places.add(step, true);
    const ran = this.run(around, last, (visitor) => visitStep(step, visitor));
    return [...ran.statements, ...this.rest(step, place, ran, step.isWritten)];
  }

  /** A step that stays whole, whatever is in it. */
  private folded(step: Step): StructuredStatement<Cond>[] {
    const place = this.places.add(step, true);
    const ran = this.started();
    ran.callbacks.push(...this.callbacksIn((visitor) => visitor.step(step)));
    return this.rest(step, place, ran, this.isStatement(step));
  }

  /** The statement for what a step does after its expressions ran, when somebody needs one. */
  private rest(
    step: Step,
    place: PlacedStatement<Cond>,
    ran: Ran<Cond>,
    isCounted: boolean,
  ): StructuredStatement<Cond>[] {
    const places = [...ran.places, place];
    if (ran.ended !== null) {
      belongTo(ran.ended, places);
      return [];
    }
    const isNeeded =
      hasFunctions(ran) || ran.places.length > 0 || this.isAsked(step);
    if (!isNeeded && !isCounted) {
      return [];
    }

    if (!this.isStatement(step)) {
      this.unfinished = { ...ran, statements: [], places };
      return [];
    }
    const made = this.apart({ ...ran, places });
    if (!isNeeded) {
      made.forEach((statement) => this.fillers.add(statement));
    }
    return made;
  }

  // ---------------------------------------------------------------------------
  // Ways out
  // ---------------------------------------------------------------------------

  /** How a path gets to the end of a block or a function, or null when it gets there by running on. */
  private exitTo(target: Target, around: Around): Exit | null {
    if (around.endsHere.has(target)) {
      return null;
    }
    if (around.endsPath.has(target)) {
      return { exit: "leave" };
    }
    if (!this.open.has(target)) {
      return { exit: "return" };
    }
    this.left.add(target);
    return { exit: "leave", site: target };
  }

  private ending(
    step: Step,
    place: PlacedStatement<Cond>,
    ran: Ran<Cond>,
    exit: Exit | null,
  ): StructuredStatement<Cond>[] {
    if (exit === null || ran.ended !== null) {
      return this.rest(step, place, ran, false);
    }
    const statement: StructuredStatement<Cond> = {
      kind: "exit",
      ...exit,
      exitKind: EXIT_KINDS[exit.exit],
      ...functionsIn(ran),
    };
    belongTo(statement, [...ran.places, place]);
    return [statement];
  }

  private returns(
    step: OfKind<"return">,
    around: Around,
  ): StructuredStatement<Cond>[] {
    const place = this.places.add(step, !isEndOfFunction(step));
    const others = step.values.filter((value) => !isFunction(value));
    const ran = this.run(around, null, (visitor) => {
      for (const value of others) {
        visitor.expression(value);
      }
    });
    for (const value of step.values.filter(isFunction)) {
      ran.later.push(...this.aside(value, null));
    }
    returnedByName(step.values, ran);
    const { from, isWritten } = step;
    const runsOn = !isWritten && around.endsHere.has(from);
    const exit =
      this.inPlace.has(from) || runsOn
        ? this.exitTo(from, around)
        : ({ exit: "return" } as const);
    const split = this.questions.splitsOn?.(step) ?? null;
    return [
      ...ran.statements,
      ...(split === null || ran.ended !== null ? [] : [bothWays(split)]),
      ...this.ending(step, place, ran, exit),
    ];
  }

  private throws(
    step: OfKind<"throw">,
    around: Around,
  ): StructuredStatement<Cond>[] {
    const place = this.places.add(step, true);
    const ran = this.run(around, null, (visitor) => visitStep(step, visitor));
    const exit = this.thrownAt(step, step, around);
    return [...ran.statements, ...this.ending(step, place, ran, exit)];
  }

  private thrownAt(thrown: Thrown, place: Span, around: Around): Exit {
    const caughtIn = this.caughtIn(thrown, place, around);
    return {
      exit: "throw",
      ...(caughtIn.length === 0 ? {} : { caughtIn }),
    };
  }

  /** The tries around it whose handlers may take it, up to one that surely does. */
  private caughtIn(
    thrown: Thrown,
    { end }: Span,
    { outer }: Around,
  ): readonly CaughtIn[] {
    const found: CaughtIn[] = [];
    let last = end;
    for (let one = outer; one !== null; one = one.outer) {
      if (one.kind === "loop") {
        // An earlier round may have run what comes after it in the loop.
        last = one.end;
        continue;
      }

      const { handlers, surely } = whoTakes(thrown, one.handlers);
      if (handlers.length === 0) {
        continue;
      }

      const others = one.instead.length;
      one.isReached ||= handlers.some((at) => at >= others);
      const skipped = {
        start: this.questions.lineOf(last) + 1,
        end: this.questions.lineOf(one.end),
      };
      found.push({
        site: one.site,
        handlers,
        surely,
        ...(skipped.start <= skipped.end ? { skipped } : {}),
      });
      if (surely) {
        break;
      }
    }
    return found;
  }

  /** A handler for each of these errors, which throws it out of the `with` or the call at the place. */
  private handlersInstead(
    errors: readonly ErrorInstead[],
    place: Span,
    around: Around,
  ): StructuredStatement<Cond>[][] {
    return errors.map((error) => {
      const statement: StructuredStatement<Cond> = {
        kind: "exit",
        ...this.thrownAt(error, place, around),
        exitKind: "throw",
      };
      this.instead.set(error, {
        statement,
        span: { start: place.start, end: place.end },
      });
      return [statement];
    });
  }

  // ---------------------------------------------------------------------------
  // Branches
  // ---------------------------------------------------------------------------

  private branch(step: If, around: Around): StructuredStatement<Cond>[] {
    const splits =
      this.isBranch(step) || (this.questions.splitsOn?.(step) ?? null) !== null;
    if (!splits && !this.hasWayOut(step)) {
      return this.folded(step);
    }
    const own = [
      this.places.add(step, false),
      this.places.add(step.test, true),
    ];
    const ran = this.run(withMoreAfter(around), null, (visitor) =>
      visitor.test(step.test),
    );
    const steps = this.list(step.steps, around);
    const otherwise =
      step.otherwise.length === 0 ? null : this.list(step.otherwise, around);
    const { condition, holdsInSteps } = this.questions.testOf(step);
    const statement: StructuredStatement<Cond> = {
      kind: "if",
      condition,
      thenBody: holdsInSteps ? steps : (otherwise ?? []),
      elseBody: holdsInSteps ? otherwise : steps,
      exitKind: exitKindOfList([...steps, ...(otherwise ?? [])]),
      ...functionsIn(ran),
    };
    belongTo(statement, [...ran.places, ...own]);
    return [...ran.statements, statement];
  }

  private arms(
    step: OfKind<"switch">,
    around: Around,
  ): StructuredStatement<Cond>[] {
    const own = [this.places.add(step, false)];
    const ran = this.started();
    const groups: CaseGroup<Cond>[] = [];
    let stacked: Arm[] = [];
    let isTaken = false;
    for (const arm of step.arms) {
      if (isTaken) {
        throw new UnmodeledFlow("default clause is not last");
      }

      isTaken = arm.test === null && arm.guard === null;
      own.push(...partsOfTest(arm).map((part) => this.places.add(part, true)));
      ran.callbacks.push(
        ...this.callbacksIn((visitor) => visitArm(arm, visitor)),
      );
      if (arm.falls && arm.steps.length === 0) {
        stacked.push(arm);
        continue;
      }

      groups.push({
        condition: isTaken ? null : this.questions.armTest(arm, stacked),
        hasTrailingBreak: !arm.falls,
        body: this.list(arm.steps, arm.falls ? withMoreAfter(around) : around),
      });
      stacked = [];
    }
    const statement: StructuredStatement<Cond> = {
      kind: "switch",
      groups,
      exitKind: exitKindOfList(groups.flatMap(({ body }) => body)),
      ...functionsIn(ran),
    };
    belongTo(statement, [...ran.places, ...own]);
    return [statement];
  }

  // ---------------------------------------------------------------------------
  // Loops and blocks
  // ---------------------------------------------------------------------------

  private loop(step: Loop, around: Around): StructuredStatement<Cond>[] {
    if (isOnlyToStartAgain(step)) {
      for (const one of step.steps) {
        if (one.kind === "block") {
          this.restarts.add(one);
        }
      }
      return this.list(step.steps, around);
    }
    if (!step.isWritten && !this.hasWayOut(step)) {
      return this.folded(step);
    }
    const own = [this.places.add(step, false)];
    const { test, over, next } = step;
    const { before, round } = this.apartFromTest(step, around);
    const parts = [over, test, ...before, ...next].filter(
      (one) => one !== null,
    );
    own.push(...parts.map((part) => this.places.add(part, true)));
    const ran = this.run(withMoreAfter(around), null, (visitor) => {
      if (over !== null) {
        visitor.expression(over);
      }

      if (test !== null) {
        visitor.test(test);
      }
    });
    const others = this.callbacksIn((visitor) => {
      for (const one of [...before, ...next]) {
        visitor.step(one);
      }
    });
    ran.callbacks.push(...others);
    const isEndless = test === null && over === null && before.length === 0;
    const body = this.list(round, this.inRound(step, around, isEndless));
    const statement: StructuredStatement<Cond> = {
      kind: "loop",
      condition: this.questions.headerOf(step),
      body,
      ...(isEndless ? { isEndless } : {}),
      lines: this.linesOf(step),
      exitKind: exitKindOfList(body),
      ...functionsIn(ran),
    };
    belongTo(statement, [...ran.places, ...own]);
    return [...ran.statements, statement];
  }

  /**
   * A test that needs steps is a branch in the round that leaves the loop.
   * It's still the loop's own test, unless a path can end in it.
   */
  private apartFromTest(
    { steps }: Loop,
    { endsHere }: Around,
  ): { readonly before: Steps; readonly round: Steps } {
    const test = steps.find((step) => {
      const jump = step.kind === "if" ? onlyJumpIn(step) : null;
      return jump !== null && endsHere.has(jump.block);
    });
    if (test === undefined) {
      return { before: [], round: steps };
    }
    const isOwn = (step: Step): boolean =>
      step.start >= test.start && step.end <= test.end;
    const before = steps.filter(isOwn);
    return before.some((step) => step !== test && this.hasWayOut(step))
      ? { before: [], round: steps }
      : { before, round: steps.filter((step) => !isOwn(step)) };
  }

  /**
   * The engine goes on after a loop with an end however it ended, so leaving
   * what ends there needs no jump. A jump further out skips something.
   */
  private inRound({ end }: Span, around: Around, isEndless: boolean): Around {
    const again = [...around.endsPath].filter((one) => this.restarts.has(one));
    return {
      ...around,
      endsHere: NOTHING,
      endsRound: true,
      endsPath: new Set([...(isEndless ? [] : around.endsHere), ...again]),
      outer: { kind: "loop", end, outer: around.outer },
    };
  }

  /** Steps that something may jump out of to go on after them. */
  private until(
    target: Target,
    steps: Steps,
    around: Around,
  ): StructuredStatement<Cond>[] {
    const startsAgain = this.restarts.has(target);
    const endsPath = startsAgain || around.endsRound;
    this.open.add(target);
    const body = this.list(steps, {
      ...around,
      endsHere: startsAgain
        ? around.endsHere
        : new Set([...around.endsHere, target]),
      endsPath: endsPath
        ? new Set([...around.endsPath, target])
        : around.endsPath,
    });
    this.open.delete(target);
    return this.left.has(target)
      ? [{ kind: "block", site: target, body, exitKind: exitKindOfList(body) }]
      : body;
  }

  // ---------------------------------------------------------------------------
  // Tries
  // ---------------------------------------------------------------------------

  private tries(
    step: OfKind<"try">,
    around: Around,
  ): StructuredStatement<Cond>[] {
    const { handlers, otherwise, cleanup } = step;
    const own = [
      this.places.add(step, false),
      ...handlers.flatMap(({ takes }) => {
        const read = takes.kind === "every" ? [] : takenBy(takes);
        return read.map((one) => this.places.add(one, true));
      }),
    ];
    const entered = new Set(handlers.map((one) => this.entersOn(one)));
    const isUnknown = entered.size === 1 && entered.has("whenStranded");
    const instead = isUnknown
      ? []
      : handlers.flatMap((one) => this.questions.throwsInstead?.(one) ?? []);
    const outer: OuterTry = {
      kind: "try",
      site: this.questions.siteOf(step),
      end: endOf(step.steps) ?? step.end,
      handlers: [
        ...instead.map((one) => one.replaces),
        ...handlers.map((one) => (thrown: Thrown) => this.catches(one, thrown)),
      ],
      instead,
      isReached: false,
      outer: around.outer,
    };
    const inClauses = this.beforeCleanup(cleanup, around);
    const isPassed = isUnknown && !around.unknownStops;
    const covered = isPassed ? inClauses : { ...inClauses, outer };
    const tryBody = this.list(
      step.steps,
      otherwise.length === 0 ? covered : withMoreAfter(covered),
    );
    if (isPassed) {
      this.unknownPassed++;
    }
    const isEntered =
      entered.has("always") ||
      (entered.has("whenCaught") && outer.isReached) ||
      (isUnknown && !isPassed && leavesOnEveryPath<Cond>(tryBody));
    const isCaught = isEntered || instead.length > 0;
    if (!isCaught && otherwise.length === 0 && cleanup.length === 0) {
      return tryBody;
    }
    const handled = [
      ...this.handlersInstead(instead, step, inClauses),
      ...(isEntered
        ? handlers.map((one) => this.list(one.steps, inClauses))
        : []),
    ];
    const elseBody =
      otherwise.length === 0 ? null : this.list(otherwise, inClauses);
    const finallyBody =
      cleanup.length === 0 ? null : this.list(cleanup, withMoreAfter(around));
    const isNeeded = isCaught || elseBody !== null || finallyBody?.length !== 0;
    if (!isNeeded) {
      return tryBody;
    }
    const linesOfHandler = (one: Handler) =>
      one.takes.kind === "decidedBy" ? NO_LINES : this.linesOf(one);
    const statement: StructuredStatement<Cond> = {
      kind: "try",
      ...(isCaught ? { site: outer.site } : {}),
      ...(throwsFirst(step, tryBody, outer.site) ? { throwsFirst: true } : {}),
      lines: this.linesOf(step),
      tryBody,
      handlers: handled,
      elseBody,
      clauseLines: [
        ...instead.map(() => NO_LINES),
        ...(isEntered ? handlers.map(linesOfHandler) : []),
        ...(otherwise.length === 0 ? [] : [this.linesOf(spanOf(otherwise))]),
      ],
      finallyBody,
      exitKind: exitKindOfList([
        ...tryBody,
        ...handled.flat(),
        ...(elseBody ?? []),
        ...(finallyBody ?? []),
      ]),
    };
    belongTo(statement, own);
    return [statement];
  }

  /**
   * A return that nobody wrote runs on where the function ends. In front of a
   * cleanup that can return something else, it has to be an exit.
   */
  private beforeCleanup(cleanup: Steps, around: Around): Around {
    if (!cleanup.some((one) => this.hasWayOut(one))) {
      return around;
    }
    const goesOn = (one: Target) => one.kind === "block" || this.open.has(one);
    return {
      ...around,
      endsHere: new Set([...around.endsHere].filter(goesOn)),
    };
  }

  private entersOn(handler: Handler) {
    return this.questions.entersOn?.(handler) ?? "always";
  }

  private catches(handler: Handler, thrown: Thrown): Catches {
    return handler.takes.kind === "every"
      ? "surely"
      : this.questions.catches(handler, thrown);
  }

  // ---------------------------------------------------------------------------
  // Expressions
  // ---------------------------------------------------------------------------

  /** Runs expressions that every path runs. `last` is the one after which nothing else runs in the step. */
  private run(
    around: Around,
    last: Expression | null,
    visit: (visitor: Visitor) => void,
  ): Ran<Cond> {
    const ran = this.started();
    let isInCall = false;
    const visitor: Visitor = {
      ...readsAll(() => visitor),
      expression: (one) => {
        if (ran.ended !== null) {
          return;
        }

        if (one.kind === "function") {
          const to = isInCall ? ran.callbacks : ran.stored;
          to.push(...this.aside(one, null));
          return;
        }

        if (one.kind !== "call") {
          visitExpression(one, visitor);
          return;
        }

        const functions = functionsOf(one);
        const wasInCall = isInCall;
        isInCall = true;
        visitCall(one, visitor);
        isInCall = wasInCall;
        const here = one === last ? around : withMoreAfter(around);
        for (const value of functions) {
          this.runFunction(value, one, here, ran);
        }
        this.runCall(one, here, ran);
      },
    };
    visit(visitor);
    return ran;
  }

  private runCall(call: Call, around: Around, ran: Ran<Cond>): void {
    if (ran.ended !== null || call.runs !== "now") {
      return;
    }
    const ending = this.questions.endingOf(call);
    if (ending === null) {
      return;
    }
    const exitKind = EXIT_KINDS[ending.exit];
    const exit: StructuredStatement<Cond> = {
      kind: "exit",
      ...(ending.exit === "throw"
        ? this.thrownAt(call, call, around)
        : { exit: ending.exit }),
      exitKind,
    };
    this.places.add(call, true).statement = exit;
    if (ending.unless === undefined) {
      // The callbacks before it still ran, though the statement never does.
      ran.statements.push(...this.apart(ran), exit);
      for (const done of [ran.callbacks, ran.stored, ran.later, ran.places]) {
        done.length = 0;
      }
      ran.ended = exit;
      return;
    }
    ran.statements.push({
      kind: "if",
      condition: ending.unless,
      thenBody: [],
      elseBody: [exit],
      exitKind,
    });
  }

  /** The callbacks in something that may not run, or that stays in one piece. */
  private callbacksIn(visit: (visitor: Visitor) => void): Callback<Cond>[] {
    const callbacks: Callback<Cond>[] = [];
    const visitor: Visitor = {
      ...readsAll(() => visitor),
      expression: (one) => {
        if (one.kind === "function") {
          callbacks.push(...this.aside(one, null));
          return;
        }

        if (one.kind !== "call") {
          visitExpression(one, visitor);
          return;
        }

        visitCall(one, visitor);
        callbacks.push(
          ...functionsOf(one).flatMap((value) => this.aside(value, one)),
        );
      },
    };
    visit(visitor);
    return callbacks;
  }

  /** Whether a path can end in a step that nobody wrote, or a function runs in place there. */
  private hasWayOut(step: Step): boolean {
    let found = false;
    const visitor: Visitor = {
      ...readsAll(() => visitor),
      step: (one) => {
        const splits =
          (one.kind === "if" || one.kind === "return") &&
          (this.questions.splitsOn?.(one) ?? null) !== null;
        found ||= splits || JUMPS.has(one.kind);
        if (!found) {
          visitStep(one, visitor);
        }
      },
      expression: (one) => {
        if (one.kind === "call") {
          found ||=
            (one.runs === "now" && this.questions.endingOf(one) !== null) ||
            functionsOf(one).some((value) => this.runsInPlace(value, one));
        }

        if (!found) {
          visitExpression(one, visitor);
        }
      },
    };
    visitor.step(step);
    return found;
  }

  // ---------------------------------------------------------------------------
  // Functions passed to a call
  // ---------------------------------------------------------------------------

  private runsInPlace(value: FunctionValue, call: Call): boolean {
    const runs = this.questions.runsOf(value, call);
    return runs !== null && runs.how !== "aside";
  }

  /** The statements of a function that keeps its errors and returns to itself, unless nothing in it is needed. */
  private aside(
    value: FunctionValue,
    call: Call | null,
  ): readonly Callback<Cond>[] {
    if (this.questions.runsOf(value, call)?.how !== "aside") {
      return [];
    }
    const statements = this.inFunction(value, () =>
      this.list(value.body.steps, startOf(value.body)),
    );
    return statements.length === 0 ? [] : [{ start: value.start, statements }];
  }

  private inFunction<Result>(value: FunctionValue, read: () => Result): Result {
    const outside = this.asked;
    this.asked = outside.within(value);
    const result = read();
    this.asked = outside;
    return result;
  }

  private runFunction(
    value: FunctionValue,
    call: Call,
    around: Around,
    ran: Ran<Cond>,
  ): void {
    const runs = this.questions.runsOf(value, call);
    if (runs === null || ran.ended !== null) {
      return;
    }
    if (runs.how === "aside") {
      ran.callbacks.push(...this.aside(value, call));
      return;
    }
    // What the call itself runs first belongs to the statement for the function.
    const own = isOneStatement(runs)
      ? [
          this.places.add(call, false),
          ...[call.callee, ...call.args.map((argument) => argument.value)]
            .filter((one) => one.kind !== "function")
            .map((one) => this.places.add(one, true)),
        ]
      : [];
    const statements = this.functionInPlace(value, runs, call, around);
    const [first] = statements;
    if (first !== undefined) {
      belongTo(first, own);
    }
    ran.statements.push(...statements);
  }

  private functionInPlace(
    value: FunctionValue,
    runs: Exclude<FunctionRuns<Cond>, { readonly how: "aside" }>,
    call: Call,
    around: Around,
  ): StructuredStatement<Cond>[] {
    if (runs.how === "oneOf") {
      return this.oneOf(runs.arms, runs.otherwise, around);
    }
    if (runs.how !== "once") {
      const isEndless = runs.how === "untilStopped";
      return this.stopping(runs, call, around, (here) => [
        this.eachRound(value, runs.header, call, here, isEndless),
      ]);
    }
    const once = this.stopping(runs, call, around, (here) =>
      this.once(value, here),
    );
    return runs.when === undefined
      ? once
      : [
          {
            kind: "if",
            condition: runs.when,
            thenBody: once,
            elseBody: null,
            exitKind: exitKindOfList(once),
          },
        ];
  }

  private once(
    value: FunctionValue,
    around: Around,
  ): StructuredStatement<Cond>[] {
    const { body } = value;
    this.inPlace.add(body);
    return this.inFunction(value, () => this.until(body, body.steps, around));
  }

  private eachRound(
    value: FunctionValue,
    condition: ConditionHandle<Cond>,
    call: Call,
    around: Around,
    isEndless: boolean,
  ): StructuredStatement<Cond> {
    const body = this.once(value, this.inRound(call, around, isEndless));
    return {
      kind: "loop",
      condition,
      body,
      ...(isEndless ? { isEndless } : {}),
      lines: this.linesOf(call),
      exitKind: exitKindOfList(body),
    };
  }

  /** A call that stops errors is a `try` whose handler has nothing in it. */
  private stopping(
    taken: TakenErrors,
    call: Call,
    around: Around,
    run: (around: Around) => StructuredStatement<Cond>[],
  ): StructuredStatement<Cond>[] {
    if (!takesErrors(taken)) {
      return run(around);
    }
    const { stops, stopsOn, throwsInstead: instead = [] } = taken;
    const outer: OuterTry = {
      kind: "try",
      site: this.questions.siteOf(call),
      end: call.end,
      handlers: [
        ...instead.map((one) => one.replaces),
        ...(stops === undefined ? [] : [stops]),
      ],
      instead,
      isReached: false,
      outer: around.outer,
    };
    const tryBody = run({ ...around, outer });
    const goesOn =
      stops !== undefined && (stopsOn === "always" || outer.isReached);
    const handlers = [
      ...this.handlersInstead(instead, call, around),
      ...(goesOn ? [[]] : []),
    ];
    return [
      {
        kind: "try",
        ...(handlers.length > 0 ? { site: outer.site } : {}),
        lines: this.linesOf(call),
        tryBody,
        handlers,
        elseBody: null,
        finallyBody: null,
        exitKind: exitKindOfList([...tryBody, ...handlers.flat()]),
      },
    ];
  }

  private oneOf(
    arms: readonly FunctionArm<Cond>[],
    otherwise: Pick<FunctionArm<Cond>, "body"> | null,
    around: Around,
  ): StructuredStatement<Cond>[] {
    const runArm = ({ body }: Pick<FunctionArm<Cond>, "body">) =>
      body === null ? [] : this.once(body, around);
    const last: StructuredStatement<Cond>[] =
      otherwise === null
        ? [{ kind: "exit", exit: "throw", exitKind: "throw" }]
        : runArm(otherwise);
    return arms.reduceRight<StructuredStatement<Cond>[]>((elseBody, arm) => {
      const thenBody = runArm(arm);
      return [
        {
          kind: "if",
          condition: arm.test,
          thenBody,
          elseBody,
          exitKind: exitKindOfList([...thenBody, ...elseBody]),
        },
      ];
    }, last);
  }

  // ---------------------------------------------------------------------------
  // Places
  // ---------------------------------------------------------------------------

  private linesOf({ start, end }: Span): LineRange {
    return {
      start: this.questions.lineOf(start),
      end: this.questions.lineOf(end),
    };
  }
}

/** The part of an exit that says where the path goes. */
type Exit =
  | { readonly exit: "return" }
  | { readonly exit: "leave"; readonly site?: Target }
  | { readonly exit: "throw"; readonly caughtIn?: readonly CaughtIn[] };

const EXIT_KINDS = {
  return: "return",
  throw: "throw",
  quit: "return",
  leave: null,
} as const satisfies Record<string, ExitKind>;

/** For a handler in another function, or the one of a `with`, which isn't written anywhere. Lines count from one. */
const NO_LINES: LineRange = { start: 0, end: 0 };

const JUMPS: ReadonlySet<Step["kind"]> = new Set(["return", "throw", "leave"]);

/** Steps that only give or take a value. */
const VALUES: ReadonlySet<Step["kind"]> = new Set([
  "declare",
  "write",
  "unset",
]);

/** The return of a function that ran to its end. It has the place of the whole function, though nothing in there belongs to it. */
const isEndOfFunction = (step: Step): boolean =>
  step.kind === "return" &&
  !step.isWritten &&
  step.start === step.from.startsAt;

const isFunction = (value: Expression): value is FunctionValue =>
  value.kind === "function";

/**
 * Puts a function that is given back by its own name with the ones that run
 * later. For `return function walk(node) { walk(node.next); }` a body writes
 * `walk` first and returns what it reads from it, in the function's place.
 */
function returnedByName<Cond>(
  values: readonly Expression[],
  ran: Ran<Cond>,
): void {
  for (const { kind, start } of values) {
    const at = ran.stored.findIndex((one) => one.start === start);
    if (kind === "read" && at !== -1) {
      ran.later.push(...ran.stored.splice(at, 1));
    }
  }
}

/**
 * The functions that a statement has. The callbacks are in the order they're
 * written in. A body has a function's value later than a call beside it.
 */
const functionsIn = <Cond>({ callbacks, stored, later }: Ran<Cond>) => ({
  ...(callbacks.length === 0 ? {} : { callbacks: inOrder(callbacks) }),
  ...(stored.length === 0 ? {} : { stored: inOrder(stored) }),
  ...(later.length === 0 ? {} : { later: inOrder(later) }),
});

const inOrder = <Cond>(
  functions: readonly Callback<Cond>[],
): readonly StatementBlock<Cond>[] =>
  [...functions]
    .sort((one, other) => one.start - other.start)
    .map(({ statements }) => statements);

/** Whether a statement only passes its paths on, so another one like it adds nothing. */
const isPlain = <Cond>(
  statement: StructuredStatement<Cond> | undefined,
): boolean =>
  statement?.kind === "opaque" &&
  statement.callbacks === undefined &&
  statement.stored === undefined;

/** A test with nothing in its arms, so a path goes on from each. */
const bothWays = <Cond>(
  condition: ConditionHandle<Cond>,
): StructuredStatement<Cond> => ({
  kind: "if",
  condition,
  thenBody: [],
  elseBody: null,
  exitKind: null,
});

function belongTo<Cond>(
  statement: StructuredStatement<Cond>,
  places: readonly PlacedStatement<Cond>[],
): void {
  for (const place of places) {
    place.statement = statement;
  }
}

/** Whether the function's statements are inside one that the call itself can belong to. */
const isOneStatement = <Cond>(runs: FunctionRuns<Cond>): boolean =>
  runs.how === "anyNumberOfTimes" ||
  runs.how === "untilStopped" ||
  (runs.how === "oneOf" && runs.arms.length > 0) ||
  (runs.how === "once" && (runs.when !== undefined || takesErrors(runs)));

const takesErrors = ({ stops, throwsInstead = [] }: TakenErrors): boolean =>
  stops !== undefined || throwsInstead.length > 0;

/** `retry` and `redo` make a loop nobody wrote, without a test. A path runs it once. */
const isOnlyToStartAgain = ({ isWritten, over, test }: Loop): boolean =>
  !isWritten && over === null && test === null;

/** The jump of a branch nobody wrote that does nothing else. */
function onlyJumpIn({ isWritten, steps, otherwise }: If): Leave | null {
  const [only, ...others] = [...steps, ...otherwise];
  const isIt =
    !isWritten &&
    others.length === 0 &&
    only?.kind === "leave" &&
    !only.isWritten;
  return isIt ? only : null;
}

function whoTakes(thrown: Thrown, all: readonly StopsErrors[]) {
  const handlers: number[] = [];
  for (const [index, catches] of all.entries()) {
    const taken = catches(thrown);
    if (taken !== "never") {
      handlers.push(index);
    }

    if (taken === "surely") {
      return { handlers, surely: true };
    }
  }
  return { handlers, surely: false };
}

const takenBy = (
  takes: Exclude<Handler["takes"], { readonly kind: "every" }>,
): readonly Expression[] =>
  takes.kind === "classes" ? takes.classes : [takes.object];

const partsOfTest = ({ before, test, takes, guard }: Arm): readonly Span[] =>
  [...before, test, ...takes, guard].filter((part) => part !== null);

/** What decides whether an arm runs, without its steps. */
function visitArm({ before, test, takes, guard }: Arm, visitor: Visitor): void {
  for (const step of [...before, ...takes]) {
    visitor.step(step);
  }

  for (const one of [test, guard]) {
    if (one !== null) {
      visitor.test(one);
    }
  }
}

const endOf = (steps: Steps): number | null =>
  steps.length === 0 ? null : Math.max(...steps.map(({ end }) => end));

const spanOf = (steps: Steps): Span => ({
  start: Math.min(...steps.map(({ start }) => start)),
  end: Math.max(...steps.map(({ end }) => end)),
});

/** The functions that a call gets, or that it calls. */
const functionsOf = ({ callee, args }: Call): FunctionValue[] =>
  [callee, ...args.map(({ value }) => value)].filter(
    (one) => one.kind === "function",
  );

/** Everything a call reads besides those. */
function visitCall({ callee, args }: Call, visitor: Visitor): void {
  for (const one of [callee, ...args.map(({ value }) => value)]) {
    if (one.kind !== "function") {
      visitor.expression(one);
    }
  }
}

/** A visitor that goes into everything but an expression, which each reader does in its own way. */
const readsAll = (visitor: () => Visitor): Omit<Visitor, "expression"> => ({
  step: (step) => visitStep(step, visitor()),
  target: (target) => visitTarget(target, visitor()),
  test: (test) => visitTest(test, visitor()),
  fragment: () => {},
});

const hasCalls = (step: Step): boolean => callsIn(step) > 0;

/** How many calls and functions are written in a step, without the ones in those functions. */
function callsIn(step: Step): number {
  let found = 0;
  const visitor: Visitor = {
    ...readsAll(() => visitor),
    expression: (one) => {
      if (one.kind === "function") {
        found += 1;
        return;
      }

      found += one.kind === "call" ? 1 : 0;
      visitExpression(one, visitor);
    },
  };
  visitor.step(step);
  return found;
}

/**
 * Whether a try body starts with a throw, or with a call that always throws,
 * into one handler that surely takes it. A second call in that statement
 * could raise something else before it. The one call may also be the one that
 * makes the error, as in `throw new Error(text)`.
 */
function throwsFirst<Cond>(
  { steps: [first] }: OfKind<"try">,
  [made]: StatementBlock<Cond>,
  site: unknown,
): boolean {
  if (first?.isWritten !== true || made?.kind !== "exit") {
    return false;
  }

  const [taken] = made.caughtIn ?? [];
  return (
    taken !== undefined &&
    taken.site === site &&
    taken.surely &&
    taken.handlers.length === 1 &&
    callsIn(first) < 2
  );
}
