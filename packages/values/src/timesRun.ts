/**
 * Every time a place in a file runs, as far as the file says, with what the
 * names around it are then. In
 *
 *     for (const file of fs.readdirSync(routes)) {
 *       app.use(require(path.join(routes, file)));
 *     }
 *
 * the call runs once for each file, and `file` is that file's name in it. A
 * function this file calls runs once for each call. It may lead back to
 * itself, alone or through others, and then runs again for what it passes on.
 * A condition that comes out false for one of those times leaves it out. The
 * language says what a loop, a condition and a call are.
 */

import { sameValue } from "./lattice.js";
import { constant, constantOf, force, hole, literalOf } from "./value.js";

import type { Truthiness } from "./truthiness.js";
import type { Value } from "./value.js";

/** The value of each expression and declaration that a loop or a call decides, for one time. */
export type GivenValues<N> = ReadonlyMap<N, Value>;

/** What gives the names of a loop or a function their values. */
export type NamesGiven<N> =
  /** One element of a list each time, and its position when a name takes that. */
  | {
      readonly kind: "each";
      readonly over: N;
      readonly element: N | null;
      readonly position?: N;
    }
  /** One value, as a callback of `then` gets. */
  | { readonly kind: "value"; readonly name: N; readonly value: N }
  /** What each call in the file passes, by parameter. */
  | {
      readonly kind: "calls";
      readonly parameters: readonly N[];
      readonly calls: readonly CallInFile<N>[];
    }
  | { readonly kind: "nothing" };

export interface CallInFile<N> {
  readonly at: N;
  /** What the call or a default gives each parameter, in the order of the parameters. */
  readonly passes: readonly (N | null)[];
}

/** One of the names a declaration sets, and the keys that lead to its part of the value. */
export interface NameSet<N> {
  readonly name: N;
  readonly path: readonly string[];
}

/** What has to hold for the program to get somewhere. */
export type ConditionFor<N> =
  /** A condition that comes out this way. */
  | { readonly condition: N; readonly comesOut: boolean }
  /** At least one of these doesn't hold, as for what comes after `if (a) { if (b) return; }`. */
  | { readonly notAll: readonly ConditionFor<N>[] };

/** What a language says about the loops and the functions around a place. */
export interface ScopesOf<N> {
  /** The nearest loop or function whose body has the node in it, or null in the file's own body. */
  around(node: N): N | null;
  namesGiven(scope: N): NamesGiven<N>;
  /** The conditions between the start of the scope's body and the node. */
  conditionsBefore(node: N, scope: N): readonly ConditionFor<N>[];
  /** Each name a loop variable or a parameter sets, more than one when it takes the value apart. */
  namesSetBy(declared: N): readonly NameSet<N>[];
  /** Every place in the scope that reads the name. */
  readsOf(name: N, scope: N): readonly N[];
  /** One key per node, as `Lowering.idOf` gives. */
  idOf(node: N): unknown;
}

/** How often a function may pass something new back to itself. A folder tree is never this deep, and a name that gets longer every time never ends. */
const MOST_ROUNDS = 100;

/** The most values suss reads for one question. Calls that multiply every round get here before `MOST_ROUNDS`. */
const MOST_READS = 10_000;

/** Past this, suss takes a body to run once, with nothing known. Loops inside each other multiply. */
const MOST_TIMES = 20_000;

/** The same for a place that this many functions and loops lead to, one through the other. */
const MOST_NESTED = 200;

const unread = hole("value");

type Times<N> = readonly GivenValues<N>[];

/** What a scope gives the names it declares, by the declaration. */
type Bound<N> = readonly (readonly [declared: N, value: Value])[];

/**
 * One round over the scopes around a place. Where a scope leads back to
 * itself, the times that the round before found stand in for its own.
 */
class Round<N> {
  readonly times = new Map<unknown, Times<N>>();
  /** How many different calls each function got, the innermost caller first. */
  readonly calls = new Map<unknown, number>();
  /** The scopes this is in the middle of. */
  readonly open = new Set<unknown>();
  private readonly number: number;
  private reads: number;
  private leadsBack = false;

  constructor(private readonly before?: Round<N>) {
    this.number = (before?.number ?? 0) + 1;
    this.reads = before?.reads ?? 0;
  }

  timesBefore(id: unknown): Times<N> {
    this.leadsBack = true;
    return this.before?.times.get(id) ?? [];
  }

  /** Whether there is room for one more read, which this then counts. */
  mayRead(): boolean {
    this.reads += 1;
    return this.reads <= MOST_READS;
  }

  isLast(): boolean {
    return this.number >= MOST_ROUNDS || this.reads >= MOST_READS;
  }

  countCalls(id: unknown, count: number): void {
    this.calls.set(id, (this.calls.get(id) ?? 0) + count);
  }

  /** The functions that got more calls than in the round before, which only matters once something led back. */
  growing(): unknown[] {
    return this.leadsBack
      ? [...this.calls.keys()].filter(
          (id) => this.calls.get(id) !== (this.before?.calls.get(id) ?? 0),
        )
      : [];
  }

  /** The first function that has calls in the file, and none that runs. */
  neverCalled(): unknown[] {
    return [...this.calls]
      .filter(([, count]) => count === 0)
      .map(([id]) => id)
      .slice(0, 1);
  }
}

export class TimesRun<N> {
  private readonly known = new Map<unknown, Times<N>>();
  private readonly readsByName = new Map<unknown, readonly N[]>();
  /** Functions whose calls don't say what they get. These run once, with their names unread. */
  private readonly withoutCalls = new Set<unknown>();
  /** The one time that code outside every loop and function runs. */
  private readonly once: GivenValues<N> = new Map();
  /** What suss read in each time, so that another round costs no reads. */
  private readonly values = new WeakMap<GivenValues<N>, Map<unknown, Value>>();
  private readonly inside = new WeakMap<
    GivenValues<N>,
    Map<unknown, TimesByNames<N>>
  >();

  constructor(
    private readonly scopes: ScopesOf<N>,
    private readonly read: (node: N, given: GivenValues<N>) => Value,
    private readonly truthiness: Truthiness,
  ) {}

  /** Each time the node may run. */
  of(node: N): Times<N> {
    return this.settled((round) => this.within(node, round));
  }

  /** Each time the body of a loop or a function runs. */
  ofBody(scope: N): Times<N> {
    return this.settled((round) => this.bodyOf(scope, round));
  }

  /** Goes over it again until no function gets a call it didn't have, which without recursion is once. */
  private settled(timesIn: (round: Round<N>) => Times<N>): Times<N> {
    let round = new Round<N>();
    let times = timesIn(round);
    while (round.growing().length > 0 || round.neverCalled().length > 0) {
      const growing = round.growing();
      if (growing.length > 0 && !round.isLast()) {
        round = new Round(round);
      } else {
        for (const id of growing.length > 0 ? growing : round.neverCalled()) {
          this.withoutCalls.add(id);
        }
        round = new Round();
      }
      times = timesIn(round);
    }

    for (const [id, found] of round.times) {
      this.known.set(id, found);
    }
    return times;
  }

  private within(node: N, round: Round<N>): Times<N> {
    const scope = this.scopes.around(node);
    if (scope === null) {
      return [this.once];
    }

    const conditions = this.scopes.conditionsBefore(node, scope);
    // A condition suss can't read leaves the time in, since the node may run then.
    return this.bodyOf(scope, round).filter((time) =>
      conditions.every((one) => this.holds(one, time, round) !== false),
    );
  }

  /** Whether a condition holds in one time, or null when suss can't tell. */
  private holds(
    one: ConditionFor<N>,
    time: GivenValues<N>,
    round: Round<N>,
  ): boolean | null {
    if ("notAll" in one) {
      const each = one.notAll.map((inner) => this.holds(inner, time, round));
      return each.includes(false) || (each.includes(null) ? null : false);
    }

    const isTrue = this.truthiness(this.valueAt(one.condition, time, round));
    return isTrue === null ? null : isTrue === one.comesOut;
  }

  private bodyOf(scope: N, round: Round<N>): Times<N> {
    const id = this.scopes.idOf(scope);
    const known = this.known.get(id) ?? round.times.get(id);
    if (known !== undefined) {
      return known;
    }

    if (round.open.has(id)) {
      return round.timesBefore(id);
    }

    if (round.open.size >= MOST_NESTED) {
      return [this.once];
    }

    round.open.add(id);
    const times = this.timesOfBody(scope, round);
    round.open.delete(id);
    round.times.set(id, times);
    return times;
  }

  private timesOfBody(scope: N, round: Round<N>): Times<N> {
    const times: GivenValues<N>[] = [];
    for (const around of this.within(scope, round)) {
      const inside = this.timesIn(scope, around, round);
      if (times.length + inside.length > MOST_TIMES) {
        return [this.once];
      }
      times.push(...inside);
    }
    return times;
  }

  /** The times a scope's body runs in one time of the scope around it. */
  private timesIn(scope: N, around: GivenValues<N>, round: Round<N>): Times<N> {
    const names = this.scopes.namesGiven(scope);
    if (names.kind === "nothing") {
      return [around];
    }

    if (names.kind === "value") {
      const value = this.valueAt(names.value, around, round);
      return [this.timeWith(scope, around, [[names.name, value]])];
    }

    if (names.kind === "calls") {
      return this.timesCalled(scope, names, around, round);
    }

    const { element, position } = names;
    // One unread element stands in for a list suss can't read.
    const items = itemsOf(this.valueAt(names.over, around, round)) ?? [unread];
    return items.map((item, at) =>
      this.timeWith(scope, around, [
        ...(element === null ? [] : [[element, item] as const]),
        ...(position === undefined ? [] : [[position, constant(at)] as const]),
      ]),
    );
  }

  /** One time for each call, and one for all the calls that pass the same. */
  private timesCalled(
    fn: N,
    { parameters, calls }: Extract<NamesGiven<N>, { kind: "calls" }>,
    around: GivenValues<N>,
    round: Round<N>,
  ): Times<N> {
    const id = this.scopes.idOf(fn);
    if (calls.length === 0 || this.withoutCalls.has(id)) {
      return [around];
    }

    const times = new Set<GivenValues<N>>();
    for (const { at, passes } of calls) {
      for (const time of this.within(at, round)) {
        if (mayBeSameTime(time, around)) {
          const bound = parameters.map((parameter, position) => {
            const passed = passes[position] ?? null;
            const value =
              passed === null
                ? constant(undefined)
                : this.valueAt(passed, time, round);
            return [parameter, value] as const;
          });
          times.add(this.timeWith(fn, around, bound));
        }
      }
    }
    round.countCalls(id, times.size);
    return [...times];
  }

  /** Past the most reads a question gets, every value it hasn't read yet comes out unread. */
  private valueAt(node: N, time: GivenValues<N>, round: Round<N>): Value {
    const id = this.scopes.idOf(node);
    const values = this.values.get(time) ?? new Map<unknown, Value>();
    this.values.set(time, values);
    const known = values.get(id);
    if (known !== undefined) {
      return known;
    }

    if (!round.mayRead()) {
      return unread;
    }

    const value = this.read(node, time);
    values.set(id, value);
    return value;
  }

  /** The time a scope runs with these values, the same one whenever suss gets to it again. */
  private timeWith(
    scope: N,
    around: GivenValues<N>,
    bound: Bound<N>,
  ): GivenValues<N> {
    if (bound.length === 0) {
      return around;
    }

    const id = this.scopes.idOf(scope);
    const scopes =
      this.inside.get(around) ?? new Map<unknown, TimesByNames<N>>();
    this.inside.set(around, scopes);
    const times = scopes.get(id) ?? new TimesByNames<N>();
    scopes.set(id, times);
    return times.with(bound, () => this.withBound(scope, around, bound));
  }

  /** The same values, with the names a scope declares set in every place that reads them. */
  private withBound(
    scope: N,
    around: GivenValues<N>,
    bound: Bound<N>,
  ): GivenValues<N> {
    const all = new Map(around);
    for (const [declared, value] of bound) {
      all.set(declared, value);
      for (const { name, path } of this.scopes.namesSetBy(declared)) {
        const part = partOf(value, path);
        all.set(name, part);
        for (const read of this.readsOf(name, scope)) {
          all.set(read, part);
        }
      }
    }
    return all;
  }

  private readsOf(name: N, scope: N): readonly N[] {
    const id = this.scopes.idOf(name);
    const reads = this.readsByName.get(id) ?? this.scopes.readsOf(name, scope);
    this.readsByName.set(id, reads);
    return reads;
  }
}

/**
 * Whether a call and the function it calls may run in the same time of the
 * loop around both. A function written in a loop over `v1` and `v2` doesn't
 * get the calls for `v2` while its own names are those of `v1`.
 */
function mayBeSameTime<N>(
  atCall: GivenValues<N>,
  around: GivenValues<N>,
): boolean {
  for (const [node, value] of around) {
    const there = atCall.get(node);
    if (there !== undefined && !sameValue(there, value)) {
      return false;
    }
  }
  return true;
}

/** Every item of a list whose length is settled, or null for any other value. */
export function itemsOf(value: Value): readonly Value[] | null {
  const content = force(value);
  return content.kind === "sequence" &&
    content.items.every((item) => item.presence === "one")
    ? content.items.map((item) => item.value)
    : null;
}

function partOf(value: Value, path: readonly string[]): Value {
  let part = value;
  for (const key of path) {
    const whole = force(part);
    const item =
      whole.kind === "record"
        ? whole.fields.get(key)
        : whole.kind === "sequence"
          ? whole.items[Number(key)]
          : undefined;
    part = item?.presence === "one" ? item.value : unread;
  }
  return part;
}

/** The times of one scope, by the values its names have then. */
class TimesByNames<N> {
  private readonly byOutline = new Map<
    string,
    { readonly bound: Bound<N>; readonly time: GivenValues<N> }[]
  >();

  with(bound: Bound<N>, make: () => GivenValues<N>): GivenValues<N> {
    const outline = JSON.stringify(bound.map(([, value]) => outlineOf(value)));
    const alike = this.byOutline.get(outline) ?? [];
    this.byOutline.set(outline, alike);
    const known = alike.find((one) =>
      one.bound.every(([, value], at) =>
        sameValue(value, bound[at]?.[1] ?? unread),
      ),
    );
    if (known !== undefined) {
      return known.time;
    }

    const time = make();
    alike.push({ bound, time });
    return time;
  }
}

/** A quick way to tell most values apart, such as the entries of a folder by their names. */
function outlineOf(value: Value): unknown {
  const content = force(value);
  return content.kind === "record"
    ? [...content.fields].map(([key, item]) => [key, literalOf(item.value)])
    : (literalOf(content) ?? constantOf(content) ?? content.kind);
}
