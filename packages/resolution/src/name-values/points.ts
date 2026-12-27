/**
 * Where a name got the value it has at each read.
 *
 * One pass over a body keeps, for each name, the point its value came
 * from last: a write, or a join where paths that differ meet. A read then
 * points at one of those, and a join at the points it brings together,
 * so the whole answer is a graph with one step for each edge. Following
 * it is left to the caller.
 *
 * A function may run at each `others` line after it is made. It starts
 * with what a name had then, or with any write that comes later. A write
 * in it to a name from outside may land at each of those lines too, so a
 * read gets one write alone when none of them comes between the two.
 */

import { groupsLeadingToEachOther } from "./groups.js";
import {
  type Body,
  type FunctionLine,
  type Line,
  letsOthersRun,
  type PassedLine,
  partsOf,
  type StartsNew,
  type Statement,
  type TryStatement,
} from "./statements.js";

/** A write's key, or a join's. */
export type Point = string;

/** What each read of a body got its value from. */
export interface NamePoints {
  /**
   * The point behind each read some path gets to, by the read's key, and
   * null for one no write comes before.
   */
  readonly reads: ReadonlyMap<string, Point | null>;
  /**
   * The points each join brings together, two or more of them. A point
   * that isn't here is a write. A join comes after the joins it brings
   * together, so none leads back to itself.
   */
  readonly joins: ReadonlyMap<Point, readonly Point[]>;
}

/**
 * The points behind the reads of a body. `prefix` starts the key of every
 * join, and the caller keeps it different for each body.
 */
export function pointsOf(
  statements: readonly Statement[],
  prefix: string,
): NamePoints {
  return new Points(statements, prefix).found();
}

/** The tests that a value has passed, by the keys of their lines. */
export type Passed = ReadonlySet<string>;

/**
 * The writes behind each read, each one with the tests that its value has
 * passed on every way to the read:
 *
 *   message = data.get("error")
 *   if not message:
 *       message = data.get("message")
 *   show(message)
 *
 * The `error` that gets to `show` is one that `not message` was false for.
 */
export function writesWithTests(
  statements: readonly Statement[],
): Map<string, ReadonlyMap<Point, Passed>> {
  return new Points(statements, "join").withTests();
}

const writesByPoint = new WeakMap<NamePoints, Map<Point, readonly Point[]>>();

/** The writes that may have given a read its value, in the order of their keys, or null when no path gets to the read. */
export function writesBehindRead(
  points: NamePoints,
  read: string,
): readonly Point[] | null {
  const from = points.reads.get(read);
  if (from === undefined || from === null) {
    return from === null ? [] : null;
  }
  const known = writesByPoint.get(points) ?? new Map();
  writesByPoint.set(points, known);
  const found = known.get(from) ?? withJoinsApart(points, from);
  known.set(from, found);
  return found;
}

function withJoinsApart({ joins }: NamePoints, from: Point): Point[] {
  const found = new Set([from]);
  // A set takes what is added while it is being read.
  for (const one of found) {
    joins.get(one)?.forEach((input) => found.add(input));
  }
  return [...found].filter((one) => !joins.has(one)).sort();
}

interface State {
  /** The point each name has its value from. */
  readonly at: Map<string, Point>;
  /** Names a function made on the way here writes, so its write may land at the next `others`. */
  readonly loosened: Set<string>;
  /** The ones of those whose point may not have the functions' writes yet. */
  readonly fresh: Set<string>;
}

/** How paths leave a list of statements. */
interface Ways {
  /** Null when no path gets to the end. */
  out: State | null;
  /** The states paths leave with, by the block they leave, `RETURN` or `THROW`. */
  readonly exits: Map<string, State[]>;
}

const RETURN = "return";
const THROW = "throw";
const blockLeft = (label: string): string => `leave ${label}`;

/** Every point a name had somewhere in statements that may throw. */
interface Touched {
  readonly points: Map<string, Set<Point>>;
  readonly loosened: Set<string>;
}

/** A loop around the statement being read. */
interface Around {
  readonly startsNew: StartsNew;
  /** For a name a function made in the loop uses: what gets every write from the loop's start on. */
  readonly since: ReadonlyMap<string, Point>;
}

/** Where the statement being read is. */
interface Place {
  /** The function around it, or null for the body itself. */
  readonly inside: Body | null;
  readonly touched: Touched | null;
  readonly loops: readonly Around[];
}

/** The names a statement writes, and the ones the functions made in it use and write. */
interface Uses {
  readonly writes: Set<string>;
  readonly captured: Set<string>;
  readonly loosened: Set<string>;
}

class Points {
  private made = 0;
  private readonly inputs = new Map<Point, Set<Point>>();
  private readonly byInputs = new Map<string, Point>();
  /** The points with one input that say which test it passed. */
  private readonly passed = new Map<Point, string>();
  private readonly reads = new Map<string, Point | null>();
  /** What gets every write to a name that a function makes, since nothing says when it runs. */
  private readonly loose = new Map<string, Point>();
  /** What gets every write to a name from some place on. */
  private readonly later = new Map<string, { point: Point; isUsed: boolean }>();
  private readonly uses = new Map<Statement | FunctionLine, Uses>();
  /** Names some function writes that it doesn't start new ones of. */
  private readonly writtenInFunctions = new Set<string>();

  constructor(
    statements: readonly Statement[],
    private readonly prefix: string,
  ) {
    // The first function made has to know what every later one writes.
    statements.forEach((statement) => this.usesOf(statement));
    this.block(statements, emptyState(), {
      inside: null,
      touched: null,
      loops: [],
    });
  }

  // Points.

  private open(): Point {
    const point = `${this.prefix}${this.made++}`;
    this.inputs.set(point, new Set());
    return point;
  }

  private gets(point: Point, from: Point | undefined): void {
    if (from !== undefined && from !== point) {
      this.inputs.get(point)?.add(from);
    }
  }

  private join(points: readonly (Point | undefined)[]): Point | undefined {
    const some = [...new Set(points)]
      .filter((one): one is Point => one !== undefined)
      .sort();
    if (some.length < 2) {
      return some[0];
    }
    const key = some.join(" ");
    const known = this.byInputs.get(key);
    if (known !== undefined) {
      return known;
    }
    const point = this.open();
    some.forEach((one) => this.gets(point, one));
    this.byInputs.set(key, point);
    return point;
  }

  private merge(states: readonly (State | null)[]): State | null {
    const some = states.filter((one): one is State => one !== null);
    const [first] = some;
    if (first === undefined || some.length === 1) {
      return first ?? null;
    }
    const merged: State = {
      at: new Map(),
      loosened: new Set(some.flatMap((one) => [...one.loosened])),
      fresh: new Set(some.flatMap((one) => [...one.fresh])),
    };
    for (const name of new Set(some.flatMap((one) => [...one.at.keys()]))) {
      const point = this.join(some.map((one) => one.at.get(name)));
      if (point !== undefined) {
        merged.at.set(name, point);
      }
    }
    return merged;
  }

  private looseOf(name: string): Point {
    const known = this.loose.get(name) ?? this.open();
    this.loose.set(name, known);
    return known;
  }

  /** What gets every write to the name from here on. Two places with no write between them share it. */
  private laterOf(name: string): Point {
    const known = this.later.get(name);
    if (known !== undefined && !known.isUsed) {
      return known.point;
    }
    const point = this.open();
    if (known !== undefined) {
      this.gets(known.point, point);
    }
    this.later.set(name, { point, isUsed: false });
    return point;
  }

  // Lines.

  private put(
    name: string,
    point: Point | undefined,
    state: State,
    place: Place,
  ): void {
    if (point !== undefined) {
      state.at.set(name, point);
      touch(place.touched, name, point);
    }
  }

  private line(line: Line, state: State, place: Place): void {
    if (line.kind === "function") {
      this.functionMade(line, state, place);
      return;
    }
    if (line.kind === "read") {
      // `a?.b` reads `a` twice at one place, to test it and to take `b`.
      const before = this.reads.get(line.key) ?? undefined;
      this.reads.set(
        line.key,
        this.join([before, state.at.get(line.name)]) ?? null,
      );
      return;
    }
    if (line.kind === "write") {
      this.write(line.key, line.name, state, place);
      return;
    }
    if (line.kind === "passed") {
      this.pass(line, state, place);
      return;
    }
    if (line.kind === "others") {
      this.othersRun(state);
    }
  }

  /** From here on a name may have what any function wrote to it. */
  private othersRun(state: State): void {
    for (const name of state.fresh) {
      state.at.set(name, this.orLoose(name, state.at.get(name)));
    }
    state.fresh.clear();
  }

  private orLoose(name: string, point: Point | undefined): Point {
    const loose = this.looseOf(name);
    // Behind a test, the functions' writes are the ones that passed it.
    const hasThem =
      point !== undefined &&
      !this.passed.has(point) &&
      this.inputs.get(point)?.has(loose) === true;
    return hasThem ? point : (this.join([point, loose]) ?? loose);
  }

  private write(key: Point, name: string, state: State, place: Place): void {
    const after = this.later.get(name);
    if (after !== undefined) {
      this.gets(after.point, key);
      after.isUsed = true;
    }
    if (isFromOutside(name, place)) {
      this.gets(this.looseOf(name), key);
    }
    if (state.loosened.has(name)) {
      state.fresh.add(name);
    }
    this.put(name, key, state, place);
  }

  /** In a function, other code can write a name from outside right after the test. */
  private pass({ key, name }: PassedLine, state: State, place: Place): void {
    const from = state.at.get(name);
    if (from === undefined || isFromOutside(name, place)) {
      return;
    }
    const point = this.open();
    this.gets(point, from);
    this.passed.set(point, key);
    // The test may have run a function that wrote the name after the test read it.
    const othersRan = state.loosened.has(name) && !state.fresh.has(name);
    this.put(name, othersRan ? this.orLoose(name, point) : point, state, place);
  }

  private functionMade(line: FunctionLine, state: State, place: Place): void {
    const { captured, loosened } = this.usesOfFunction(line);
    for (const name of loosened) {
      loosen(state, name);
      place.touched?.loosened.add(name);
    }
    const start = emptyState();
    for (const name of captured) {
      start.at.set(name, this.entryOf(name, state, place));
      if (this.writtenInFunctions.has(name)) {
        start.loosened.add(name);
      }
    }
    this.block(line.body.statements, start, {
      inside: line.body,
      touched: null,
      loops: place.loops,
    });
  }

  /** What a function made here starts with for a name from outside it. */
  private entryOf(name: string, state: State, place: Place): Point {
    const entry = this.open();
    this.gets(entry, state.at.get(name));
    this.gets(entry, this.laterOf(name));
    // A later round writes a name that all rounds share.
    const owner = place.loops
      .map((loop) => loop.startsNew(name))
      .lastIndexOf(true);
    this.gets(entry, place.loops[owner + 1]?.since.get(name));
    if (this.writtenInFunctions.has(name)) {
      this.gets(entry, this.looseOf(name));
    }
    return entry;
  }

  // What a statement uses, found once for each.

  private usesOf(statement: Statement): Uses {
    const known = this.uses.get(statement);
    if (known !== undefined) {
      return known;
    }
    const uses = noUses();
    if (statement.kind === "line") {
      this.addLine(uses, statement.line);
    }
    for (const part of partsOf(statement)) {
      part.forEach((one) => addUses(uses, this.usesOf(one)));
    }
    this.uses.set(statement, uses);
    return uses;
  }

  private addLine(uses: Uses, line: Line): void {
    if (line.kind === "write") {
      uses.writes.add(line.name);
    }
    if (line.kind === "function") {
      const { captured, loosened } = this.usesOfFunction(line);
      addUses(uses, { writes: new Set(), captured, loosened });
    }
  }

  /** The names a function uses and writes without starting new ones, the functions in it included. */
  private usesOfFunction(line: FunctionLine): Uses {
    const known = this.uses.get(line);
    if (known !== undefined) {
      return known;
    }
    const { statements, startsNew } = line.body;
    const inBody = noUses();
    statements.forEach((one) => addUses(inBody, this.usesOf(one)));
    const written = new Set([...inBody.writes, ...inBody.loosened]);
    const used = new Set([...inBody.captured, ...written]);
    statements.forEach((one) => addReads(used, one));
    const fromOutside = (names: Iterable<string>): Set<string> =>
      new Set([...names].filter((name) => !startsNew(name)));
    const uses: Uses = {
      writes: new Set(),
      captured: fromOutside(used),
      loosened: fromOutside(written),
    };
    uses.loosened.forEach((name) => this.writtenInFunctions.add(name));
    this.uses.set(line, uses);
    return uses;
  }

  // Statements.

  private block(
    statements: readonly Statement[],
    start: State,
    place: Place,
  ): Ways {
    const ways = waysOut(start);
    for (const statement of statements) {
      if (ways.out === null) {
        return ways;
      }
      if (statement.kind === "line") {
        this.line(statement.line, ways.out, place);
        continue;
      }
      take(ways, this.run(statement, ways.out, place));
    }
    return ways;
  }

  private run(
    statement: Exclude<Statement, { kind: "line" }>,
    state: State,
    place: Place,
  ): Ways {
    const run = this.runs[statement.kind] as (
      one: Statement,
      state: State,
      place: Place,
    ) => Ways;
    return run(statement, state, place);
  }

  private together(all: readonly Ways[]): Ways {
    const ways = waysOut(null);
    all.forEach((one) => take(ways, one));
    ways.out = this.merge(all.map((one) => one.out));
    return ways;
  }

  private readonly runs: {
    readonly [K in Exclude<Statement["kind"], "line">]: (
      statement: Extract<Statement, { kind: K }>,
      state: State,
      place: Place,
    ) => Ways;
  } = {
    leave: ({ label }, state) => leaving(blockLeft(label), state),

    return: (_statement, state) => leaving(RETURN, state),

    throw: (_statement, state) => leaving(THROW, state),

    block: ({ label, body }, state, place) => {
      const ways = this.block(body, state, place);
      ways.out = this.merge([ways.out, ...arriving(ways, blockLeft(label))]);
      return ways;
    },

    either: ({ arms }, state, place) =>
      this.together(arms.map((arm) => this.block(arm, copyOf(state), place))),

    loop: (statement, state, place) => {
      const { body, startsNew } = statement;
      const { writes, captured, loosened } = this.usesOf(statement);
      const since = new Map(
        [...captured].map((name) => [name, this.laterOf(name)]),
      );
      const start = copyOf(state);
      if (letsOthersRun(body)) {
        this.othersRun(start);
      }
      const heads = new Map<string, Point>();
      for (const name of new Set([...writes, ...loosened])) {
        if (startsNew(name)) {
          start.at.delete(name);
          continue;
        }

        const head = this.open();
        heads.set(name, head);
        this.gets(head, start.at.get(name));
        start.at.set(name, head);
        if (loosened.has(name)) {
          this.gets(head, this.looseOf(name));
          start.loosened.add(name);
        }
      }
      const ways = this.block(body, start, {
        ...place,
        loops: [...place.loops, { startsNew, since }],
      });
      heads.forEach((head, name) => this.gets(head, ways.out?.at.get(name)));
      ways.out = null;
      return ways;
    },

    try: (statement, state, place) => this.guarded(statement, state, place),
  };

  private guarded(
    { body, handlers, after, cleanup }: TryStatement,
    state: State,
    place: Place,
  ): Ways {
    const inBody = untouched();
    const main = this.block(body, copyOf(state), { ...place, touched: inBody });
    const caught = this.anywhereIn(state, inBody);
    const inAll = untouched();
    touchAll(inAll, inBody);
    const around: Place = { ...place, touched: inAll };
    const handled = handlers.map((handler) =>
      this.block(handler, copyOf(caught), around),
    );
    const rest =
      main.out === null ? waysOut(null) : this.block(after, main.out, around);
    if (handlers.length > 0) {
      main.exits.delete(THROW);
    }
    const ways = this.together([{ ...main, out: null }, rest, ...handled]);
    touchAll(place.touched, inAll);
    return cleanup === null
      ? ways
      : this.cleanedUp(ways, this.anywhereIn(state, inAll), cleanup, place);
  }

  /** The ways out of a try, each one through its cleanup. The cleanup may leave in a way of its own, and then the way in is forgotten. */
  private cleanedUp(
    ways: Ways,
    entry: State,
    cleanup: readonly Statement[],
    place: Place,
  ): Ways {
    const last = this.block(cleanup, copyOf(entry), place);
    const { out } = last;
    if (out === null) {
      return last;
    }
    const othersMayRun = letsOthersRun(cleanup);
    const through = (from: State): State =>
      this.throughCleanup(from, entry, out, othersMayRun);
    const kept: Ways = {
      out: ways.out === null ? null : through(ways.out),
      exits: last.exits,
    };
    ways.exits.forEach((states, how) =>
      addExits(kept, how, states.map(through)),
    );
    return kept;
  }

  /**
   * One way into a cleanup, after it. A name the cleanup leaves alone
   * keeps what it had on that way, or what a function that ran in the
   * cleanup wrote.
   */
  private throughCleanup(
    from: State,
    entry: State,
    out: State,
    othersMayRun: boolean,
  ): State {
    const after = copyOf(out);
    for (const [name, point] of entry.at) {
      const had = from.at.get(name);
      if (had === undefined || after.at.get(name) !== point) {
        continue;
      }

      // The cleanup may also have made the function that writes the name.
      const mayBeWritten = othersMayRun && out.loosened.has(name);
      after.at.set(name, mayBeWritten ? this.orLoose(name, had) : had);
      if (from.fresh.has(name) && !othersMayRun) {
        after.fresh.add(name);
      }
    }
    return after;
  }

  /** The state somewhere in statements that started with this one. Whatever stopped them there may have run other functions. */
  private anywhereIn(start: State, touched: Touched): State {
    const state = copyOf(start);
    for (const [name, points] of touched.points) {
      const point = this.join([start.at.get(name), ...points]);
      if (point !== undefined) {
        state.at.set(name, point);
      }
      if (state.loosened.has(name)) {
        state.fresh.add(name);
      }
    }
    touched.loosened.forEach((name) => loosen(state, name));
    this.othersRun(state);
    return state;
  }

  // The answer.

  /**
   * Every read with the point behind it, and the joins some read gets to.
   * Joins that lead to each other, as the ones of a loop do, bring the
   * same writes together, so one of them is enough. A join left with one
   * input goes too, and whoever pointed at it points at the input.
   */
  found(): NamePoints {
    const joins = new Map<Point, readonly Point[]>();
    const after = new Map<Point, Point | null>();
    const inputsOf = (point: Point): Iterable<Point> =>
      this.inputs.get(point) ?? [];
    const starts = [...this.reads.values()].filter((one) => one !== null);
    for (const group of groupsLeadingToEachOther(starts, inputsOf)) {
      const [first] = group as [Point];
      if (!this.inputs.has(first)) {
        after.set(first, first);
        continue;
      }

      // An input in the group itself has no entry yet.
      const inputs = new Set(
        group
          .flatMap((point) => [...inputsOf(point)])
          .map((input) => after.get(input) ?? null)
          .filter((one) => one !== null),
      );
      const [only = null] = inputs;
      if (inputs.size > 1) {
        joins.set(first, [...inputs]);
      }
      group.forEach((point) =>
        after.set(point, inputs.size > 1 ? first : only),
      );
    }
    const reads = new Map(
      [...this.reads].map(([key, from]) => [
        key,
        from === null ? null : (after.get(from) ?? null),
      ]),
    );
    return { reads, joins };
  }

  withTests(): Map<string, ReadonlyMap<Point, Passed>> {
    return new Map(
      [...this.reads].map(([key, from]) => [key, this.writesBehind(from)]),
    );
  }

  /** Goes back from a read to every write. Two ways to one point leave it the tests that both have. */
  private writesBehind(from: Point | null): ReadonlyMap<Point, Passed> {
    const found = new Map<Point, Passed>();
    const ways: { to: Point; passed: Passed }[] =
      from === null ? [] : [{ to: from, passed: new Set() }];
    for (const { to, passed } of ways) {
      const known = found.get(to);
      const left = inBoth(known, passed);
      if (left.size === known?.size) {
        continue;
      }
      found.set(to, left);
      const test = this.passed.get(to);
      const before = test === undefined ? left : new Set([...left, test]);
      for (const input of this.inputs.get(to) ?? []) {
        ways.push({ to: input, passed: before });
      }
    }
    return new Map([...found].filter(([point]) => !this.inputs.has(point)));
  }
}

/** Whether the statement is in a function that uses the name without starting a new one. */
const isFromOutside = (name: string, { inside }: Place): boolean =>
  inside !== null && !inside.startsNew(name);

/** What both have, or `more` when there's nothing to compare it with yet. */
const inBoth = (known: Passed | undefined, more: Passed): Passed =>
  known === undefined
    ? more
    : new Set([...known].filter((one) => more.has(one)));

const emptyState = (): State => ({
  at: new Map(),
  loosened: new Set(),
  fresh: new Set(),
});

const copyOf = (state: State): State => ({
  at: new Map(state.at),
  loosened: new Set(state.loosened),
  fresh: new Set(state.fresh),
});

/** Some function that exists from here on writes the name. */
function loosen(state: State, name: string): void {
  state.loosened.add(name);
  state.fresh.add(name);
}

const waysOut = (out: State | null): Ways => ({ out, exits: new Map() });

function leaving(how: string, state: State): Ways {
  return { out: null, exits: new Map([[how, [state]]]) };
}

function addExits(ways: Ways, how: string, states: readonly State[]): void {
  ways.exits.set(how, [...(ways.exits.get(how) ?? []), ...states]);
}

/** Goes on from `ways` with what happened next. */
function take(ways: Ways, next: Ways): void {
  next.exits.forEach((states, how) => addExits(ways, how, states));
  ways.out = next.out;
}

/** The states that leave this way, which go no further than here. */
function arriving(ways: Ways, how: string): State[] {
  const states = ways.exits.get(how) ?? [];
  ways.exits.delete(how);
  return states;
}

const untouched = (): Touched => ({ points: new Map(), loosened: new Set() });

function touch(touched: Touched | null, name: string, point: Point): void {
  if (touched !== null) {
    const points = touched.points.get(name) ?? new Set();
    touched.points.set(name, points.add(point));
  }
}

function touchAll(touched: Touched | null, from: Touched): void {
  for (const [name, points] of from.points) {
    points.forEach((point) => touch(touched, name, point));
  }
  from.loosened.forEach((name) => touched?.loosened.add(name));
}

const noUses = (): Uses => ({
  writes: new Set(),
  captured: new Set(),
  loosened: new Set(),
});

function addUses(uses: Uses, more: Uses): void {
  more.writes.forEach((name) => uses.writes.add(name));
  more.captured.forEach((name) => uses.captured.add(name));
  more.loosened.forEach((name) => uses.loosened.add(name));
}

function addReads(names: Set<string>, statement: Statement): void {
  if (statement.kind === "line" && statement.line.kind === "read") {
    names.add(statement.line.name);
  }
  partsOf(statement).forEach((part) =>
    part.forEach((one) => addReads(names, one)),
  );
}
