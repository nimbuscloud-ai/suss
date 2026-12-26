/**
 * Every time a place in a file runs, as far as the file says, with what the
 * names around it are then. In
 *
 *     for (const file of fs.readdirSync(routes)) {
 *       app.use(require(path.join(routes, file)));
 *     }
 *
 * the call runs once for each file, and `file` is that file's name in it. A
 * function this file calls runs once for each call, and again for each time
 * it calls itself. A condition that comes out false for one of those times
 * leaves it out. The language says what a loop, a condition and a call are.
 */

import { sameValue } from "./lattice.js";
import { constant, force, hole, literalOf } from "./value.js";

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
  /** Whether the function makes the call itself. */
  readonly isOwn: boolean;
}

/** One of the names a declaration sets, and the keys that lead to its part of the value. */
export interface NameSet<N> {
  readonly name: N;
  readonly path: readonly string[];
}

/** A condition that has to come out this way for the program to get somewhere. */
export interface ConditionFor<N> {
  readonly condition: N;
  readonly comesOut: boolean;
}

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

/** Past this, a function that calls itself is taken for one that nothing calls. */
const MOST_TIMES = 5000;

const unread = hole("value");

type Times<N> = readonly GivenValues<N>[];

/** What a scope gives the names it declares, by the declaration. */
type Bound<N> = readonly (readonly [declared: N, value: Value])[];

export class TimesRun<N> {
  private readonly known = new Map<unknown, Times<N>>();
  private readonly readsByName = new Map<unknown, readonly N[]>();

  constructor(
    private readonly scopes: ScopesOf<N>,
    private readonly read: (node: N, given: GivenValues<N>) => Value,
    private readonly truthiness: Truthiness,
  ) {}

  /** Each time the node may run. */
  of(node: N): Times<N> {
    return this.within(node, new Map());
  }

  /** Each time the body of a loop or a function runs. */
  ofBody(scope: N): Times<N> {
    return this.bodyOf(scope, new Map());
  }

  private within(node: N, entered: ReadonlyMap<unknown, Times<N>>): Times<N> {
    const scope = this.scopes.around(node);
    if (scope === null) {
      return [new Map()];
    }

    const conditions = this.scopes.conditionsBefore(node, scope);
    // A condition suss can't read leaves the time in, since the node may run then.
    return this.bodyOf(scope, entered).filter((given) =>
      conditions.every(
        ({ condition, comesOut }) =>
          this.truthiness(this.read(condition, given)) !== !comesOut,
      ),
    );
  }

  /** `entered` has the functions being followed, with the times that count for now. */
  private bodyOf(scope: N, entered: ReadonlyMap<unknown, Times<N>>): Times<N> {
    const id = this.scopes.idOf(scope);
    const known =
      entered.get(id) ?? (entered.size === 0 ? this.known.get(id) : undefined);
    if (known !== undefined) {
      return known;
    }

    const times = this.within(scope, entered).flatMap((given) =>
      this.boundBy(scope, given, entered).map((bound) =>
        this.withBound(scope, given, bound),
      ),
    );
    if (entered.size === 0) {
      this.known.set(id, times);
    }
    return times;
  }

  private boundBy(
    scope: N,
    given: GivenValues<N>,
    entered: ReadonlyMap<unknown, Times<N>>,
  ): readonly Bound<N>[] {
    const names = this.scopes.namesGiven(scope);
    if (names.kind === "nothing") {
      return [[]];
    }

    if (names.kind === "value") {
      return [[[names.name, this.read(names.value, given)]]];
    }

    if (names.kind === "calls") {
      return this.boundByCalls(scope, names, given, entered);
    }

    const { element, position } = names;
    // One unread element stands in for a list suss can't read.
    const items = itemsOf(this.read(names.over, given)) ?? [unread];
    return items.map((item, at) => [
      ...(element === null ? [] : [[element, item] as const]),
      ...(position === undefined ? [] : [[position, constant(at)] as const]),
    ]);
  }

  /** What each call passes the function, with the calls it makes to itself. */
  private boundByCalls(
    fn: N,
    { parameters, calls }: Extract<NamesGiven<N>, { kind: "calls" }>,
    around: GivenValues<N>,
    entered: ReadonlyMap<unknown, Times<N>>,
  ): readonly Bound<N>[] {
    const passedAt = (
      call: CallInFile<N>,
      times: ReadonlyMap<unknown, Times<N>>,
    ): Bound<N>[] =>
      this.within(call.at, times).map((given) =>
        parameters.map((parameter, at) => {
          const passed = call.passes[at] ?? null;
          return [
            parameter,
            passed === null ? constant(undefined) : this.read(passed, given),
          ];
        }),
      );

    const found = new DistinctCalls<N>();
    let next = calls
      .filter((call) => !call.isOwn)
      .flatMap((call) => passedAt(call, entered));
    while (next.length > 0) {
      const fresh = next.filter((bound) => found.add(bound));
      if (found.all.length > MOST_TIMES) {
        return [[]];
      }

      const times = fresh.map((bound) => this.withBound(fn, around, bound));
      const inFn = new Map(entered).set(this.scopes.idOf(fn), times);
      next = calls
        .filter((call) => call.isOwn)
        .flatMap((call) => passedAt(call, inFn));
    }
    return found.all.length === 0 ? [[]] : found.all;
  }

  /** The same values, with the names a scope declares set in every place that reads them. */
  private withBound(
    scope: N,
    given: GivenValues<N>,
    bound: Bound<N>,
  ): GivenValues<N> {
    if (bound.length === 0) {
      return given;
    }

    const all = new Map(given);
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
    part = item?.value ?? unread;
  }
  return part;
}

/** The calls that pass different values, so that a function that calls itself comes to an end. */
class DistinctCalls<N> {
  readonly all: Bound<N>[] = [];
  private readonly byTexts = new Map<string, Bound<N>[]>();

  /** False when an earlier call passed the same. */
  add(bound: Bound<N>): boolean {
    const texts = JSON.stringify(bound.map(([, value]) => literalOf(value)));
    const alike = this.byTexts.get(texts) ?? [];
    const isNew = !alike.some((other) =>
      other.every(([, value], at) =>
        sameValue(value, bound[at]?.[1] ?? unread),
      ),
    );
    if (isNew) {
      this.byTexts.set(texts, [...alike, bound]);
      this.all.push(bound);
    }
    return isNew;
  }
}
