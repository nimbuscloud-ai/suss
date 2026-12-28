/**
 * The evaluator: the abstract value of one expression at the place it
 * is written. The engine runs the statements of the enclosing function
 * or module up to that expression, keeping a local heap so that a push
 * through an alias is seen by every name bound to the same array, then
 * evaluates the expression against that state. A name declared outside
 * the function is read at the point the function is written, and a name
 * declared in another file is read through the lowering's resolution. A
 * call is inlined when its callee is a project function whose body has
 * no loop, under a depth cap; a library call is looked up in the
 * lowering's rows; any other call is a hole. A sound evaluator gives a
 * hole wherever its value would not cover every run, and DESIGN.md lists
 * what it gives up to keep to that.
 */

import { namesSecret, returnsSecret } from "@suss/behavioral-ir";

import { fieldValueOf } from "./fieldReading.js";
import {
  type CallExpression,
  type Callee,
  type CallInput,
  type Catching,
  type Declaration,
  type Element,
  type Expression,
  expressionBodyOf,
  type Failing,
  type Field,
  type ForkTest,
  type FunctionBody,
  type FunctionShape,
  type Handler,
  type Lowering,
  listsIn,
  type Parameter,
  type Row,
  type Site,
  type Statement,
  statementsOf,
  type Takes,
  type TemplatePart,
  type Try,
  type WritesBehind,
} from "./language.js";
import { join, joinAll, sameValue, widen } from "./lattice.js";
import {
  afterWrite,
  EMPTY_TRAIL,
  missingIn,
  type NameWrites,
  NOT_WRITTEN,
  type Trail,
  trailWhereMet,
  trailWith,
  writesWhereMet,
} from "./nameWrites.js";
import { OpenReadCounter } from "./openReads.js";
import {
  memberIn,
  type RecordContent,
  spreadOnto,
  withField,
} from "./operations.js";
import { COUNTS_NOTHING, type Kept, type ReadCounter } from "./reads.js";
import {
  askedOfEnvironment,
  askingBoth,
  computedFrom,
  concat,
  constant,
  deferred,
  float,
  force,
  hole,
  type Item,
  inPlaceOf,
  type KeyKind,
  keepingMark,
  keyTextOf,
  mayChangeWhenAsked,
  namesOpenTo,
  openOnlyTo,
  overUnread,
  readAsSecret,
  readOffHole,
  setEntry,
  text,
  unaskedHole,
  unbounded,
  type Value,
} from "./value.js";

const INLINE_DEPTH_CAP = 3;
const STATEMENT_BUDGET = 20_000;

/** The question of a hole that stays one whatever the lowering is asked, such as a name declared with no value. */
const NEVER_ANSWERED = (): boolean => false;

/**
 * Whether an outer read passes the allocation site to the lowering.
 *
 * A read of a receiver's own state depends on which instance reads it,
 * so it goes to the lowering with the site. An unfilled parameter does
 * not depend on the site. The site tells which instance the method was
 * called on and nothing about what a caller passed, so the value is the
 * same under every site. Passing the site would repeat one lookup for
 * every caller of a wrapper method.
 */
const UNDER_SITE = "under site";
const CONTEXT_FREE = "context free";
/** Under the site, but for what some caller passes, since a chain of calls says which one that is. */
const NOT_FROM_CALLER = "not from a caller";
type OuterAsk =
  | typeof UNDER_SITE
  | typeof CONTEXT_FREE
  | typeof NOT_FROM_CALLER;

/**
 * Whether an outer read is about a name or member read, or about a
 * call. A read that nothing wrote gets the value its declared type
 * allows. A call stays a hole whatever its return type is. When a call
 * returns a hole, the engine treats the arrays and records passed to it
 * as escaped, and a typed return value would lose that.
 */
const A_READ = "read";
const A_CALL = "call";
type OuterShape = typeof A_READ | typeof A_CALL;

/** Whether `valueAt` reads the expression a caller asked about, or one an outer read reached. */
const TARGET = "target";
const ELSEWHERE = "elsewhere";
type Reading = typeof TARGET | typeof ELSEWHERE;

/** What a run has for a name. */
interface Bound {
  readonly value: Value;
  /** Where it has the value from, for a lowering that lists the writes behind a read. */
  readonly writes: NameWrites;
}

interface State {
  readonly bindings: Map<string, Bound>;
  /** The statements of every arm that a condition ruled out, by `idOf`. */
  ruledOut: Trail;
  readonly heap: Map<number, Value>;
  /** Parameters no call site filled; a read of one goes to the lowering. */
  readonly parameters: Set<string>;
  /**
   * The first allocation the function this state runs made. A caller may
   * still refer to anything made before it, through a name of its own.
   */
  readonly madeFrom: number;
  /**
   * The function this one is written in, as it was at the call that runs
   * this one. Null when nothing on the way here called it from there.
   */
  readonly around: StateAround | null;
  /**
   * Set on the state a run that takes arms builds for the function the
   * evaluated expression is written in, and nowhere else, so a fork in an
   * inlined call or an outer read is joined as it always is.
   */
  picks: Picks | null;
}

interface StateAround {
  /** The function the state is of, by `idOf`. */
  readonly root: unknown;
  readonly state: State;
  /** The statements of that function around the call it is making, by `idOf`. */
  readonly calledAt: readonly unknown[];
}

/** A try the run is inside, for whatever ends early or fails there. */
type Trying<N> = Handled<N> | Cleaned<N>;

interface Handled<N> {
  readonly kind: "handled";
  readonly handlers: readonly Handler<N>[];
  /** Where each handler starts, by its place in the list. */
  readonly starts: Record<Failing, State | null>[];
  readonly outer: Trying<N> | null;
}

interface Cleaned<N> {
  readonly kind: "cleaned";
  /** The state at each place the run left the try from, which the cleanup starts from. */
  readonly left: State[];
  /** Whether one of those places failed, so that an error goes on after the cleanup. */
  failed: boolean;
  /** Whether a caller of the open function may decide about one of those places. */
  callerDecides: boolean;
  readonly outer: Trying<N> | null;
}

/** What a run that takes arms knows on the way to its target. */
interface Picks {
  /** The arm each key took on the way: the path entered it, or a guard left only it. */
  readonly decided: Map<string, number>;
  /** The names the conditions of those keys read. */
  readonly reads: Set<string>;
  /** Whether the run is inside an arm of a fork it left open. */
  inOpen: boolean;
  /** The key of the taken fork whose arm the run is in, or null. */
  under: string | null;
}

/**
 * A branch or `?:` a run met without settling its condition or taking
 * an arm of it, in the function the evaluated expression is written in.
 */
export interface Fork<N> {
  readonly at: N;
  readonly key: string;
  readonly arms: number;
  /** Whether the key's arm 0 is this fork's arm 1, as for `if (!x)` under the key `x`. */
  readonly negated: boolean;
  /** The key of the taken fork whose arm this one is in, or null at the top of the function. */
  readonly under: string | null;
}

/** What `forksIn` met. */
export interface ForksMet<N> {
  readonly forks: readonly Fork<N>[];
  /** False when an arm the run took returned or threw before the target. */
  readonly reached: boolean;
  /** True when the run used up its statement budget, so it may have skipped a fork. */
  readonly exhausted: boolean;
}

/** The arm a run takes at one fork, and the key a fork inside that arm is reported under. */
interface Taken {
  readonly arm: number;
  readonly picks: Picks;
  readonly under: string | null;
}

/** One run that takes arms: the arms it was given and the forks it met. */
interface ForkRun<N> {
  readonly arms: ReadonlyMap<string, number>;
  readonly met: Map<string, Fork<N>>;
  reached: boolean;
}

/**
 * A run under a site that leaves a read unasked when the plain reading
 * found nothing for it.
 */
interface FirstRun {
  leftUnasked: boolean;
  /** Set when the run used a value that an answer to something left unasked would replace. */
  usedReplaceable: boolean;
}

type Assignment<N> = Extract<Statement<N>, { kind: "assign" }>;

/** A name a statement gives a value. */
interface WrittenName<N> extends Pick<Declaration<N>, "variable" | "at"> {
  readonly text: string;
}

interface AllocatedByDeferredCall {
  readonly content: Value;
  /** The number of the deferred call whose content this is. */
  readonly madeBy: number;
}

interface Outcome {
  readonly returns: Value[];
  readonly completes: boolean;
}

/**
 * What runs that read parameters the same way remember for each other.
 * A value kept here may still be lazy, and forcing it reads parameters
 * the way the run that is forcing it does, so two runs that read them
 * differently never share one.
 */
interface Memo {
  /** Each state with what every statement up to there read. */
  readonly stateAfterStatement: Map<unknown, Kept<State>>;
  /** Always lazy, so forcing one counts its reads. */
  readonly outerByNode: Map<unknown, Value>;
  readonly writtenByNode: Map<unknown, Kept<Value>>;
  /** The nodes among those that neither the lowering nor a declared type had a value for. */
  readonly nothingFound: Set<unknown>;
}

function emptyMemo(): Memo {
  return {
    stateAfterStatement: new Map(),
    outerByNode: new Map(),
    writtenByNode: new Map(),
    nothingFound: new Set(),
  };
}

/** The memo of the function a run last read with its parameters open. */
interface OpenMemo {
  readonly fn: unknown;
  readonly memo: Memo;
}

/** The part of a call that says what it passes. */
type ArgumentsWritten<N> = Pick<CallExpression<N>, "args" | "spreadsNames">;

/** Where a member or an index reads or writes: the key's text, and what kind of key it is when the lowering says. */
interface Key {
  readonly name: string;
  readonly keyKind?: KeyKind | undefined;
}

/** A call's arguments: the positional ones in order and the keyword ones by name. */
interface Arguments {
  readonly positional: Value[];
  readonly named: Map<string, Value>;
  /**
   * False when a spread left the positions unknown, so an argument after
   * it may land on a different parameter than its index says.
   */
  readonly placed: boolean;
  /** The first position that such a spread leaves unknown. */
  readonly unplacedFrom: number;
  /** What a parameter from there on is worth, when there is such a spread. */
  readonly unplaced?: Value | undefined;
  /** What a parameter is worth that the call may fill by a name that nothing says. Unset when it can't. */
  readonly unreadName?: Value | undefined;
}

export interface EvaluateOptions<N = unknown> {
  /** Values for parameters of the enclosing function, from a call site. */
  readonly bindings?: ReadonlyMap<string, Value>;
  /**
   * The allocation site where the receiver behind this expression was
   * created. The lowering needs it for a name whose value depends on
   * which instance reads it.
   */
  readonly site?: string;
  /**
   * Values to take for some expressions instead of reading them. A
   * caller that needs to know which of several constructions a value
   * came from gives each construction a token of its own here. None of
   * the run is memoized, and the result comes back with nothing in it
   * left lazy.
   */
  readonly given?: ReadonlyMap<N, Value>;
  /**
   * Set when `given` is what one call of a function or one pass through a
   * loop gives. The code outside that function runs without those values.
   */
  readonly givenForOneRun?: boolean;
  /**
   * The arm to take at each fork in the function the expression is
   * written in whose condition does not settle, by the fork's key from
   * `Lowering.forkTest`. The function's own statements are not memoized
   * in that run.
   */
  readonly arms?: ReadonlyMap<string, number>;
  /**
   * A function whose own parameters read as unwritten, as a reader that
   * describes the function for every caller needs. Otherwise a parameter
   * reads as what the project's calls pass it. Runs with the same
   * function open share a memo kept apart from the one every other run
   * uses, and the result comes back with nothing in it left lazy.
   */
  readonly openParameters?: N;
}

/** One call on the way to an expression, and the function that it runs. */
export interface CallInto<N> {
  readonly call: N;
  readonly runs: N;
  /** Set when the function was bound to other arguments first, so the ones in the call are not where the parameters say. */
  readonly argumentsMoved?: boolean;
  /** The allocation site that made the receiver, as in `EvaluateOptions`. */
  readonly site?: string;
}

export interface ThroughOptions<N> {
  /** The function whose parameters nothing fills yet. */
  readonly open?: N;
  /** The functions around that one. Their parameters are unread as well, and `readsOpen` doesn't count them. */
  readonly around?: readonly N[];
}

/** What an expression is worth when its function runs from a particular chain of calls. */
export interface ValueThrough {
  readonly value: Value;
  /** Whether the value needs a parameter of the function left open, so a caller of that function could change it. */
  readonly readsOpen: boolean;
}

/** A run through a chain of calls, while one is running. */
interface Through {
  /** What the chain passes each function it runs, by `idOf`, then by parameter. */
  readonly filled: Map<unknown, ReadonlyMap<string, Value>>;
  /** The functions of `ThroughOptions.around`, by `idOf`. */
  readonly around: ReadonlySet<unknown>;
  /** The value of each parameter that the chain fills or leaves open, as a state binds it. */
  readonly passed: WeakSet<Value>;
  /** The same values with the objects in them as allocations, for the ones something read. */
  readonly allocated: WeakMap<Value, Value>;
  /** Each hole in place of what a caller passes, or of something read off that. */
  readonly holes: WeakSet<Value>;
  /** Whether what the run is working out needs the function left open. */
  readonly reads: OpenReadCounter;
  /** The allocations whose fields or items can't be told without the function left open. */
  readonly openObjects: Set<number>;
}

export interface EvaluatorOptions {
  /** How many statements one `evaluate` call may run before it stops. */
  readonly statementBudget?: number;
  /**
   * Give back a hole wherever the value would not cover every run, as the
   * header describes. A run that uses up its statement budget is a hole
   * too, since the statements it skipped could have returned anything.
   */
  readonly sound?: boolean;
}

export class Evaluator<N extends object> {
  private nextAllocation = 0;
  private statements = 0;
  /** The allocation site the current `evaluate` call is running under. */
  private underSite: string | undefined;
  /** The run that leaves reads unasked, while one is running. */
  private firstRun: FirstRun | undefined;
  /** The current call's `given` values, keyed by `idOf`. */
  private givenById: ReadonlyMap<unknown, Value> | undefined;
  /** The functions those values are one run of, by `idOf`. Null when the code around them needs the values too. */
  private oneRunOf: ReadonlySet<unknown> | null = null;
  /** The function whose own parameters the current `evaluate` call reads as unwritten. */
  private openParameters: N | undefined;
  private through: Through | undefined;
  private readonly statementBudget: number;
  private readonly sound: boolean;
  private reads: ReadCounter;
  /** Whether the current `evaluate` call ran out of statements. */
  private exhausted = false;
  /** The memo every run without open parameters shares. */
  private readonly shared = emptyMemo();
  /** The memo the current run reads and writes. */
  private memo: Memo = this.shared;
  /**
   * Only the last function opened keeps its memo. A caller asks about
   * one function's expressions together, and keeping a memo for every
   * function would keep all their states in memory until the project is
   * done.
   */
  private lastOpened: OpenMemo | undefined;
  /**
   * What each allocation a deferred call made contained when the call
   * returned, and which deferred call that was. A read can force the
   * call in one state and follow its `ref` in another that was copied
   * before the call ran, such as the state the memo kept after the
   * call's statement. That state's heap has no entry for the allocation,
   * and nothing in it has written to the allocation since, so this is
   * its content there.
   */
  private readonly allocatedByDeferredCalls = new Map<
    number,
    AllocatedByDeferredCall
  >();
  /** How many calls have been deferred, which numbers each one in the order it was made. */
  private deferredCalls = 0;
  private readonly computing = new Set<unknown>();
  /** The run that takes arms, while one is running. */
  private forkRun: ForkRun<N> | undefined;
  /** The innermost try around the statement that runs, in the function it is in. */
  private trying: Trying<N> | null = null;
  /** How many times something that may fail ran inside a try. */
  private failures = 0;
  /** What each fork tests, by `idOf`, worked out once. */
  private readonly forkTests = new Map<unknown, ForkTest | null>();
  /** The names each function reads from its enclosing scopes, by `idOf`, worked out once. */
  private readonly freeNames = new Map<unknown, readonly string[]>();
  /** What the variables of inner blocks go by, by their text. */
  private readonly innerVariables = new Map<string, Set<string>>();
  /** What names had after a run that gave them a value and may have missed another write. */
  private readonly missedWrites = new WeakSet<Value>();
  private readonly methodRows: ReadonlyMap<
    string,
    readonly Extract<Row, { kind: "method" }>[]
  >;
  private readonly calleeRows: ReadonlyMap<
    string,
    readonly Extract<Row, { kind: "callee" }>[]
  >;
  private readonly operatorRows: ReadonlyMap<
    string,
    Extract<Row, { kind: "operator" }>
  >;

  constructor(
    private readonly lowering: Lowering<N>,
    options: EvaluatorOptions = {},
  ) {
    this.statementBudget = options.statementBudget ?? STATEMENT_BUDGET;
    this.sound = options.sound ?? false;
    this.reads = lowering.reads ?? COUNTS_NOTHING;
    this.methodRows = groupBy(
      lowering.rows.filter((row) => row.kind === "method"),
      (row) => row.method,
    );
    this.calleeRows = groupBy(
      lowering.rows.filter((row) => row.kind === "callee"),
      (row) => row.origin.name,
    );
    // Reversed, so that the first row for an operator is the one kept, as it is for a method.
    this.operatorRows = new Map(
      lowering.rows
        .filter((row) => row.kind === "operator")
        .map((row) => [`${row.operator}/${row.arity}`, row] as const)
        .reverse(),
    );
  }

  private idOf(node: N): unknown {
    return this.lowering.idOf === undefined ? node : this.lowering.idOf(node);
  }

  /** Any lazy value may end up in a memo, so each one counts its reads. */
  private deferred(compute: () => Value, name?: string): Value {
    return deferred(compute, name, this.reads);
  }

  /** A hole bound to a name takes that name, since a reader finds that name in the source. */
  private named(value: Value, name: string): Value {
    if (value.kind === "hole") {
      return inPlaceOf(value, hole(name));
    }

    return value.kind === "deferred"
      ? this.deferred(() => this.named(force(value), name), name)
      : value;
  }

  /**
   * Whether this run may write to the memo. Every run that reads
   * parameters the same way shares it, and a value computed with a call
   * site's bindings or under an allocation site is true for one caller
   * only.
   */
  private remembers(
    bindings: ReadonlyMap<string, Value> | null = null,
  ): boolean {
    return (
      bindings === null &&
      this.underSite === undefined &&
      this.givenById === undefined
    );
  }

  private same(a: N, b: N): boolean {
    return this.idOf(a) === this.idOf(b);
  }

  /**
   * The value of an expression where it is written. A value computed
   * under an allocation site is true only for that site, so it is forced
   * before the site is cleared and none of it goes into the memos.
   */
  evaluate(node: N, options: EvaluateOptions<N> = {}): Value {
    this.statements = 0;
    this.exhausted = false;
    // A run takes its arms as it goes, so what it leaves lazy comes out
    // the same when the caller forces it later.
    const { arms } = options;
    return arms === undefined
      ? this.runOf(node, options)
      : this.takingArms(newForkRun(arms), () => this.runOf(node, options));
  }

  private runOf(node: N, options: EvaluateOptions<N>): Value {
    const open = options.openParameters;
    if (open === undefined) {
      return this.runWithGiven(node, options);
    }
    return this.withOpenParameters(open, () =>
      forcedThrough(this.runWithGiven(node, options)),
    );
  }

  private runWithGiven(node: N, options: EvaluateOptions<N>): Value {
    if (this.sound) {
      return this.withGiven(options, () =>
        this.withinBudget(() =>
          forcedThrough(this.evaluateUnderSite(node, options)),
        ),
      );
    }
    if (options.given === undefined) {
      return this.evaluateUnderSite(node, options);
    }
    return this.withGiven(options, () =>
      forcedThrough(this.evaluateUnderSite(node, options)),
    );
  }

  /**
   * The forks that evaluating each of `nodes` under `options.arms` met
   * and left open, at the top of the function the nodes are written in
   * or directly inside an arm it took. A caller that wants one value per
   * arm reads them, picks an arm of one, and asks again.
   */
  forksIn(nodes: readonly N[], options: EvaluateOptions<N> = {}): ForksMet<N> {
    const run = newForkRun<N>(options.arms ?? new Map());
    let exhausted = false;
    for (const node of nodes) {
      this.statements = 0;
      this.exhausted = false;
      this.takingArms(run, () => this.runOf(node, options));
      exhausted = exhausted || this.exhausted;
    }
    return { forks: [...run.met.values()], reached: run.reached, exhausted };
  }

  private takingArms<T>(run: ForkRun<N>, compute: () => T): T {
    const previous = this.forkRun;
    this.forkRun = run;
    try {
      return compute();
    } finally {
      this.forkRun = previous;
    }
  }

  /**
   * A sound run that used up its budget skipped statements, so its value
   * is a hole, and the states it remembered on the way may be missing
   * those statements too.
   */
  private withinBudget(run: () => Value): Value {
    const value = run();
    if (!this.exhausted) {
      return value;
    }
    this.memo.stateAfterStatement.clear();
    return hole("value");
  }

  /**
   * What a call gives each parameter of the function it calls, bound
   * the way an inlined call binds them: by keyword, by position, off a
   * destructured argument, or from a default. `options.bindings` fills
   * the parameters of the function the call is written in. Null when
   * the lowering cannot see the body of the function the call runs.
   */
  argumentsAt(
    call: N,
    options: EvaluateOptions<N> = {},
  ): ReadonlyMap<string, Value> | null {
    this.statements = 0;
    const shape = this.lowering.expression(call);
    const runs = this.lowering.callable(call);
    const callee = runs === null ? null : this.lowering.functionOf(runs);
    if (shape.kind !== "call" || runs === null || callee === null) {
      return null;
    }
    return this.withGiven(options, () => {
      const outer =
        options.bindings === undefined || options.bindings.size === 0
          ? null
          : options.bindings;
      const inner = this.boundAt({ call, runs }, shape, callee, outer);
      const bound = new Map<string, Value>();
      for (const [name, { value }] of inner.bindings) {
        bound.set(name, forcedThrough(this.materialize(value, inner)));
      }
      return bound;
    });
  }

  /** The state a function starts in when this call runs it. */
  private boundAt(
    { call, runs }: CallInto<N>,
    written: ArgumentsWritten<N>,
    callee: FunctionShape<N>,
    outer: ReadonlyMap<string, Value> | null,
  ): State {
    const { args: passed, spreadsNames = [] } = written;
    // What runs before the call can't change a literal, so none of it has to
    // run. A run with given values needs it for a default that reads a name
    // written outside the function.
    const site =
      this.givenById === undefined && this.passesLiterals(written)
        ? null
        : this.lowering.siteOf(call);
    const state = site === null ? emptyState() : this.stateAt(site, outer, 0);
    const args = this.withSpreadNames(
      this.argumentsOf(passed, state, 0),
      spreadsNames,
      state,
    );
    const inner = this.stateOfCall(state, this.stateAround(runs, call, state));
    this.bindParameters(callee, args, inner, 0);
    return inner;
  }

  private passesLiterals({
    args,
    spreadsNames = [],
  }: ArgumentsWritten<N>): boolean {
    return (
      spreadsNames.length === 0 &&
      args.every(
        ({ kind, node }) =>
          kind !== "spread" &&
          this.lowering.expression(node).kind === "literal",
      )
    );
  }

  /**
   * What an expression is worth when the functions around it run from one
   * chain of calls, innermost call first. Each call's arguments are read
   * where they are written, with the calls after it in the chain already
   * filled in. A name that a closure captures from a function in the chain
   * gets that call's value too. No value of the run is kept for another.
   */
  valueThrough(
    node: N,
    calls: readonly CallInto<N>[],
    options: ThroughOptions<N> = {},
  ): ValueThrough {
    this.statements = 0;
    this.exhausted = false;
    const reads = new OpenReadCounter(this.reads);
    const through: Through = {
      filled: new Map(),
      around: new Set(options.around?.map((fn) => this.idOf(fn))),
      passed: new WeakSet(),
      allocated: new WeakMap(),
      holes: new WeakSet(),
      reads,
      openObjects: new Set(),
    };
    return this.throughChain(through, options, () => {
      // A call is written in the function that the next one runs, so its
      // arguments see the receiver of the next one.
      let around: string | undefined;
      for (const one of [...calls].reverse()) {
        const passed = reads.apart(() => this.passedAt(one, around));
        through.filled.set(this.idOf(one.runs), passed.value);
        around = one.site;
      }
      const { value, open } = reads.apart(() =>
        this.under(around, () => forcedThrough(this.valueAt(node))),
      );
      // The statements that a run out of budget skipped may have needed it.
      return { value, readsOpen: open || this.exhausted };
    });
  }

  /**
   * What `work` gives, as a value that counts as needing the open
   * function each time something uses it. Nothing around it counts that,
   * since a statement or a call may never use the value. An allocation
   * says it about its own fields, so only one whose names or length can't
   * be told is marked.
   */
  private keepingOpen<T extends Value | undefined>(work: () => T): T | Value {
    const { through } = this;
    if (through === undefined) {
      return work();
    }
    const { value, open } = through.reads.apart(work);
    if (!open || value === undefined) {
      return value;
    }
    if (value.kind === "ref") {
      through.openObjects.add(value.id);
      return value;
    }
    return this.deferred(() => {
      through.reads.open = true;
      return force(value);
    });
  }

  private neededFromCaller(value: Value): Value {
    const { through } = this;
    return this.keepingOpen(() => {
      if (through !== undefined) {
        through.reads.open = true;
      }
      return value;
    });
  }

  /** Nothing says what an unread result depends on, so it needs everything that it was made from. */
  private madeOf(
    result: Value,
    sources: readonly (Value | null)[],
    state: State,
  ): Value {
    if (this.through !== undefined && force(result).kind === "hole") {
      for (const source of sources) {
        if (source !== null) {
          forcedThrough(this.materialize(source, state));
        }
      }
    }
    return result;
  }

  /** The same for what an allocation contains. */
  private contentKeepingOpen(id: number, work: () => Value): Value {
    const { through } = this;
    if (through === undefined) {
      return work();
    }
    const { value, open } = through.reads.apart(work);
    if (open) {
      through.openObjects.add(id);
    }
    return value;
  }

  private under<T>(site: string | undefined, run: () => T): T {
    const previous = this.underSite;
    this.underSite = site;
    try {
      return run();
    } finally {
      this.underSite = previous;
    }
  }

  /** The functions an expression is written in, innermost first. */
  functionsAround(node: N): readonly N[] {
    const around: N[] = [];
    let root = this.lowering.siteOf(node)?.root ?? null;
    while (root !== null) {
      const outside = this.lowering.siteOf(root);
      if (outside === null) {
        break;
      }
      around.push(root);
      root = outside.root;
    }
    return around;
  }

  private throughChain<T>(
    through: Through,
    { open }: ThroughOptions<N>,
    run: () => T,
  ): T {
    const { openParameters, memo, reads } = this;
    this.through = through;
    this.openParameters = open;
    this.memo = emptyMemo();
    this.reads = through.reads;
    try {
      return run();
    } finally {
      this.through = undefined;
      this.openParameters = openParameters;
      this.memo = memo;
      this.reads = reads;
    }
  }

  /**
   * What one call of a chain passes, each value left until something reads
   * it. `around` made the receiver of the function the call is written in.
   */
  private passedAt(
    { call, runs, argumentsMoved }: CallInto<N>,
    around: string | undefined,
  ): ReadonlyMap<string, Value> {
    const written = argumentsWritten(this.lowering.expression(call));
    const callee = this.lowering.functionOf(runs);
    const passed = new Map<string, Value>();
    if (written === null || callee === null) {
      return passed;
    }
    const inner = this.under(around, () =>
      this.boundAt({ call, runs }, written, callee, null),
    );
    for (const { name } of callee.parameters) {
      const value = inner.bindings.get(name)?.value;
      passed.set(
        name,
        value === undefined || argumentsMoved === true
          ? hole(name)
          : this.deferred(
              () =>
                this.under(around, () =>
                  this.forcedApart(this.materialize(value, inner)),
                ),
              name,
            ),
      );
    }
    return passed;
  }

  /** `forcedThrough`, where a field that needs the open function says so by itself, and not for the whole object. */
  private forcedApart(value: Value): Value {
    return forcedThrough(value, (work) => this.keepingOpen(work));
  }

  private withGiven<T>(
    { given, givenForOneRun = false }: EvaluateOptions<N>,
    run: () => T,
  ): T {
    // With no values this is the plain run, which can use what others kept.
    if (given === undefined || given.size === 0) {
      return run();
    }
    const { givenById, oneRunOf } = this;
    this.givenById = new Map(
      [...given].map(([node, value]) => [this.idOf(node), value]),
    );
    this.oneRunOf = givenForOneRun ? this.functionsOf(given.keys()) : null;
    try {
      return run();
    } finally {
      this.givenById = givenById;
      this.oneRunOf = oneRunOf;
    }
  }

  /** The functions that the nodes are written in, by `idOf`. Null when one is outside every function. */
  private functionsOf(nodes: Iterable<N>): ReadonlySet<unknown> | null {
    const functions = new Set<unknown>();
    for (const node of nodes) {
      const root = this.lowering.siteOf(node)?.root ?? null;
      if (root === null || this.lowering.siteOf(root) === null) {
        return null;
      }
      functions.add(this.idOf(root));
    }
    return functions;
  }

  /**
   * Whether the code around the function `node` is in reads the same without
   * the given values. It does when they belong to one call of a function that
   * isn't part of that code, since a call there passes arguments of its own.
   */
  private runsApart(node: N): boolean {
    if (this.oneRunOf === null) {
      return false;
    }
    let around = this.functionAround(node);
    while (around !== null) {
      around = this.functionAround(around);
      if (around !== null && this.oneRunOf.has(this.idOf(around))) {
        return false;
      }
    }
    return true;
  }

  private functionAround(node: N): N | null {
    return this.lowering.siteOf(node)?.root ?? null;
  }

  /** Everything in the value is worked out here, since a value left lazy could be read once the given ones are back. */
  private withoutGiven(run: () => Value): Value {
    const { givenById, oneRunOf } = this;
    this.givenById = undefined;
    this.oneRunOf = null;
    try {
      return forcedThrough(run());
    } finally {
      this.givenById = givenById;
      this.oneRunOf = oneRunOf;
    }
  }

  private withOpenParameters<T>(fn: N, run: () => T): T {
    const previous = this.openParameters;
    const previousMemo = this.memo;
    this.openParameters = fn;
    this.memo = this.memoOpenTo(fn);
    try {
      return run();
    } finally {
      this.openParameters = previous;
      this.memo = previousMemo;
    }
  }

  private memoOpenTo(fn: N): Memo {
    const id = this.idOf(fn);
    if (this.lastOpened === undefined || this.lastOpened.fn !== id) {
      this.lastOpened = { fn: id, memo: emptyMemo() };
    }
    return this.lastOpened.memo;
  }

  /** A hole for a parameter of the function the current run reads with its parameters open. */
  private openParameter(root: N, name: string): Value | undefined {
    const { openParameters, through } = this;
    const isOpen =
      openParameters !== undefined && this.same(root, openParameters);
    if (through === undefined) {
      return isOpen ? hole(name) : undefined;
    }
    if (!isOpen && !through.around.has(this.idOf(root))) {
      return undefined;
    }
    // Left lazy, so only a value that uses the parameter counts as reading it.
    const value = this.deferred(() => {
      through.reads.open ||= isOpen;
      return this.callersHole(hole(name));
    }, name);
    through.passed.add(value);
    return value;
  }

  /** Remembers a hole as one in place of what a caller passes. Any other value is left as it is. */
  private callersHole(value: Value): Value {
    if (value.kind === "hole") {
      this.through?.holes.add(value);
    }
    return value;
  }

  /** What the current chain of calls passes for a parameter of this function. */
  private passedParameter(
    root: N,
    name: string,
    state: State,
  ): Value | undefined {
    const { through } = this;
    const passed = through?.filled.get(this.idOf(root))?.get(name);
    if (through === undefined || passed === undefined) {
      return undefined;
    }
    const value = this.deferred(
      () =>
        this.callersHole(
          this.unlessNestedWrite(root, name, force(passed), state),
        ),
      name,
    );
    through.passed.add(value);
    return value;
  }

  /**
   * What a name is bound to. An object the chain passed becomes an
   * allocation the first time something reads the name, so a write to it
   * is seen under every other name.
   */
  private valueBound({ value }: Bound): Value {
    const { through } = this;
    if (through === undefined || !through.passed.has(value)) {
      return value;
    }
    const known = through.allocated.get(value);
    if (known !== undefined) {
      return known;
    }
    const allocated = this.objectsAllocated(value, through);
    through.allocated.set(value, allocated);
    return allocated;
  }

  /** The value with each object in it as an allocation. */
  private objectsAllocated(value: Value, through: Through): Value {
    return this.keepingOpen(() => {
      const forced = force(value);
      const content = this.membersAllocated(forced, through);
      if (content === null) {
        return forced;
      }
      const id = this.nextAllocation++;
      this.allocatedByDeferredCalls.set(id, {
        content: keepingMark(forced, content),
        madeBy: this.deferredCalls,
      });
      return { kind: "ref", id };
    });
  }

  private membersAllocated(object: Value, through: Through): Value | null {
    const allocated = (item: Item): Item => ({
      ...item,
      value: this.objectsAllocated(item.value, through),
    });
    if (object.kind === "record") {
      const fields = new Map<string, Item>();
      for (const [name, item] of object.fields) {
        fields.set(name, allocated(item));
      }
      return { ...object, fields };
    }
    if (object.kind === "sequence") {
      return { ...object, items: object.items.map(allocated) };
    }
    return object.kind === "unbounded" ? object : null;
  }

  private evaluateUnderSite(node: N, options: EvaluateOptions<N>): Value {
    if (options.site === undefined) {
      return this.valueAt(node, options, TARGET);
    }
    this.underSite = options.site;
    try {
      return (
        this.withoutAsking(node, options) ??
        force(this.valueAt(node, options, TARGET))
      );
    } finally {
      this.underSite = undefined;
    }
  }

  /**
   * The value under the site, from a run that leaves a read unasked when
   * the plain reading found nothing for it. A method reads a lot that no
   * construction says anything about, such as an environment variable,
   * and each question costs as much as one that has an answer. Null when
   * an answer to one left out could change the value, so a full run has
   * to give it.
   */
  private withoutAsking(node: N, options: EvaluateOptions<N>): Value | null {
    // A caller picks arms for the forks a full run leaves open, and this
    // run would leave more of them open.
    if (this.forkRun !== undefined) {
      return null;
    }
    const run: FirstRun = { leftUnasked: false, usedReplaceable: false };
    this.firstRun = run;
    try {
      const value = force(this.valueAt(node, options, TARGET));
      const mayChange =
        run.leftUnasked &&
        (run.usedReplaceable || this.exhausted || mayChangeWhenAsked(value));
      if (!mayChange) {
        return value;
      }
      this.statements = 0;
      this.exhausted = false;
      return null;
    } finally {
      this.firstRun = undefined;
    }
  }

  /**
   * The value of `node` where it is written. Only the run a caller asked
   * for takes arms, and an outer read that comes back here does not.
   */
  private valueAt(
    node: N,
    options: EvaluateOptions<N> = {},
    reading: Reading = ELSEWHERE,
  ): Value {
    if (this.readsNoNames(node)) {
      // The value is the same wherever the expression is written, so the
      // statements before it are skipped. Most values callers ask for are
      // literals, or records and lists of them.
      const state = emptyState();
      return this.materialize(this.expression(node, state, 0), state);
    }
    const site = this.lowering.siteOf(node);
    const picking = reading === TARGET && this.forkRun !== undefined;
    const state =
      site === null
        ? emptyState()
        : this.stateAt(site, options.bindings ?? null, 0, picking);
    return this.materialize(this.expression(node, state, 0), state);
  }

  /**
   * Whether nothing in the expression reads a name, so no statement can
   * change its value. A function, a getter, a spread or a computed key
   * may read one, so each counts as reading names.
   */
  private readsNoNames(node: N): boolean {
    const shape = this.lowering.expression(node);
    if (shape.kind === "literal") {
      return true;
    }
    if (shape.kind === "template") {
      return shape.parts.every(
        (part) => "text" in part || this.readsNoNames(part.expression),
      );
    }
    if (shape.kind === "array") {
      return shape.items.every(
        (item) => item.kind === "value" && this.readsNoNames(item.node),
      );
    }
    if (shape.kind === "record") {
      return shape.fields.every(
        (field) => field.kind === "field" && this.readsNoNames(field.value),
      );
    }
    return false;
  }

  private stateAt(
    site: Site<N>,
    bindings: ReadonlyMap<string, Value> | null,
    depth: number,
    picking = false,
  ): State {
    const shape = this.lowering.functionOf(site.root);
    const state = emptyState();
    if (picking) {
      state.picks = emptyPicks();
    }
    for (const parameter of shape?.parameters ?? []) {
      const { name } = parameter;
      const supplied =
        bindings?.get(name) ??
        this.passedParameter(site.root, name, state) ??
        this.openParameter(site.root, name);
      if (supplied === undefined) {
        state.parameters.add(name);
      } else {
        this.fill(parameter, supplied, state);
      }
    }
    const body = shape === null ? [] : statementsOf(shape.body);
    // The memo keeps this function's states with every arm joined.
    const memo =
      !picking && this.remembers(bindings)
        ? this.memo.stateAfterStatement
        : null;
    return this.within(null, () =>
      this.runPath(body, site.path, state, site.root, depth, memo),
    );
  }

  /**
   * The state before the last statement of `path`, having run every
   * statement that comes before it at each level of nesting.
   */
  private runPath(
    body: readonly N[],
    path: readonly N[],
    state: State,
    root: N,
    depth: number,
    memo: Memo["stateAfterStatement"] | null,
  ): State {
    const [target, ...rest] = path;
    if (target === undefined) {
      return state;
    }
    const at = body.findIndex((stmt) => this.same(stmt, target));
    if (at === -1) {
      return state;
    }
    let current = state;
    let before: Kept<State> | undefined;
    let from = 0;
    if (memo !== null) {
      for (let i = at - 1; i >= 0; i--) {
        const stmt = body[i];
        before = stmt === undefined ? undefined : memo.get(this.idOf(stmt));
        if (before !== undefined) {
          current = cloneState(before.value);
          this.reads.again(before.reads);
          from = i + 1;
          break;
        }
      }
    }
    // Only a state that is kept needs its reads.
    const counter = memo === null ? COUNTS_NOTHING : this.reads;
    for (let i = from; i < at; i++) {
      const stmt = body[i];
      if (stmt === undefined) {
        continue;
      }
      const { value: outcome, reads } = counter.noted(() => {
        if (before !== undefined) {
          counter.again(before.reads);
        }
        return this.execute(stmt, current, root, depth);
      });
      if (memo !== null) {
        before = { value: cloneState(current), reads };
        memo.set(this.idOf(stmt), before);
      }
      if (!outcome.completes) {
        this.notReached(current);
        break;
      }
    }
    this.escapeNamesIn(target, current);
    if (rest.length === 0) {
      return current;
    }
    return this.descend(target, rest, current, root, depth, memo);
  }

  /** A run that takes arms and ended before its target cannot make the request its arms pick. */
  private notReached(state: State): void {
    if (state.picks !== null && this.forkRun !== undefined) {
      this.forkRun.reached = false;
    }
  }

  /**
   * Runs into the arm, loop body or block of `stmt` that contains the
   * rest of the path. The memo is passed down, because the state before
   * a nested statement depends only on the path to it, the same as at
   * the top level.
   */
  private descend(
    stmt: N,
    rest: readonly N[],
    state: State,
    root: N,
    depth: number,
    memo: Memo["stateAfterStatement"] | null,
  ): State {
    const shape = this.lowering.statement(stmt);
    const next = rest[0];
    if (next === undefined) {
      return state;
    }
    if (shape.kind === "branch") {
      const index = shape.arms.findIndex((candidate) =>
        candidate.some((stmt) => this.same(stmt, next)),
      );
      const arm = shape.arms[index];
      if (arm !== undefined) {
        this.decide(stmt, index, shape.arms.length, state);
      }
      return arm === undefined
        ? state
        : this.runPath(arm, rest, state, root, depth, memo);
    }
    if (shape.kind === "loop") {
      const after = loopPass(state);
      this.run(shape.body, after, root, depth);
      const entry = this.afterLoop(state, after);
      return this.runPath(shape.body, rest, entry, root, depth, memo);
    }
    if (shape.kind === "block") {
      return this.runPath(shape.body, rest, state, root, depth, memo);
    }
    if (shape.kind === "try") {
      const part = this.partOf(shape, next, state, root, depth);
      return this.runPath(part.body, rest, part.start, root, depth, memo);
    }
    if (this.sound) {
      // Whatever the opaque statement ran before the target is unknown.
      const inside = cloneState(state);
      this.widenHeap(inside);
      return inside;
    }
    return state;
  }

  private run(
    body: readonly N[],
    state: State,
    root: N,
    depth: number,
  ): Outcome {
    const returns: Value[] = [];
    for (const stmt of body) {
      const outcome = this.execute(stmt, state, root, depth);
      returns.push(...outcome.returns);
      if (!outcome.completes) {
        return { returns, completes: false };
      }
    }
    return { returns, completes: true };
  }

  private within<T>(trying: Trying<N> | null, run: () => T): T {
    const outer = this.trying;
    this.trying = trying;
    try {
      return run();
    } finally {
      this.trying = outer;
    }
  }

  /** The statement list of a try that `target` is in, and the state it starts from. */
  private partOf(
    shape: Try<N>,
    target: N,
    state: State,
    root: N,
    depth: number,
  ): { body: readonly N[]; start: State } {
    const { steps, handlers, otherwise, cleanup } = shape;
    const isIn = (body: readonly N[]) =>
      body.some((one) => this.same(one, target));
    if (isIn(steps)) {
      return { body: steps, start: state };
    }
    const handler = handlers.findIndex((one) => isIn(one.steps));
    if (handler === -1 && !isIn(otherwise)) {
      const { atCleanup } = this.runToCleanup(shape, state, root, depth);
      return { body: cleanup, start: atCleanup };
    }
    const before = cloneState(state);
    const { starts } = this.runSteps(shape, state, root, depth);
    return handler === -1
      ? { body: otherwise, start: state }
      : {
          body: handlers[handler]?.steps ?? [],
          // A handler for errors nothing here seems to give still runs in some state.
          start: starts[handler] ?? before,
        };
  }

  /** The steps of a try, run, and the state each handler starts from, or null for one that never runs. */
  private runSteps(
    { steps, handlers }: Try<N>,
    state: State,
    root: N,
    depth: number,
  ): { tried: Outcome; starts: (State | null)[] } {
    if (handlers.length === 0) {
      return { tried: this.run(steps, state, root, depth), starts: [] };
    }
    const trying: Trying<N> = {
      kind: "handled",
      handlers,
      starts: handlers.map(() => ({ call: null, read: null })),
      outer: this.trying,
    };
    const tried = this.within(trying, () =>
      this.run(steps, state, root, depth),
    );
    return {
      tried,
      starts: trying.starts.map(({ call, read }) => call ?? read),
    };
  }

  /** The steps of a try with its handlers, and `otherwise` once the steps got to their end. */
  private runHandled(
    shape: Try<N>,
    state: State,
    root: N,
    depth: number,
  ): Outcome {
    const { tried, starts } = this.runSteps(shape, state, root, depth);
    const neverStarts = shape.handlers.filter(
      (_handler, index) => (starts[index] ?? null) === null,
    );
    for (const from of [state, ...starts]) {
      this.ruleOut(
        neverStarts.flatMap(({ steps }) => steps),
        from,
      );
    }
    const after = tried.completes
      ? this.run(shape.otherwise, state, root, depth)
      : { returns: [], completes: false };
    const returns = [...tried.returns, ...after.returns];
    const completing = after.completes ? [state] : [];
    const ended = after.completes ? [] : [state];
    shape.handlers.forEach(({ steps }, index) => {
      const start = starts[index] ?? null;
      if (start === null) {
        return;
      }
      const outcome = this.run(steps, start, root, depth);
      returns.push(...outcome.returns);
      (outcome.completes ? completing : ended).push(start);
    });
    const [first, ...rest] = completing;
    const joined = this.metAfterFailing(first ?? state, rest);
    this.keepWhatEnded(joined, ended);
    if (joined !== state) {
      replaceState(state, joined);
    }
    return { returns, completes: first !== undefined };
  }

  /**
   * Everything in a try before its cleanup, run, and the state the
   * cleanup starts from: the one at the end joined with the one at each
   * place the run left from. When it left from none, that's `state`.
   */
  private runToCleanup(
    shape: Try<N>,
    state: State,
    root: N,
    depth: number,
  ): { tried: Outcome; atCleanup: State; failed: boolean } {
    const trying: Cleaned<N> = {
      kind: "cleaned",
      left: [],
      failed: false,
      callerDecides: false,
      outer: this.trying,
    };
    const tried = this.within(trying, () =>
      this.runHandled(shape, state, root, depth),
    );
    const [first, ...rest] = trying.left;
    const atCleanup =
      first === undefined
        ? state
        : this.metAfterFailing(
            first,
            tried.completes ? [state, ...rest] : rest,
            trying.callerDecides,
          );
    return { tried, atCleanup, failed: trying.failed };
  }

  /**
   * Where states meet when an error may have come before a name got its
   * value. Reading a name without one fails, so it keeps the value the
   * other states have.
   */
  private metAfterFailing(
    first: State,
    rest: readonly State[],
    callerDecides = false,
  ): State {
    const joined = rest.reduce(
      (acc, other) => this.joinedStates(acc, other, callerDecides),
      first,
    );
    if (this.sound || joined === first) {
      return joined;
    }

    const states = [first, ...rest];
    for (const [name] of joined.bindings) {
      const given = states.flatMap((one) => one.bindings.get(name) ?? []);
      if (given.length < states.length) {
        joined.bindings.set(name, {
          value: joinAll(given.map(({ value }) => value)),
          writes: given.map(({ writes }) => writes).reduce(writesWhereMet),
        });
      }
    }
    return joined;
  }

  /** The innermost try the run is inside that has a cleanup. */
  private cleanedAround(): Cleaned<N> | null {
    let trying = this.trying;
    while (trying !== null && trying.kind === "handled") {
      trying = trying.outer;
    }
    return trying;
  }

  /** Has the cleanup of the innermost try with one start from here, for a return. */
  private leave(state: State): void {
    this.cleanedAround()?.left.push(cloneState(state));
  }

  /**
   * Has whatever runs after an error start from here: each handler that
   * may take it, from the inside out, until one surely does, and the
   * first cleanup it gets to. `thrown` is null for an error whose class
   * nothing says.
   */
  private fail(thrown: N | null, from: Failing, state: State): void {
    this.failures += 1;
    let trying = this.trying;
    while (trying !== null) {
      if (trying.kind === "handled") {
        if (this.startHandlers(trying, thrown, from, state)) {
          return;
        }
      } else if (from === "call") {
        trying.left.push(cloneState(state));
        trying.failed = true;
        return;
      }
      trying = trying.outer;
    }
  }

  /** Whether one of the handlers surely takes the error. */
  private startHandlers(
    { handlers, starts }: Handled<N>,
    thrown: N | null,
    from: Failing,
    state: State,
  ): boolean {
    for (const [index, { takes }] of handlers.entries()) {
      const taken = this.takenBy(takes, thrown);
      const start = starts[index];
      if (taken === "no" || start === undefined) {
        continue;
      }
      const before = start[from];
      start[from] =
        before === null
          ? openArm(state)
          : this.metAfterFailing(before, [state]);
      if (taken === "yes") {
        return true;
      }
    }
    return false;
  }

  private takenBy(takes: Takes<N>, thrown: N | null): Catching {
    return takes.kind === "every"
      ? "yes"
      : (this.lowering.catches?.(thrown, takes.classes) ?? "maybe");
  }

  /**
   * A try and its cleanup. Whatever the cleanup returns replaces what the
   * rest returned, and joins it when the cleanup may also run to its end.
   */
  private runTry(shape: Try<N>, state: State, root: N, depth: number): Outcome {
    const { cleanup } = shape;
    if (cleanup.length === 0) {
      return this.runHandled(shape, state, root, depth);
    }
    const { tried, atCleanup, failed } = this.runToCleanup(
      shape,
      state,
      root,
      depth,
    );
    const ended = this.run(cleanup, atCleanup, root, depth);
    const returns = ended.completes
      ? [...tried.returns, ...ended.returns]
      : ended.returns;
    const completes = ended.completes && tried.completes;
    if (atCleanup === state) {
      return { returns, completes };
    }
    if (ended.completes) {
      // A return or an error on its way out goes on from here.
      if (tried.returns.length > 0) {
        this.leave(atCleanup);
      }

      if (failed) {
        this.fail(null, "call", atCleanup);
      }
    }
    if (completes) {
      // What comes after the try only runs once the steps got to their end.
      this.run(cleanup, state, root, depth);
      this.keepWhatEnded(state, [atCleanup]);
    } else {
      replaceState(state, atCleanup);
    }
    return { returns, completes };
  }

  /**
   * Runs a statement. A sound run widens what the statement may change
   * or hand on before it, for a head that decides which arm runs, and
   * after it, for what it bound or returned.
   */
  private execute(stmt: N, state: State, root: N, depth: number): Outcome {
    this.escapeNamesIn(stmt, state);
    const perform = () => this.perform(stmt, state, root, depth);
    // What it reads says nothing about the expression that comes later.
    const outcome =
      this.through === undefined
        ? perform()
        : this.through.reads.apart(perform).value;
    this.escapeNamesIn(stmt, state);
    return outcome;
  }

  private escapeNamesIn(stmt: N, state: State): void {
    if (this.sound) {
      this.escapeNames(this.lowering.escapingNames?.(stmt) ?? [], state);
    }
  }

  private perform(stmt: N, state: State, root: N, depth: number): Outcome {
    if (++this.statements > this.statementBudget) {
      this.exhausted = true;
      return { returns: [], completes: false };
    }
    const shape = this.lowering.statement(stmt);
    const completes: Outcome = { returns: [], completes: true };
    if (this.trying !== null && shape.kind !== "throw") {
      const from = this.lowering.failsAt?.(stmt) ?? null;
      if (from !== null) {
        this.fail(null, from, state);
      }
    }
    if (shape.kind === "declare") {
      const wholes = new Map<N, Value>();
      for (const binding of shape.bindings) {
        const value = this.declared(binding, wholes, state, depth);
        this.bind(state, root, { ...binding, text: binding.name }, value);
      }
      return completes;
    }
    if (shape.kind === "assign") {
      const assigned = this.assign(shape, state, root, depth);
      if (shape.isResult !== true) {
        return completes;
      }
      this.leave(state);
      return { returns: [assigned], completes: false };
    }
    if (shape.kind === "expression") {
      this.expression(shape.value, state, depth);
      return completes;
    }
    if (shape.kind === "branch") {
      return this.branch(stmt, shape.condition, shape.arms, state, root, depth);
    }
    if (shape.kind === "loop") {
      const after = loopPass(state);
      const failures = this.failures;
      const outcome = this.run(shape.body, after, root, depth);
      replaceState(state, this.afterLoop(state, after));
      if (this.trying !== null && this.failures > failures) {
        // What failed may have done so another time round.
        this.fail(null, "call", state);
      }
      return { returns: outcome.returns, completes: true };
    }
    if (shape.kind === "return") {
      const returned =
        shape.value === null
          ? constant(undefined)
          : this.expression(shape.value, state, depth);
      this.leave(state);
      return { returns: [returned], completes: false };
    }
    if (shape.kind === "throw") {
      this.fail(stmt, "call", state);
      return { returns: [], completes: false };
    }
    if (shape.kind === "block") {
      return this.run(shape.body, state, root, depth);
    }
    if (shape.kind === "try") {
      return this.runTry(shape, state, root, depth);
    }
    if (this.sound) {
      // The lowering could not say what this statement does, so it may
      // have returned anything and changed any object.
      this.widenHeap(state);
      return { returns: [hole("value")], completes: true };
    }
    return completes;
  }

  /** Gives a name a value, and notes the write at `at` as the one it has the value from. */
  private bind(
    state: State,
    root: N,
    { text, variable, at }: WrittenName<N>,
    value: Value,
  ): void {
    const key = variable ?? text;
    if (variable !== undefined) {
      const inner = this.innerVariables.get(text) ?? new Set();
      this.innerVariables.set(text, inner.add(variable));
    }
    this.set(key, this.unlessNestedWrite(root, text, value, state), at, state);
  }

  /** Gives a parameter what a call passes for it, which is the first write of its name. */
  private fill({ name, at }: Parameter<N>, value: Value, state: State): void {
    this.set(name, value, at, state);
  }

  private set(
    key: string,
    value: Value,
    at: N | undefined,
    { bindings }: State,
  ): void {
    const before = bindings.get(key)?.writes ?? NOT_WRITTEN;
    const isNoted = at !== undefined && this.lowering.writesBehind;
    const writes = isNoted ? afterWrite(before, this.idOf(at)) : before;
    bindings.set(key, { value, writes });
  }

  /**
   * What a declaration gives one name. `wholes` has the values that
   * several names of the statement take entries of, so each runs once.
   */
  private declared(
    binding: Declaration<N>,
    wholes: Map<N, Value>,
    state: State,
    depth: number,
  ): Value {
    const { name, value, takes = [] } = binding;
    if (value === null || (takes.length > 0 && this.sound)) {
      return this.declaredHole(binding);
    }
    const whole = wholes.get(value) ?? this.expression(value, state, depth);
    wholes.set(value, whole);
    return this.keepingOpen(() =>
      this.named(this.entryAlong(whole, takes, state), name),
    );
  }

  /** The entry that a pattern's steps lead to, or a hole when the value doesn't say what is there. */
  private entryAlong(
    whole: Value,
    steps: readonly string[],
    state: State,
  ): Value {
    if (steps.length === 0) {
      return whole;
    }
    if (whole.kind === "deferred") {
      // An object read from outside this function has no heap to follow.
      return this.deferred(() => this.entryAlong(force(whole), steps, state));
    }
    const [step = "", ...further] = steps;
    const content = this.contentOf(whole, state);
    if (content.kind === "hole") {
      const entry = this.readOffUnread(content, hole(step));
      return this.through?.holes.has(content) === true
        ? this.callersHole(entry)
        : entry;
    }
    const entry = memberIn(content, step);
    if (entry === "missing") {
      return constant(undefined);
    }
    return entry === "unread" || entry === null
      ? hole(step)
      : this.entryAlong(entry, further, state);
  }

  /**
   * A name some nested function writes to is unknown from its
   * declaration on, since that function can run at any point after. A
   * sound run reads only a name the lowering says it sees every write to.
   */
  private unlessNestedWrite(
    root: N,
    name: string,
    value: Value,
    state: State,
  ): Value {
    if (this.sound) {
      if (this.lowering.followsWrites?.(root, name) === true) {
        return value;
      }
      // The run doesn't read the name, so it can't see a change made through it.
      this.escape(value, state);
      return hole(name);
    }
    if (!this.lowering.mutatedInNestedFunction(root, name)) {
      return value;
    }
    return this.keepingOpen(() =>
      this.named(widenAway(force(this.materialize(value, state))), name),
    );
  }

  /**
   * The state after a loop that ran some unknown number of times. A sound
   * run keeps only what the body left as it was: a name the body bound
   * again is a hole, and an object the body changed is widened.
   */
  private afterLoop(before: State, after: State): State {
    if (!this.sound) {
      const joined = this.combinedStates(before, after, widen);
      // A condition the first round settled can go the other way in a later one.
      joined.ruledOut = before.ruledOut;
      return joined;
    }
    return this.combinedStates(
      before,
      after,
      (left, right) => (sameValue(left, right) ? left : hole("value")),
      (left, right) => (sameValue(left, right) ? left : widenAway(right)),
    );
  }

  /**
   * A state with no heap entry for an allocation a deferred call made
   * still reaches it, with the content the call left, so the join takes
   * that content for its side.
   */
  private combinedStates(
    a: State,
    b: State,
    combine: (left: Value, right: Value) => Value,
    combineContent: (left: Value, right: Value) => Value = combine,
  ): State {
    const combined = (left: Value, right: Value): Value => {
      // A copy wouldn't be known as what the call passes any more.
      const isPassed = left === right && this.through?.passed.has(left);
      return isPassed === true
        ? left
        : this.keepingOpen(() => combine(left, right));
    };
    const bindings = new Map<string, Bound>();
    for (const name of new Set([...a.bindings.keys(), ...b.bindings.keys()])) {
      const left = a.bindings.get(name);
      const right = b.bindings.get(name);
      bindings.set(name, {
        value:
          left === undefined || right === undefined
            ? hole(name)
            : combined(left.value, right.value),
        writes: writesWhereMet(
          left?.writes ?? NOT_WRITTEN,
          right?.writes ?? NOT_WRITTEN,
        ),
      });
    }
    const heap = new Map<number, Value>();
    for (const id of new Set([...a.heap.keys(), ...b.heap.keys()])) {
      const left = this.allocationIn(a, id);
      const right = this.allocationIn(b, id);
      const only = left ?? right;
      if (left === undefined || right === undefined) {
        if (only !== undefined) {
          heap.set(id, only);
        }
        continue;
      }
      heap.set(
        id,
        this.contentKeepingOpen(id, () => combineContent(left, right)),
      );
    }
    return {
      bindings,
      ruledOut: trailWhereMet(a.ruledOut, b.ruledOut),
      heap,
      parameters: a.parameters,
      madeFrom: a.madeFrom,
      around: a.around,
      picks: meetPicks(a.picks, b.picks),
    };
  }

  /** Every object this state can reach, widened, since code nobody can see may have changed it. */
  private widenHeap(state: State): void {
    for (const [id, content] of state.heap) {
      state.heap.set(id, widenAway(content));
    }
  }

  private branch(
    stmt: N,
    condition: N | null,
    arms: readonly (readonly N[])[],
    state: State,
    root: N,
    depth: number,
  ): Outcome {
    const { settled, callerDecides } = this.decided(condition, state, depth);
    if (settled !== null && arms.length === 2) {
      const arm = this.onlyArm(arms, settled ? 0 : 1, state);
      return this.run(arm, state, root, depth);
    }
    const taken = this.armTaken(stmt, arms.length, state);
    if (taken !== null) {
      const arm = this.onlyArm(arms, taken.arm, state);
      return this.underTaken(taken, () => this.run(arm, state, root, depth));
    }
    const returns: Value[] = [];
    const completing: State[] = [];
    const completingArms: number[] = [];
    const ended: State[] = [];
    const cleaned = this.cleanedAround();
    const leftBefore = cleaned?.left.length ?? 0;
    arms.forEach((arm, index) => {
      const armState = openArm(state);
      const outcome = this.run(arm, armState, root, depth);
      returns.push(
        ...(callerDecides
          ? outcome.returns.map((value) => this.neededFromCaller(value))
          : outcome.returns),
      );
      (outcome.completes ? completing : ended).push(armState);
      if (outcome.completes) {
        completingArms.push(index);
      }
    });
    if (callerDecides && cleaned !== null && cleaned.left.length > leftBefore) {
      cleaned.callerDecides = true;
    }

    const [first, ...rest] = completing;
    const joined =
      first === undefined
        ? state
        : rest.reduce(
            (acc, other) => this.joinedStates(acc, other, callerDecides),
            first,
          );
    this.keepWhatEnded(joined, ended);
    if (first === undefined) {
      return { returns, completes: false };
    }
    replaceState(state, joined);
    if (state.picks !== null) {
      const differ = rest.some((other) => !sameState(first, other));
      this.leftOpen(stmt, arms.length, completingArms, differ, state);
    }
    return { returns, completes: true };
  }

  /** The arm a run goes into, with what the other arms do ruled out. */
  private onlyArm(
    arms: readonly (readonly N[])[],
    taken: number,
    state: State,
  ): readonly N[] {
    this.ruleOut(arms.filter((_arm, index) => index !== taken).flat(), state);
    return arms[taken] ?? [];
  }

  /** Notes that nothing in these statements runs on the way to where this state is. */
  private ruleOut(statements: readonly N[], state: State | null): void {
    if (state !== null) {
      const ids = statements.map((stmt) => this.idOf(stmt));
      state.ruledOut = trailWith(state.ruledOut, ids);
    }
  }

  /**
   * The arm a run that takes arms takes at a fork: the one the caller
   * picked for its key, or the one the path to the target already fixed.
   * Null when the run does not take arms here.
   */
  private armTaken(fork: N, count: number, state: State): Taken | null {
    const picks = state.picks;
    const run = this.forkRun;
    const test =
      picks === null || run === undefined ? null : this.forkTestOf(fork);
    if (picks === null || run === undefined || test === null) {
      return null;
    }
    const picked = run.arms.get(test.key);
    const keyArm = picked ?? picks.decided.get(test.key);
    if (keyArm === undefined) {
      return null;
    }
    // An arm the path already fixed is part of where the run is, and
    // the forks in it sit where the fork itself does.
    return {
      arm: ownArm(test, keyArm, count),
      picks,
      under: picked === undefined ? picks.under : test.key,
    };
  }

  /** Runs both arms of a `?:` the run left open, where no fork is reported. */
  private inOpenArms<T>(state: State, run: () => T): T {
    const picks = state.picks;
    if (picks === null) {
      return run();
    }
    const outer = picks.inOpen;
    picks.inOpen = true;
    try {
      return run();
    } finally {
      picks.inOpen = outer;
    }
  }

  /** Runs an arm the run took, with the forks met in it reported as being under its key. */
  private underTaken<T>({ picks, under }: Taken, run: () => T): T {
    const outer = picks.under;
    picks.under = under;
    try {
      return run();
    } finally {
      picks.under = outer;
    }
  }

  /**
   * Fixes a fork's key to the arm the run went into, on the path to the
   * target or past a guard whose other arms return. A later fork with
   * that key takes the same arm.
   */
  private decide(fork: N, arm: number, count: number, state: State): void {
    const picks = state.picks;
    const test =
      picks === null || this.forkRun === undefined
        ? null
        : this.forkTestOf(fork);
    if (picks === null || test === null) {
      return;
    }
    picks.decided.set(test.key, ownArm(test, arm, count));
    for (const name of test.reads) {
      picks.reads.add(name);
    }
  }

  /**
   * After a branch the run left open: one completing arm is a guard,
   * which fixes the key; two or more that left the state different are a
   * fork the caller may pick an arm of.
   */
  private leftOpen(
    fork: N,
    count: number,
    completingArms: readonly number[],
    differ: boolean,
    state: State,
  ): void {
    const [only] = completingArms;
    if (completingArms.length === 1 && only !== undefined) {
      this.decide(fork, only, count, state);
      return;
    }
    if (differ) {
      this.report(fork, count, state);
    }
  }

  /**
   * Lists a fork the run left open at the top of the function, or right
   * inside an arm it took. A fork whose condition reads a name an
   * earlier condition decided is not listed, since its arms may depend
   * on that one in a way the keys do not show.
   */
  private report(fork: N, count: number, state: State): void {
    const picks = state.picks;
    const run = this.forkRun;
    const test =
      picks === null || run === undefined || picks.inOpen
        ? null
        : this.forkTestOf(fork);
    if (
      picks === null ||
      run === undefined ||
      test === null ||
      run.met.has(test.key) ||
      test.reads.some((name) => picks.reads.has(name))
    ) {
      return;
    }
    run.met.set(test.key, {
      at: fork,
      key: test.key,
      arms: count,
      negated: test.negated,
      under: picks.under,
    });
  }

  private forkTestOf(fork: N): ForkTest | null {
    const id = this.idOf(fork);
    const known = this.forkTests.get(id);
    if (known !== undefined) {
      return known;
    }
    const root = this.lowering.siteOf(fork)?.root ?? null;
    const test =
      root === null ? null : (this.lowering.forkTest?.(fork, root) ?? null);
    this.forkTests.set(id, test);
    return test;
  }

  /** Keeps the objects a return may refer to from the states of the paths that ended at one. */
  private keepWhatEnded(target: State, ended: readonly State[]): void {
    if (this.sound) {
      this.keepWhatArmsReturned(target, ended);
    } else {
      this.keepWhatArmsMade(target, ended);
    }
  }

  /**
   * An arm that returned leaves behind the objects its return refers to,
   * as that arm left them. A sound run joins them into the state after
   * the branch, so reading a returned object reads every version of it.
   */
  private keepWhatArmsReturned(target: State, ended: readonly State[]): void {
    for (const arm of ended) {
      for (const [id, content] of arm.heap) {
        const kept = target.heap.get(id);
        target.heap.set(
          id,
          kept === undefined || sameValue(kept, content)
            ? content
            : this.contentKeepingOpen(id, () => join(kept, content)),
        );
      }
    }
  }

  /**
   * A plain run keeps only the objects an arm that returned made itself,
   * which a return can refer to and nothing after the branch can, so the
   * statements after it read the same state as before. One that refers
   * to an object from before the branch the arm changed is left out,
   * since it would read that object as the other arms leave it.
   */
  private keepWhatArmsMade(target: State, ended: readonly State[]): void {
    for (const arm of ended) {
      for (const [id, content] of arm.heap) {
        if (!target.heap.has(id) && readsAsArmLeft(id, arm, target)) {
          target.heap.set(id, content);
        }
      }
    }
  }

  /** Whether a condition is true, by the language's rule, with an object read through its reference. */
  private truthOf(value: Value, state: State): boolean | null {
    return this.lowering.truthiness(this.contentOf(value, state));
  }

  /**
   * Whether a branch's condition is true, or null when nothing says, and
   * whether a caller of the open function may say it then.
   */
  private decided(
    condition: N | null,
    state: State,
    depth: number,
  ): { settled: boolean | null; callerDecides: boolean } {
    const truth = () =>
      condition === null
        ? null
        : this.truthOf(this.expression(condition, state, depth), state);
    if (this.through === undefined) {
      return { settled: truth(), callerDecides: false };
    }
    const { value: settled, open } = this.through.reads.apart(truth);
    return { settled, callerDecides: settled === null && open };
  }

  /** The state where two arms meet. Where the arms left different values, one that a caller decides between needs that caller. */
  private joinedStates(a: State, b: State, callerDecides: boolean): State {
    const { through } = this;
    const joined = this.combinedStates(
      a,
      b,
      through === undefined || !callerDecides
        ? join
        : (left, right) => {
            through.reads.open ||= !sameValue(left, right);
            return join(left, right);
          },
    );
    if (!this.sound) {
      return joined;
    }
    for (const [name, bound] of joined.bindings) {
      const left = a.bindings.get(name);
      const right = b.bindings.get(name);
      if (left !== undefined && right !== undefined) {
        const value = this.joinedValues(left.value, right.value, joined);
        joined.bindings.set(name, { ...bound, value });
      }
    }
    return joined;
  }

  /**
   * Where two values meet. Two objects nothing else refers to, such as
   * the arms of `c ? { a: 1 } : {}`, make the first one both. A plain run
   * joins anything else as it is. A sound run makes two objects something
   * else refers to a copy of both, and widens both, since a later write
   * through that other name would not reach the copy. `bindingsLive` is
   * false where the function's own names end, at its return.
   */
  private joinedValues(
    left: Value,
    right: Value,
    state: State,
    bindingsLive = true,
  ): Value {
    const a = force(left);
    const b = force(right);
    if (sameValue(a, b) || (a.kind !== "ref" && b.kind !== "ref")) {
      return join(a, b);
    }
    if (
      a.kind === "ref" &&
      b.kind === "ref" &&
      !this.referredElsewhere(a.id, state, bindingsLive) &&
      !this.referredElsewhere(b.id, state, bindingsLive)
    ) {
      state.heap.set(
        a.id,
        join(this.contentOf(a, state), this.contentOf(b, state)),
      );
      return a;
    }
    if (!this.sound) {
      return join(a, b);
    }
    this.escape(a, state);
    this.escape(b, state);
    return join(this.contentOf(a, state), this.contentOf(b, state));
  }

  /**
   * Whether anything but the value being joined may refer to an
   * allocation: a caller, for one made before this function ran, or a
   * name or another object in this state.
   */
  private referredElsewhere(
    id: number,
    state: State,
    bindingsLive: boolean,
  ): boolean {
    if (id < state.madeFrom) {
      return true;
    }
    const refersHere = (value: Value): boolean => {
      const forced = force(value);
      return forced.kind === "ref" && forced.id === id;
    };
    if (
      bindingsLive &&
      [...state.bindings.values()].some(({ value }) => refersHere(value))
    ) {
      return true;
    }
    return [...state.heap].some(
      ([other, content]) =>
        other !== id && valuesInside(content).some(refersHere),
    );
  }

  /** Runs an assignment and gives what the whole of it evaluates to. */
  private assign(
    { target, operator, value: valueNode, inPlace }: Assignment<N>,
    state: State,
    root: N,
    depth: number,
  ): Value {
    const given = this.expression(valueNode, state, depth);
    const shape = this.lowering.expression(target);
    const isField = shape.kind === "member" || shape.kind === "element";
    // A sound run doesn't read fields, so a field has nothing to combine with.
    const isUncombined = operator !== null && isField && this.sound;
    const written =
      operator === null || isUncombined
        ? given
        : this.operator(
            operator,
            [this.expression(target, state, depth), given],
            state,
          );
    const assigned = isUncombined ? hole("value") : written;
    if (shape.kind === "name") {
      const value =
        operator === null ? this.named(written, shape.text) : written;
      const name = inPlace === true ? shape : { ...shape, at: target };
      this.bind(state, root, name, value);
      return value;
    }
    if (shape.kind === "member") {
      this.writeField(shape.object, shape, written, state, depth);
      return assigned;
    }
    if (shape.kind === "element") {
      const key = this.keyOf(shape.index, state, depth);
      this.writeField(shape.object, key, written, state, depth);
      return assigned;
    }
    this.escape(written, state);
    this.widenHeapWhenSound(state);
    return assigned;
  }

  /** A write to something the engine cannot follow, which a sound run takes to have changed any object. */
  private widenHeapWhenSound(state: State): void {
    if (this.sound) {
      this.widenHeap(state);
    }
  }

  /** The key an index or a computed field is, or null when it did not evaluate to one value. */
  private keyOf(node: N, state: State, depth: number): Key | null {
    const value = force(this.expression(node, state, depth));
    const name = keyTextOf(value);
    return name === null
      ? null
      : { name, keyKind: this.lowering.keyKindOf?.(node, value) };
  }

  /** A write to a field of `object`, or to one nobody knows when `key` is null. */
  private writeField(
    object: N,
    key: Key | null,
    written: Value,
    state: State,
    depth: number,
  ): void {
    const target = force(this.expression(object, state, depth));
    if (target.kind !== "ref") {
      this.escape(written, state);
      this.widenHeapWhenSound(state);
      return;
    }
    const content = this.allocationIn(state, target.id) ?? hole("value");
    if (content.kind === "record") {
      state.heap.set(
        target.id,
        key === null
          ? spreadOnto(content, hole("value"))
          : withField(content, key.name, {
              value: written,
              presence: "one",
              keyKind: key.keyKind,
            }),
      );
      return;
    }
    if (content.kind === "sequence") {
      const at = key === null ? Number.NaN : Number(key.name);
      const items = [...content.items];
      const existing = items[at];
      if (Number.isInteger(at) && at >= 0 && at <= items.length) {
        items[at] = {
          value: written,
          presence: existing?.presence ?? "one",
        };
        state.heap.set(target.id, { kind: "sequence", items });
        return;
      }
      state.heap.set(
        target.id,
        unbounded(joinAll([...items.map((item) => item.value), written])),
      );
      return;
    }
    if (content.kind === "unbounded") {
      state.heap.set(target.id, unbounded(join(content.element, written)));
    }
  }

  private expression(node: N, state: State, depth: number): Value {
    return this.through === undefined
      ? this.worthOf(node, state, depth)
      : this.keepingOpen(() => this.worthOf(node, state, depth));
  }

  private worthOf(node: N, state: State, depth: number): Value {
    const given = this.givenById?.get(this.idOf(node));
    if (given !== undefined) {
      return given;
    }
    const shape = this.lowering.expression(node);
    if (shape.kind === "literal") {
      return literalValue(shape);
    }
    if (shape.kind === "template") {
      return concat(
        shape.parts.map((part) => this.templatePart(part, state, depth)),
        this.lowering.constantText,
      );
    }
    if (shape.kind === "name") {
      return this.readUnder(
        shape.text,
        this.nameRead(node, shape.text, shape.variable, state),
      );
    }
    if (this.sound && (shape.kind === "member" || shape.kind === "element")) {
      // A getter, a prototype or a write through another name can each
      // change what a member read gives back, and whatever it gives back
      // is out of the engine's sight from then on.
      const object = this.expression(shape.object, state, depth);
      for (const inside of valuesInside(this.contentOf(object, state))) {
        this.escape(inside, state);
      }
      return this.unwritten(node);
    }
    if (shape.kind === "member") {
      return this.readUnder(
        shape.name,
        this.member(node, shape.object, shape, state, depth),
      );
    }
    if (shape.kind === "element") {
      const key = this.keyOf(shape.index, state, depth);
      return key === null
        ? this.unwritten(node)
        : this.readUnder(
            key.name,
            this.member(node, shape.object, key, state, depth),
          );
    }
    if (shape.kind === "array") {
      return this.allocate(this.arrayOf(shape.items, state, depth), state);
    }
    if (shape.kind === "record") {
      return this.allocate(this.recordOf(shape.fields, state, depth), state);
    }
    if (shape.kind === "call") {
      const { name } = shape.callee;
      return this.readUnder(
        name !== null && returnsSecret(name) ? name : null,
        this.call(node, shape, state, depth),
      );
    }
    if (shape.kind === "operator") {
      return this.operator(
        shape.operator,
        shape.operands.map((operand) => this.expression(operand, state, depth)),
        state,
      );
    }
    if (shape.kind === "conditional") {
      const settled = this.truthOf(
        this.expression(shape.condition, state, depth),
        state,
      );
      if (settled !== null) {
        return this.expression(
          settled ? shape.whenTrue : shape.whenFalse,
          state,
          depth,
        );
      }
      const taken = this.armTaken(node, 2, state);
      if (taken !== null) {
        return this.underTaken(taken, () =>
          this.expression(
            taken.arm === 0 ? shape.whenTrue : shape.whenFalse,
            state,
            depth,
          ),
        );
      }
      const [whenTrue, whenFalse] = this.inOpenArms(state, () => [
        this.expression(shape.whenTrue, state, depth),
        this.expression(shape.whenFalse, state, depth),
      ]);
      this.report(node, 2, state);
      return this.joinedValues(whenTrue, whenFalse, state);
    }
    if (this.sound && shape.kind === "function") {
      // The function may run later, from anywhere, and change what it reads.
      this.escapeFreeNames(node, state);
    }
    return this.unwritten(node);
  }

  /** A value read under a name. When it's the name of a secret, the value says so from here on. */
  private readUnder(name: string | null, value: Value): Value {
    if (name === null || !namesSecret(name)) {
      return value;
    }
    const read = (): Value => {
      const under = readAsSecret(value, name);
      if (this.missedWrites.has(force(value))) {
        this.missedWrites.add(under);
      }
      return under;
    };
    return value.kind === "deferred" ? this.deferred(read, name) : read();
  }

  private allocate(content: Value, state: State): Value {
    const id = this.nextAllocation++;
    state.heap.set(id, content);
    return { kind: "ref", id };
  }

  /** What an allocation contains in this state, or undefined when this state cannot reach it. */
  private allocationIn(state: State, id: number): Value | undefined {
    if (this.through?.openObjects.has(id) === true) {
      this.through.reads.open = true;
    }
    return state.heap.get(id) ?? this.allocatedByDeferredCalls.get(id)?.content;
  }

  /** The content behind a value, with a `ref` followed into the heap. */
  private contentOf(value: Value, state: State): Value {
    const forced = force(value);
    if (forced.kind !== "ref") {
      return forced;
    }
    const content = this.allocationIn(state, forced.id);
    return content === undefined ? hole("value") : keepingMark(forced, content);
  }

  private arrayOf(
    items: readonly Element<N>[],
    state: State,
    depth: number,
  ): Value {
    const known: Item[] = [];
    let widened: Value | null = null;
    for (const item of items) {
      const value = this.expression(item.node, state, depth);
      if (item.kind !== "spread") {
        known.push({ value, presence: "one" });
        continue;
      }
      const spread = this.contentOf(value, state);
      if (spread.kind === "sequence" && widened === null) {
        known.push(...spread.items);
        continue;
      }
      widened = joinAll([
        ...(widened === null ? [] : [widened]),
        ...known.map((entry) => entry.value),
        spread.kind === "unbounded" ? spread.element : hole("value"),
      ]);
    }
    return widened === null
      ? { kind: "sequence", items: known }
      : unbounded(widened);
  }

  /** A key suss couldn't work out is read as a spread it couldn't read, since either may set any field. */
  private recordOf(
    fields: readonly Field<N>[],
    state: State,
    depth: number,
  ): Value {
    let known = new Map<string, Item>();
    let open = false;
    let openTo: ReadonlySet<string> | undefined;
    const sofar = (): RecordContent =>
      openOnlyTo(
        { kind: "record", fields: known, open },
        openTo,
      ) as RecordContent;
    const take = (written: RecordContent): void => {
      known = new Map(written.fields);
      open = written.open;
      openTo = namesOpenTo(written);
    };
    for (const field of fields) {
      if (field.kind === "spread") {
        const spread = this.contentOf(
          this.expression(field.node, state, depth),
          state,
        );
        take(
          spreadOnto(
            sofar(),
            spread,
            () => this.lowering.fieldsSpreadMaySet?.(field.node) ?? null,
          ),
        );
        continue;
      }
      const value = this.expression(field.value, state, depth);
      const key =
        field.kind === "field" ? field : this.keyOf(field.name, state, depth);
      if (key === null) {
        take(spreadOnto(sofar(), hole("value")));
        continue;
      }
      const { name, keyKind } = key;
      setEntry(known, name, { value, presence: "one", keyKind });
    }
    return sofar();
  }

  private templatePart(
    part: TemplatePart<N>,
    state: State,
    depth: number,
  ): Value {
    if ("text" in part) {
      return text(part.text);
    }
    const { expression, written } = part;
    const value = this.expression(expression, state, depth);
    return written === undefined
      ? value
      : (written(value) ?? hole(this.lowering.holeNameOf(expression)));
  }

  private member(
    node: N,
    objectNode: N,
    key: Key,
    state: State,
    depth: number,
  ): Value {
    const object = this.expression(objectNode, state, depth);
    if (object.kind === "deferred") {
      // A call the run deferred gives a reference to what it made, which
      // its run kept. When the object is not a record or a sequence, the
      // lowering resolves the member read.
      return this.deferred(() => {
        const content = this.contentOf(object, state);
        return (
          this.memberOf(content, key, node) ??
          this.readOffUnread(content, this.memberAsWritten(content, node))
        );
      });
    }
    const content = this.contentOf(object, state);
    return (
      this.memberOf(content, key, node) ??
      this.readOffUnread(content, this.declaredValue(node))
    );
  }

  /**
   * What the lowering says a member was written as. It goes by what each
   * object was made with, so it has no say about an object that the run
   * saw a write to and may have missed another one. When a caller passes
   * the object, the chain of calls says which caller, and the lowering
   * would take any caller's.
   */
  private memberAsWritten(object: Value, node: N): Value {
    if (this.missedWrites.has(object)) {
      return this.declaredValue(node);
    }
    return this.through?.holes.has(object) === true
      ? this.callersHole(force(this.outerValue(node, NOT_FROM_CALLER)))
      : this.outerValue(node);
  }

  /**
   * What a member read gives when its object isn't a value with members,
   * or a method call when no row is for a receiver like it. An answer
   * for the object would come first, so a run that left the object
   * unasked has to ask about both.
   */
  private readOffUnread(object: Value, read: Value): Value {
    if (object.kind !== "hole") {
      return read;
    }
    if (read.kind === "hole") {
      const member = readOffHole(object, read);
      return this.firstRun === undefined ? member : askingBoth(member, object);
    }
    if (this.firstRun === undefined) {
      return read;
    }
    this.firstRun.usedReplaceable ||= mayChangeWhenAsked(object);
    return read;
  }

  /** What a record, a sequence or an unbounded list has under a key, or null when it is none of those. */
  private memberOf(
    content: Value,
    { name, keyKind }: Key,
    node: N,
  ): Value | null {
    const member = memberIn(content, name, keyKind);
    if (member === "missing" && this.lowering.raisesOnMissingKey !== true) {
      return constant(undefined);
    }
    return member === "missing" || member === "unread"
      ? this.unwritten(node)
      : member;
  }

  /**
   * The value of a name where the run has got to. The run's own value
   * counts when it went through every write the read may have it from.
   * Otherwise the lowering says what the name was written as.
   */
  private nameRead(
    node: N,
    name: string,
    variable: string | undefined,
    state: State,
  ): Value {
    const key = variable ?? name;
    const bound = state.bindings.get(key);
    if (this.sound) {
      return bound === undefined
        ? this.unwritten(node)
        : this.valueBound(bound);
    }
    const behind = this.lowering.writesBehind?.(node) ?? null;
    if (bound !== undefined) {
      return behind === null || this.wentThrough(behind, bound, state)
        ? this.valueBound(bound)
        : this.withWriteMissed(
            this.outer(node, name, () =>
              this.askedInstead(node, bound, state, CONTEXT_FREE),
            ),
          );
    }
    if (state.parameters.has(key)) {
      const asked = this.unwrittenParameter(behind, state) ?? node;
      return this.outer(asked, name, () => this.askedFor(node, asked));
    }
    return this.outer(node, name, () => {
      const read = () => this.outerName(node, name, key, behind, state.around);
      return state.around === null && this.runsApart(node)
        ? this.withoutGiven(read)
        : read();
    });
  }

  /** What the lowering says about a name or a parameter, which no allocation site changes. */
  private askedFor(node: N, asked: N = node): Value {
    return this.outerValue(node, CONTEXT_FREE, A_READ, asked);
  }

  /**
   * What the lowering says about a name when the run may have missed a
   * write to it. A run through a chain of calls doesn't take what some
   * other call passes.
   */
  private askedInstead(
    node: N,
    { value }: Bound,
    state: State,
    ask: OuterAsk,
  ): Value {
    const isAnyCallers =
      this.through !== undefined &&
      this.lowering.isTakenFromCaller?.(node) === true;
    const written = isAnyCallers
      ? this.unwritten(node)
      : this.outerValue(node, ask);
    return this.madeOf(written, [value], state);
  }

  /**
   * Whether what the run has for a variable is what a read of it gets.
   * The run went through each write that may be behind the read, or a
   * condition ruled that write out, and has its value from nowhere else.
   * With a caller, the read is in a function it is calling, so what
   * comes after that call hasn't run yet.
   */
  private wentThrough(
    { writes, parameter }: WritesBehind<N>,
    { writes: { last, ran } }: Bound,
    state: State,
    caller: StateAround | null = null,
  ): boolean {
    const listed = new Set(writes.map((write) => this.idOf(write)));
    const passed = parameter === null ? null : this.idOf(parameter);
    if (!last.every((one) => one === passed || listed.has(one))) {
      return false;
    }
    const ids = new Map(writes.map((write) => [write, [this.idOf(write)]]));
    const missing = [...missingIn(ran, ids)].filter(
      (write) => caller === null || !this.isAfterCall(write, caller),
    );
    return this.areRuledOut(missing, state);
  }

  /**
   * Whether the function that is making a call only gets to a write once
   * the call is over. In a loop around both, an earlier round can have
   * done the write.
   */
  private isAfterCall(write: N, { root, calledAt }: StateAround): boolean {
    const site = this.lowering.siteOf(write);
    if (site === null || this.idOf(site.root) !== root) {
      return false;
    }

    const shape = this.lowering.functionOf(site.root);
    let lists = shape === null ? [] : [statementsOf(shape.body)];
    for (const [level, stmt] of site.path.entries()) {
      const at = this.idOf(stmt);
      const other = calledAt[level];
      if (at !== other) {
        return lists.some((list) => {
          const ids = list.map((one) => this.idOf(one));
          return ids.includes(other) && ids.indexOf(other) < ids.indexOf(at);
        });
      }

      const around = this.lowering.statement(stmt);
      if (around.kind === "loop") {
        return false;
      }
      lists = [...listsIn(around)];
    }
    return false;
  }

  /** Whether each of these writes is in an arm that a condition ruled out. */
  private areRuledOut(writes: readonly N[], { ruledOut }: State): boolean {
    if (writes.length === 0 || ruledOut === EMPTY_TRAIL) {
      return writes.length === 0;
    }
    const around = new Map(
      writes.map((write) => [
        write,
        (this.lowering.siteOf(write)?.path ?? []).map((at) => this.idOf(at)),
      ]),
    );
    return missingIn(ruledOut, around).size === 0;
  }

  /** The parameter a read has what a caller passed from, when conditions ruled out every write to it. */
  private unwrittenParameter(
    behind: WritesBehind<N> | null,
    state: State,
  ): N | null {
    return behind !== null && this.areRuledOut(behind.writes, state)
      ? behind.parameter
      : null;
  }

  /** `withoutContents`, marked as what a name has after a run that gave it a value and may have missed another write. */
  private withWriteMissed(value: Value): Value {
    return this.deferred(() => {
      const left = force(this.withoutContents(value));
      this.missedWrites.add(left);
      return left;
    });
  }

  /** A list or an object the run hasn't followed from where it was made may have changed since. */
  private withoutContents(value: Value): Value {
    return this.deferred(() => {
      const known = force(value);
      return known.kind === "string" || known.kind === "constant"
        ? known
        : this.callersHole(widenAway(known));
    });
  }

  /** A value worked out outside the run, kept for the next read of the same node. */
  private outer(node: N, name: string, compute: () => Value): Value {
    const id = this.idOf(node);
    const cached = this.remembers() ? this.memo.outerByNode.get(id) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    const value = this.deferred(compute, name);
    if (this.remembers()) {
      this.memo.outerByNode.set(id, value);
    }
    return value;
  }

  /** A name not bound in this function, read where the function is written. */
  private outerName(
    node: N,
    name: string,
    key: string,
    behind: WritesBehind<N> | null,
    calledFrom: StateAround | null,
  ): Value {
    const owner = this.lowering.ownerOf?.(node) ?? null;
    let root = this.lowering.siteOf(node)?.root ?? null;
    while (root !== null && (owner === null || !this.same(root, owner))) {
      const parent = this.lowering.siteOf(root);
      if (parent === null) {
        break;
      }
      root = parent.root;
      if (owner !== null && !this.same(root, owner)) {
        continue;
      }

      const caller = this.linkTo(root, calledFrom);
      const state = caller?.state ?? this.stateAt(parent, null, 0);
      const bound = state.bindings.get(key);
      const isParameter = state.parameters.has(key);
      if (bound === undefined && isParameter) {
        const parameter = this.unwrittenParameter(behind, state);
        return this.outerValue(node, UNDER_SITE, A_READ, parameter ?? node);
      }
      if (bound === undefined) {
        continue;
      }

      const isKnown =
        behind === null
          ? !isParameter
          : this.wentThrough(behind, bound, state, caller);
      if (!isKnown) {
        return this.withoutContents(
          this.askedInstead(node, bound, state, UNDER_SITE),
        );
      }
      const value = this.materialize(this.valueBound(bound), state);
      return this.lowering.mutatedInNestedFunction(root, name)
        ? widenAway(force(value))
        : value;
    }
    return this.outerValue(node);
  }

  /**
   * The value of the expression a name, a member or a call was written
   * as. A parameter nothing has written to is asked about in place of
   * the name that reads it.
   */
  private outerValue(
    node: N,
    ask: OuterAsk = UNDER_SITE,
    shape: OuterShape = A_READ,
    asked: N = node,
  ): Value {
    const id = this.idOf(asked);
    if (this.computing.has(id)) {
      return this.unwritten(node);
    }
    const cached = this.remembers()
      ? this.memo.writtenByNode.get(id)
      : undefined;
    if (cached !== undefined) {
      this.reads.again(cached.reads);
      return cached.value;
    }
    if (!this.remembers()) {
      return this.writtenValue(node, asked, ask, shape);
    }
    const kept = this.reads.noted(() =>
      this.writtenValue(node, asked, ask, shape),
    );
    this.memo.writtenByNode.set(id, kept);
    return kept.value;
  }

  private writtenValue(
    node: N,
    asked: N,
    ask: OuterAsk,
    shape: OuterShape,
  ): Value {
    const id = this.idOf(asked);
    const site = ask === CONTEXT_FREE ? undefined : this.underSite;
    const left = this.leftUnasked(node, asked, site);
    if (left !== null) {
      return left;
    }

    const written = this.answerTo(asked, site);
    const fromCaller =
      ask === NOT_FROM_CALLER &&
      site === undefined &&
      this.lowering.isTakenFromCaller?.(asked) === true;
    if (written === null || fromCaller) {
      const declared = shape === A_READ ? this.declaredFor(node) : null;
      return declared ?? this.nothingFor(node, id);
    }
    this.computing.add(id);
    try {
      // Forced here so a chain of writes that comes back to this node
      // meets the guard while it is still set.
      return this.maybeADefault(
        node,
        this.named(
          force(this.valueAt(written)),
          this.lowering.holeNameOf(node),
        ),
      );
    } finally {
      this.computing.delete(id);
    }
  }

  /** The value found for a name, marked when it may be the default for a field that suss couldn't read. */
  private maybeADefault(node: N, value: Value): Value {
    const taken = this.lowering.defaultBehind?.(node) ?? null;
    if (taken === null) {
      return value;
    }
    const { from, field } = taken;
    const isUnread =
      from === null ||
      field === null ||
      fieldValueOf(this.valueAt(from), field).kind === "unread";
    return isUnread ? overUnread(value, field ?? undefined) : value;
  }

  /** The value a declared type allows, for a name or member read that nothing wrote. */
  private declaredValue(node: N): Value {
    return this.declaredFor(node) ?? this.unwritten(node);
  }

  private declaredFor(node: N): Value | null {
    return this.lowering.declaredValueOf?.(node) ?? null;
  }

  /** A hole in place of an expression, with the name the lowering gives it. */
  private unwritten(node: N): Value {
    return this.holeAt(node, hole(this.lowering.holeNameOf(node)));
  }

  /** The same, left for a run that asks later, with the question. */
  private unasked(node: N, hasAnswer: () => boolean): Value {
    const name = this.lowering.holeNameOf(node);
    return this.holeAt(node, unaskedHole(name, hasAnswer));
  }

  /** The hole for a name declared with no value, or taken out of one. */
  private declaredHole({ name, takenFrom }: Declaration<N>): Value {
    const made = unaskedHole(name, NEVER_ANSWERED);
    return takenFrom === undefined || takenFrom === null
      ? made
      : this.holeAt(takenFrom, made);
  }

  private holeAt(node: N, made: Value): Value {
    const isRead = this.lowering.mayBeEnvironment?.(node) ?? null;
    return isRead === null ? made : askedOfEnvironment(made, isRead);
  }

  /** The hole for a node that has no value now that it was asked about. */
  private nothingFor(node: N, id: unknown): Value {
    if (this.remembers()) {
      this.memo.nothingFound.add(id);
    }
    return this.firstRun === undefined
      ? this.unwritten(node)
      : this.unasked(node, NEVER_ANSWERED);
  }

  /**
   * The hole a first run leaves for a node the plain reading found
   * nothing for. Null for one no plain reading came to, since finding
   * out would cost a question as well.
   */
  private leftUnasked(
    node: N,
    asked: N,
    site: string | undefined,
  ): Value | null {
    const run = this.firstRun;
    const id = this.idOf(asked);
    const kept = this.memo.writtenByNode.get(id);
    if (
      run === undefined ||
      kept === undefined ||
      !this.memo.nothingFound.has(id)
    ) {
      return null;
    }
    this.reads.again(kept.reads);
    run.leftUnasked = true;
    return this.unasked(node, () => this.answerTo(asked, site) !== null);
  }

  /** What the lowering finds for a node, or null when that is nothing or the node itself. */
  private answerTo(node: N, site: string | undefined): N | null {
    const written = this.lowering.writtenTo(node, site);
    return written === null || this.same(written, node) ? null : written;
  }

  private call(
    node: N,
    { callee, args, constructs, leavesOut }: CallExpression<N>,
    state: State,
    depth: number,
  ): Value {
    const argValues = this.argumentsOf(args, state, depth);
    const receiver =
      callee.receiver === null
        ? null
        : this.expression(callee.receiver, state, depth);
    const fromRow = this.applyRow(
      callee,
      constructs,
      receiver,
      { ...argValues, placed: argValues.placed && leavesOut !== true },
      state,
      (position, given) => this.returnedBy(args, position, given, state, depth),
    );
    if (fromRow !== null) {
      return fromRow;
    }
    if (this.sound) {
      // A deferred call that nobody forces never widens what it was
      // given, so a sound run makes every call when it reaches it.
      return this.inlineOrEscape(node, argValues, state, depth, receiver);
    }
    const touchesHeap =
      allArguments(argValues).some((value) => value.kind === "ref") ||
      args.some(
        (arg) => this.lowering.expression(arg.node).kind === "function",
      );
    // Statements after this one may set a name again before the call is run.
    const atCall =
      this.givenById === undefined
        ? state
        : { ...state, bindings: new Map(state.bindings) };
    const returned = (): Value => {
      const value = this.inlineOrEscape(
        node,
        argValues,
        atCall,
        depth,
        receiver,
      );
      if (receiver === null || !this.methodRows.has(callee.name ?? "")) {
        return value;
      }
      const content = this.contentOf(receiver, state);
      return this.through?.holes.has(content) === true
        ? this.callersHole(force(value))
        : this.readOffUnread(content, value);
    };
    if (touchesHeap) {
      this.escapeCallbacks(args, state);
      return returned();
    }
    const madeBy = this.deferredCalls++;
    return this.deferred(() =>
      this.keepingAllocations(madeBy, state, returned),
    );
  }

  /**
   * Runs a deferred call and records what each allocation made while it
   * ran contains once it returns. A deferred call it ran may have
   * recorded one of them already. When that call was made while this one
   * ran, only this call's result reaches the allocation, and this call's
   * statements came after, so its content replaces the earlier entry.
   * When that call was made before, a read through it may come before
   * this call, so the two contents are joined.
   */
  private keepingAllocations(
    madeBy: number,
    state: State,
    run: () => Value,
  ): Value {
    const allocatedFrom = this.nextAllocation;
    const madeWhileRunning = this.deferredCalls;
    const value = run();
    for (let id = allocatedFrom; id < this.nextAllocation; id++) {
      const content = state.heap.get(id);
      if (content === undefined) {
        continue;
      }
      const earlier = this.allocatedByDeferredCalls.get(id);
      if (earlier === undefined || earlier.madeBy >= madeWhileRunning) {
        this.allocatedByDeferredCalls.set(id, { content, madeBy });
        continue;
      }
      if (earlier.content !== content) {
        this.allocatedByDeferredCalls.set(id, {
          content: join(earlier.content, content),
          madeBy: earlier.madeBy,
        });
      }
    }
    return value;
  }

  private inlineOrEscape(
    node: N,
    argValues: Arguments,
    state: State,
    depth: number,
    receiver: Value | null,
  ): Value {
    const inlined = this.inline(node, argValues, state, depth);
    if (inlined !== null) {
      return inlined;
    }
    if (this.sound) {
      const given = receiver === null ? [] : [receiver];
      for (const value of [...this.changeable(node, argValues), ...given]) {
        this.escape(value, state);
      }
      return this.unwritten(node);
    }
    // The lowering may resolve the call to a value, as for a declared
    // wrapper that passes one argument through. Like `Object.assign`, it
    // can still change what it is given.
    const ask = this.through === undefined ? UNDER_SITE : NOT_FROM_CALLER;
    const written = this.madeOf(
      this.outerValue(node, ask, A_CALL),
      [receiver, ...allArguments(argValues)],
      state,
    );
    for (const value of this.changeable(node, argValues)) {
      this.escape(value, state);
    }
    return written;
  }

  /**
   * The arguments a call the engine can't follow may change. The lowering
   * may have to ask the rules what the call is, so it's only asked when
   * `escape` would do something with one of them.
   */
  private changeable(node: N, argValues: Arguments): readonly Value[] {
    const given = allArguments(argValues).filter(
      ({ kind }) => this.sound || kind === "ref" || kind === "deferred",
    );
    return given.length === 0 ||
      this.lowering.leavesArgumentsAlone?.(node) === true
      ? []
      : given;
  }

  private argumentsOf(
    args: readonly Element<N>[],
    state: State,
    depth: number,
  ): Arguments {
    const positional: Value[] = [];
    const named = new Map<string, Value>();
    let unplacedFrom = Number.POSITIVE_INFINITY;
    let unplaced: Value | undefined;
    for (const arg of args) {
      const value = this.expression(arg.node, state, depth);
      if (arg.kind === "named") {
        named.set(arg.name, value);
        continue;
      }
      if (arg.kind === "value") {
        positional.push(value);
        continue;
      }
      const { content, unread } = this.spreadContent(value, state);
      if (content.kind === "sequence") {
        const unsure = content.items.findIndex(
          (item) => item.presence !== "one",
        );
        if (unsure !== -1) {
          unplacedFrom = Math.min(unplacedFrom, positional.length + unsure);
          unplaced ??= unread;
        }
        positional.push(...content.items.map((item) => item.value));
        continue;
      }
      unplacedFrom = Math.min(unplacedFrom, positional.length);
      unplaced ??= unread;
      positional.push(unread);
    }
    return {
      positional,
      named,
      placed: unplacedFrom === Number.POSITIVE_INFINITY,
      unplacedFrom,
      unplaced,
    };
  }

  /** What a spread contains, and what a parameter is worth that it may fill without saying so. */
  private spreadContent(
    spread: Value,
    state: State,
  ): { readonly content: Value; readonly unread: Value } {
    let content = hole("value");
    const unread = this.keepingOpen(() => {
      content = this.contentOf(spread, state);
      return hole("value");
    });
    return { content, unread };
  }

  /** The same arguments with what each object in `spreads` passes by name. */
  private withSpreadNames(
    args: Arguments,
    spreads: readonly N[],
    state: State,
  ): Arguments {
    const named = new Map(args.named);
    let unreadName: Value | undefined;
    for (const node of spreads) {
      const spread = this.expression(node, state, 0);
      const { content, unread } = this.spreadContent(spread, state);
      if (content.kind !== "record") {
        unreadName ??= unread;
        continue;
      }
      if (content.open) {
        unreadName ??= unread;
      }
      for (const [name, item] of content.fields) {
        named.set(name, item.presence === "one" ? item.value : hole(name));
      }
    }
    return { ...args, named, unreadName };
  }

  private applyRow(
    callee: Callee<N>,
    constructs: boolean,
    receiver: Value | null,
    { positional: args, named, placed }: Arguments,
    state: State,
    returnedBy: NonNullable<CallInput["returnedBy"]>,
  ): Value | null {
    if (callee.name === null) {
      return null;
    }
    const methodRows = this.methodRows.get(callee.name) ?? [];
    if (receiver !== null && methodRows.length > 0) {
      const content = this.contentOf(receiver, state);
      const row = methodRows.find(
        (candidate) => candidate.on === content.kind || candidate.on === "any",
      );
      if (row !== undefined) {
        const output = row.apply({
          receiver: content,
          args,
          named,
          complete: placed,
          contentOf: (value) => this.contentOf(value, state),
          returnedBy,
        });
        const forced = force(receiver);
        if (output.receiver !== undefined && forced.kind === "ref") {
          state.heap.set(forced.id, output.receiver);
        }
        return output.result === "receiver"
          ? receiver
          : computedFrom(output.result, [content, ...args]);
      }
    }
    const candidates = (this.calleeRows.get(callee.name) ?? []).filter(
      (row) => Boolean(row.constructs) === constructs,
    );
    if (candidates.length === 0) {
      return null;
    }
    const origin = callee.origin();
    const row = candidates.find(
      (candidate) =>
        origin !== null && candidate.origin.module === origin.module,
    );
    if (row === undefined) {
      return null;
    }
    const content = receiver === null ? null : this.contentOf(receiver, state);
    const output = row.apply({
      receiver: content,
      args,
      named,
      complete: placed,
      contentOf: (value) => this.contentOf(value, state),
      returnedBy,
    });
    if (output.result === "receiver") {
      return receiver ?? hole("value");
    }
    const result = computedFrom(output.result, [content, ...args]);
    // A construction makes a new object, so a field written on it later lands on it.
    return constructs && result.kind === "record"
      ? this.allocate(result, state)
      : result;
  }

  private inline(
    node: N,
    args: Arguments,
    state: State,
    depth: number,
  ): Value | null {
    if (depth >= INLINE_DEPTH_CAP) {
      return null;
    }
    if (this.sound && !args.placed) {
      return null;
    }
    const fn = this.lowering.callable(node);
    const shape = fn === null ? null : this.lowering.functionOf(fn);
    if (fn === null || shape === null || this.containsLoop(shape.body)) {
      return null;
    }
    const inner = this.stateOfCall(state, this.stateAround(fn, node, state));
    this.bindParameters(shape, args, inner, depth);
    if (this.sound) {
      for (const { name } of shape.parameters) {
        const passed = inner.bindings.get(name)?.value ?? hole(name);
        const value = this.unlessNestedWrite(fn, name, passed, inner);
        this.set(name, value, undefined, inner);
      }
    }
    return this.valueReturned(fn, shape, inner, depth);
  }

  /** What a row gets back when it calls the function given as one of its call's arguments. */
  private returnedBy(
    args: readonly Element<N>[],
    position: number,
    given: readonly Value[],
    state: State,
    depth: number,
  ): Value | null {
    const before = args.slice(0, position + 1);
    const written = before[position];
    if (
      written === undefined ||
      depth >= INLINE_DEPTH_CAP ||
      before.some((one) => one.kind !== "value")
    ) {
      return null;
    }

    const lowered = this.lowering.expression(written.node);
    const shape =
      lowered.kind === "function"
        ? this.lowering.functionOf(lowered.node)
        : null;
    if (
      lowered.kind !== "function" ||
      shape === null ||
      this.containsLoop(shape.body)
    ) {
      return null;
    }

    // A function written in the call reads the names in sight there. One
    // given by its name was written in another scope.
    const inSight = this.same(lowered.node, written.node);
    const around = this.stateAround(lowered.node, written.node, state);
    const inner: State = {
      ...this.stateOfCall(state, around),
      ...(inSight ? namesOf(state) : {}),
    };
    const passed: Arguments = {
      positional: [...given],
      named: new Map(),
      placed: true,
      unplacedFrom: Number.POSITIVE_INFINITY,
    };
    this.bindParameters(shape, passed, inner, depth);
    return this.valueReturned(lowered.node, shape, inner, depth);
  }

  /**
   * What the names around `fn` are when the caller runs it from `at`, for a
   * run with given values. Such a run keeps nothing for later. Without this
   * it would run the code around `fn` again to look one up, which has the
   * same call in it, and never end.
   */
  private stateAround(fn: N, at: N, caller: State): StateAround | null {
    const writtenIn = this.lowering.siteOf(fn)?.root;
    const call = this.lowering.siteOf(at);
    if (
      this.givenById === undefined ||
      writtenIn === undefined ||
      call === null
    ) {
      return null;
    }

    return this.linkTo(writtenIn, {
      root: this.idOf(call.root),
      state: caller,
      calledAt: call.path.map((stmt) => this.idOf(stmt)),
    });
  }

  /** The nearest state of a function among the one given and those around it. */
  private linkTo(root: N, from: StateAround | null): StateAround | null {
    const id = this.idOf(root);
    let link = from;
    while (link !== null && link.root !== id) {
      link = link.state.around;
    }
    return link;
  }

  /** Runs a function's body with its parameters bound, and joins what its `return`s give. */
  private valueReturned(
    fn: N,
    shape: FunctionShape<N>,
    inner: State,
    depth: number,
  ): Value {
    const returned = expressionBodyOf(shape.body);
    if (returned !== null) {
      return this.expression(returned, inner, depth + 1);
    }
    const outcome = this.within(null, () =>
      this.run(statementsOf(shape.body), inner, fn, depth + 1),
    );
    if (outcome.completes) {
      outcome.returns.push(constant(undefined));
    }
    const [first, ...rest] = outcome.returns;
    if (first === undefined) {
      return hole("value");
    }
    return rest.reduce<Value>(
      (joined, value) => this.joinedValues(joined, value, inner, false),
      first,
    );
  }

  /** What a function starts with when a call runs it. It shares every object with its caller. */
  private stateOfCall(caller: State, around: StateAround | null): State {
    return {
      ...emptyState(),
      heap: caller.heap,
      madeFrom: this.nextAllocation,
      around,
    };
  }

  /** Bound in order, so a default can read a parameter before it. */
  private bindParameters(
    shape: FunctionShape<N>,
    written: Arguments,
    inner: State,
    depth: number,
  ): void {
    const args = shape.namesArriveTogether
      ? this.withNamesTogether(written, inner)
      : written;
    for (const parameter of shape.parameters) {
      const passed = this.keepingOpen(() =>
        parameter.rest === undefined
          ? this.argumentFor(parameter, args, inner, depth)
          : this.allocate(restOf(parameter, shape.parameters, args), inner),
      );
      const bound =
        passed ??
        (parameter.default === null
          ? constant(undefined)
          : this.expression(parameter.default, inner, depth + 1));
      this.fill(parameter, bound, inner);
    }
  }

  private withNamesTogether(args: Arguments, inner: State): Arguments {
    if (args.named.size === 0 && args.unreadName === undefined) {
      return args;
    }
    const together = this.keepingOpen(() =>
      this.allocate(recordByName(args, new Set()), inner),
    );
    return {
      ...args,
      positional: [...args.positional, together],
      named: new Map(),
    };
  }

  /** The argument a call passes for a parameter, or undefined when the call leaves it out. */
  private argumentFor(
    parameter: Parameter<N>,
    args: Arguments,
    state: State,
    depth: number,
  ): Value | undefined {
    const unread = (value: Value | undefined) =>
      value === undefined ? undefined : this.named(value, parameter.name);
    const argument = isUnplaced(parameter, args)
      ? unread(args.unplaced ?? hole(parameter.name))
      : argumentAt(parameter, args);
    if (parameter.byPositionOnly === true) {
      return argument;
    }
    if (parameter.path === undefined) {
      return (
        args.named.get(parameter.name) ?? argument ?? unread(args.unreadName)
      );
    }
    const whole =
      argument ??
      (parameter.patternDefault === undefined
        ? undefined
        : this.expression(parameter.patternDefault, state, depth + 1));
    return whole === undefined
      ? undefined
      : this.propertyAt(whole, parameter.path, parameter.name, state);
  }

  /**
   * The value at `path` inside an argument, where a tuple's keys are its
   * positions. Undefined when the argument is an object without that
   * property, so the default applies the way it does for an argument
   * nobody passed; a hole when the argument folds to neither.
   */
  private propertyAt(
    argument: Value,
    path: readonly string[],
    name: string,
    state: State,
  ): Value | undefined {
    let current = argument;
    for (const key of path) {
      const content = this.contentOf(current, state);
      const item =
        content.kind === "sequence" ? content.items[Number(key)] : undefined;
      if (item !== undefined) {
        current = item.value;
        continue;
      }

      if (content.kind !== "record") {
        return inPlaceOf(content, hole(name));
      }
      const field = content.fields.get(key);
      if (field === undefined) {
        return content.open ? hole(name) : undefined;
      }
      current = field.value;
    }
    return current;
  }

  private containsLoop(body: FunctionBody<N>): boolean {
    return statementsOf(body).some((stmt) => {
      const shape = this.lowering.statement(stmt);
      return (
        shape.kind === "loop" ||
        listsIn(shape).some((list) => this.containsLoop(list))
      );
    });
  }

  private operator(
    operator: string,
    operands: readonly Value[],
    state: State,
  ): Value {
    const row = this.operatorRows.get(`${operator}/${operands.length}`);
    if (row === undefined) {
      return this.madeOf(hole("value"), operands, state);
    }
    return row.apply(operands, (value) => this.contentOf(value, state));
  }

  /** A callback passed to an unknown call may run at any time, so every allocation it can reach escapes. */
  private escapeCallbacks(args: readonly Element<N>[], state: State): void {
    for (const arg of args) {
      if (this.lowering.expression(arg.node).kind === "function") {
        this.escapeFreeNames(arg.node, state);
      }
    }
  }

  private escapeFreeNames(fn: N, state: State): void {
    this.escapeNames(this.freeNamesOf(fn), state);
  }

  /**
   * The lowering walks the function's whole body to find them, and a
   * statement that passes a callback runs again in every inlined call
   * and in every run the memo doesn't cover.
   */
  private freeNamesOf(fn: N): readonly string[] {
    const id = this.idOf(fn);
    const known = this.freeNames.get(id);
    if (known !== undefined) {
      return known;
    }
    const names = this.lowering.freeNamesOf(fn);
    this.freeNames.set(id, names);
    return names;
  }

  private escapeNames(names: readonly string[], state: State): void {
    for (const name of names) {
      for (const key of [name, ...(this.innerVariables.get(name) ?? [])]) {
        const bound = state.bindings.get(key);
        if (bound !== undefined) {
          this.escape(bound.value, state);
        }
      }
    }
  }

  /**
   * Widens an allocation that code the engine cannot see now has a
   * reference to. A sound run widens every allocation reachable from it
   * too, since that code can follow the references.
   */
  private escape(value: Value, state: State, seen = new Set<number>()): void {
    const forced = force(value);
    if (forced.kind !== "ref" && this.sound) {
      for (const inner of valuesInside(forced)) {
        this.escape(inner, state, seen);
      }
      return;
    }
    if (forced.kind !== "ref" || seen.has(forced.id)) {
      return;
    }
    seen.add(forced.id);
    const content = this.allocationIn(state, forced.id);
    if (content === undefined) {
      return;
    }
    state.heap.set(forced.id, widenAway(content));
    if (!this.sound) {
      return;
    }
    for (const inner of valuesInside(content)) {
      this.escape(inner, state, seen);
    }
  }

  /** The value with every `ref` replaced by what the heap has for it. */
  private materialize(
    value: Value,
    state: State,
    seen = new Set<number>(),
  ): Value {
    if (value.kind === "deferred") {
      return this.deferred(() => this.materialize(force(value), state, seen));
    }
    if (value.kind === "ref") {
      if (seen.has(value.id)) {
        return hole("value");
      }
      const content = this.allocationIn(state, value.id);
      return content === undefined
        ? hole("value")
        : keepingMark(
            value,
            this.materialize(content, state, new Set([...seen, value.id])),
          );
    }
    if (value.kind === "sequence") {
      return keepingMark(value, {
        kind: "sequence",
        items: value.items.map((item) => ({
          value: this.materialize(item.value, state, seen),
          presence: item.presence,
        })),
      });
    }
    if (value.kind === "unbounded") {
      return keepingMark(
        value,
        unbounded(this.materialize(value.element, state, seen)),
      );
    }
    if (value.kind === "record") {
      const fields = new Map<string, Item>();
      for (const [name, item] of value.fields) {
        fields.set(name, {
          value: this.materialize(item.value, state, seen),
          presence: item.presence,
          keyKind: item.keyKind,
        });
      }
      return keepingMark(value, { kind: "record", fields, open: value.open });
    }
    return value;
  }
}

/** An allocation's value once code the engine cannot see may have changed it. */
function widenAway(content: Value): Value {
  if (content.kind === "sequence" || content.kind === "unbounded") {
    return unbounded(hole("value"));
  }
  if (content.kind === "record") {
    const fields = new Map<string, Item>();
    for (const name of content.fields.keys()) {
      fields.set(name, { value: hole(name), presence: "optional" });
    }
    return { kind: "record", fields, open: true };
  }
  if (content.kind === "string" || content.kind === "constant") {
    return hole("value");
  }
  return content;
}

/**
 * Whether every object from before a branch that an object an arm made
 * refers to, however deep, has the same content in the arm as in
 * `target`, so the object reads the same in either.
 */
function readsAsArmLeft(made: number, arm: State, target: State): boolean {
  const seen = new Set<number>();
  const pending = [made];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const left = arm.heap.get(id) ?? hole("value");
    const kept = target.heap.get(id);
    if (kept !== undefined && !sameValue(left, kept)) {
      return false;
    }
    for (const inside of valuesInside(left)) {
      const forced = force(inside);
      if (forced.kind === "ref") {
        pending.push(forced.id);
      }
    }
  }
  return true;
}

/**
 * What an expression that runs a function passes to it, or null when its
 * form doesn't say. A bare name can run a method in Ruby, with no
 * arguments, and a subscript runs one with its key.
 */
function argumentsWritten<N>(shape: Expression<N>): ArgumentsWritten<N> | null {
  if (shape.kind === "call") {
    return shape;
  }
  if (shape.kind === "element") {
    return { args: [{ kind: "value", node: shape.index }] };
  }
  return shape.kind === "name" ? { args: [] } : null;
}

/** Where a parameter's argument is in the list. A negative position counts from the end. */
function indexOf<N>(
  { position }: Parameter<N>,
  { positional }: Arguments,
): number {
  return position < 0 ? positional.length + position : position;
}

/** Whether a spread left it unknown which argument the parameter gets. */
function isUnplaced<N>(parameter: Parameter<N>, args: Arguments): boolean {
  return (
    indexOf(parameter, args) >= args.unplacedFrom ||
    (parameter.position < 0 && !args.placed)
  );
}

/** The argument at a parameter's position, for one that isn't unplaced. */
function argumentAt<N>(
  parameter: Parameter<N>,
  args: Arguments,
): Value | undefined {
  return args.positional[indexOf(parameter, args)];
}

/** What the parameter that takes the rest gets from a call. */
function restOf<N>(
  { rest, position }: Parameter<N>,
  parameters: readonly Parameter<N>[],
  args: Arguments,
): Value {
  const others = parameters.filter((one) => one.rest === undefined);
  if (rest === "byName") {
    const byName = others.filter((one) => one.byPositionOnly !== true);
    return recordByName(args, new Set(byName.map(({ name }) => name)));
  }
  const after = others.filter((one) => one.position < 0).length;
  const items = args.positional.slice(position, args.positional.length - after);
  return args.placed
    ? {
        kind: "sequence",
        items: items.map((value) => ({ value, presence: "one" })),
      }
    : unbounded(joinAll([...items, force(args.unplaced ?? hole("value"))]));
}

function recordByName(args: Arguments, taken: ReadonlySet<string>): Value {
  const fields = new Map<string, Item>();
  for (const [name, value] of args.named) {
    if (!taken.has(name)) {
      fields.set(name, { value, presence: "one" });
    }
  }
  const { unreadName } = args;
  if (unreadName !== undefined) {
    // Which names the record has needs whatever the spread needs.
    force(unreadName);
  }
  return { kind: "record", fields, open: unreadName !== undefined };
}

/** The values a record or a list keeps, one level down. */
function valuesInside(content: Value): Value[] {
  if (content.kind === "record") {
    return [...content.fields.values()].map((item) => item.value);
  }
  if (content.kind === "sequence") {
    return content.items.map((item) => item.value);
  }
  return content.kind === "unbounded" ? [content.element] : [];
}

/** More than code nests a value. */
const NESTING_CAP = 100;

/**
 * The value with every deferral inside it computed. A row can give a value
 * without an end, such as a folder whose parent is a folder again. Once a
 * value has shown that it goes too deep, the deferrals left in it stay unread.
 * `around` runs the work for each field and item.
 */
function forcedThrough(
  value: Value,
  around: (work: () => Value) => Value = (work) => work(),
): Value {
  let isEndless = false;
  const writtenOut = (inner: Value, depth: number): Value => {
    if (inner.kind === "deferred") {
      isEndless ||= depth > NESTING_CAP;
      if (isEndless) {
        return hole("value");
      }
    }
    return withContents(force(inner), (item) =>
      around(() => writtenOut(item, depth + 1)),
    );
  };
  return writtenOut(value, 0);
}

/** The value with each field and item in it replaced. */
function withContents(value: Value, replaced: (item: Value) => Value): Value {
  if (value.kind === "record") {
    const fields = new Map<string, Item>();
    for (const [name, item] of value.fields) {
      fields.set(name, {
        value: replaced(item.value),
        presence: item.presence,
        keyKind: item.keyKind,
      });
    }
    return keepingMark(value, { kind: "record", fields, open: value.open });
  }

  if (value.kind === "sequence") {
    return keepingMark(value, {
      kind: "sequence",
      items: value.items.map((item) => ({
        value: replaced(item.value),
        presence: item.presence,
      })),
    });
  }
  return value.kind === "unbounded"
    ? keepingMark(value, unbounded(replaced(value.element)))
    : value;
}

function literalValue<N>({
  value,
  isFloat,
}: Extract<Expression<N>, { kind: "literal" }>): Value {
  if (typeof value === "string") {
    return text(value);
  }
  return typeof value === "number" && isFloat === true
    ? float(value)
    : constant(value);
}

function emptyState(): State {
  return {
    bindings: new Map(),
    ruledOut: EMPTY_TRAIL,
    heap: new Map(),
    parameters: new Set(),
    madeFrom: 0,
    around: null,
    picks: null,
  };
}

function allArguments(args: Arguments): Value[] {
  return [...args.positional, ...args.named.values()];
}

function cloneState(state: State): State {
  return {
    bindings: new Map(state.bindings),
    ruledOut: state.ruledOut,
    heap: new Map(state.heap),
    parameters: state.parameters,
    madeFrom: state.madeFrom,
    around: state.around,
    picks: state.picks === null ? null : copyPicks(state.picks),
  };
}

/** What the names are here, for a function written here that has some of its own as well. */
function namesOf({
  bindings,
  ruledOut,
  parameters,
}: State): Pick<State, "bindings" | "ruledOut" | "parameters"> {
  return {
    bindings: new Map(bindings),
    ruledOut,
    parameters: new Set(parameters),
  };
}

/** The state an arm of a fork the run left open starts from. */
function openArm(state: State): State {
  const armState = cloneState(state);
  if (armState.picks !== null) {
    armState.picks.inOpen = true;
  }
  return armState;
}

/**
 * The state a loop body runs once in, to see what it changes. Its forks
 * are joined, since another time round could take another arm.
 */
function loopPass(state: State): State {
  const pass = cloneState(state);
  pass.picks = null;
  return pass;
}

/**
 * The target takes the source's bindings, heap and decided keys. Where
 * the run is, open or under a taken fork, stays the target's, in the
 * same object, which a run that took an arm puts back when it leaves it.
 */
function replaceState(target: State, source: State): void {
  target.bindings.clear();
  for (const [name, bound] of source.bindings) {
    target.bindings.set(name, bound);
  }
  target.ruledOut = source.ruledOut;
  target.heap.clear();
  for (const [id, value] of source.heap) {
    target.heap.set(id, value);
  }
  const picks = target.picks;
  if (picks === null || source.picks === null || picks === source.picks) {
    return;
  }
  const { decided, reads } = source.picks;
  picks.decided.clear();
  for (const [key, arm] of decided) {
    picks.decided.set(key, arm);
  }
  picks.reads.clear();
  for (const name of reads) {
    picks.reads.add(name);
  }
}

/** Whether two arms left every binding and every allocation as the same value, compared without forcing anything. */
function sameState(a: State, b: State): boolean {
  return (
    sameEntries(a.bindings, b.bindings, ({ value }) => value) &&
    sameEntries(a.heap, b.heap, (content) => content)
  );
}

function sameEntries<K, Entry>(
  a: ReadonlyMap<K, Entry>,
  b: ReadonlyMap<K, Entry>,
  valueIn: (entry: Entry) => Value,
): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const [key, left] of a) {
    const right = b.get(key);
    if (right === undefined || valueIn(right) !== valueIn(left)) {
      return false;
    }
  }
  return true;
}

function emptyPicks(): Picks {
  return { decided: new Map(), reads: new Set(), inOpen: false, under: null };
}

function copyPicks(picks: Picks): Picks {
  return {
    decided: new Map(picks.decided),
    reads: new Set(picks.reads),
    inOpen: picks.inOpen,
    under: picks.under,
  };
}

/**
 * What two arms both decided. A key one arm fixed and the other did not
 * is open again after the branch, since the run may have come either way.
 */
function meetPicks(a: Picks | null, b: Picks | null): Picks | null {
  if (a === null || b === null) {
    return a === null ? null : copyPicks(a);
  }
  const decided = new Map(
    [...a.decided].filter(([key, arm]) => b.decided.get(key) === arm),
  );
  const reads = new Set([...a.reads].filter((name) => b.reads.has(name)));
  return { decided, reads, inOpen: a.inOpen, under: a.under };
}

function newForkRun<N>(arms: ReadonlyMap<string, number>): ForkRun<N> {
  return { arms, met: new Map(), reached: true };
}

/** This fork's arm for an arm of its key, the two swapped for a negated condition. */
function ownArm(test: ForkTest, keyArm: number, count: number): number {
  return test.negated && count === 2 ? 1 - keyArm : keyArm;
}

function groupBy<T>(
  rows: readonly T[],
  keyOf: (row: T) => string,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [row]);
    } else {
      group.push(row);
    }
  }
  return groups;
}
