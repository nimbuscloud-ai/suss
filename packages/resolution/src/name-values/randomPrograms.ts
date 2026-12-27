/**
 * Small random programs for the tests, and a machine that runs one. The
 * machine picks every branch, throw and call of a function at random, so
 * enough runs show what a name can have at each read.
 */

import fc from "fast-check";

import { type Body, type Line, partsOf, type Statement } from "./statements.js";

/** A program before its keys, names and labels are filled in. A number picks one of what is in reach. */
type Plan =
  | { readonly kind: "read" | "write" | "passed"; readonly name: number }
  | { readonly kind: "leave"; readonly to: number }
  | { readonly kind: "return" | "throw" | "others" }
  | {
      readonly kind: "function" | "loop";
      readonly hasOwn: boolean;
      readonly body: Plan[];
    }
  | { readonly kind: "block"; readonly body: Plan[] }
  | { readonly kind: "either"; readonly arms: [Plan[], Plan[]] }
  | {
      readonly kind: "try";
      readonly body: Plan[];
      readonly handlers: Plan[][];
      readonly after: Plan[];
      readonly cleanup: Plan[] | null;
    };

const number = fc.nat({ max: 5 });

const line = fc.record({
  kind: fc.constantFrom("read" as const, "write" as const, "passed" as const),
  name: number,
});

const exit = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({ kind: fc.constant("leave" as const), to: number }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constantFrom("return" as const, "throw" as const),
    }),
  },
);

/** What a program may have in it besides branches, loops and tries that only catch. */
export interface Extras {
  readonly functions: boolean;
  readonly cleanups: boolean;
}

function plansWith({ functions, cleanups }: Extras): fc.Arbitrary<Plan[]> {
  const { body } = fc.letrec<{ body: Plan[]; plan: Plan }>((tie) => {
    const inside = tie("body");
    const cleanup: fc.Arbitrary<Plan[] | null> = cleanups
      ? fc.option(inside)
      : fc.constant(null);
    const nested: fc.WeightedArbitrary<Plan>[] = [
      {
        weight: 3,
        arbitrary: fc.record({
          kind: fc.constant("either" as const),
          arms: fc.tuple(inside, inside),
        }),
      },
      {
        weight: 3,
        arbitrary: fc.record({
          kind: fc.constant("loop" as const),
          hasOwn: fc.boolean(),
          body: inside,
        }),
      },
      {
        weight: 1,
        arbitrary: fc.record({
          kind: fc.constant("block" as const),
          body: inside,
        }),
      },
      {
        weight: 3,
        arbitrary: fc.record({
          kind: fc.constant("try" as const),
          body: inside,
          handlers: fc.array(inside, { maxLength: 1 }),
          after: fc.oneof({ weight: 3, arbitrary: fc.constant([]) }, inside),
          cleanup,
        }),
      },
    ];
    if (functions) {
      nested.push({
        weight: 2,
        arbitrary: fc.record({
          kind: fc.constant("function" as const),
          hasOwn: fc.boolean(),
          body: inside,
        }),
      });
      nested.push({
        weight: 6,
        arbitrary: fc.record({ kind: fc.constant("others" as const) }),
      });
    }
    return {
      body: fc.array(tie("plan"), { maxLength: 5 }),
      plan: fc.oneof(
        { maxDepth: 4, depthIdentifier: "plan" },
        { weight: 12, arbitrary: line },
        { weight: 2, arbitrary: exit },
        ...nested,
      ),
    };
  });
  return body;
}

export const programs = (extras: Extras): fc.Arbitrary<Statement[]> =>
  plansWith(extras).map((plan) => new Builder().body(plan, ["x", "y"], []));

class Builder {
  private made = 0;

  body(
    plans: readonly Plan[],
    names: readonly string[],
    labels: readonly string[],
  ): Statement[] {
    return plans.flatMap((plan) => this.one(plan, names, labels));
  }

  private one(
    plan: Plan,
    names: readonly string[],
    labels: readonly string[],
  ): Statement[] {
    const build = this.builders[plan.kind] as (
      one: Plan,
      names: readonly string[],
      labels: readonly string[],
    ) => Statement[];
    return build(plan, names, labels);
  }

  private readonly builders: {
    readonly [K in Plan["kind"]]: (
      plan: Extract<Plan, { kind: K }>,
      names: readonly string[],
      labels: readonly string[],
    ) => Statement[];
  } = {
    read: ({ name }, names) => [this.line("read", name, names)],
    write: ({ name }, names) => [this.line("write", name, names)],
    passed: ({ name }, names) => [this.line("passed", name, names)],
    leave: ({ to }, _names, labels) => {
      const label = labels[to % Math.max(labels.length, 1)];
      return label === undefined
        ? [{ kind: "return" }]
        : [{ kind: "leave", label }];
    },
    return: () => [{ kind: "return" }],
    throw: () => [{ kind: "throw" }],
    others: () => [{ kind: "line", line: { kind: "others" } }],
    either: ({ arms: [left, right] }, names, labels) => [
      {
        kind: "either",
        arms: [this.body(left, names, labels), this.body(right, names, labels)],
      },
    ],
    block: ({ body }, names, labels) => {
      const label = this.fresh("L");
      return [
        {
          kind: "block",
          label,
          body: this.body(body, names, [...labels, label]),
        },
      ];
    },
    // Each round may end the loop, so what comes after it runs at times.
    loop: ({ hasOwn, body }, names, labels) => {
      const label = this.fresh("L");
      const own = hasOwn ? [this.fresh("own")] : [];
      return [
        {
          kind: "block",
          label,
          body: [
            {
              kind: "loop",
              startsNew: (name) => own.includes(name),
              body: [
                { kind: "either", arms: [[{ kind: "leave", label }], []] },
                ...this.body(body, [...names, ...own], [...labels, label]),
              ],
            },
          ],
        },
      ];
    },
    function: ({ hasOwn, body }, names) => {
      const own = hasOwn ? [this.fresh("own")] : [];
      const made: Body = {
        statements: this.body(body, [...names, ...own], []),
        startsNew: (name) => own.includes(name),
      };
      return [
        {
          kind: "line",
          line: { kind: "function", body: made, calledBy: null },
        },
      ];
    },
    try: ({ body, handlers, after, cleanup }, names, labels) => [
      {
        kind: "try",
        body: this.body(body, names, labels),
        handlers: handlers.map((one) => this.body(one, names, labels)),
        after: this.body(after, names, labels),
        cleanup: cleanup === null ? null : this.body(cleanup, names, labels),
      },
    ],
  };

  private line(
    kind: "read" | "write" | "passed",
    name: number,
    names: readonly string[],
  ): Statement {
    return {
      kind: "line",
      line: {
        kind,
        key: this.fresh(kind),
        name: names[name % names.length] as string,
      },
    };
  }

  private fresh(start: string): string {
    return `${start}${this.made++}`;
  }
}

/** How a path leaves a statement. */
class Leave {
  constructor(readonly how: string) {}
}

const TOO_LONG = Symbol("too long");

/** What a write gave a name, and the tests that it has passed since. */
interface Value {
  readonly write: string;
  readonly passed: Set<string>;
}

/** The variables in reach. A function keeps those of the place that made it. */
interface Variables {
  readonly own: Map<string, Value | null>;
  readonly around: Variables | null;
}

/** For each read, the writes it got its value from, and the tests that each one's value had always passed by then. */
export type Seen = Map<string, Map<string, ReadonlySet<string>>>;

/** What the reads got over `runs` runs. */
export function writesSeen(
  statements: readonly Statement[],
  runs: number,
): Seen {
  const seen: Seen = new Map();
  for (let seed = 1; seed <= runs; seed++) {
    new Run(seed, seen).program(statements);
  }
  return seen;
}

class Run {
  private variables: Variables = { own: new Map(), around: null };
  private readonly made: { body: Body; variables: Variables }[] = [];
  private steps = 0;
  /** How many tries are around the statement that runs. */
  private tries = 0;
  private calls = 0;

  constructor(
    private state: number,
    private readonly seen: Seen,
  ) {}

  program(statements: readonly Statement[]): void {
    try {
      this.endingEarly(() => this.block(statements));
      for (let i = 0; i < 4; i++) {
        this.mayCall();
      }
    } catch (error) {
      if (error !== TOO_LONG) {
        throw error;
      }
    }
  }

  private random(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(this.state ^ (this.state >>> 15), this.state | 1);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  }

  /** Runs work that a `return` or a `throw` may end. */
  private endingEarly(work: () => void): void {
    try {
      work();
    } catch (error) {
      if (!(error instanceof Leave)) {
        throw error;
      }
    }
  }

  /** Runs some of the functions that the program got to. */
  private mayCall(): void {
    while (this.calls < 3 && this.made.length > 0 && this.random() < 0.6) {
      const next = this.made[
        Math.floor(this.random() * this.made.length)
      ] as (typeof this.made)[number];
      const { variables, tries } = this;
      this.calls++;
      this.tries = 0;
      this.variables = { own: new Map(), around: next.variables };
      this.start(next.body.startsNew, next.body.statements);
      this.endingEarly(() => this.block(next.body.statements));
      this.variables = variables;
      this.tries = tries;
      this.calls--;
    }
  }

  /** Makes a new one of each name a function or a round of a loop has of its own. */
  private start(
    startsNew: (name: string) => boolean,
    statements: readonly Statement[],
  ): void {
    namesIn(statements)
      .filter(startsNew)
      .forEach((name) => this.variables.own.set(name, null));
  }

  private whereIs(name: string): Map<string, Value | null> {
    let at = this.variables;
    while (!at.own.has(name) && at.around !== null) {
      at = at.around;
    }
    return at.own;
  }

  private block(statements: readonly Statement[]): void {
    for (const statement of statements) {
      const run = this.runs[statement.kind] as (one: Statement) => void;
      run(statement);
    }
  }

  private line(one: Line): void {
    if (++this.steps > 300) {
      throw TOO_LONG;
    }
    if (one.kind === "others") {
      this.mayCall();
    }
    if (this.tries > 0 && this.random() < 0.08) {
      throw new Leave("throw");
    }
    if (one.kind === "function") {
      this.made.push({ body: one.body, variables: this.variables });
      return;
    }
    if (one.kind === "mention" || one.kind === "others") {
      return;
    }
    if (one.kind === "write") {
      const value = { write: one.key, passed: new Set<string>() };
      this.whereIs(one.name).set(one.name, value);
      return;
    }
    const value = this.whereIs(one.name).get(one.name) ?? null;
    if (one.kind === "passed") {
      value?.passed.add(one.key);
      return;
    }
    this.readGets(one.key, value);
  }

  private readGets(read: string, value: Value | null): void {
    const known = this.seen.get(read) ?? new Map();
    this.seen.set(read, known);
    if (value !== null) {
      const { write, passed } = value;
      const before = known.get(write) ?? passed;
      known.set(write, new Set([...before].filter((test) => passed.has(test))));
    }
  }

  private readonly runs: {
    readonly [K in Statement["kind"]]: (
      statement: Extract<Statement, { kind: K }>,
    ) => void;
  } = {
    line: ({ line: one }) => this.line(one),
    leave: ({ label }) => {
      throw new Leave(label);
    },
    return: () => {
      throw new Leave("return");
    },
    throw: () => {
      throw new Leave("throw");
    },
    either: ({ arms }) => this.block(arms[this.random() < 0.5 ? 0 : 1]),
    block: ({ label, body }) => this.catching(label, () => this.block(body)),
    loop: ({ body, startsNew }) => {
      const around = this.variables;
      try {
        for (;;) {
          if (++this.steps > 300) {
            throw TOO_LONG;
          }
          this.variables = { own: new Map(), around };
          this.start(startsNew, body);
          this.block(body);
        }
      } finally {
        this.variables = around;
      }
    },
    try: ({ body, handlers, after, cleanup }) => {
      let left: unknown = null;
      try {
        this.guarded(body, handlers, after);
      } catch (error) {
        left = error;
      }
      if (left === null || left instanceof Leave) {
        this.block(cleanup ?? []);
      }
      if (left !== null) {
        throw left;
      }
    },
  };

  private guarded(
    body: readonly Statement[],
    [handler]: readonly (readonly Statement[])[],
    after: readonly Statement[],
  ): void {
    const { tries } = this;
    this.tries++;
    let threw = false;
    try {
      this.catching(handler === undefined ? null : "throw", () => {
        threw = true;
        this.block(body);
        threw = false;
      });
    } finally {
      this.tries = tries;
    }
    this.block(threw ? (handler ?? []) : after);
  }

  /** Runs work and goes on after it when it leaves this way. */
  private catching(how: string | null, work: () => void): void {
    const { variables } = this;
    try {
      work();
    } catch (error) {
      if (!(error instanceof Leave) || error.how !== how) {
        throw error;
      }
      this.variables = variables;
    }
  }
}

function namesIn(statements: readonly Statement[]): string[] {
  return statements.flatMap((one) => {
    if (one.kind !== "line") {
      return partsOf(one).flatMap(namesIn);
    }
    return one.line.kind === "function"
      ? namesIn(one.line.body.statements)
      : "key" in one.line
        ? [one.line.name]
        : [];
  });
}

function shownLine(line: Line, indent: string): string {
  if (line.kind === "function") {
    return `${indent}function {\n${shown(line.body.statements, `${indent}  `)}${indent}}\n`;
  }
  const words = [line.kind, "name" in line ? line.name : "", keyIn(line)];
  return `${indent}${words.filter((one) => one !== "").join(" ")}\n`;
}

const keyIn = (line: Line): string => ("key" in line ? line.key : "");

/** The program as text, for a failing test. */
export function shown(statements: readonly Statement[], indent = ""): string {
  const inner = `${indent}  `;
  return statements
    .map((one) => {
      if (one.kind === "line") {
        return shownLine(one.line, indent);
      }
      const label = "label" in one ? ` ${one.label}` : "";
      return `${indent}${one.kind}${label}\n${partsOf(one)
        .map((part) => `${indent}{\n${shown(part, inner)}${indent}}\n`)
        .join("")}`;
    })
    .join("");
}
