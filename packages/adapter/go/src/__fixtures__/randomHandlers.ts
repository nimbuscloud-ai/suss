/**
 * Random net/http handlers, for checking that the response reader never
 * gives a status as certain when a run of the handler sends another one.
 *
 * Each piece of a program has its Go text and a function that does what
 * the text does, so the two can't differ. `outcomesOf` runs a program
 * once for each value of `n` and each way the library calls in it can go,
 * and notes how every test came out. The programs parse as Go and wouldn't
 * all compile, since Go rejects a name nothing uses.
 */

import {
  giversFrom,
  RESULTS_PRELUDE,
  resultTestedIn,
} from "./randomResults.js";

import type { Giver } from "./randomResults.js";

/** Draws a whole number from 0 up to `sides`. */
export type Dice = (sides: number) => number;

export function diceFrom(start: number): Dice {
  let seed = start;
  return (sides) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32) * sides);
  };
}

/** A variable, which a pointer and a function literal share with the code that declared it. */
interface Cell {
  value: unknown;
}

export interface Writer {
  header(status: number): void;
  body(): void;
  /** Null for a wrapper, which has none of the optional interfaces. */
  readonly flush: (() => void) | null;
}

interface Struct {
  w: Cell;
  status: Cell;
}

/** One run of the handler. */
export interface World {
  readonly program: Program;
  /** What the function that runs has as its `n`. */
  n: number;
  /** Whether the library calls do the most they could, or nothing. */
  readonly libraryActs: boolean;
  sent: number | null;
  hijacked: boolean;
  /** How each test came out, by its text. */
  readonly asked: Map<string, Set<boolean>>;
  steps: number;
  /** How many functions are running, one inside the other. */
  calls: number;
  /** Whether a panic is on its way up through the deferred calls. */
  panicking: boolean;
  /** The struct the package variable `saved` points to. */
  saved: Struct | null;
  /** How many statements a goroutine waits for its turn, or null for one that never gets it. */
  readonly turn: number | null;
  /** The goroutines still waiting, and the step each one runs after. */
  readonly waiting: { readonly after: number; readonly run: () => void }[];
  /** An encoder whose error the program tests can fail before it writes anything, or after. */
  readonly encoders: "send" | "fail at once" | "fail late";
}

/** A function being run: its variables, and the calls it deferred. */
export interface Env {
  readonly world: World;
  readonly names: Map<string, Cell>;
  readonly around: Env | null;
  readonly deferred: (() => void)[];
}

/** A run that Go would stop with a crash, or that goes on too long to follow. */
class Abandoned extends Error {}

/** A `panic` the program wrote, which a deferred call can recover from. */
class Panicked extends Error {}

/** What a function gives back: a test's answer, or an error, which is the status the framework sends for it. */
type Returned = boolean | number | null;

type Completion =
  | "next"
  | "break"
  | "continue"
  | "goto"
  | { returns: Returned };

export interface Expression<Value> {
  readonly text: string;
  readonly run: (env: Env) => Value;
}

export interface Statement {
  readonly text: string;
  readonly run: (env: Env) => Completion;
  /** The same statement with less in it. */
  readonly smaller: () => Statement[];
}

/** A handler, and the helpers it and they can call. */
export interface Program {
  readonly helpers: readonly Statement[];
  readonly handler: Statement;
  readonly adds: Adds;
  /** Whether a name that has a builder is given another one. */
  readonly rewritesBuilder: boolean;
  readonly givers: readonly Giver[];
  /** How many values of `n` to run it with, counting from 0. */
  readonly inputs: number;
  /** Whether the handler is what a function returns that is handed the next handler. */
  readonly isMiddleware?: boolean;
}

/**
 * What is added to the program a seed gives, which is otherwise the same
 * each time. The writer can be passed on as a `context.Context`, as a
 * router's own context often is: to functions that leave it alone, to any
 * function, or to the services in the handler's receiver. Or the builder's
 * other fields can be used, or the forms in `WRAPS` and `FAILS`, or the
 * handler returns an error that its framework responds with.
 */
export type Adds =
  | "nothing"
  | "contexts left alone"
  | "contexts for anything"
  | "services in the receiver"
  | "any service in the receiver"
  | "other fields"
  | "wrappers and failures"
  | "errors it returns"
  | "results of helpers";

/** The names a statement can use, by what they are. */
export interface Names {
  readonly dice: Dice;
  readonly fresh: () => string;
  /** The forms this program uses out of a table of them. */
  readonly some: <Form>(forms: readonly Form[]) => readonly Form[];
  /** Which helper this is, or -1 for the handler. A helper calls the later ones. */
  readonly helper: number;
  readonly depth: number;
  readonly breaks: boolean;
  readonly continues: boolean;
  readonly jumps: boolean;
  readonly writers: string[];
  readonly builders: string[];
  readonly structs: string[];
  readonly numbers: string[];
  readonly pointers: string[];
  /** Function values that take nothing. */
  readonly closures: string[];
  /** Function values that take a number. */
  readonly takers: string[];
  readonly encoders: string[];
  /** Structs that embed a builder, whose fields and methods are the builder's. */
  readonly embedding: string[];
  readonly adds: Adds;
  /** What the added statements draw from, so adding them leaves the others as they were. */
  readonly added: Pick<Names, "dice" | "some">;
  /** Names declared as a `context.Context`. */
  readonly contexts: string[];
  readonly errors: string[];
  /** Whether the statement is in a handler that returns an error, and in no function literal of it. */
  readonly returnsError: boolean;
  /** The builders of the whole program that a statement gives another value. */
  readonly rewritten: Set<string>;
  /** The helpers whose results the program tests. */
  readonly givers: readonly Giver[];
}

const HELPERS = 4;
const MAX_STEPS = 5_000;
const MAX_CALLS = 40;

function cellOf(env: Env, name: string): Cell {
  for (let at: Env | null = env; at !== null; at = at.around) {
    const cell = at.names.get(name);
    if (cell !== undefined) {
      return cell;
    }
  }
  throw new Abandoned(`${name} is not declared`);
}

function declare(env: Env, name: string, value: unknown): void {
  env.names.set(name, { value });
}

function inside(env: Env): Env {
  return { ...env, names: new Map(), around: env };
}

function send(world: World, status: number): void {
  if (status < 100) {
    throw new Abandoned("no status, which net/http panics on");
  }

  if (!world.hijacked && status >= 200) {
    world.sent ??= status;
  }
}

function serverWriter(world: World): Writer {
  return {
    header: (status) => send(world, status),
    body: () => send(world, 200),
    flush: () => send(world, 200),
  };
}

/** What `&quiet{ResponseWriter: w}` is, which keeps the status to itself. */
function quietWriter(inner: Writer): Writer {
  return { header: () => undefined, body: inner.body, flush: null };
}

function copyOf(struct: Struct): Struct {
  return {
    w: { value: struct.w.value },
    status: { value: struct.status.value },
  };
}

/** Runs a function's body, and then what it deferred, last first, also when the body panicked. */
function runBody(body: Statement, env: Env): Returned {
  const { world } = env;
  const own: Env = { ...inside(env), deferred: [] };
  world.calls += 1;
  if (world.calls > MAX_CALLS) {
    throw new Abandoned("too many calls");
  }
  // A panic that a deferred call is running for isn't one that call's own functions can recover from.
  const { panicking: outside } = world;
  world.panicking = false;
  const completion = unlessItPanics(world, () => body.run(own));
  for (const later of own.deferred.reverse()) {
    unlessItPanics(world, later);
  }
  const { panicking } = world;
  world.panicking = outside;
  world.calls -= 1;
  if (panicking) {
    throw new Panicked();
  }
  return typeof completion === "object" && completion !== null
    ? completion.returns
    : false;
}

function unlessItPanics<Result>(
  world: World,
  run: () => Result,
): Result | null {
  try {
    return run();
  } catch (error) {
    if (!(error instanceof Panicked)) {
      throw error;
    }
    world.panicking = true;
    return null;
  }
}

const noSmaller = (): Statement[] => [];

export function simple(text: string, act: (env: Env) => unknown): Statement {
  return {
    text,
    smaller: noSmaller,
    run: (env) => {
      act(env);
      return "next";
    },
  };
}

const LABEL = "done:";

/** The statements in a scope of their own. Smaller ones leave one out, or have one made smaller. */
export function listOf(statements: readonly Statement[]): Statement {
  return {
    text: statements.map(({ text }) => text).join("\n"),
    smaller: () =>
      statements.flatMap((one, at) => {
        const put = (...more: Statement[]) =>
          listOf([
            ...statements.slice(0, at),
            ...more,
            ...statements.slice(at + 1),
          ]);
        return [put(), ...one.smaller().map((less) => put(less))];
      }),
    run: (env) => {
      const own = inside(env);
      for (let at = 0; at < statements.length; at += 1) {
        const { world } = env;
        world.steps += 1;
        if (world.steps > MAX_STEPS) {
          throw new Abandoned("too many steps");
        }
        runWaiting(world);
        const completion = (statements[at] as Statement).run(own);
        const label = statements.findIndex(({ text }) => text === LABEL);
        if (completion === "goto" && label !== -1) {
          at = label;
          continue;
        }

        if (completion !== "next") {
          return completion;
        }
      }
      return "next";
    },
  };
}

export function pick<One>(dice: Dice, from: readonly One[]): One {
  return from[dice(from.length)] as One;
}

/** A place that has a struct: a builder's variable, a plain struct, or a field of a holder. */
function builderIn(names: Names): Expression<Struct> {
  const { dice, builders, structs, embedding } = names;
  const name = pick(dice, [...builders, ...builders, ...structs, ...embedding]);
  return { text: name, run: (env) => structAt(env, name) };
}

const SAVED = "saved";

/** The struct a name leads to, through the holder's field or the embedded one when the name is a holder's. */
function structAt(env: Env, name: string): Struct {
  if (name === SAVED) {
    if (env.world.saved === null) {
      throw new Abandoned("nothing was saved");
    }
    return env.world.saved;
  }
  const [variable = ""] = name.split(".");
  const held = cellOf(env, variable).value as Struct | { b: Struct };
  return "b" in held ? held.b : held;
}

export function writerIn(names: Names): Expression<Writer> {
  const { dice, writers } = names;
  if (dice(5) === 0) {
    const builder = builderIn(names);
    return {
      text: `${builder.text}.w`,
      run: (env) => builder.run(env).w.value as Writer,
    };
  }
  return writerNamed(pick(dice, writers));
}

export function writerNamed(name: string): Expression<Writer> {
  return { text: name, run: (env) => cellOf(env, name).value as Writer };
}

/** `Fixed` is a constant. `init` changes the other two, which are variables, and `chosen` through a pointer. */
const PACKAGE_NUMBERS: Readonly<Record<string, number>> = {
  Fixed: 304,
  limit: 305,
  chosen: 306,
};

/** What a library gives where it gives a status, which suss has no way to know. */
const LIBRARY_CODE = 308;

function numberIn(names: Names): Expression<number> {
  const { dice, numbers, pointers } = names;
  const literal = String(300 + dice(6));
  const made: (() => Expression<number>)[] = [
    () => ({ text: literal, run: () => Number(literal) }),
    () => ({ text: literal, run: () => Number(literal) }),
    () => {
      const builder = builderIn(names);
      return {
        text: `${builder.text}.status`,
        run: (env) => builder.run(env).status.value as number,
      };
    },
    () => {
      const name = pick(dice, [
        ...numbers,
        ...numbers,
        ...Object.keys(PACKAGE_NUMBERS),
      ]);
      return {
        text: name,
        run: (env) =>
          PACKAGE_NUMBERS[name] ?? (cellOf(env, name).value as number),
      };
    },
    () => ({ text: "Fixed + 3", run: () => 307 }),
    () => ({
      text: "codeFor(n)",
      run: ({ world: { n } }) => (n === 1 ? LIBRARY_CODE : 304),
    }),
    () => {
      const name = pick(dice, pointers);
      return {
        text: `*${name}`,
        run: (env) => (cellOf(env, name).value as Cell).value as number,
      };
    },
  ];
  return pick(dice, pointers.length > 0 ? made : made.slice(0, -1))();
}

export function noteAnswer(
  { asked: all }: World,
  text: string,
  answer: boolean,
) {
  all.set(text, (all.get(text) ?? new Set()).add(answer));
}

/** Notes how a test comes out each time it is asked. */
function asked(text: string, run: (env: Env) => boolean): Expression<boolean> {
  return {
    text,
    run: (env) => {
      const answer = run(env);
      noteAnswer(env.world, text, answer);
      return answer;
    },
  };
}

export const COMPARES: Readonly<
  Record<string, (one: number, other: number) => boolean>
> = {
  "==": (one, other) => one === other,
  "!=": (one, other) => one !== other,
  "<": (one, other) => one < other,
  ">=": (one, other) => one >= other,
};

/** A test of a number. Each is written its own way, so how it came out can be looked up by its text. */
export function comparisonIn(names: Names): Expression<boolean> {
  const { dice, fresh } = names;
  const operator = pick(dice, Object.keys(COMPARES));
  const compare = COMPARES[operator] as (one: number, other: number) => boolean;
  if (dice(2) === 0) {
    const wanted = dice(3);
    return asked(`n ${operator} ${wanted}`, ({ world }) =>
      compare(world.n, wanted),
    );
  }
  const left = numberIn(names);
  const wanted = 300 + dice(6);
  const only = fresh().slice(1);
  return asked(`${left.text} ${operator} ${wanted}+${only}-${only}`, (env) =>
    compare(left.run(env), wanted),
  );
}

function testIn(names: Names, joins = 2): Expression<boolean> {
  const { dice, helper } = names;
  const calls = helper + 1 < HELPERS;
  const made: (() => Expression<boolean>)[] = [
    () => comparisonIn(names),
    () => comparisonIn(names),
    () => {
      const one = testIn(names, joins - 1);
      const other = testIn(names, joins - 1);
      return asked(
        `(${one.text} && ${other.text})`,
        (env) => one.run(env) && other.run(env),
      );
    },
    () => {
      const one = testIn(names, joins - 1);
      const other = testIn(names, joins - 1);
      return asked(
        `(${one.text} || ${other.text})`,
        (env) => one.run(env) || other.run(env),
      );
    },
    () => {
      const one = testIn(names, joins - 1);
      return asked(`!${one.text}`, (env) => !one.run(env));
    },
    () => {
      if (!calls) {
        return comparisonIn(names);
      }
      const { text, ready } = helperCall(names);
      return asked(text, (env) => ready(env)());
    },
  ];
  return made[
    joins > 0 ? dice(made.length) : 0 + dice(2)
  ]?.() as Expression<boolean>;
}

/** A call, which works out what it is passed when it is `ready` and runs when that is called. `defer` and `go` run it later. */
interface Call<Result = void> {
  readonly text: string;
  readonly ready: (env: Env) => () => Result;
}

/** Calls a later helper. */
function helperCall(names: Names): Call<boolean> {
  const { dice, helper } = names;
  const index = helper + 1 + dice(HELPERS - helper - 1);
  return callOf(index, numberIn(names), names);
}

function callOf(
  index: number,
  code: Expression<number>,
  names: Names,
): Call<boolean> {
  const writer = writerIn(names);
  const builder = pointerIn(names);
  const only = names.fresh().slice(1);
  return {
    text: `h${index}(${writer.text}, ${builder.text}, ${code.text}, n, ${only})`,
    ready: (env) => {
      const { world } = env;
      const given: Env = {
        world,
        names: new Map([
          ["w", { value: writer.run(env) }],
          ["b", { value: builder.run(env) }],
          ["code", { value: code.run(env) }],
        ]),
        around: null,
        deferred: [],
      };
      return () =>
        runBody(world.program.helpers[index] as Statement, given) === true;
    },
  };
}

/** An expression that gives a pointer to a struct. */
function pointerIn(names: Names): Expression<Struct> {
  const { dice, builders, structs } = names;
  const name = pick(dice, [...builders, ...structs]);
  const text = structs.includes(name) ? `&${name}` : name;
  const base: Expression<Struct> = {
    text,
    run: (env) => structAt(env, name),
  };
  const made: (() => Expression<Struct>)[] = [
    () => base,
    () => base,
    () => base,
    () => {
      const writer = writerIn(names);
      const code = numberIn(names);
      const make = pick(dice, [
        `New(${writer.text}, ${code.text})`,
        `&B{w: ${writer.text}, status: ${code.text}}`,
      ]);
      return {
        text: make,
        run: (env) => ({
          w: { value: writer.run(env) },
          status: { value: code.run(env) },
        }),
      };
    },
    () => {
      const code = numberIn(names);
      return {
        text: `${name}.With(${code.text})`,
        run: (env) => {
          const struct = structAt(env, name);
          struct.status.value = code.run(env);
          return struct;
        },
      };
    },
    () => {
      const code = numberIn(names);
      return {
        text: `${name}.Copy(${code.text})`,
        run: (env) => {
          const copy = copyOf(structAt(env, name));
          copy.status.value = code.run(env);
          return copy;
        },
      };
    },
  ];
  return pick(dice, made)();
}

/** The address of a number something can write through. */
function addressIn(names: Names): Expression<Cell> {
  const { dice, numbers } = names;
  if (numbers.length > 0 && dice(2) === 0) {
    const name = pick(dice, numbers);
    return { text: `&${name}`, run: (env) => cellOf(env, name) };
  }
  const builder = builderIn(names);
  return {
    text: `&${builder.text}.status`,
    run: (env) => builder.run(env).status,
  };
}

/** The names inside a function literal, which can't leave the loops, the switches and the function around it. */
function inLiteral(names: Names): Names {
  return {
    ...names,
    breaks: false,
    continues: false,
    jumps: false,
    returnsError: false,
  };
}

/** A function literal with no parameters, and a way to run it. */
function closureIn(names: Names): Expression<() => void> & {
  readonly body: Statement;
  readonly withBody: (body: Statement) => Expression<() => void>;
} {
  const body = blockIn(inLiteral(names));
  const withBody = (inner: Statement): Expression<() => void> => ({
    text: `func() {\n${inner.text}\n}`,
    run: (env) => () => {
      runBody(inner, env);
    },
  });
  return { ...withBody(body), body, withBody };
}

/** A statement that runs a function literal some way. */
function withClosure(
  names: Names,
  textOf: (literal: string) => string,
  act: (run: () => void, env: Env) => void,
): Statement {
  const closure = closureIn(names);
  const around = (body: Statement): Statement => {
    const literal = closure.withBody(body);
    return {
      ...simple(textOf(literal.text), (env) => act(literal.run(env), env)),
      smaller: () => body.smaller().map(around),
    };
  };
  return around(closure.body);
}

/** A call through an encoder or a function value the program declared, or null when it has declared none. */
function declaredCall(names: Names): Call | null {
  const { dice, encoders, takers } = names;
  const declared = [...encoders, ...takers];
  if (declared.length === 0) {
    return null;
  }
  const name = pick(dice, declared);
  if (takers.includes(name)) {
    const code = numberIn(names);
    return {
      text: `${name}(${code.text})`,
      ready: (env) => {
        const take = cellOf(env, name).value as (given: number) => void;
        const given = code.run(env);
        return () => take(given);
      },
    };
  }
  return dice(4) === 0
    ? { text: `${name}.SetIndent("", " ")`, ready: () => () => undefined }
    : {
        text: `${name}.Encode(1)`,
        ready: (env) => (cellOf(env, name).value as Writer).body,
      };
}

/** Calls that send a body, or go through a value made from the writer or the builder. */
const MORE_CALLS: readonly ((names: Names) => Call)[] = [
  (names) => {
    const writer = writerIn(names);
    const text = pick(names.dice, [
      `${writer.text}.Write([]byte("x"))`,
      `io.WriteString(${writer.text}, "x")`,
    ]);
    return { text, ready: (env) => writer.run(env).body };
  },
  (names) => {
    const pointer = pointerIn(names);
    const code = numberIn(names);
    return {
      text: `(*B).With(${pointer.text}, ${code.text})`,
      ready: (env) => {
        const [{ status }, given] = [pointer.run(env), code.run(env)];
        return () => {
          status.value = given;
        };
      },
    };
  },
  (names) => {
    const pointer = pointerIn(names);
    return {
      text: pick(names.dice, [
        `(*B).Write(${pointer.text})`,
        `later(${pointer.text})()`,
      ]),
      ready: (env) => {
        const { w, status } = pointer.run(env);
        return () => (w.value as Writer).header(status.value as number);
      },
    };
  },
  (names) => {
    const writer = writerIn(names);
    const code = numberIn(names);
    const given = pick(names.dice, [`Status: ${code.text}`, ""]);
    return {
      text: `respond(${writer.text}, Options{${given}})`,
      ready: (env) => {
        const [to, status] = [writer.run(env), code.run(env)];
        return () => to.header(given === "" ? 200 : status || 200);
      },
    };
  },
  () => ({
    text: "fixSaved()",
    ready:
      ({ world }) =>
      () => {
        if (world.saved !== null) {
          world.saved.status.value = 306;
        }
      },
  }),
];

function callIn(names: Names): Call {
  const { dice, some } = names;
  const declared = dice(4) === 0 ? declaredCall(names) : null;
  if (declared !== null) {
    return declared;
  }
  return dice(4) === 0
    ? pick(dice, some(MORE_CALLS))(names)
    : usualCallIn(names);
}

function usualCallIn(names: Names): Call {
  const { dice, helper, closures, some } = names;
  const made: (() => Call)[] = [
    () => {
      const writer = writerIn(names);
      const status = dice(12) === 0 ? "103" : "";
      const code: Expression<number> =
        status === "" ? numberIn(names) : { text: status, run: () => 103 };
      return {
        text: `${writer.text}.WriteHeader(${code.text})`,
        ready: (env) => {
          const [to, sent] = [writer.run(env), code.run(env)];
          return () => to.header(sent);
        },
      };
    },
    () => {
      const writer = writerIn(names);
      const code = numberIn(names);
      return {
        text: `http.Error(${writer.text}, "x", ${code.text})`,
        ready: (env) => {
          const [to, sent] = [writer.run(env), code.run(env)];
          return () => {
            to.header(sent);
            to.body();
          };
        },
      };
    },
    () => {
      const writer = writerIn(names);
      return {
        text: `json.NewEncoder(${writer.text}).Encode(1)`,
        ready: (env) => writer.run(env).body,
      };
    },
    () => {
      const builder = builderIn(names);
      return {
        text: `${builder.text}.Write()`,
        ready: (env) => {
          const { w, status } = builder.run(env);
          return () => (w.value as Writer).header(status.value as number);
        },
      };
    },
    () => {
      const builder = builderIn(names);
      return {
        text: `${builder.text}.Finish()`,
        ready: (env) => {
          const { w, status } = builder.run(env);
          return () => {
            (w.value as Writer).header(status.value as number);
            status.value = 0;
            (w.value as Writer).body();
          };
        },
      };
    },
    () => {
      const builder = builderIn(names);
      const code = numberIn(names);
      return {
        text: `${builder.text}.With(${code.text})`,
        ready: (env) => {
          const [{ status }, given] = [builder.run(env), code.run(env)];
          return () => {
            status.value = given;
          };
        },
      };
    },
    () => {
      const builder = builderIn(names);
      const code = numberIn(names);
      return {
        text: `${builder.text}.Peek(${code.text})`,
        ready: () => () => undefined,
      };
    },
    () => {
      const address = addressIn(names);
      const code = numberIn(names);
      return {
        text: `put(${address.text}, ${code.text})`,
        ready: (env) => {
          const [cell, given] = [address.run(env), code.run(env)];
          return () => {
            cell.value = given;
          };
        },
      };
    },
    () => {
      const address = addressIn(names);
      return {
        text: `audit.Fix(${address.text})`,
        ready: (env) => {
          const cell = address.run(env);
          return () => {
            cell.value = env.world.libraryActs ? 557 : cell.value;
          };
        },
      };
    },
    () => {
      const writer = writerIn(names);
      return {
        text: `audit.Send(${writer.text})`,
        ready: (env) => {
          const to = writer.run(env);
          return () => {
            if (env.world.libraryActs) {
              to.header(555);
            }
          };
        },
      };
    },
    () => {
      const pointer = pointerIn(names);
      return {
        text: `audit.Keep(${pointer.text})`,
        ready: (env) => {
          const { status } = pointer.run(env);
          return () => {
            status.value = env.world.libraryActs ? 556 : status.value;
          };
        },
      };
    },
    () => {
      const writer = writerIn(names);
      return {
        text: `http.MaxBytesReader(${writer.text}, nil, 5)`,
        ready: () => () => undefined,
      };
    },
    () => {
      const writer = writerIn(names);
      return {
        text: `${writer.text}.(http.Flusher).Flush()`,
        ready: (env) => {
          const { flush } = writer.run(env);
          if (flush === null) {
            throw new Abandoned("the wrapper is no Flusher");
          }
          return flush;
        },
      };
    },
    () => {
      const writer = writerIn(names);
      return {
        text: `http.NewResponseController(${writer.text}).Flush()`,
        ready: (env) => {
          const { flush } = writer.run(env);
          return () => {
            if (env.world.libraryActs) {
              flush?.();
            }
          };
        },
      };
    },
    () => {
      const writer = writerIn(names);
      return {
        text: `${writer.text}.(http.Hijacker).Hijack()`,
        ready: (env) => {
          if (writer.run(env).flush === null) {
            throw new Abandoned("the wrapper is no Hijacker");
          }
          return () => {
            env.world.hijacked = true;
          };
        },
      };
    },
    () => {
      const pointer = pointerIn(names);
      const code = numberIn(names);
      return {
        text: `apply(${pointer.text}, func(o *B) { o.status = ${code.text} })`,
        ready: (env) => {
          const { status } = pointer.run(env);
          return () => {
            status.value = code.run(env);
          };
        },
      };
    },
  ];
  const calls = helper + 1 < HELPERS ? 6 : 0;
  const named = closures.length > 0 ? 3 : 0;
  // The first six are what handlers mostly do, so they come up more often.
  const drawn = dice(made.length + 12 + calls + named);
  if (drawn < made.length) {
    return pick(dice, some(made))();
  }

  if (drawn < made.length + 12) {
    return (made[drawn % 6] as () => Call)();
  }

  if (drawn < made.length + 12 + calls) {
    return helperCall(names);
  }
  const name = pick(dice, closures);
  return {
    text: `${name}()`,
    ready: (env) => cellOf(env, name).value as () => void,
  };
}

/** What `defer` and `go` do with a call that is ready. */
const LATER: Readonly<Record<string, (env: Env, run: () => void) => void>> = {
  defer: (env, run) => {
    env.deferred.push(run);
  },
  go: ({ world }, run) => {
    if (world.turn !== null) {
      world.waiting.push({ after: world.steps + world.turn, run });
      runWaiting(world);
    }
  },
};

/** Runs the goroutines whose turn it is. */
function runWaiting(world: World): void {
  const { waiting, steps, panicking } = world;
  const ready = waiting.filter(({ after }) => after <= steps);
  waiting.splice(
    0,
    waiting.length,
    ...waiting.filter(({ after }) => after > steps),
  );
  for (const { run } of ready) {
    world.panicking = false;
    unlessItPanics(world, run);
    if (world.panicking) {
      throw new Abandoned("a goroutine panicked");
    }
  }
  world.panicking = panicking;
}

type Maker = (names: Names) => Statement;

/** What declares a name, or writes to one. */
const WRITES: readonly Maker[] = [
  (names) => {
    const builder = builderIn(names);
    const code = numberIn(names);
    return simple(`${builder.text}.status = ${code.text}`, (env) => {
      builder.run(env).status.value = code.run(env);
    });
  },
  (names) => {
    const pointer = pointerIn(names);
    const name = names.fresh();
    names.builders.push(name);
    return simple(`${name} := ${pointer.text}`, (env) =>
      declare(env, name, pointer.run(env)),
    );
  },
  (names) => {
    const { dice, builders, fresh } = names;
    const from = pick(
      dice,
      builders.map((one) => `*${one}`).concat(names.structs),
    );
    const name = fresh();
    names.structs.push(name);
    return simple(`${name} := ${from}`, (env) =>
      declare(env, name, copyOf(structAt(env, from.replace("*", "")))),
    );
  },
  (names) => {
    const plain = names.builders.filter(
      (one) => !one.includes(".") && one !== SAVED,
    );
    const name = pick(names.dice, plain);
    const pointer = pointerIn(names);
    names.rewritten.add(name);
    return simple(`${name} = ${pointer.text}`, (env) => {
      cellOf(env, name).value = pointer.run(env);
    });
  },
  (names) => {
    const pointer = pointerIn(names);
    const name = names.fresh();
    names.builders.push(`${name}.b`);
    return simple(`${name} := Holder{b: ${pointer.text}}`, (env) =>
      declare(env, name, { b: pointer.run(env) }),
    );
  },
  (names) => {
    const { dice, fresh } = names;
    const code = numberIn(names);
    // A block can declare a name its function already has.
    const name = dice(4) === 0 ? "code" : fresh();
    names.numbers.push(name);
    return simple(`${name} := ${code.text}`, (env) =>
      declare(env, name, code.run(env)),
    );
  },
  (names) => {
    const { dice, numbers } = names;
    const code = numberIn(names);
    if (numbers.length === 0) {
      return simple("_ = 0", () => undefined);
    }
    const name = pick(dice, numbers);
    return simple(`${name} = ${code.text}`, (env) => {
      cellOf(env, name).value = code.run(env);
    });
  },
  (names) => {
    const address = addressIn(names);
    const name = names.fresh();
    names.pointers.push(name);
    return simple(`${name} := ${address.text}`, (env) =>
      declare(env, name, address.run(env)),
    );
  },
  (names) => {
    const address = addressIn(names);
    const code = numberIn(names);
    const name = names.fresh();
    return simple(
      `${name} := []*int{${address.text}}\n*${name}[0] = ${code.text}`,
      (env) => {
        const cell = address.run(env);
        cell.value = code.run(env);
      },
    );
  },
  (names) => {
    const { dice, pointers } = names;
    const code = numberIn(names);
    if (pointers.length === 0) {
      return simple("_ = 0", () => undefined);
    }
    const name = pick(dice, pointers);
    return simple(`*${name} = ${code.text}`, (env) => {
      (cellOf(env, name).value as Cell).value = code.run(env);
    });
  },
  (names) => {
    const writer = writerIn(names);
    const name = names.fresh();
    names.writers.push(name);
    const wraps = names.dice(2) === 0;
    return simple(
      `${name} := ${wraps ? `&quiet{ResponseWriter: ${writer.text}}` : writer.text}`,
      (env) => {
        const from = writer.run(env);
        declare(env, name, wraps ? quietWriter(from) : from);
      },
    );
  },
  (names) => {
    const writer = writerIn(names);
    return simple(`w = &quiet{ResponseWriter: ${writer.text}}`, (env) => {
      cellOf(env, "w").value = quietWriter(writer.run(env));
    });
  },
];

/** Somewhere a number is kept: a variable, or a builder's field. */
function placeIn(names: Names): Expression<Cell> {
  const { text, run } = addressIn(names);
  return { text: text.slice(1), run };
}

/** What puts a writer or a builder into something else, or writes several things at once. */
const KEEPS: readonly Maker[] = [
  (names) => {
    const [one, other] = [placeIn(names), placeIn(names)];
    return simple(
      `${one.text}, ${other.text} = ${other.text}, ${one.text}`,
      (env) => {
        const [left, right] = [one.run(env), other.run(env)];
        const [first, second] = [right.value, left.value];
        left.value = first;
        right.value = second;
      },
    );
  },
  (names) => {
    const place = placeIn(names);
    const text = pick(names.dice, [`${place.text} += 1`, `${place.text}++`]);
    return simple(text, (env) => {
      const cell = place.run(env);
      cell.value = (cell.value as number) + 1;
    });
  },
  (names) => {
    const { dice, fresh } = names;
    const [one, other] = [fresh(), fresh()];
    const writer = writerIn(names);
    names.builders.push(one, other);
    const made = pick(dice, [
      `New(${writer.text}, 303), New(${writer.text}, 304)`,
      `pair(${writer.text})`,
    ]);
    return simple(`${one}, ${other} := ${made}`, (env) => {
      const w = writer.run(env);
      declare(env, one, { w: { value: w }, status: { value: 303 } });
      declare(env, other, { w: { value: w }, status: { value: 304 } });
    });
  },
  (names) => {
    const writer = writerIn(names);
    const name = names.fresh();
    names.encoders.push(name);
    return simple(`${name} := json.NewEncoder(${writer.text})`, (env) =>
      declare(env, name, writer.run(env)),
    );
  },
  (names) => {
    const builder = builderIn(names);
    const writer = writerIn(names);
    return simple(`${builder.text}.w = ${writer.text}`, (env) => {
      const { w } = builder.run(env);
      w.value = writer.run(env);
    });
  },
  (names) => {
    const pointer = pointerIn(names);
    const name = names.fresh();
    names.embedding.push(name);
    return simple(`${name} := Outer{B: ${pointer.text}}`, (env) =>
      declare(env, name, { b: pointer.run(env) }),
    );
  },
  (names) => {
    const pointer = pointerIn(names);
    const name = names.fresh();
    names.closures.push(name);
    const text = pick(names.dice, [
      `${name} := (${pointer.text}).Write`,
      `${name} := later(${pointer.text})`,
    ]);
    return simple(text, (env) => {
      const { w, status } = pointer.run(env);
      declare(env, name, () =>
        (w.value as Writer).header(status.value as number),
      );
    });
  },
  (names) => {
    const pointer = pointerIn(names);
    names.builders.push(SAVED);
    return simple(`${SAVED} = ${pointer.text}`, (env) => {
      env.world.saved = pointer.run(env);
    });
  },
];

/** What runs a function literal. */
const CLOSURES: readonly Maker[] = [
  (names) =>
    withClosure(
      names,
      (literal) => `run(${literal})`,
      (run) => run(),
    ),
  (names) =>
    withClosure(
      names,
      (literal) => `twice(${literal})`,
      (run) => {
        run();
        run();
      },
    ),
  (names) =>
    withClosure(
      names,
      (literal) => `${literal}()`,
      (run) => run(),
    ),
  (names) =>
    withClosure(
      names,
      (literal) => `audit.Each(${literal})`,
      (run, { world }) => {
        if (world.libraryActs) {
          run();
        }
      },
    ),
  (names) =>
    withClosure(
      names,
      (literal) => `defer ${literal}()`,
      (run, env) => env.deferred.push(run),
    ),
  (names) => {
    const name = names.fresh();
    const made = withClosure(
      names,
      (literal) => `${name} := ${literal}`,
      (run, env) => declare(env, name, run),
    );
    names.closures.push(name);
    return made;
  },
  (names) => {
    const { dice, closures } = names;
    const own = closures.filter((one) => !one.includes("."));
    if (own.length === 0) {
      return simple("_ = 0", () => undefined);
    }
    const name = pick(dice, own);
    return withClosure(
      names,
      (literal) => `${name} = ${literal}`,
      (run, env) => {
        cellOf(env, name).value = run;
      },
    );
  },
  (names) => {
    const [given, name] = [names.fresh(), names.fresh()];
    const around = (body: Statement): Statement => ({
      ...simple(`${name} := func(${given} int) {\n${body.text}\n}`, (env) =>
        declare(env, name, (code: number) => {
          const own = inside(env);
          declare(own, given, code);
          runBody(body, own);
        }),
      ),
      smaller: () => body.smaller().map(around),
    });
    const body = blockIn({
      ...inLiteral(names),
      numbers: [...names.numbers, given, given],
    });
    names.takers.push(name);
    return around(body);
  },
  () => recovering(),
];

/** The defer that sends a 500 when something below it panics. */
function recovering(): Statement {
  const test = "e != nil";
  return simple(
    `defer func() {\nif e := recover(); ${test} {\nhttp.Error(w, "x", 500)\n}\n}()`,
    (env) => {
      env.deferred.push(() => {
        const { world } = env;
        noteAnswer(world, test, world.panicking);
        if (world.panicking) {
          world.panicking = false;
          const to = cellOf(env, "w").value as Writer;
          to.header(500);
          to.body();
        }
      });
    },
  );
}

/** What decides which statements run. */
const FLOWS: readonly Maker[] = [
  (names) => ifIn(names),
  (names) => ifIn(names),
  (names) => ifIn(names),
  (names) => loopIn(names),
  (names) => loopIn(names),
  (names) => switchIn(names),
  (names) => casesIn(names),
  (names) => selectIn(names),
  (names) => failedIn(names),
  (names) => flushedIn(names),
  (names) => againIn(names),
];

/** Receives from a library's channel, into a number where there is one. The channel has a value ready in a run where the library acts. */
function selectIn(names: Names): Statement {
  const { dice, numbers } = names;
  const inside = { ...names, breaks: true };
  const into = numbers.length > 0 && dice(2) === 0 ? pick(dice, numbers) : null;
  return selected(into, blockIn(inside), blockIn(inside));
}

function selected(
  into: string | null,
  received: Statement,
  otherwise: Statement,
): Statement {
  const target = into === null ? "" : `${into} = `;
  return {
    text: `select {\ncase ${target}<-audit.Codes():\n${received.text}\ndefault:\n${otherwise.text}\n}`,
    smaller: () => [
      ...withoutLeaving([received, otherwise]),
      ...received.smaller().map((less) => selected(into, less, otherwise)),
      ...otherwise.smaller().map((less) => selected(into, received, less)),
    ],
    run: (env) => {
      const { libraryActs } = env.world;
      if (libraryActs && into !== null) {
        cellOf(env, into).value = LIBRARY_CODE;
      }
      const completion = (libraryActs ? received : otherwise).run(env);
      return completion === "break" ? "next" : completion;
    },
  };
}

/** A response that gives back an error, and what the handler does about it. */
function failedIn(names: Names): Statement {
  const writer = writerIn(names);
  return whenItFails(
    `json.NewEncoder(${writer.text}).Encode(1)`,
    () => undefined,
    writer,
    blockIn(names),
  );
}

/** Tests the error of a call that runs `first` and then encodes to the writer. */
function whenItFails(
  call: string,
  first: (env: Env) => void,
  writer: Expression<Writer>,
  block: Statement,
): Statement {
  const test = asked("err != nil", ({ world }) => world.encoders !== "send");
  const around = (body: Statement): Statement => ({
    text: `if err := ${call}; ${test.text} {\n${body.text}\n}`,
    smaller: () => body.smaller().map(around),
    run: (env) => {
      const { world } = env;
      const to = writer.run(env);
      first(env);
      if (world.encoders !== "fail at once") {
        to.body();
      }

      if (!test.run(env)) {
        return "next";
      }
      const completion = body.run(env);
      // Suss takes a handler that does this to have responded, which DESIGN.md lists as a limit.
      const goesOn = typeof completion !== "object" || world.calls > 1;
      if (goesOn && world.sent === null) {
        throw new Abandoned("the handler goes on as if it had responded");
      }
      return completion;
    },
  });
  return around(block);
}

/** Asks whether a writer can flush, which a wrapper can't. */
function flushedIn(names: Names): Statement {
  const writer = writerIn(names);
  const [flusher, ok] = [names.fresh(), names.fresh()];
  const test = asked(ok, (env) => writer.run(env).flush !== null);
  const flush = simple(`${flusher}.Flush()`, (env) =>
    writer.run(env).flush?.(),
  );
  return guarded(
    `if ${flusher}, ${ok} := ${writer.text}.(http.Flusher); ${ok}`,
    listOf([flush, blockIn(names)]),
    (env) => (test.run(env) ? env : null),
  );
}

/** Calls this helper again, or an earlier one, with a number that is under the test's. */
function againIn(names: Names): Statement {
  const { dice, helper, fresh } = names;
  if (helper === -1) {
    return ifIn(names);
  }
  const only = fresh().slice(1);
  const test = asked(
    `code >= 303+${only}-${only}`,
    (env) => (cellOf(env, "code").value as number) >= 303,
  );
  const lower = String(300 + dice(3));
  const call = callOf(
    dice(helper + 1),
    { text: lower, run: () => Number(lower) },
    names,
  );
  return guarded(
    `if ${test.text}`,
    simple(call.text, (env) => call.ready(env)()),
    (env) => (test.run(env) ? env : null),
  );
}

/** A block that runs when `enter` gives it somewhere to. */
function guarded(
  header: string,
  body: Statement,
  enter: (env: Env) => Env | null,
): Statement {
  return {
    text: `${header} {\n${body.text}\n}`,
    smaller: () => body.smaller().map((less) => guarded(header, less, enter)),
    run: (env) => {
      const entered = enter(env);
      return entered === null ? "next" : body.run(entered);
    },
  };
}

/** A switch on nothing, whose cases are tests. */
function casesIn(names: Names): Statement {
  const inSwitch = { ...names, breaks: true };
  const tests = [testIn(names), testIn(names)];
  return casesOf(
    tests,
    [...tests, null].map(() => blockIn(inSwitch)),
  );
}

/** Such a switch with a block for each test, and one more for the default. */
function casesOf(
  tests: readonly Expression<boolean>[],
  first: readonly Statement[],
): Statement {
  const around = (blocks: readonly Statement[]): Statement => ({
    text: `switch {\n${blocks
      .map(({ text }, at) => {
        const test = tests[at];
        return `${test === undefined ? "default" : `case ${test.text}`}:\n${text}`;
      })
      .join("\n")}\n}`,
    smaller: () =>
      blocks.flatMap((one, at) =>
        one
          .smaller()
          .map((less) =>
            around(blocks.map((kept, index) => (index === at ? less : kept))),
          ),
      ),
    run: (env) => {
      const first = tests.findIndex((test) => test.run(env));
      const block = blocks[first === -1 ? tests.length : first] as Statement;
      const completion = block.run(env);
      return completion === "break" ? "next" : completion;
    },
  });
  return around(first);
}

function ifIn(names: Names): Statement {
  const test = testIn(names);
  const around = (then: Statement, other: Statement | null): Statement => ({
    text: `if ${test.text} {\n${then.text}\n}${other === null ? "" : ` else {\n${other.text}\n}`}`,
    run: (env) => {
      const next = test.run(env) ? then : other;
      return next === null ? "next" : next.run(env);
    },
    smaller: () => [
      then,
      ...(other === null ? [] : [other, around(then, null)]),
      ...then.smaller().map((less) => around(less, other)),
      ...(other?.smaller() ?? []).map((less) => around(then, less)),
    ],
  });
  return around(blockIn(names), names.dice(2) === 0 ? null : blockIn(names));
}

function loopIn(names: Names): Statement {
  const { dice, fresh, builders, numbers } = names;
  const inLoop = { ...names, breaks: true, continues: true };
  const plain = builders.filter((one) => !one.includes("."));
  if (dice(5) === 0) {
    const over = [300 + dice(6), 300 + dice(6)];
    const name = fresh();
    return looped(
      `for _, ${name} := range []int{${over.join(", ")}}`,
      blockIn({ ...inLoop, numbers: [...numbers, name, name, name] }),
      () => over.map((one) => [name, one] as const),
    );
  }

  if (dice(3) === 0) {
    const over = [pick(dice, plain), pick(dice, plain)];
    const name = fresh();
    return looped(
      `for _, ${name} := range []*B{${over.join(", ")}}`,
      blockIn({ ...inLoop, builders: [...builders, name, name, name] }),
      (env) => over.map((one) => [name, structAt(env, one)] as const),
    );
  }
  const times = pick(dice, ["1", "2", "n"]);
  const name = fresh();
  return looped(
    `for ${name} := 0; ${name} < ${times}; ${name}++`,
    blockIn(inLoop),
    ({ world }) =>
      Array.from(
        { length: times === "n" ? world.n : Number(times) },
        (_, at) => [name, at] as const,
      ),
  );
}

/** The blocks that can be taken out of their loop or switch, since they don't leave it. */
function withoutLeaving(blocks: readonly Statement[]): Statement[] {
  return blocks.filter(({ text }) => !/\b(break|continue)\b/.test(text));
}

function looped(
  header: string,
  body: Statement,
  passes: (env: Env) => (readonly [string, unknown])[],
): Statement {
  return {
    text: `${header} {\n${body.text}\n}`,
    smaller: () => [
      ...withoutLeaving([body]),
      ...body.smaller().map((less) => looped(header, less, passes)),
    ],
    run: (env) => {
      for (const [name, value] of passes(env)) {
        const own = inside(env);
        declare(own, name, value);
        const completion = body.run(own);
        if (completion === "break") {
          break;
        }

        if (completion !== "next" && completion !== "continue") {
          return completion;
        }
      }
      return "next";
    },
  };
}

function switchIn(names: Names): Statement {
  const inSwitch = { ...names, breaks: true };
  const falls = names.dice(4) === 0;
  const cases = Array.from({ length: 1 + names.dice(2) }, () =>
    blockIn(inSwitch),
  );
  return switched(cases, blockIn(inSwitch), falls);
}

/** A switch on `n`, whose first case can go on into the second. */
function switched(
  cases: readonly Statement[],
  otherwise: Statement,
  falls: boolean,
): Statement {
  const goesOn = falls && cases.length > 1;
  const texts = cases.map(
    ({ text }, at) =>
      `case ${at}:\n${text}${goesOn && at === 0 ? "\nfallthrough" : ""}`,
  );
  return {
    text: `switch n {\n${texts.join("\n")}\ndefault:\n${otherwise.text}\n}`,
    smaller: () => [
      ...withoutLeaving([...cases, otherwise]),
      ...cases.flatMap((one, at) =>
        one.smaller().map((less) =>
          switched(
            cases.map((kept, index) => (index === at ? less : kept)),
            otherwise,
            falls,
          ),
        ),
      ),
      ...otherwise.smaller().map((less) => switched(cases, less, falls)),
    ],
    run: (env) => {
      const { n } = env.world;
      const taken = n < cases.length ? cases.slice(n, n + 1) : [otherwise];
      const all = goesOn && n === 0 ? cases.slice(0, 2) : taken;
      for (const one of all) {
        const completion = one.run(env);
        if (completion !== "next") {
          return completion === "break" ? "next" : completion;
        }
      }
      return "next";
    },
  };
}

/** A statement that leaves the block it is in. */
function jumpIn(names: Names): Statement {
  const { dice, breaks, continues, jumps, returnsError } = names;
  const jump = (text: string, completion: Completion): Statement => ({
    text,
    smaller: noSmaller,
    run: () => completion,
  });
  const panics = simple('panic("no")', () => {
    throw new Panicked();
  });
  return pick(dice, [
    ...(dice(3) === 0 ? [panics] : []),
    jump(returnsError ? "return nil" : "return true", { returns: true }),
    jump(returnsError ? "return nil" : "return false", { returns: false }),
    ...(breaks ? [jump("break", "break")] : []),
    ...(continues ? [jump("continue", "continue")] : []),
    ...(jumps ? [jump("goto done", "goto")] : []),
  ]);
}

/** A writer handed on as a context. It is null where an unseen function gave back another context, which has no writer behind it. */
type Context = Writer | null;

function contextIn(names: Names): Expression<Context> {
  const { dice, contexts } = names;
  if (contexts.length === 0 || dice(4) === 0) {
    return writerIn(names);
  }
  const name = pick(dice, contexts);
  return { text: name, run: (env) => cellOf(env, name).value as Context };
}

/** A call that is passed a context, and what the function does with it. */
interface HandOff {
  readonly text: (context: string, code: string) => string;
  readonly run: (to: Context, code: number, world: World) => void;
}

const leavesAlone = (): void => undefined;

const mayRespond: HandOff["run"] = (to, _code, { libraryActs }) => {
  if (libraryActs) {
    to?.header(558);
  }
};

const respondsIfWriter: HandOff["run"] = (to, code) => to?.header(code);

/** What `w, ok := ctx.(http.ResponseWriter)` and a test of `ok` do. */
const asksForWriter: HandOff["run"] = (to, code, world) => {
  noteAnswer(world, "ok", to !== null);
  to?.header(code);
};

/** What a function literal does when it turns the context back, in a run where the library runs it. */
const asksWhenRun: HandOff["run"] = (to, code, world) => {
  if (world.libraryActs) {
    asksForWriter(to, code, world);
  }
};

const literalWith = (call: string): string => `func() {\n${call}\n}`;

/** A literal that gets the context back as a parameter from the function it is passed to. */
const inTransaction = (context: string, call: string): string =>
  `services.store.InTx(${context}, func(tx context.Context) {\n${call}\n})`;

/** Calls of functions that can't respond, or that don't. They are in `CONTEXT_PRELUDE`. */
const LEFT_ALONE: readonly HandOff[] = [
  { text: (ctx) => `services.store.Load(${ctx})`, run: leavesAlone },
  { text: (ctx) => `services.load(${ctx})`, run: leavesAlone },
  { text: (ctx) => `save(${ctx})`, run: leavesAlone },
  {
    text: (ctx, code) => `quietFor(n).Save(${ctx}, ${code})`,
    run: leavesAlone,
  },
  {
    text: (ctx) => `audit.Each(${literalWith(`save(${ctx})`)})`,
    run: leavesAlone,
  },
  { text: (ctx) => inTransaction(ctx, "save(tx)"), run: leavesAlone },
];

const USED: readonly HandOff[] = [
  { text: (ctx) => `services.store.Any(${ctx})`, run: mayRespond },
  { text: (ctx) => `audit.Log(${ctx})`, run: mayRespond },
  { text: (ctx) => `record(${ctx})`, run: mayRespond },
  { text: (ctx, code) => `turnBack(${ctx}, ${code})`, run: asksForWriter },
  { text: (ctx, code) => `switchOn(${ctx}, ${code})`, run: respondsIfWriter },
  {
    text: (ctx, code) =>
      `audit.Each(${literalWith(`turnBack(${ctx}, ${code})`)})`,
    run: asksWhenRun,
  },
  {
    text: (ctx, code) => inTransaction(ctx, `turnBack(tx, ${code})`),
    run: asksWhenRun,
  },
  {
    text: (ctx, code) => `asAny(${ctx}, ${code})`,
    run: (to, code) => {
      if (to === null) {
        throw new Abandoned("the context is no writer");
      }
      to.header(code);
    },
  },
  {
    text: (ctx, code) => `saverFor(n).Save(${ctx}, ${code})`,
    run: (to, code, world) => {
      if (world.n === 1) {
        asksForWriter(to, code, world);
      }
    },
  },
];

/** Calls of the services in the handler's receiver, whose types say which function runs. */
const IN_RECEIVER: readonly HandOff[] = [
  { text: (ctx) => `a.store.Load(${ctx})`, run: leavesAlone },
  { text: (ctx) => `a.load(${ctx})`, run: leavesAlone },
  { text: (ctx, code) => `a.quiet.Save(${ctx}, ${code})`, run: leavesAlone },
  { text: (ctx, code) => `a.loud.Save(${ctx}, ${code})`, run: asksForWriter },
];

/** A service that can be any type with a `Save`, one of which responds. */
const ANY_SAVER: HandOff = {
  text: (ctx, code) => `a.saver.Save(${ctx}, ${code})`,
  run: asksWhenRun,
};

/** The handler's calls. A helper has no receiver, and makes calls that leave a context alone where it would need one. */
const HANDED_TO: Readonly<Partial<Record<Adds, readonly HandOff[]>>> = {
  "contexts for anything": [...USED, ...LEFT_ALONE],
  "services in the receiver": IN_RECEIVER,
  "any service in the receiver": [ANY_SAVER],
};

const IN_A_METHOD: ReadonlySet<Adds> = new Set([
  "services in the receiver",
  "any service in the receiver",
]);

function handOffIn(names: Names): Call {
  const { dice, adds, some, helper } = names;
  const context = contextIn(names);
  const code = numberIn(names);
  const lacksReceiver = IN_A_METHOD.has(adds) && helper !== -1;
  const forms = (lacksReceiver ? null : HANDED_TO[adds]) ?? LEFT_ALONE;
  const { text, run } = pick(dice, some(forms));
  return {
    text: text(context.text, code.text),
    ready: (env) => {
      const [to, given] = [context.run(env), code.run(env)];
      return () => run(to, given, env.world);
    },
  };
}

/** What declares a context, and which one it is. */
interface ContextWrite {
  readonly text: (name: string, context: string) => string;
  readonly gives: (from: Context, world: World) => Context;
}

/** Each gives back the context it was given, or one with no writer behind it. */
const CONTEXT_WRITES: readonly ContextWrite[] = [
  {
    text: (name, ctx) => `var ${name} context.Context = ${ctx}`,
    gives: (from) => from,
  },
  { text: (name, ctx) => `${name} := same(${ctx})`, gives: (from) => from },
  {
    text: (name, ctx) => `${name} := services.store.Trace(${ctx}, "x")`,
    gives: (from, { libraryActs }) => (libraryActs ? from : null),
  },
  {
    text: (name, ctx) => `${name}, _ := services.store.Span(${ctx})`,
    gives: (from, { libraryActs }) => (libraryActs ? from : null),
  },
];

const FROM_LIBRARY: ContextWrite = {
  text: (name, ctx) => `${name} := audit.Derive(${ctx})`,
  gives: (from, { libraryActs }) => (libraryActs ? from : null),
};

/** Turns the context back into a writer, which later statements use like any other. */
function writerFromContext(names: Names): Statement {
  const context = contextIn(names);
  const name = names.fresh();
  names.writers.push(name);
  return simple(`${name} := ${context.text}.(ResponseWriter)`, (env) => {
    const to = context.run(env);
    if (to === null) {
      throw new Abandoned("the context is no writer");
    }
    declare(env, name, to);
  });
}

function contextWriteIn(names: Names): Statement {
  const { dice, contexts, adds, some, fresh } = names;
  const context = contextIn(names);
  const name = fresh();
  const forms =
    adds === "contexts for anything"
      ? [...CONTEXT_WRITES, FROM_LIBRARY]
      : CONTEXT_WRITES;
  const { text, gives } = pick(dice, some(forms));
  contexts.push(name);
  return simple(text(name, context.text), (env) =>
    declare(env, name, gives(context.run(env), env.world)),
  );
}

/** A statement about one of a builder's other fields, which no status is read from. */
const onOtherField =
  (textOf: (builder: string) => string): Maker =>
  (names) => {
    const builder = builderIn(names);
    return simple(textOf(builder.text), (env) => builder.run(env));
  };

/** What leaves every status as it was. The methods are in `FIELDS_PRELUDE`. */
const OTHER_FIELDS: readonly Maker[] = [
  onOtherField((b) => `${b}.headers.Set("a", "b")`),
  onOtherField((b) => `${b}.clock.Tick()`),
  onOtherField((b) => `${b}.Header("a", "b")`),
  onOtherField((b) => `${b}.FirstHeader("a", "b")`),
  onOtherField((b) => `${b}.headers = http.Header{}`),
  onOtherField((b) => `audit.Watch(&${b}.failure)`),
  onOtherField((b) => `${b}.failure = nil`),
  // A name that can be any of several writers, and that nothing uses.
  (names) => {
    const [one, other] = [writerIn(names), writerIn(names)];
    const name = names.fresh();
    return simple(
      `${name} := ${one.text}\nif n == 1 {\n${name} = &quiet{ResponseWriter: ${other.text}}\n}`,
      (env) => [one.run(env), other.run(env)],
    );
  },
];

function otherFieldIn(names: Names): Statement {
  return pick(names.dice, names.some(OTHER_FIELDS))(names);
}

/** A statement that does something with a context. */
function contextStatementIn(names: Names): Statement {
  const { dice, adds } = names;
  const drawn = dice(adds === "contexts for anything" ? 8 : 6);
  if (drawn < 4) {
    return callStatement(handOffIn(names), names);
  }

  if (drawn < 6) {
    return contextWriteIn(names);
  }

  if (drawn === 6) {
    return writerFromContext(names);
  }
  const context = contextIn(names);
  return withClosure(
    names,
    (literal) => `services.store.Each(${context.text}, ${literal})`,
    (run, { world }) => (world.libraryActs ? run() : undefined),
  );
}

/** A way to wrap a handler and run it. `auth` turns the request down itself when `n` is 2. */
interface Wrapper {
  readonly text: (handler: string, writer: string, name: string) => string;
  readonly turnsDown: boolean;
}

const WRAPPERS: readonly Wrapper[] = [
  { text: (handler, w) => `auth(n, ${handler})(${w}, nil)`, turnsDown: true },
  {
    text: (handler, w, name) =>
      `${name} := auth(n, ${handler})\n${name}(${w}, nil)`,
    turnsDown: true,
  },
  {
    text: (handler, w) => `http.HandlerFunc(${handler}).ServeHTTP(${w}, nil)`,
    turnsDown: false,
  },
];

function wrappedIn(names: Names): Statement {
  const { text, turnsDown } = pick(names.dice, WRAPPERS);
  const writer = writerIn(names);
  const name = names.fresh();
  const around = (body: Statement): Statement => {
    const handler = `func(w http.ResponseWriter, r *http.Request) {\n${body.text}\n}`;
    return {
      ...simple(text(handler, writer.text, name), (env) => {
        const to = writer.run(env);
        if (turnsDown && env.world.n === 2) {
          to.header(401);
          return;
        }
        const own = inside(env);
        declare(own, "w", to);
        runBody(body, own);
      }),
      smaller: () => body.smaller().map(around),
    };
  };
  return around(blockIn(inLiteral(names)));
}

/** An `if` that calls a helper after another test, as `if isFresh && notModified(w, tag) { return }` does. */
function calledAfterTest(names: Names): Statement {
  const { dice } = names;
  const first = testIn(names, 0);
  const call = helperCall(names);
  const operator = pick(dice, ["&&", "||"]);
  const runsOn = operator === "&&";
  const test = asked(`${first.text} ${operator} ${call.text}`, (env) =>
    first.run(env) === runsOn ? call.ready(env)() : !runsOn,
  );
  const leaves: Statement = {
    text: "return true",
    smaller: noSmaller,
    run: () => ({ returns: true }),
  };
  return guarded(
    `if ${test.text}`,
    dice(2) === 0 ? leaves : blockIn(names),
    (env) => (test.run(env) ? env : null),
  );
}

/** Forms with a block in them, that wrap a handler, respond after something failed or call a helper after a test. Their functions are in `FAILURES_PRELUDE`. */
const WRAPS: readonly Maker[] = [
  wrappedIn,
  failedIn,
  (names) =>
    names.helper + 1 < HELPERS ? calledAfterTest(names) : wrappedIn(names),
  (names) => {
    const writer = writerIn(names);
    const code = numberIn(names);
    return whenItFails(
      `sendJSON(${writer.text}, ${code.text})`,
      (env) => writer.run(env).header(code.run(env)),
      writer,
      blockIn(names),
    );
  },
  (names) => {
    const writer = writerIn(names);
    return whenItFails(
      `encode(${writer.text})`,
      () => undefined,
      writer,
      blockIn(names),
    );
  },
];

/** A switch whose blocks each call a helper, on `n` or on nothing. */
function callsInCases(names: Names): Statement {
  const { dice } = names;
  const count = 2 + dice(3);
  const callsIn = (length: number) =>
    Array.from({ length }, () => {
      const { text, ready } = helperCall(names);
      return simple(text, (env) => ready(env)());
    });
  if (dice(2) === 0) {
    const [otherwise, ...cases] = callsIn(count + 1);
    return switched(cases, otherwise as Statement, false);
  }
  const tests = Array.from({ length: count }, () => testIn(names, 0));
  return casesOf(tests, callsIn(count + 1));
}

/** Forms that fail, and what handlers do besides that the other tables have little of. */
const FAILS: readonly Maker[] = [
  recovering,
  recovering,
  (names) => {
    const writer = writerIn(names);
    const code = numberIn(names);
    return simple(`mustSend(${writer.text}, ${code.text}, n)`, (env) => {
      writer.run(env).header(code.run(env));
      if (env.world.n === 1) {
        throw new Panicked();
      }
    });
  },
  () =>
    simple("check(n)", ({ world }) => {
      if (world.n === 3) {
        throw new Panicked();
      }
    }),
  (names) => (names.helper + 1 < HELPERS ? callsInCases(names) : recovering()),
  (names) => {
    const [first, second] = [numberIn(names), numberIn(names)];
    const [test, writer] = [testIn(names, 0), writerIn(names)];
    const name = names.fresh();
    names.numbers.push(name);
    return simple(
      `${name} := ${first.text}\nif ${test.text} {\n${name} = ${second.text}\n}\nhttp.Error(${writer.text}, "x", ${name})`,
      (env) => {
        declare(env, name, first.run(env));
        if (test.run(env)) {
          cellOf(env, name).value = second.run(env);
        }
        const to = writer.run(env);
        to.header(cellOf(env, name).value as number);
      },
    );
  },
];

const MAX_DEPTH = 3;

function wrapperOrFailureIn(names: Names): Statement {
  const { dice, depth, some } = names;
  const forms = depth < MAX_DEPTH ? [...WRAPS, ...FAILS] : FAILS;
  return pick(dice, some(forms))(names);
}

/** An error, as the status the framework sends for it, or null for `nil`. The functions are in `ERRORS_PRELUDE`. */
function errorIn(names: Names): Expression<number | null> {
  const { dice, writers } = names;
  const status = 400 + dice(4);
  const writer = pick(dice, writers);
  const refused = (n: number) => (n === 2 ? 409 : null);
  const made: Expression<number | null> = {
    text: `web.NewHTTPError(${status}, "x")`,
    run: () => status,
  };
  return pick(dice, [
    made,
    made,
    made,
    {
      text: `refuse(${writer}, n)`,
      run: ({ world: { n } }) => refused(n),
    },
    {
      text: `turnDown(${writer}, n)`,
      run: ({ world: { n } }) => (n === 1 ? 410 : refused(n)),
    },
    { text: "nil", run: () => null },
  ]);
}

function written(name: string, error: Expression<number | null>): Statement {
  return simple(`${name} = ${error.text}`, (env) => {
    cellOf(env, name).value = error.run(env);
  });
}

/** Gives a declared error another value: in some cases of a switch or an `if`, or always. */
function errorWrittenIn(names: Names, name: string): Statement {
  const { dice } = names;
  const write = () => {
    const one = written(name, errorIn(names));
    return dice(3) === 0
      ? listOf([callStatement(callIn(names), names), one])
      : one;
  };
  const form = dice(4);
  if (form === 0) {
    return write();
  }

  if (form === 1) {
    return switched([write(), write()].slice(dice(2)), write(), false);
  }
  const tests = Array.from({ length: form - 1 }, () => testIn(names, 0));
  const other = dice(2) === 0 ? write() : listOf([]);
  return casesOf(tests, [...tests.map(write), other]);
}

/** Statements in the list around them, so what they declare is declared there. */
function inPlace(statements: readonly Statement[]): Statement {
  return {
    text: statements.map(({ text }) => text).join("\n"),
    smaller: noSmaller,
    run: (env) => {
      for (const one of statements) {
        const completion = one.run(env);
        if (completion !== "next") {
          return completion;
        }
      }
      return "next";
    },
  };
}

/** What a handler does with an error once it tested that there is one. */
function errorTestedIn(names: Names, name: string): Statement {
  const { dice, returnsError } = names;
  const test = asked(
    `${name} != nil`,
    (env) => cellOf(env, name).value !== null,
  );
  const returns: Statement = {
    text: `${dice(2) === 0 ? `audit.Log(${name})\n` : ""}return ${name}`,
    smaller: noSmaller,
    run: (env) => ({ returns: cellOf(env, name).value as number | null }),
  };
  const isReturned = returnsError && dice(4) > 0;
  return guarded(
    `if ${test.text}`,
    isReturned ? returns : blockIn(names),
    (env) => (test.run(env) ? env : null),
  );
}

/** Forms that declare an error the framework responds with. */
const DECLARES_ERROR: readonly Maker[] = [
  (names) => {
    const name = names.fresh();
    const error = errorIn(names);
    names.errors.push(name);
    return simple(`${name} := ${error.text}`, (env) =>
      declare(env, name, error.run(env)),
    );
  },
  (names) => {
    const name = names.fresh();
    const declared = simple(`var ${name} error`, (env) =>
      declare(env, name, null),
    );
    const rest = [errorWrittenIn(names, name), errorTestedIn(names, name)];
    names.errors.push(name);
    return inPlace([declared, ...rest]);
  },
];

/** Forms that use an error the program declared. */
const USES_ERROR: readonly Maker[] = [
  (names) => errorWrittenIn(names, pick(names.dice, names.errors)),
  (names) => errorTestedIn(names, pick(names.dice, names.errors)),
  (names) => {
    const name = pick(names.dice, names.errors);
    return simple(`run(func() { ${name} = nil })`, (env) => {
      cellOf(env, name).value = null;
    });
  },
  (names) => {
    const { dice, errors, returnsError } = names;
    const name = pick(dice, errors);
    const given: Expression<number | null> = {
      text: name,
      run: (env) => cellOf(env, name).value as number | null,
    };
    const returned = pick(dice, [errorIn(names), given]);
    const test = testIn(names, 0);
    return returnsError
      ? guarded(
          `if ${test.text}`,
          {
            text: `return ${returned.text}`,
            smaller: noSmaller,
            run: (env) => ({ returns: returned.run(env) }),
          },
          (env) => (test.run(env) ? env : null),
        )
      : errorTestedIn(names, name);
  },
];

function errorStatementIn(names: Names): Statement {
  const { dice, depth, errors, some } = names;
  if (depth >= MAX_DEPTH) {
    return simple("_ = 0", () => undefined);
  }
  const forms = errors.length === 0 ? [] : USES_ERROR;
  return pick(dice, some([...DECLARES_ERROR, ...forms]))(names);
}

function callStatement(call: Call<unknown>, { dice }: Names): Statement {
  const word = pick(dice, ["", "", "", "", "", "", "", "defer", "go"]);
  const later = LATER[word];
  return simple(`${word} ${call.text}`.trim(), (env) => {
    const run = call.ready(env);
    return later === undefined ? run() : later(env, run);
  });
}

function statementIn(names: Names): Statement {
  const { dice, depth, some } = names;
  const drawn = dice(depth < MAX_DEPTH ? 24 : 16);
  if (drawn < 10) {
    return callStatement(callIn(names), names);
  }

  if (drawn < 16) {
    return pick(dice, some([...WRITES, ...KEEPS]))(names);
  }
  return pick(dice, some(drawn < 20 ? CLOSURES : FLOWS))(names);
}

const ADDED: Readonly<Record<Adds, Maker | null>> = {
  nothing: null,
  "contexts left alone": contextStatementIn,
  "contexts for anything": contextStatementIn,
  "services in the receiver": contextStatementIn,
  "any service in the receiver": contextStatementIn,
  "other fields": otherFieldIn,
  "wrappers and failures": wrapperOrFailureIn,
  "errors it returns": errorStatementIn,
  "results of helpers": resultTestedIn,
};

function statementsIn(names: Names, length: number): Statement[] {
  const { adds, added } = names;
  const add = ADDED[adds];
  return Array.from({ length }, () => {
    const isAdded = add !== null && added.dice(3) === 0;
    return [
      ...(isAdded ? [add({ ...names, ...added })] : []),
      statementIn(names),
    ];
  }).flat();
}

export function blockIn(around: Names): Statement {
  const names: Names = {
    ...around,
    depth: around.depth + 1,
    writers: [...around.writers],
    builders: [...around.builders],
    structs: [...around.structs],
    numbers: [...around.numbers],
    pointers: [...around.pointers],
    closures: [...around.closures],
    takers: [...around.takers],
    encoders: [...around.encoders],
    embedding: [...around.embedding],
    contexts: [...around.contexts],
    errors: [...around.errors],
  };
  const { dice } = names;
  const statements = statementsIn(names, 1 + dice(3));
  return listOf(dice(4) === 0 ? [...statements, jumpIn(names)] : statements);
}

/** A function's body. One in eight has a label that its statements can go to. */
function bodyIn(names: Names): Statement {
  const { dice, depth } = names;
  const jumps = dice(8) === 0;
  const own = { ...names, jumps };
  const length = depth === 0 ? 2 + dice(4) : 1 + dice(3);
  const before = statementsIn(own, length);
  if (!jumps) {
    return listOf(before);
  }
  const label: Statement = {
    text: LABEL,
    smaller: noSmaller,
    run: () => "next",
  };
  const after = statementsIn(names, 1 + dice(2));
  return listOf([...before, label, ...after]);
}

const MOST_FORMS = 24;

/**
 * Picks the forms a program uses. Most programs use a few of them many
 * times, which puts the same two next to each other far more often than
 * drawing from all of them does.
 */
function someFormsBy(dice: Dice): Names["some"] {
  const usesAll = dice(4) === 0;
  const uses = Array.from({ length: MOST_FORMS }, () => dice(3) === 0);
  return (forms) => {
    const found = forms.filter((_, at) => uses[at] === true);
    return usesAll || found.length === 0 ? forms : found;
  };
}

/** The program a seed gives. */
export function randomProgram(seed: number, adds: Adds = "nothing"): Program {
  const dice = diceFrom(seed);
  const addedDice = diceFrom(~seed);
  let used = 0;
  const fresh = () => {
    used += 1;
    return `v${used}`;
  };
  const some = someFormsBy(dice);
  const added = { dice: addedDice, some: someFormsBy(addedDice) };
  // In a big program one thing suss leaves in doubt hides a mistake about another, so most are small.
  const depth = dice(3) === 0 ? 0 : MAX_DEPTH - 1;
  const rewritten = new Set<string>();
  const givers =
    adds === "results of helpers" ? giversFrom(addedDice, fresh) : [];
  const named = (helper: number): Names => ({
    dice,
    fresh,
    some,
    helper,
    depth,
    breaks: false,
    continues: false,
    jumps: false,
    writers: ["w", "w", "w"],
    builders: ["b"],
    structs: [],
    numbers: helper === -1 ? [] : ["code"],
    pointers: [],
    closures: [],
    takers: [],
    encoders: [],
    embedding: [],
    adds,
    added,
    contexts: [],
    errors: [],
    returnsError: adds === "errors it returns" && helper === -1,
    rewritten,
    givers,
  });
  return {
    helpers: Array.from({ length: HELPERS }, (_, at) => bodyIn(named(at))),
    handler: bodyIn(named(-1)),
    adds,
    rewritesBuilder: rewritten.size > 0,
    givers,
    inputs: INPUTS,
  };
}

const PRELUDE = `import (
	"encoding/json"
	"io"
	"net/http"

	"example.com/audit"
)

const Fixed = 304

var limit = 303

var chosen = Fixed

func init() {
	limit = 305
	audit.Fill(&chosen, 306)
}

type B struct {
	w      http.ResponseWriter
	status int
}

type Holder struct{ b *B }

type quiet struct {
	http.ResponseWriter
	code int
}

func (q *quiet) WriteHeader(code int) { q.code = code }

func New(w http.ResponseWriter, status int) *B { return &B{w: w, status: status} }

func (b *B) With(code int) *B { b.status = code; return b }

func (b *B) Copy(code int) *B {
	c := *b
	c.status = code
	return &c
}

func (b *B) Write() { b.w.WriteHeader(b.status) }

func (b *B) Finish() {
	b.w.WriteHeader(b.status)
	b.status = 0
	json.NewEncoder(b.w).Encode(1)
}

func (b B) Peek(code int) { b.status = code }

func run(f func()) { f() }

func twice(f func()) {
	for i := 0; i < 2; i++ {
		f()
	}
}

func apply(b *B, options ...func(*B)) {
	for _, option := range options {
		option(b)
	}
}

func put(p *int, v int) { *p = v }

func codeFor(n int) int {
	if n == 1 {
		return audit.Code()
	}
	return Fixed
}

type Outer struct{ *B }

type Options struct{ Status int }

func respond(w http.ResponseWriter, o Options) {
	if o.Status == 0 {
		o.Status = 200
	}
	w.WriteHeader(o.Status)
}

func pair(w http.ResponseWriter) (*B, *B) { return New(w, 303), New(w, 304) }

func later(b *B) func() {
	return func() { b.Write() }
}

var saved *B

func fixSaved() {
	if saved != nil {
		saved.status = 306
	}
}
`;

/**
 * The writer that is also a context, and the functions a program hands it
 * to. The interfaces have no implementation here, except `Saver`.
 */
const CONTEXT_PRELUDE = `
type ResponseWriter interface {
	http.ResponseWriter
	context.Context
}

type Store interface {
	Load(ctx context.Context)
	Trace(ctx context.Context, name string) context.Context
	Span(ctx context.Context) (context.Context, error)
	Each(ctx context.Context, f func())
	InTx(ctx context.Context, f func(tx context.Context))
	Any(v any)
}

type Services struct {
	store Store
	load  func(ctx context.Context)
}

var services *Services

type App struct {
	store Store
	load  func(ctx context.Context)
	quiet quietSaver
	loud  loudSaver
	saver Saver
}

type Saver interface{ Save(ctx context.Context, code int) }

type quietSaver struct{}

func (quietSaver) Save(ctx context.Context, code int) { save(ctx) }

type idleSaver struct{}

func (idleSaver) Save(context.Context, int) {}

type loudSaver struct{}

func (loudSaver) Save(ctx context.Context, code int) { turnBack(ctx, code) }

func quietFor(n int) Saver {
	if n == 1 {
		return idleSaver{}
	}
	return quietSaver{}
}

func saverFor(n int) Saver {
	if n == 1 {
		return loudSaver{}
	}
	return quietSaver{}
}

func same(ctx context.Context) context.Context { return ctx }

func save(ctx context.Context) {
	if ctx.Err() == nil {
		services.store.Load(ctx)
	}
}

func record(ctx context.Context) { audit.Log(ctx) }

func turnBack(ctx context.Context, code int) {
	if w, ok := ctx.(http.ResponseWriter); ok {
		w.WriteHeader(code)
	}
}

func switchOn(ctx context.Context, code int) {
	switch w := ctx.(type) {
	case http.ResponseWriter:
		w.WriteHeader(code)
	}
}

func asAny(v any, code int) { v.(http.ResponseWriter).WriteHeader(code) }
`;

const STATUS_FIELD = "\tstatus int\n}";

const OTHER_FIELD_TYPES = `	status int
	headers http.Header
	clock audit.Clock
	failure *audit.Failure
}`;

/** The methods that use the builder's other fields. */
const FIELDS_PRELUDE = `
func (b *B) Header(name, value string) *B {
	b.headers.Set(name, value)
	return b
}

func (b *B) FirstHeader(name, value string) *B {
	if b.headers == nil {
		b.headers = http.Header{}
	}
	b.headers.Set(name, value)
	return b
}
`;

const FAILURES_PRELUDE = `
func auth(n int, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if n == 2 {
			w.WriteHeader(401)
			return
		}
		next(w, r)
	}
}

func encode(w http.ResponseWriter) error { return json.NewEncoder(w).Encode(1) }

func sendJSON(w http.ResponseWriter, code int) error {
	w.WriteHeader(code)
	return encode(w)
}

func mustSend(w http.ResponseWriter, code int, n int) {
	w.WriteHeader(code)
	if n == 1 {
		panic("late")
	}
}

func check(n int) {
	if n == 3 {
		panic("early")
	}
}
`;

/** Helpers that return an error the framework responds with. */
const ERRORS_PRELUDE = `
func refuse(w http.ResponseWriter, n int) error {
	if n == 2 {
		return web.NewHTTPError(409, "x")
	}
	return nil
}

func turnDown(w http.ResponseWriter, n int) error {
	var err error
	switch n {
	case 1:
		err = web.NewHTTPError(410, "x")
	default:
		err = refuse(w, n)
	}
	if err != nil {
		return err
	}
	return nil
}
`;

const withContexts = (prelude: string): string =>
  `${prelude
    .replaceAll("http.ResponseWriter", "ResponseWriter")
    .replace("import (", 'import (\n\t"context"')}${CONTEXT_PRELUDE}`;

const PRELUDE_FOR: Readonly<Record<Adds, (prelude: string) => string>> = {
  nothing: (prelude) => prelude,
  "contexts left alone": withContexts,
  "contexts for anything": withContexts,
  "services in the receiver": withContexts,
  "any service in the receiver": withContexts,
  "other fields": (prelude) =>
    `${prelude.replace(STATUS_FIELD, OTHER_FIELD_TYPES)}${FIELDS_PRELUDE}`,
  "wrappers and failures": (prelude) => `${prelude}${FAILURES_PRELUDE}`,
  "errors it returns": (prelude) =>
    `${prelude.replace("import (", 'import (\n\t"example.com/web"')}${ERRORS_PRELUDE}`,
  "results of helpers": (prelude) =>
    `${prelude.replace("import (", 'import (\n\t"errors"\n\t"fmt"')}${RESULTS_PRELUDE}`,
};

const CONTEXTS: ReadonlySet<Adds> = new Set([
  "contexts left alone",
  "contexts for anything",
  ...IN_A_METHOD,
]);

/** How the declaration of a program's handler starts. */
export function handlerStart({ adds }: Program): string {
  return IN_A_METHOD.has(adds) ? "func (a *App) handle(" : "func handle(";
}

/** What the program itself wrote, without the functions they all share. */
export function ownText({ givers, helpers, handler }: Program): string {
  return [...givers, ...helpers, handler].map(({ text }) => text).join("\n");
}

/** The Go file of a program. */
export function sourceOf(program: Program, packageName: string): string {
  const { adds, isMiddleware = false } = program;
  const writer = CONTEXTS.has(adds) ? "ResponseWriter" : "http.ResponseWriter";
  const [result, atTheEnd] =
    adds === "errors it returns" ? [" error", "\nreturn nil"] : ["", ""];
  const helpers = program.helpers.map(
    ({ text }, at) =>
      `func h${at}(w ${writer}, b *B, code int, n int, only int) bool {\n${text}\nreturn false\n}`,
  );
  const start = handlerStart(program);
  const [opening, closing] = isMiddleware
    ? [
        `${start}next http.Handler) http.Handler {\n\treturn http.HandlerFunc(func(`,
        "})\n}",
      ]
    : [start, "}"];
  return `package ${packageName}

${PRELUDE_FOR[adds](PRELUDE)}
${[...program.givers.map(({ text }) => text), ...helpers].join("\n\n")}

${opening}w ${writer}, r *http.Request)${result} {
	n := len(r.Method)
	b := New(w, 299)
${program.handler.text}${atTheEnd}
${closing}
`;
}

/** What one run sent, and how each of its tests came out. */
export interface Outcome {
  readonly n: number;
  readonly sent: number | null;
  readonly asked: ReadonlyMap<string, ReadonlySet<boolean>>;
}

type Turns = Pick<World, "libraryActs" | "turn" | "encoders">;

const USUAL_TURNS: readonly Turns[] = [
  { libraryActs: false, turn: null, encoders: "send" },
  { libraryActs: true, turn: 0, encoders: "send" },
];

const INPUTS = 4;

/** How many runs `outcomesOf` gives for a program when none of them stops early. */
export const USUAL_RUNS = INPUTS * USUAL_TURNS.length;

/** Every run of a program, less the ones a panic stops, where the server closes the connection. A goroutine runs at once or never. */
export function outcomesOf(program: Program): Outcome[] {
  return runsUnder(program, USUAL_TURNS);
}

/** Runs in which a goroutine gets its turn between two later statements. */
export function lateOutcomesOf(program: Program): Outcome[] {
  return runsUnder(
    program,
    [1, 2, 3, 5].map((turn) => ({ libraryActs: true, turn, encoders: "send" })),
  );
}

/** Runs in which the encoders whose error the program tests fail. Where the handler then sends nothing, net/http sends a 200 for it, so those runs are left out. */
export function failingOutcomesOf(program: Program): Outcome[] {
  return runsUnder(
    program,
    (["fail at once", "fail late"] as const).flatMap((encoders) =>
      USUAL_TURNS.map((turns) => ({ ...turns, encoders })),
    ),
    null,
  ).filter(({ sent }) => sent !== null);
}

/** `atTheEnd` is the status of a run that sends nothing itself. */
function runsUnder(
  program: Program,
  all: readonly Turns[],
  atTheEnd: number | null = program.adds === "errors it returns" ? null : 200,
): Outcome[] {
  return Array.from({ length: program.inputs }, (_, n) => n).flatMap((n) =>
    all.flatMap((turns) => {
      const world: World = {
        program,
        n,
        ...turns,
        waiting: [],
        sent: null,
        hijacked: false,
        asked: new Map(),
        steps: 0,
        calls: 0,
        panicking: false,
        saved: null,
      };
      const w = serverWriter(world);
      const env: Env = {
        world,
        names: new Map<string, Cell>([
          ["w", { value: w }],
          ["b", { value: { w: { value: w }, status: { value: 299 } } }],
        ]),
        around: null,
        deferred: [],
      };
      try {
        const returned = runBody(program.handler, env);
        if (typeof returned === "number") {
          send(world, returned);
        }
      } catch (error) {
        if (error instanceof Abandoned || error instanceof Panicked) {
          return [];
        }
        throw error;
      }
      const sent = world.sent ?? (world.hijacked ? null : atTheEnd);
      return [{ n, sent, asked: world.asked }];
    }),
  );
}
