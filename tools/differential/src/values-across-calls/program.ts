/**
 * Small programs of several functions that share names and objects, as a
 * tree that each language writes in its own way.
 *
 * Every program sends a few requests, and what matters is which path each
 * of them has when the program runs. A path is written as `{ kind: "path" }`
 * without its text: the writer gives the first one "/a", the next one "/b",
 * so a path that arrives at a request says which line wrote it.
 *
 * `isWellFormed` is the one place that says what a program may look like.
 * The generator asks it before it hands a program out, and the shrinker
 * after every cut.
 */

/** A request's path. */
export type Text =
  | { readonly kind: "path" }
  | { readonly kind: "name"; readonly name: string }
  | { readonly kind: "field"; readonly of: Thing }
  | { readonly kind: "result"; readonly call: Call }
  | { readonly kind: "longer"; readonly text: Text }
  | { readonly kind: "either"; readonly one: Text; readonly other: Text };

/** An object with a path in its `url`. */
export type Thing =
  | { readonly kind: "object"; readonly url: Text }
  /** A new object with the same path. */
  | { readonly kind: "copy"; readonly of: Thing }
  | { readonly kind: "name"; readonly name: string }
  | { readonly kind: "result"; readonly call: Call };

export type Job = { readonly kind: "job"; readonly body: readonly Statement[] };

export type Argument =
  | { readonly for: "text"; readonly value: Text }
  | { readonly for: "thing"; readonly value: Thing }
  | { readonly for: "job"; readonly value: Job };

export interface Call {
  readonly to: string;
  readonly args: readonly Argument[];
  /** Only an async function can be started without waiting for it. */
  readonly waits: boolean;
}

export type Test =
  | { readonly kind: "flag" }
  /** The object in this name hasn't been made yet. */
  | { readonly kind: "unset"; readonly name: string };

/** Who keeps a stored function: the program's own list, a timer, or a library. */
export type Keeper = "list" | "timer" | "library";

export type Value =
  | { readonly for: "text"; readonly value: Text }
  | { readonly for: "thing"; readonly value: Thing };

export type Statement =
  | { readonly kind: "declare"; readonly name: string; readonly value: Value }
  | { readonly kind: "write"; readonly name: string; readonly value: Value }
  | {
      readonly kind: "writeField";
      readonly of: string;
      readonly url: Text;
    }
  | { readonly kind: "send"; readonly path: Text }
  | { readonly kind: "call"; readonly call: Call }
  | { readonly kind: "runJob"; readonly name: string }
  | {
      readonly kind: "branch";
      readonly test: Test;
      readonly body: readonly Statement[];
      readonly otherwise: readonly Statement[];
    }
  | { readonly kind: "loop"; readonly body: readonly Statement[] }
  | {
      readonly kind: "guard";
      readonly body: readonly Statement[];
      readonly caught: readonly Statement[];
    }
  | { readonly kind: "fail" }
  /** A library call that fails now and then, and may run what the library keeps. */
  | { readonly kind: "check" }
  | { readonly kind: "wait" }
  | { readonly kind: "return"; readonly value: Value }
  | { readonly kind: "define"; readonly made: Func }
  | {
      readonly kind: "store";
      readonly keeper: Keeper;
      readonly body: readonly Statement[];
    }
  | { readonly kind: "runStored" }
  /** Gives an object to a library, which may write to it now or later. */
  | { readonly kind: "handOver"; readonly name: string };

export interface Param {
  readonly name: string;
  readonly for: "text" | "thing" | "job";
  /** Has a path of its own for a call that leaves it out. */
  readonly hasDefault: boolean;
}

export interface Func {
  readonly name: string;
  readonly isAsync: boolean;
  readonly params: readonly Param[];
  readonly gives: "text" | "thing" | null;
  readonly body: readonly Statement[];
}

export interface Outer {
  readonly name: string;
  readonly for: "text" | "thing";
  /** Null for an object that is made later. */
  readonly starts: Value | null;
}

export interface Program {
  readonly outer: readonly Outer[];
  readonly functions: readonly Func[];
  readonly main: Func;
  /** Whether the shared names are variables of a file or fields of a class. */
  readonly style: "module" | "class";
  /** The shared names and the functions have a file of their own, and `main` can only call them. */
  readonly isSplit: boolean;
  /** The file runs `main` once by itself. Otherwise anybody may call it, and more than once. */
  readonly startsItself: boolean;
}

/** The blocks of statements directly inside a statement. */
export function blocksOf(
  statement: Statement,
): readonly (readonly Statement[])[] {
  if (statement.kind === "branch") {
    return [statement.body, statement.otherwise];
  }

  if (statement.kind === "guard") {
    return [statement.body, statement.caught];
  }

  if (statement.kind === "loop" || statement.kind === "store") {
    return [statement.body];
  }

  return [];
}

interface Known {
  readonly names: ReadonlyMap<string, "text" | "thing" | "job">;
  readonly functions: ReadonlyMap<string, Func>;
}

interface Place {
  known: Known;
  readonly inside: string;
  readonly isAsync: boolean;
  readonly gives: Func["gives"];
  /** Behind a `flag()` that has to be true. In the end it's always false. */
  readonly mayStop: boolean;
}

/** What a stored function does counts for whoever runs the stored ones. */
const STORED = "(stored)";

class Checker {
  isFine = true;
  /** Which functions a function runs without a test that can stop it. */
  readonly runs = new Map<string, Set<string>>();

  private refuse(): void {
    this.isFine = false;
  }

  private ran(place: Place, callee: string): void {
    if (place.mayStop) {
      return;
    }

    const callees = this.runs.get(place.inside) ?? new Set();
    this.runs.set(place.inside, callees);
    callees.add(callee);
  }

  function(func: Func, known: Known): void {
    const names = new Map(known.names);
    func.params.forEach((param) => names.set(param.name, param.for));
    this.block(func.body, {
      known: { ...known, names },
      inside: func.name,
      isAsync: func.isAsync,
      gives: func.gives,
      mayStop: false,
    });
    const last = func.body.at(-1);
    if (func.gives !== null && last?.kind !== "return") {
      this.refuse();
    }
  }

  private job(body: readonly Statement[], place: Place, inside: string): void {
    this.block(body, { ...place, inside, isAsync: false, gives: null });
  }

  block(statements: readonly Statement[], around: Place): void {
    const place = { ...around };
    statements.forEach((statement, i) => {
      // Nothing runs after a `return` or a failure in the same block.
      const ends = statement.kind === "return" || statement.kind === "fail";
      if (ends && i < statements.length - 1) {
        this.refuse();
      }

      const check = CHECKS[statement.kind] as (
        checker: Checker,
        one: Statement,
        place: Place,
      ) => void;
      check(this, statement, place);
    });
  }

  known(place: Place, name: string, wanted: "text" | "thing" | "job"): void {
    if (place.known.names.get(name) !== wanted) {
      this.refuse();
    }
  }

  value({ for: kind, value }: Value, place: Place): void {
    if (kind === "text") {
      this.text(value, place);
    } else {
      this.thing(value, place);
    }
  }

  text(text: Text, place: Place): void {
    if (text.kind === "name") {
      this.known(place, text.name, "text");
    } else if (text.kind === "field") {
      this.thing(text.of, place);
    } else if (text.kind === "result") {
      this.result(text.call, "text", place);
    } else if (text.kind === "longer") {
      this.text(text.text, place);
    } else if (text.kind === "either") {
      this.text(text.one, { ...place, mayStop: true });
      this.text(text.other, place);
    }
  }

  thing(thing: Thing, place: Place): void {
    if (thing.kind === "name") {
      this.known(place, thing.name, "thing");
    } else if (thing.kind === "object") {
      this.text(thing.url, place);
    } else if (thing.kind === "copy") {
      this.thing(thing.of, place);
    } else {
      this.result(thing.call, "thing", place);
    }
  }

  private result(call: Call, wanted: "text" | "thing", place: Place): void {
    const callee = place.known.functions.get(call.to);
    if (callee?.gives !== wanted || (callee.isAsync && !call.waits)) {
      this.refuse();
    }

    this.call(call, place);
  }

  call({ to, args, waits }: Call, place: Place): void {
    const callee = place.known.functions.get(to);
    if (callee === undefined || (callee.isAsync && waits && !place.isAsync)) {
      this.refuse();
      return;
    }

    this.ran(place, to);
    callee.params.forEach((param, i) => {
      const arg = args[i];
      if (arg === undefined ? !param.hasDefault : arg.for !== param.for) {
        this.refuse();
      }
    });
    if (args.length > callee.params.length) {
      this.refuse();
    }

    for (const arg of args) {
      if (arg.for === "job") {
        this.job(arg.value.body, place, place.inside);
      } else {
        this.value(arg, place);
      }
    }
  }

  stored(body: readonly Statement[], place: Place): void {
    this.job(body, place, place.inside);
    this.job(body, place, STORED);
  }

  runsStored(place: Place): void {
    this.ran(place, STORED);
  }

  wants(isTrue: boolean): void {
    if (!isTrue) {
      this.refuse();
    }
  }

  /** Whether some function always ends up in itself again. */
  goesRound(): boolean {
    const done = new Set<string>();
    const open = new Set<string>();
    const visit = (name: string): boolean => {
      if (open.has(name)) {
        return true;
      }

      if (done.has(name)) {
        return false;
      }

      open.add(name);
      const round = [...(this.runs.get(name) ?? [])].some(visit);
      open.delete(name);
      done.add(name);
      return round;
    };
    return [...this.runs.keys()].some(visit);
  }
}

type Checks = {
  readonly [K in Statement["kind"]]: (
    checker: Checker,
    statement: Extract<Statement, { kind: K }>,
    place: Place,
  ) => void;
};

/** A name or function that a statement adds is known to the rest of its block. */
const withName = (
  { known }: Place,
  name: string,
  kind: "text" | "thing",
): Known => ({ ...known, names: new Map(known.names).set(name, kind) });

const CHECKS: Checks = {
  declare: (checker, { name, value }, place) => {
    checker.value(value, place);
    checker.wants(!place.known.names.has(name));
    place.known = withName(place, name, value.for);
  },
  write: (checker, { name, value }, place) => {
    checker.value(value, place);
    checker.known(place, name, value.for);
  },
  writeField: (checker, { of, url }, place) => {
    checker.known(place, of, "thing");
    checker.text(url, place);
  },
  send: (checker, { path }, place) => checker.text(path, place),
  call: (checker, { call }, place) => checker.call(call, place),
  runJob: (checker, { name }, place) => checker.known(place, name, "job"),
  branch: (checker, { test, body, otherwise }, place) => {
    if (test.kind === "unset") {
      checker.known(place, test.name, "thing");
    }

    const inner = { ...place, mayStop: place.mayStop || test.kind === "flag" };
    checker.wants(body.length > 0);
    checker.block(body, inner);
    checker.block(otherwise, place);
  },
  loop: (checker, { body }, place) => {
    checker.wants(body.length > 0);
    checker.block(body, { ...place, mayStop: true });
  },
  guard: (checker, { body, caught }, place) => {
    checker.wants(body.length > 0);
    checker.block(body, place);
    checker.block(caught, place);
  },
  fail: () => undefined,
  check: () => undefined,
  wait: (checker, _statement, place) => checker.wants(place.isAsync),
  return: (checker, { value }, place) => {
    checker.wants(place.gives === value.for);
    checker.value(value, place);
  },
  define: (checker, { made }, place) => {
    checker.wants(!place.known.functions.has(made.name));
    checker.wants(made.body.length > 0);
    const functions = new Map(place.known.functions).set(made.name, made);
    checker.function(made, { ...place.known, functions });
    place.known = { ...place.known, functions };
  },
  store: (checker, { body }, place) => {
    checker.wants(body.length > 0);
    checker.stored(body, place);
  },
  runStored: (checker, _statement, place) => checker.runsStored(place),
  handOver: (checker, { name }, place) => checker.known(place, name, "thing"),
};

/** Whether the names a program uses are there, and every round of calls can end. */
export function isWellFormed(program: Program): boolean {
  const checker = new Checker();
  const nothing: Known = { names: new Map(), functions: new Map() };
  const top: Place = {
    known: nothing,
    inside: "(top)",
    isAsync: false,
    gives: null,
    mayStop: false,
  };
  for (const { starts } of program.outer) {
    if (starts !== null) {
      checker.value(starts, top);
    }
  }
  const functions = new Map(program.functions.map((one) => [one.name, one]));
  const names = new Map(program.outer.map((one) => [one.name, one.for]));
  for (const func of program.functions) {
    checker.wants(func.body.length > 0);
    checker.function(func, { names, functions });
  }
  checker.function(program.main, {
    names: program.isSplit ? new Map() : names,
    functions,
  });
  return checker.isFine && !checker.goesRound();
}
