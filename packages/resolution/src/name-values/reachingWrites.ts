/**
 * The writes that reach each read, worked out for the tests by a second
 * method: a pass that carries whole sets of writes and goes round until
 * nothing changes. It costs too much to run on a project, and it shares
 * no code with the points, so the two check each other.
 */

import type {
  Body,
  FunctionLine,
  Line,
  Statement,
  TryStatement,
} from "./statements.js";

/** The writes that may have given each name its value. */
type State = Map<string, Set<string>>;

interface Ways {
  /** Null when no path gets to the end. */
  out: State | null;
  /** The states paths leave with, each with the block it leaves, `return` or `throw`. */
  exits: { readonly how: string; readonly state: State }[];
}

/** A function some path made, with what it can start with. */
interface Made {
  readonly body: Body;
  readonly before: State;
  /** Writes that may run between the making and a run of it. */
  readonly later: State;
  readonly inside: FunctionLine | null;
}

export function reachingWrites(
  statements: readonly Statement[],
): Map<string, Set<string>> {
  return new Pass(statements).sees;
}

class Pass {
  readonly sees = new Map<string, Set<string>>();
  private readonly functions = new Map<FunctionLine, Made>();
  /** The functions that exist by now, so a later write reaches them. */
  private readonly made = new Set<FunctionLine>();
  /** What functions write to names from outside them, which lands at any time. */
  private readonly loose: State = new Map();
  private queue: FunctionLine[] = [];

  constructor(statements: readonly Statement[]) {
    let before = -1;
    for (let size = 0; size !== before; ) {
      before = size;
      this.queue = [];
      this.made.clear();
      this.block(statements, new Map(), null, null);
      this.runFunctions();
      size = sizeOf(this.sees) + sizeOf(this.loose);
    }
  }

  private runFunctions(): void {
    const done = new Map<FunctionLine, number>();
    for (
      let line = this.queue.shift();
      line !== undefined;
      line = this.queue.shift()
    ) {
      const made = this.functions.get(line) as Made;
      const start = join([made.before, made.later]) as State;
      if (done.get(line) === sizeOf(start)) {
        continue;
      }
      done.set(line, sizeOf(start));
      const { statements, startsNew } = made.body;
      this.block(statements, without(start, startsNew), line, null);
    }
  }

  private line(
    line: Line,
    state: State,
    inside: FunctionLine | null,
    throws: State[] | null,
  ): State {
    if (line.kind === "function") {
      this.make(line, state, inside);
      return state;
    }
    if (line.kind === "read") {
      addAll(this.sees, line.key, [
        ...(state.get(line.name) ?? []),
        ...(this.loose.get(line.name) ?? []),
      ]);
      return state;
    }
    // This pass lets a function run anywhere, which is too much and never wrong.
    if (line.kind !== "write") {
      return state;
    }
    const next = copyOf(state);
    next.set(line.name, new Set([line.key]));
    const isOwn = inside?.body.startsNew(line.name) === true;
    this.noteWrite(line.name, line.key, isOwn ? inside : null);
    if (inside !== null && !isOwn) {
      addAll(this.loose, line.name, [line.key]);
    }
    throws?.push(next);
    return next;
  }

  private make(
    line: FunctionLine,
    state: State,
    inside: FunctionLine | null,
  ): void {
    const known = this.functions.get(line);
    const before = join([known?.before ?? null, state]) as State;
    // What runs later than the function around this one runs later than this one too.
    const around = inside === null ? null : this.functions.get(inside);
    const later = join([
      known?.later ?? new Map(),
      around?.later ?? null,
    ]) as State;
    const isNew =
      known === undefined ||
      sizeOf(before) !== sizeOf(known.before) ||
      sizeOf(later) !== sizeOf(known.later);
    if (isNew) {
      this.functions.set(line, { body: line.body, before, later, inside });
      this.queue.push(line);
    }
    this.made.add(line);
  }

  /** Tells the functions made so far about a write. With `owner`, only the ones made in there see the name. */
  private noteWrite(
    name: string,
    write: string,
    owner: FunctionLine | null,
  ): void {
    for (const line of this.made) {
      const { later } = this.functions.get(line) as Made;
      const seesIt = owner === null || this.isInside(line, owner);
      if (seesIt && !later.get(name)?.has(write)) {
        addAll(later, name, [write]);
        this.queue.push(line);
      }
    }
  }

  private isInside(line: FunctionLine, owner: FunctionLine): boolean {
    const outer = this.functions.get(line)?.inside ?? null;
    return outer !== null && (outer === owner || this.isInside(outer, owner));
  }

  private block(
    statements: readonly Statement[],
    start: State,
    inside: FunctionLine | null,
    throws: State[] | null,
  ): Ways {
    const ways: Ways = { out: start, exits: [] };
    for (const statement of statements) {
      if (ways.out === null) {
        return ways;
      }
      if (statement.kind === "line") {
        ways.out = this.line(statement.line, ways.out, inside, throws);
        continue;
      }
      const run = this.runs[statement.kind] as (one: Statement, at: At) => Ways;
      const next = run(statement, { state: ways.out, inside, throws });
      ways.out = next.out;
      ways.exits.push(...next.exits);
    }
    return ways;
  }

  private readonly runs: {
    readonly [K in Exclude<Statement["kind"], "line">]: (
      statement: Extract<Statement, { kind: K }>,
      at: At,
    ) => Ways;
  } = {
    leave: ({ label }, { state }) => ({
      out: null,
      exits: [{ how: `leave ${label}`, state }],
    }),
    return: (_one, { state }) => ({
      out: null,
      exits: [{ how: "return", state }],
    }),
    throw: (_one, { state }) => ({
      out: null,
      exits: [{ how: "throw", state }],
    }),
    either: ({ arms }, { state, inside, throws }) => {
      const all = arms.map((arm) => this.block(arm, state, inside, throws));
      return {
        out: join(all.map((one) => one.out)),
        exits: all.flatMap((one) => one.exits),
      };
    },
    block: ({ label, body }, { state, inside, throws }) => {
      const { out, exits } = this.block(body, state, inside, throws);
      const here = `leave ${label}`;
      return {
        out: join([
          out,
          ...exits.filter(({ how }) => how === here).map((one) => one.state),
        ]),
        exits: exits.filter(({ how }) => how !== here),
      };
    },
    loop: ({ body, startsNew }, { state, inside, throws }) => {
      let start = without(state, startsNew);
      for (;;) {
        const made = this.made.size;
        const ways = this.block(body, start, inside, throws);
        const next = join([
          start,
          ways.out === null ? null : without(ways.out, startsNew),
        ]) as State;
        // A function made in this round sees what the next one writes.
        if (sizeOf(next) === sizeOf(start) && this.made.size === made) {
          return { out: null, exits: ways.exits };
        }
        start = next;
      }
    },
    try: (statement, at) => this.guarded(statement, at),
  };

  private guarded(
    { body, handlers, after, cleanup }: TryStatement,
    { state, inside, throws }: At,
  ): Ways {
    const anywhere: State[] = [state];
    const main = this.block(body, state, inside, anywhere);
    const caught = join(anywhere) as State;
    const handled = handlers.map((handler) =>
      this.block(handler, caught, inside, anywhere),
    );
    const rest: Ways =
      main.out === null
        ? { out: null, exits: [] }
        : this.block(after, main.out, inside, anywhere);
    const ways: Ways = {
      out: join([rest.out, ...handled.map((one) => one.out)]),
      exits: [
        ...main.exits.filter(
          ({ how }) => handlers.length === 0 || how !== "throw",
        ),
        ...rest.exits,
        ...handled.flatMap((one) => one.exits),
      ],
    };
    throws?.push(...anywhere);
    if (cleanup === null) {
      return ways;
    }
    const entry = join([
      ...anywhere,
      ...ways.exits.map((one) => one.state),
      ways.out,
    ]) as State;
    const own = this.block(cleanup, entry, inside, throws);
    const through = (one: State): State | null =>
      this.block(cleanup, one, inside, throws).out;
    return {
      out: ways.out === null ? null : through(ways.out),
      exits: [
        ...ways.exits.flatMap(({ how, state: left }) => {
          const after = through(left);
          return after === null ? [] : [{ how, state: after }];
        }),
        ...own.exits,
      ],
    };
  }
}

/** Where a statement runs. */
interface At {
  readonly state: State;
  readonly inside: FunctionLine | null;
  /** Gets every state a throw here can leave with, inside a try. */
  readonly throws: State[] | null;
}

const copyOf = (state: State): State =>
  new Map([...state].map(([name, writes]) => [name, new Set(writes)]));

const without = (state: State, startsNew: (name: string) => boolean): State =>
  new Map([...state].filter(([name]) => !startsNew(name)));

function addAll(to: State, name: string, writes: Iterable<string>): void {
  const known = to.get(name) ?? new Set();
  for (const write of writes) {
    known.add(write);
  }
  to.set(name, known);
}

function join(states: readonly (State | null)[]): State | null {
  const some = states.filter((one): one is State => one !== null);
  if (some.length === 0) {
    return null;
  }
  const joined: State = new Map();
  for (const state of some) {
    state.forEach((writes, name) => addAll(joined, name, writes));
  }
  return joined;
}

const sizeOf = (state: State): number =>
  [...state.values()].reduce((sum, writes) => sum + writes.size, 0);
