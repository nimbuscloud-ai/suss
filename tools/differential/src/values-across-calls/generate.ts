/**
 * Draws a random program from a seed. Everything it draws is well formed,
 * and has at least one request whose path goes through a name.
 */

import { isWellFormed } from "./program.js";

import type {
  Argument,
  Call,
  Func,
  Keeper,
  Outer,
  Param,
  Program,
  Statement,
  Text,
  Thing,
  Value,
} from "./program.js";

class Dice {
  private state: number;

  constructor(seed: number) {
    this.state = Math.imul(seed + 1, 0x9e3779b1) >>> 0;
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(this.state ^ (this.state >>> 15), this.state | 1);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  }

  chance(part: number): boolean {
    return this.next() < part;
  }

  below(count: number): number {
    return Math.floor(this.next() * count);
  }

  pick<T>(list: readonly T[]): T {
    return list[this.below(list.length)] as T;
  }
}

type Kind = "text" | "thing";

/** What the code at one place can use. A block gets a copy, so what it adds ends with it. */
interface Scope {
  texts: string[];
  things: string[];
  jobs: string[];
  functions: Func[];
  readonly gives: Func["gives"];
  readonly isAsync: boolean;
  readonly depth: number;
}

interface Maker {
  readonly weight: number;
  readonly fits?: (scope: Scope) => boolean;
  readonly make: (maker: ProgramMaker, scope: Scope) => Statement;
}

const inner = (scope: Scope): Scope => ({
  ...scope,
  texts: [...scope.texts],
  things: [...scope.things],
  functions: [...scope.functions],
  depth: scope.depth + 1,
});

const PATH: Text = { kind: "path" };

class ProgramMaker {
  private made = 0;

  /** Mistakes about objects are so common that a third of the programs go without them. */
  private readonly hasThings: boolean;

  constructor(readonly dice: Dice) {
    this.hasThings = dice.chance(0.65);
  }

  kind(partOfTexts: number): Kind {
    return this.hasThings && !this.dice.chance(partOfTexts) ? "thing" : "text";
  }

  name(start: string): string {
    this.made += 1;
    return `${start}${this.made}`;
  }

  text(scope: Scope, depth = 0): Text {
    const { dice } = this;
    const results = scope.functions.filter((one) => canUse(one, "text", scope));
    if (depth < 2 && results.length > 0 && dice.chance(0.3)) {
      return { kind: "result", call: this.callTo(dice.pick(results), scope) };
    }

    if (depth < 1 && dice.chance(0.06)) {
      return {
        kind: "either",
        one: this.text(scope, depth + 1),
        other: this.text(scope, depth + 1),
      };
    }

    if (depth < 1 && dice.chance(0.05)) {
      return { kind: "longer", text: this.text(scope, depth + 1) };
    }

    if (scope.things.length > 0 && dice.chance(0.35)) {
      return { kind: "field", of: this.thing(scope, depth + 1, 0) };
    }

    return scope.texts.length > 0 && dice.chance(0.6)
      ? { kind: "name", name: dice.pick(scope.texts) }
      : PATH;
  }

  thing(scope: Scope, depth = 0, fresh = 0.4): Thing {
    const { dice } = this;
    const results = scope.functions.filter((one) =>
      canUse(one, "thing", scope),
    );
    if (depth < 2 && results.length > 0 && dice.chance(0.35)) {
      return { kind: "result", call: this.callTo(dice.pick(results), scope) };
    }

    if (scope.things.length === 0 || dice.chance(fresh)) {
      return {
        kind: "object",
        url: depth < 2 ? this.text(scope, depth + 1) : PATH,
      };
    }

    const known: Thing = { kind: "name", name: dice.pick(scope.things) };
    return fresh > 0 && dice.chance(0.15) ? { kind: "copy", of: known } : known;
  }

  value(kind: Kind, scope: Scope): Value {
    return kind === "text"
      ? { for: "text", value: this.text(scope) }
      : { for: "thing", value: this.thing(scope) };
  }

  callTo(callee: Func, scope: Scope): Call {
    const args: Argument[] = [];
    for (const param of callee.params) {
      if (param.hasDefault && this.dice.chance(0.5)) {
        break;
      }

      args.push(this.argument(param, scope));
    }
    return { to: callee.name, args, waits: scope.isAsync };
  }

  private argument(param: Param, scope: Scope): Argument {
    if (param.for === "job") {
      return {
        for: "job",
        value: { kind: "job", body: this.jobBody(scope) },
      };
    }

    return param.for === "text"
      ? { for: "text", value: this.text(scope, 1) }
      : { for: "thing", value: this.thing(scope, 1, 0.2) };
  }

  jobBody(scope: Scope): Statement[] {
    return this.block({ ...inner(scope), isAsync: false, gives: null }, 2);
  }

  params(allowJob: boolean): Param[] {
    const { dice } = this;
    const params: Param[] = [];
    for (let i = dice.below(3); i > 0; i--) {
      const kind = this.kind(0.5);
      params.push({
        name: this.name(kind === "text" ? "path" : "opts"),
        for: kind,
        hasDefault: false,
      });
    }
    const last = params.at(-1);
    if (last?.for === "text" && dice.chance(0.3)) {
      params[params.length - 1] = { ...last, hasDefault: true };
    } else if (allowJob && dice.chance(0.2)) {
      params.push({ name: this.name("work"), for: "job", hasDefault: false });
    }
    return params;
  }

  signature(allowJob: boolean, start: string): Func {
    const { dice } = this;
    return {
      name: this.name(start),
      isAsync: dice.chance(0.35),
      params: this.params(allowJob),
      gives: dice.chance(0.5) ? this.kind(0.5) : null,
      body: [],
    };
  }

  bodyOf(func: Func, around: Scope, size: number): Func {
    const named = (kind: Param["for"]): string[] =>
      func.params.filter((one) => one.for === kind).map((one) => one.name);
    const scope: Scope = {
      ...inner(around),
      texts: [...around.texts, ...named("text")],
      things: [...around.things, ...named("thing")],
      jobs: named("job"),
      gives: func.gives,
      isAsync: func.isAsync,
      depth: 0,
    };
    const body = this.block(scope, size);
    const last = body.at(-1);
    if (func.gives !== null && last?.kind !== "return") {
      body.push({ kind: "return", value: this.value(func.gives, scope) });
    }

    return { ...func, body };
  }

  block(scope: Scope, most: number): Statement[] {
    const statements: Statement[] = [];
    for (let i = 1 + this.dice.below(most); i > 0; i--) {
      const statement = this.statement(scope);
      statements.push(statement);
      if (statement.kind === "return" || statement.kind === "fail") {
        break;
      }
    }
    return statements;
  }

  statement(scope: Scope): Statement {
    const fitting = MAKERS.filter((one) => one.fits?.(scope) ?? true);
    const total = fitting.reduce((sum, one) => sum + one.weight, 0);
    let at = this.dice.next() * total;
    const maker = fitting.find((one) => {
      at -= one.weight;
      return at < 0;
    });
    return (maker ?? (fitting[0] as Maker)).make(this, scope);
  }

  program(): Program {
    const { dice } = this;
    const nothing: Scope = {
      texts: [],
      things: [],
      jobs: [],
      functions: [],
      gives: null,
      isAsync: false,
      depth: 0,
    };
    const outer = Array.from({ length: 1 + dice.below(2) }, () => this.outer());
    const signatures = Array.from({ length: 1 + dice.below(3) }, () =>
      this.signature(true, "step"),
    );
    const named = (kind: Kind): string[] =>
      outer.filter((one) => one.for === kind).map((one) => one.name);
    const shared: Scope = {
      ...nothing,
      texts: named("text"),
      things: named("thing"),
      functions: signatures,
    };
    const functions = signatures.map((one) => this.bodyOf(one, shared, 5));
    const isSplit = dice.chance(0.2);
    const main = this.bodyOf(
      {
        name: "main",
        isAsync: dice.chance(0.6),
        params: [],
        gives: null,
        body: [],
      },
      isSplit ? { ...nothing, functions: signatures } : shared,
      10,
    );
    return {
      outer,
      functions,
      main,
      style: dice.chance(0.3) ? "class" : "module",
      isSplit,
      startsItself: dice.chance(0.5),
    };
  }

  private outer(): Outer {
    const { dice } = this;
    if (this.kind(0.5) === "text") {
      return {
        name: this.name("url"),
        for: "text",
        starts: { for: "text", value: PATH },
      };
    }

    const starts: Value = {
      for: "thing",
      value: { kind: "object", url: PATH },
    };
    return {
      name: this.name("conf"),
      for: "thing",
      starts: dice.chance(0.2) ? null : starts,
    };
  }
}

const FRESH: Record<Kind, Value> = {
  text: { for: "text", value: PATH },
  thing: { for: "thing", value: { kind: "object", url: PATH } },
};

/** `url = url` changes nothing, so a name that would get itself gets a new value. */
function write(
  maker: ProgramMaker,
  scope: Scope,
  kind: Kind,
  name: string,
): Statement {
  const drawn = maker.value(kind, scope);
  const isItself = drawn.value.kind === "name" && drawn.value.name === name;
  return { kind: "write", name, value: isItself ? FRESH[kind] : drawn };
}

function writeField(maker: ProgramMaker, scope: Scope, of: string): Statement {
  const drawn = maker.text(scope, 1);
  const isItself =
    drawn.kind === "field" && drawn.of.kind === "name" && drawn.of.name === of;
  return { kind: "writeField", of, url: isItself ? PATH : drawn };
}

const canUse = (one: Func, kind: Kind, scope: Scope): boolean =>
  one.gives === kind &&
  (!one.isAsync || scope.isAsync) &&
  callable(scope).includes(one);

const hasRoom = ({ depth }: Scope): boolean => depth < 3;

/** A function that takes a job needs room for the job's own statements. */
const callable = (scope: Scope): readonly Func[] =>
  hasRoom(scope)
    ? scope.functions
    : scope.functions.filter(
        ({ params }) => !params.some((param) => param.for === "job"),
      );

const KEEPERS: readonly Keeper[] = ["list", "timer", "library"];

const MAKERS: readonly Maker[] = [
  {
    weight: 9,
    fits: ({ texts }) => texts.length > 0,
    make: (maker, scope) =>
      write(maker, scope, "text", maker.dice.pick(scope.texts)),
  },
  {
    weight: 4,
    fits: ({ things }) => things.length > 0,
    make: (maker, scope) =>
      write(maker, scope, "thing", maker.dice.pick(scope.things)),
  },
  {
    weight: 5,
    make: (maker, scope) => {
      const kind = maker.kind(0.4);
      const value = maker.value(kind, scope);
      const name = maker.name(kind);
      scope[kind === "text" ? "texts" : "things"].push(name);
      return { kind: "declare", name, value };
    },
  },
  {
    weight: 9,
    fits: ({ things }) => things.length > 0,
    make: (maker, scope) =>
      writeField(maker, scope, maker.dice.pick(scope.things)),
  },
  {
    weight: 24,
    make: (maker, scope) => ({ kind: "send", path: maker.text(scope) }),
  },
  {
    weight: 14,
    fits: (scope) => callable(scope).length > 0,
    make: (maker, scope) => {
      const callee = maker.dice.pick(callable(scope));
      const call = maker.callTo(callee, scope);
      const isStarted = callee.isAsync && maker.dice.chance(0.3);
      return {
        kind: "call",
        call: { ...call, waits: call.waits && !isStarted },
      };
    },
  },
  {
    weight: 12,
    fits: ({ jobs }) => jobs.length > 0,
    make: (maker, scope) => ({
      kind: "runJob",
      name: maker.dice.pick(scope.jobs),
    }),
  },
  {
    weight: 5,
    fits: hasRoom,
    make: (maker, scope) => ({
      kind: "branch",
      test: { kind: "flag" },
      body: maker.block(inner(scope), 2),
      otherwise: maker.dice.chance(0.3) ? maker.block(inner(scope), 2) : [],
    }),
  },
  {
    weight: 3,
    fits: ({ things }) => things.length > 0,
    make: (maker, scope) => {
      const name = maker.dice.pick(scope.things);
      return {
        kind: "branch",
        test: { kind: "unset", name },
        body: [write(maker, scope, "thing", name)],
        otherwise: [],
      };
    },
  },
  {
    weight: 1,
    fits: hasRoom,
    make: (maker, scope) => ({
      kind: "loop",
      body: maker.block(inner(scope), 2),
    }),
  },
  {
    weight: 3,
    fits: hasRoom,
    make: (maker, scope) => ({
      kind: "guard",
      body: maker.block(inner(scope), 3),
      caught: maker.dice.chance(0.6) ? maker.block(inner(scope), 2) : [],
    }),
  },
  {
    weight: 1,
    fits: ({ depth }) => depth > 0,
    make: () => ({ kind: "fail" }),
  },
  { weight: 2, make: () => ({ kind: "check" }) },
  {
    weight: 4,
    fits: ({ isAsync }) => isAsync,
    make: () => ({ kind: "wait" }),
  },
  {
    weight: 2,
    fits: ({ gives, depth }) => gives !== null && depth > 0,
    make: (maker, scope) => ({
      kind: "return",
      value: maker.value(scope.gives ?? "text", scope),
    }),
  },
  {
    weight: 2,
    fits: hasRoom,
    make: (maker, scope) => {
      const func = maker.signature(false, "inner");
      const made = maker.bodyOf(func, scope, 2);
      scope.functions.push(made);
      return { kind: "define", made };
    },
  },
  {
    weight: 4,
    fits: hasRoom,
    make: (maker, scope) => ({
      kind: "store",
      keeper: maker.dice.pick(KEEPERS),
      body: maker.jobBody(scope),
    }),
  },
  { weight: 2, make: () => ({ kind: "runStored" }) },
  {
    weight: 1,
    fits: ({ things }) => things.length > 0,
    make: (maker, scope) => ({
      kind: "handOver",
      name: maker.dice.pick(scope.things),
    }),
  },
];

const sendsSomething = ({ functions, main }: Program): boolean =>
  /"kind":"send","path":\{"kind":"(?!path)/.test(
    JSON.stringify([functions, main]),
  );

export function randomProgram(seed: number): Program {
  for (let attempt = 0; attempt < 1000; attempt++) {
    const program = new ProgramMaker(new Dice(seed * 1000 + attempt)).program();
    if (isWellFormed(program) && sendsSomething(program)) {
      return program;
    }
  }
  throw new Error(`seed ${seed} gives no well formed program`);
}
