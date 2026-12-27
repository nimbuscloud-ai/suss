/**
 * What a body does to its own variables, as the few statements the rest
 * of this folder reads.
 *
 * A caller asks about one body at a time. A function written in it is
 * read along with it when it uses one of the variables, and left out
 * when it doesn't, which its value says without its body being made.
 */

import {
  visitExpression,
  visitStep,
  visitTarget,
  visitTest,
} from "../body/visit.js";
import { placeAtMention } from "./placing.js";
import {
  hasLines,
  isIdle,
  type Line,
  leavesPast,
  letsOthersRun,
  type Statement,
} from "./statements.js";

import type {
  Block,
  Body,
  Call,
  Captures,
  ClassValue,
  Expression,
  FunctionValue,
  Handler,
  Place,
  Read,
  Step,
  Steps,
  Target,
  Test,
  Try,
  Variable,
} from "../body/body.js";
import type { Visitor } from "../body/visit.js";

/** What a caller wants to know about one body. */
export interface AskedNames {
  /**
   * What to call one of the body's variables, or null for one nobody asks
   * about. No two variables may share it. A parameter's first value gets it
   * as its key, so for a parameter it has to be the key the facts use.
   */
  nameOf(variable: Variable): string | null;
  /**
   * The key of a read or a write, or null for one to leave out. The place
   * can be in a function inside the body asked about.
   */
  keyOf(
    place: Place,
    use: "read" | "write",
    variable: Variable,
    body: Body,
  ): string | null;
  /**
   * The key of what a variable has where it's declared and has no value
   * yet, for a caller that wants to know where it still has none. Without
   * this, a read before every write has nothing.
   */
  keyOfNoValue?(variable: Variable): string;
  /**
   * For a caller that wants to know which tests a value has passed: the
   * one name whose values it asks about, and the key of a test that came
   * out this way.
   */
  readonly tests?: {
    readonly passedBy: string;
    keyOf(test: Test, isTrue: boolean): string;
  };
  /** More lines before and after a step or an expression, for a caller that asks about a place in the body. */
  readonly around?: {
    before(one: Step | Expression): readonly Line[];
    after(one: Step | Expression): readonly Line[];
  };
}

/** What only a language knows about its own library. */
export interface KnownCalls {
  /** Whether what a `with` was given may stop an error, as `suppress(KeyError)` does. */
  readonly mayCatch: (object: Expression) => boolean;
  /** Whether a call is done with its arguments once it ends, as `sum(...)` is with a generator. */
  readonly usesUpArguments: (call: Call) => boolean;
  /** Whether a call runs the block it's given before it ends, as Ruby's `rows.each { }` does, any number of times. */
  readonly runsItsBlock: (call: Call) => boolean;
  /** Whether nothing runs after a call, as after `process.exit()`. */
  readonly endsTheRun: (call: Call) => boolean;
  /** Whether a pattern can give some of its names a value and then not fit, as in Ruby. */
  readonly patternsWriteFirst: boolean;
  /** Whether an empty list counts as false in a test, as in Python. */
  readonly emptyIsFalse: boolean;
  /** Whether `row.save(x)` reads `row.save` before `x`, so that a getter can run in between. In Ruby it's one step after `x`. */
  readonly readsMethodFirst: boolean;
}

const NOTHING_KNOWN: KnownCalls = {
  mayCatch: () => true,
  usesUpArguments: () => false,
  runsItsBlock: () => false,
  endsTheRun: () => false,
  patternsWriteFirst: false,
  emptyIsFalse: false,
  readsMethodFirst: true,
};

/**
 * The reads and the writes of the variables `body` declares, and every
 * way past them. A parameter starts with what the caller passes, which
 * is a write with the name's own key.
 */
export function statementsOfBody(
  body: Body,
  asked: AskedNames,
  known: Partial<KnownCalls> = {},
): Statement[] {
  return new BodyStatements(body, asked, {
    ...NOTHING_KNOWN,
    ...known,
  }).all();
}

type OfKind<T extends { kind: string }, K extends T["kind"]> = Extract<
  T,
  { kind: K }
>;

type ReadsKinds<T extends { kind: string }> = {
  readonly [K in T["kind"]]: (one: OfKind<T, K>) => void;
};

/** Where the step being read is. It's another one inside a function. */
interface Inside {
  readonly body: Body;
  /** The label for the end of each block around it. */
  readonly blocks: Map<Block, string>;
  /** The same for a function that runs where it's written. */
  readonly returns: Map<Body, string>;
  /** For each loop around it, the names a round has new ones of. */
  readonly rounds: Set<string>[];
}

const insideOf = (body: Body): Inside => ({
  body,
  blocks: new Map(),
  returns: new Map(),
  rounds: [],
});

/** The list of steps being read, which decides where a function in it can go. */
interface InList {
  /** The variables that start in it, or null for the steps of a function, where any variable of the function can. */
  readonly declared: ReadonlySet<Variable> | null;
  /** For the steps of a class, what has to be mentioned before a method can run. */
  readonly ofClass?: string | null;
}

class BodyStatements implements Visitor {
  private into: Statement[] = [];
  private labels = 0;
  /** The labels something leaves. A block that nothing leaves is written without its label. */
  private readonly left = new Set<string>();
  private inside: Inside;
  private list: InList = { declared: null };
  /** The variables with a function that matters, and the word a mention of each uses. */
  private readonly callable = new Map<Variable, string>();
  /** What the variables nobody wrote were given last. */
  private readonly temporaries = new Map<Variable, Expression>();
  /** The generators that a call uses up before anything else runs. */
  private readonly usedUp = new Set<Expression>();
  /** The methods that a call finds once it has its arguments. */
  private readonly lookedUpLater = new Set<Expression>();
  /** The parameter whose default is being read. */
  private leftOut: Variable | null = null;
  /** Whether a step that leaves may run a cleanup that `withoutTries` took out of its `try`. */
  private runsAtLeave = false;

  constructor(
    private readonly body: Body,
    private readonly asked: AskedNames,
    private readonly known: KnownCalls,
  ) {
    this.inside = insideOf(body);
  }

  all(): Statement[] {
    return this.stepsOf(this.body);
  }

  /** The whole of a function: what it's given, and then its steps. */
  private stepsOf(body: Body): Statement[] {
    const given = body.parameters.flatMap(({ variable }) => {
      const name = this.nameOf(variable);
      return name === null ? [] : [lineOf({ kind: "write", name, key: name })];
    });
    return [...given, ...this.inOrder(body.steps, { declared: null })];
  }

  private nameOf(variable: Variable): string | null {
    return variable.declaredBy === this.body
      ? this.asked.nameOf(variable)
      : null;
  }

  // ---------------------------------------------------------------------------
  // Lists of steps
  // ---------------------------------------------------------------------------

  /** The statements that `work` adds, in a list of their own. */
  private apart(work: () => void): Statement[] {
    const outer = this.into;
    const statements: Statement[] = [];
    this.into = statements;
    work();
    this.into = outer;
    return statements;
  }

  private add(statements: readonly Statement[]): void {
    for (const statement of statements) {
      this.into.push(statement);
    }
  }

  /** Steps with each function they make put where it can first run. */
  private inOrder(steps: Steps, list: InList): Statement[] {
    const outer = this.list;
    this.list = list;
    const all = this.withoutTries(steps);
    this.findCallable(all);
    const statements = this.apart(() => {
      for (const step of all) {
        this.step(step);
      }
    });
    this.list = outer;
    return placeAtMention(statements);
  }

  private nested(steps: Steps): Statement[] {
    const declared = steps.flatMap((step) =>
      step.kind === "declare" ? [step.variable] : [],
    );
    return this.inOrder(steps, { declared: new Set(declared) });
  }

  /** A `with` around steps leaves them where they are when it can't stop an error. */
  private withoutTries(steps: Steps): Steps {
    if (!steps.some(({ kind }) => kind === "try")) {
      return steps;
    }
    return steps.flatMap((step) => {
      this.keepTemporary(step);
      if (step.kind !== "try" || !this.onlyRunsItsSteps(step)) {
        return [step];
      }
      this.runsAtLeave ||= step.cleanup.length > 0;
      return this.withoutTries([...step.steps, ...step.cleanup]);
    });
  }

  private onlyRunsItsSteps({ handlers, otherwise, cleanup }: Try): boolean {
    return (
      otherwise.length === 0 &&
      !handlers.some((handler) => this.mayTake(handler)) &&
      isIdle(this.nested(cleanup))
    );
  }

  private mayTake({ takes }: Handler): boolean {
    if (takes.kind !== "decidedBy") {
      return true;
    }
    const { object } = takes;
    const given =
      object.kind === "read" ? this.temporaries.get(object.variable) : null;
    return this.known.mayCatch(given ?? object);
  }

  private keepTemporary(step: Step): void {
    if (
      step.kind === "write" &&
      step.to.kind === "read" &&
      step.to.variable.name === null
    ) {
      this.temporaries.set(step.to.variable, step.value);
    }
  }

  // ---------------------------------------------------------------------------
  // Functions
  // ---------------------------------------------------------------------------

  /** Whether a function or a class uses a variable somebody asked about, or may run a function that does. */
  private matters({ reads, writes }: Captures): boolean {
    const isAsked = (variable: Variable): boolean =>
      this.nameOf(variable) !== null || this.callable.has(variable);
    return reads.some(isAsked) || writes.some(isAsked);
  }

  // This runs before the steps are read, since a call can come before the function
  // in the source. A function found here can make an earlier one matter, so it
  // repeats until a round doesn't add any.
  private findCallable(steps: Steps): void {
    let known = -1;
    while (known < this.callable.size) {
      known = this.callable.size;
      for (const step of steps) {
        const variable = this.callerOf(step);
        if (variable !== null && !this.callable.has(variable)) {
          this.callable.set(
            variable,
            this.sameFunction(step) ?? `f${this.callable.size}`,
          );
        }
      }
    }
  }

  /**
   * The variable that has to be mentioned before the function a step
   * writes can run. It's null for a variable that starts outside the
   * steps being read, because other code can mention that one later.
   */
  private callerOf(step: Step): Variable | null {
    if (step.kind !== "write" || step.to.kind !== "read") {
      return null;
    }
    const { value, to } = step;
    const mayRun =
      value.kind === "function" || value.kind === "class"
        ? this.matters(value)
        : this.sameFunction(step) !== null;
    if (!mayRun) {
      return null;
    }
    const { declared } = this.list;
    const startsHere =
      declared === null
        ? to.variable.declaredBy === this.inside.body
        : declared.has(to.variable);
    return startsHere ? to.variable : null;
  }

  /**
   * For `const send = post`, the word a mention of `post` uses. The write
   * alone runs nothing, so a mention of `send` can use the same word.
   */
  private sameFunction(step: Step): string | null {
    return step.kind === "write" && step.value.kind === "read"
      ? (this.callable.get(step.value.variable) ?? null)
      : null;
  }

  private mentionFor(step: Step): string | null {
    const { ofClass } = this.list;
    if (ofClass !== undefined) {
      return ofClass;
    }
    const variable = this.callerOf(step);
    return variable === null ? null : (this.callable.get(variable) ?? null);
  }

  private within<Made>(inside: Inside, work: () => Made): Made {
    const outer = this.inside;
    this.inside = inside;
    const made = work();
    this.inside = outer;
    return made;
  }

  private functionMade(value: FunctionValue, calledBy: string | null): void {
    if (!this.matters(value)) {
      return;
    }
    const statements = this.within(insideOf(value.body), () =>
      this.stepsOf(value.body),
    );
    if (hasLines(statements)) {
      this.function(statements, calledBy);
    }
  }

  private function(statements: Statement[], calledBy: string | null): void {
    this.line({
      kind: "function",
      body: { statements, startsNew: NOTHING_NEW },
      calledBy,
    });
  }

  /** A class body runs where it's written, and the functions it makes wait for the class to be mentioned. */
  private classMade(value: ClassValue, calledBy: string | null): void {
    visitExpression(value, this);
    if (!this.matters(value)) {
      return;
    }
    const { body } = value;
    const outer = this.list;
    this.list = { declared: null, ofClass: calledBy };
    this.within({ ...this.inside, body }, () => {
      for (const step of this.withoutTries(body.steps)) {
        this.step(step);
      }
    });
    this.list = outer;
  }

  /** `(() => { ... })()`, and a generator that a call uses up. */
  private runHere({ body }: FunctionValue): void {
    const ends = this.newLabel();
    this.inside.returns.set(body, ends);
    const statements = this.within({ ...this.inside, body }, () =>
      this.stepsOf(body),
    );
    this.add(this.labelled(ends, statements));
  }

  // ---------------------------------------------------------------------------
  // Steps
  // ---------------------------------------------------------------------------

  step(step: Step): void {
    this.keepTemporary(step);
    const read = this.steps[step.kind] as (step: Step) => void;
    this.linesAround("before", step);
    read(step);
    this.linesAround("after", step);
  }

  private linesAround(side: "before" | "after", one: Step | Expression): void {
    for (const line of this.asked.around?.[side](one) ?? []) {
      this.line(line);
    }
  }

  private readonly steps: ReadsKinds<Step> = {
    run: (step) => visitStep(step, this),

    // What was there before counts as still there, which is too much and never wrong.
    // Python runs `__del__` here.
    unset: (step) => {
      visitStep(step, this);
      this.others();
    },

    declare: ({ variable }) => {
      const name = this.nameOf(variable);
      if (name === null) {
        return;
      }
      for (const round of this.inside.rounds) {
        round.add(name);
      }
      const key = this.asked.keyOfNoValue?.(variable);
      if (key !== undefined) {
        this.line({ kind: "write", name, key });
      }
    },

    write: (step) => {
      const { value, to } = step;
      this.valueWritten(value, step);
      this.target(to);
      if (to.kind === "read" && to.variable !== this.leftOut) {
        this.name("write", to.variable, to);
      }
    },

    if: ({ test, steps, otherwise }) => {
      this.test(test);
      // What a parameter starts with is its default too, so that write is none of its own.
      const outer = this.leftOut;
      this.leftOut = test.kind === "isLeftOut" ? test.of : outer;
      const then = [
        ...this.valuesSeenBy(test, true),
        ...this.passing(test, true),
        ...this.nested(steps),
      ];
      this.leftOut = outer;
      this.either(then, [
        ...this.valuesSeenBy(test, false),
        ...this.passing(test, false),
        ...this.nested(otherwise),
      ]);
    },

    switch: ({ arms }) => this.switch(arms),

    loop: (loop) => this.loop(loop),

    block: (block) => {
      const label = this.newLabel();
      this.inside.blocks.set(block, label);
      const statements = this.nested(block.steps);
      this.add(this.labelled(label, statements));
    },

    // One that leaves a block outside of this function ends the function.
    leave: ({ block }) => {
      if (this.runsAtLeave) {
        this.others();
      }
      const label = this.inside.blocks.get(block);
      this.into.push(label === undefined ? RETURN : this.leaves(label));
    },

    return: (step) => {
      visitStep(step, this);
      if (this.runsAtLeave) {
        this.others();
      }
      const label = this.inside.returns.get(step.from);
      this.into.push(label === undefined ? RETURN : this.leaves(label));
    },

    throw: (step) => {
      visitStep(step, this);
      this.into.push(THROW);
    },

    try: (step) => this.try(step),

    giveOut: (step) => {
      visitStep(step, this);
      this.others();
      if (step.into !== null) {
        this.name("write", step.into, step);
      }
    },

    unknown: ({ steps }) => {
      this.anyOf(steps.map((step) => this.nested([step])));
      this.others();
    },
  };

  private valueWritten(value: Expression, step: Step): void {
    if (value.kind === "function") {
      this.functionMade(value, this.mentionFor(step));
      return;
    }
    if (value.kind === "class") {
      this.classMade(value, this.mentionFor(step));
      // The base class can run a method for each class made from it.
      this.others();
      return;
    }

    const word = this.sameFunction(step);
    if (
      value.kind === "read" &&
      word !== null &&
      word === this.mentionFor(step)
    ) {
      this.name("read", value.variable, value);
      return;
    }
    this.expression(value);
  }

  private try({ steps, handlers, otherwise, cleanup }: Try): void {
    const body = this.nested(steps);
    const caught = handlers
      .filter((handler) => this.mayTake(handler))
      .map(({ takes, steps: handling }) => {
        const classes = takes.kind === "classes" ? takes.classes : [];
        return [
          ...this.apart(() => {
            for (const one of classes) {
              this.expression(one);
            }
          }),
          ...this.nested(handling),
        ];
      });
    const after = this.nested(otherwise);
    const last = this.nested(cleanup);
    const parts = [body, after, last, ...caught];
    if (parts.every(isIdle)) {
      this.othersIn(parts);
      return;
    }
    this.into.push({
      kind: "try",
      body,
      handlers: caught,
      after,
      cleanup: last.length === 0 ? null : last,
    });
  }

  /** Each test can leave for its arm, and the arms come after all the tests. */
  private switch(arms: OfKind<Step, "switch">["arms"]): void {
    const done = this.newLabel();
    const entries = arms.map(() => this.newLabel());
    const goTo = (index: number): Statement =>
      this.leaves(entries[index] as string);
    const rest = arms.findIndex(({ test }) => test === null);

    const tests = this.apart(() => {
      for (const [index, { before, test, takes, guard }] of arms.entries()) {
        if (test === null) {
          continue;
        }
        this.add(this.nested(before));
        if (this.known.patternsWriteFirst) {
          for (const take of takes) {
            this.sometimes(() => this.add(this.nested([take])));
          }
        }
        this.whenItIs(true, test, () => {
          this.add(this.nested(takes));
          if (guard === null) {
            this.into.push(goTo(index));
            return;
          }
          this.whenItIs(true, guard, () => this.into.push(goTo(index)));
        });
      }
    });
    let whole: Statement[] = [
      ...tests,
      rest === -1 ? this.leaves(done) : goTo(rest),
    ];
    for (const [index, arm] of arms.entries()) {
      const { test, before, takes, steps, falls } = arm;
      const taken = test === null ? [...before, ...takes] : [];
      whole = [
        ...this.labelled(entries[index] as string, whole),
        ...this.nested([...taken, ...steps]),
        ...(falls ? [] : [this.leaves(done)]),
      ];
    }
    if (hasLines(whole) || leavesPast(whole, [done, ...entries])) {
      this.add(this.labelled(done, whole));
      return;
    }
    this.othersIn([whole]);
  }

  private loop({
    over,
    test,
    testsLast,
    steps,
    next,
  }: OfKind<Step, "loop">): void {
    if (over !== null) {
      this.expression(over);
    }
    const done = this.newLabel();
    const startsNew = new Set<string>();
    const { rounds } = this.inside;
    rounds.push(startsNew);
    const check = this.apart(() => {
      const end = (): void => {
        this.into.push(this.leaves(done));
      };
      // Getting the next element can run a generator of this file.
      if (over !== null) {
        this.others();
      }
      if (test !== null) {
        this.whenItIs(false, test, end);
        return;
      }
      if (over !== null) {
        this.sometimes(end);
      }
    });
    const round = [...this.nested(steps), ...this.nested(next)];
    rounds.pop();

    const body = testsLast ? [...round, ...check] : [...check, ...round];
    if (hasLines(body) || leavesPast(body, [done])) {
      this.add(
        this.labelled(done, [
          { kind: "loop", body, startsNew: (name) => startsNew.has(name) },
        ]),
      );
      return;
    }
    this.othersIn([body]);
  }

  /** Any of these, any number of times. */
  private anyOf(parts: readonly Statement[][]): void {
    const some = parts.filter((part) => part.length > 0);
    if (some.every(isIdle)) {
      this.othersIn(some);
      return;
    }
    const done = this.newLabel();
    const body = this.apart(() => {
      this.sometimes(() => this.into.push(this.leaves(done)));
      for (const part of some) {
        this.sometimes(() => this.add(part));
      }
    });
    this.add(
      this.labelled(done, [{ kind: "loop", startsNew: NOTHING_NEW, body }]),
    );
  }

  // ---------------------------------------------------------------------------
  // Expressions and tests
  // ---------------------------------------------------------------------------

  expression(expression: Expression): void {
    const read = this.expressions[expression.kind] as
      | ((expression: Expression) => void)
      | undefined;
    this.linesAround("before", expression);
    if (read === undefined) {
      visitExpression(expression, this);
    } else {
      read(expression);
    }

    if (!runsNoFunction(expression) && !this.lookedUpLater.has(expression)) {
      this.others();
    }
    this.linesAround("after", expression);
  }

  private readonly expressions: Partial<ReadsKinds<Expression>> = {
    read: (read) => {
      this.name("read", read.variable, read);
      const mention = this.callable.get(read.variable);
      if (mention !== undefined) {
        this.line({ kind: "mention", name: mention });
      }
    },

    call: (call) => this.call(call),
    function: (value) => this.functionMade(value, null),
    class: (value) => this.classMade(value, null),

    // Whoever gets a reference can write to the variable at any time from then on, as a function could.
    reference: (reference) => {
      visitExpression(reference, this);
      const { to } = reference;
      if (to.kind === "read") {
        const writes = this.apart(() => this.name("write", to.variable, to));
        if (writes.length > 0) {
          this.function(writes, null);
        }
      }
    },

    unknown: ({ parts }) =>
      this.anyOf(parts.map((part) => this.apart(() => this.expression(part)))),
  };

  private call(call: Call): void {
    const { callee, args, runs } = call;
    if (callee.kind === "member" && !this.known.readsMethodFirst) {
      this.lookedUpLater.add(callee);
    }
    if (this.known.endsTheRun(call)) {
      visitExpression(call, this);
      this.into.push(RETURN);
      return;
    }

    if (this.known.usesUpArguments(call)) {
      for (const { value } of args) {
        this.usedUp.add(value);
      }
    }
    if (callee.kind === "function" && runs === "now") {
      const { starts, isAsync } = callee.body;
      if (this.usedUp.has(call) || (starts === "atTheCall" && !isAsync)) {
        for (const { value } of args) {
          this.expression(value);
        }
        this.runHere(callee);
        return;
      }
    }

    const block = args.find(({ kind }) => kind === "block")?.value;
    if (block?.kind !== "function" || !this.known.runsItsBlock(call)) {
      visitExpression(call, this);
      return;
    }
    this.expression(callee);
    for (const { value } of args) {
      if (value !== block) {
        this.expression(value);
      }
    }
    // Between two rounds the method that runs the block can call anything.
    this.others();
    if (this.matters(block)) {
      const round = this.apart(() => {
        this.runHere(block);
        this.others();
      });
      this.anyOf([round]);
    }
  }

  /** The object and the key of what's written run, and the variable itself isn't read. */
  target(target: Target): void {
    visitTarget(target, this);
    if (target.kind !== "read") {
      this.others();
    }
  }

  test(test: Test): void {
    if (test.kind === "every" || test.kind === "some") {
      this.untilOneDecides(test.tests, test.kind === "every");
      return;
    }
    visitTest(test, this);
    if (test.kind !== "isLeftOut") {
      this.others();
    }
  }

  /** `a && b` and `a || b` run each part only when the ones before it left the result open. */
  private untilOneDecides(
    [first, ...others]: readonly Test[],
    goesOnWhen: boolean,
  ): void {
    if (first !== undefined) {
      this.whenItIs(goesOnWhen, first, () =>
        this.untilOneDecides(others, goesOnWhen),
      );
    }
  }

  /** Runs a test, and then the work when it came out this way. */
  private whenItIs(isTrue: boolean, test: Test, work: () => void): void {
    this.test(test);
    this.either(
      [...this.passing(test, isTrue), ...this.apart(work)],
      this.passing(test, !isTrue),
    );
  }

  fragment(): void {
    // An argument, a field or an arm does nothing apart from its parts.
  }

  // ---------------------------------------------------------------------------
  // What statements are made of
  // ---------------------------------------------------------------------------

  private line(line: Line): void {
    this.into.push(lineOf(line));
  }

  /** Any function that exists by now may run here. */
  private others(): void {
    if (this.into.at(-1) !== OTHERS) {
      this.into.push(OTHERS);
    }
  }

  /** What's left of parts that do nothing themselves. */
  private othersIn(parts: readonly Statement[][]): void {
    if (parts.some(letsOthersRun)) {
      this.others();
    }
  }

  private name(kind: "read" | "write", variable: Variable, place: Place): void {
    const name = this.nameOf(variable);
    if (name === null) {
      return;
    }
    const key = this.asked.keyOf(place, kind, variable, this.inside.body);
    if (key !== null) {
      this.line({ kind, name, key });
    }
  }

  /**
   * After `if (!order) return`, `order` has a value. That counts as a
   * write for a caller that asks where a variable still has none.
   */
  private valuesSeenBy(test: Test, outcome: boolean): Statement[] {
    if (this.asked.keyOfNoValue === undefined) {
      return [];
    }
    return this.apart(() => {
      for (const value of valuesThereWhen(test, outcome)) {
        const { variable } = value;
        const given =
          variable.name === null ? this.temporaries.get(variable) : value;
        if (given?.kind === "read") {
          this.name("write", given.variable, given);
        }
      }
    });
  }

  /** What a value of the name asked about has passed once this test comes out this way, whatever the test reads. */
  private passing(test: Test, isTrue: boolean): Statement[] {
    const { tests } = this.asked;
    if (tests === undefined) {
      return [];
    }
    const key = tests.keyOf(test, isTrue);
    return [lineOf({ kind: "passed", key, name: tests.passedBy })];
  }

  private either(left: Statement[], right: Statement[]): void {
    if (isIdle(left) && isIdle(right)) {
      this.othersIn([left, right]);
      return;
    }
    this.into.push({ kind: "either", arms: [left, right] });
  }

  private sometimes(work: () => void): void {
    this.either(this.apart(work), []);
  }

  private newLabel(): string {
    return `L${this.labels++}`;
  }

  private leaves(label: string): Statement {
    this.left.add(label);
    return { kind: "leave", label };
  }

  private labelled(label: string, body: Statement[]): Statement[] {
    return this.left.has(label) ? [{ kind: "block", label, body }] : body;
  }
}

/** The variables that can't be without a value once a test came out this way. */
function valuesThereWhen(test: Test, outcome: boolean): readonly Read[] {
  if (test.kind === "not") {
    return valuesThereWhen(test.test, !outcome);
  }
  if (test.kind === "every" || test.kind === "some") {
    return outcome === (test.kind === "every")
      ? test.tests.flatMap((one) => valuesThereWhen(one, outcome))
      : [];
  }
  const isThere =
    test.kind === "isTrue" || test.kind === "isA"
      ? outcome
      : test.kind === "isNothing" || isAboutNoValue(test)
        ? !outcome
        : false;
  return isThere && "of" in test && isRead(test.of) ? [test.of] : [];
}

const isAboutNoValue = (test: Test): boolean =>
  test.kind === "isEqual" &&
  test.to.kind === "literal" &&
  test.to.is === "undefined";

const isRead = (value: Expression | Variable): value is Read =>
  "kind" in value && value.kind === "read";

/**
 * Whether nothing of the program can run while this gets its value, apart
 * from its parts. Anything else may, since a getter, an operator, a text
 * made from an object and taking a value apart can all call a function.
 */
function runsNoFunction(expression: Expression): boolean {
  if (expression.kind === "read") {
    return expression.variable.declaredBy !== "unknown";
  }
  if (expression.kind === "list") {
    return expression.items.every(({ kind }) => kind !== "spread");
  }
  if (expression.kind === "record") {
    return expression.fields.every(
      (field) =>
        field.kind === "field" &&
        (typeof field.key === "string" || field.key.kind === "literal"),
    );
  }
  return ["literal", "function", "caught", "item"].includes(expression.kind);
}

const THROW: Statement = { kind: "throw" };
const RETURN: Statement = { kind: "return" };
const OTHERS: Statement = { kind: "line", line: { kind: "others" } };

/** A function and an unknown step start no variable of the body asked about. */
const NOTHING_NEW = (): boolean => false;

const lineOf = (line: Line): Statement => ({ kind: "line", line });
