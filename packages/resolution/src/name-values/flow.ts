/**
 * How a construct runs, said once for every language. An adapter has a
 * table from its node types to a `Flow`, and `statementsOf` turns a body
 * into the few statements the rest of this folder reads.
 *
 * A node the table has nothing for runs its children in order, which is
 * right for an expression. A statement isn't safe that way, so a table
 * says `unknown` for one it doesn't cover: any part of it may run, any
 * number of times, and nothing before it is hidden.
 */

import { placeAtMention } from "./placing.js";
import {
  type Body,
  hasLines,
  type Line,
  leavesPast,
  type StartsNew,
  type Statement,
} from "./statements.js";

/**
 * One part of a construct: a node, or a flow where no node of its own
 * says what runs, as for the write in `a ||= b`. A part the source leaves
 * out is null or undefined.
 */
export type Part<N> = N | InlineFlow<N> | null | undefined;

/** Parts in the order they run. */
export type Parts<N> = readonly Part<N>[];

interface InOrder<N> {
  readonly does: "inOrder";
  readonly parts: Parts<N>;
}

/** One of two arms, after what decides between them. */
interface Choose<N> {
  readonly does: "choose";
  readonly first: Parts<N>;
  readonly arms: readonly [Parts<N>, Parts<N>];
}

/** The name at `target` gets a value. What works the value out comes before it. */
interface Write<N> {
  readonly does: "write";
  readonly target: N;
}

type Jump = "break" | "continue" | "retry" | "redo";

interface Leave<N> {
  readonly does: "leave";
  readonly first: Parts<N>;
  readonly how: "return" | "throw" | Jump;
  /** The label it goes to, when the source writes one. */
  readonly to?: string | undefined;
}

/** A body that starts again when something in it says so, as Ruby's `redo` does. */
interface Rerun<N> {
  readonly does: "rerun";
  readonly body: Parts<N>;
}

/** The flows a construct can have as a part. */
export type InlineFlow<N> =
  | InOrder<N>
  | Choose<N>
  | Write<N>
  | Leave<N>
  | Rerun<N>;

/**
 * Statements whose names end with them, as those of a block in JavaScript
 * do. A function that has a name runs no sooner than the first of them that
 * mentions it. A `try` in Python isn't one of these, since what comes after
 * it can call a function made in it.
 */
interface Scope<N> {
  readonly does: "scope";
  readonly statements: Parts<N>;
}

interface Repeat<N> {
  readonly does: "repeat";
  readonly before: Parts<N>;
  readonly test?: Parts<N>;
  /** Whether the test runs after the round instead of before it. */
  readonly testLast?: boolean;
  /** Whether only a way out in the round ends it, as in `while (true)`. */
  readonly endless?: boolean;
  readonly round: Parts<N>;
  /** Runs after each round, `continue` or not. */
  readonly step?: Parts<N>;
  /** Runs once the test ends the loop, and not after a `break`. */
  readonly after?: Parts<N>;
}

/** One case of a `switch`, a `case` or a `match`. A test runs only when none before it matched. */
export interface Case<N> {
  readonly first: Parts<N>;
  /** Runs once the test matched, as the names a pattern binds and its guard. */
  readonly matched?: Parts<N>;
  /** Whether the next test can still run after that. */
  readonly mayRefuse?: boolean;
  readonly isDefault?: boolean;
  readonly body: Parts<N>;
  /** Whether the body goes on into the next one, as in JavaScript. */
  readonly falls: boolean;
}

interface Switch<N> {
  readonly does: "switch";
  readonly first: Parts<N>;
  readonly cases: readonly Case<N>[];
  readonly endsOnBreak: boolean;
  /** Whether it throws when nothing matches, as Ruby's `case ... in` does. */
  readonly throwsWithoutMatch?: boolean;
}

interface Guard<N> {
  readonly does: "guard";
  readonly body: Parts<N>;
  readonly handlers: readonly Parts<N>[];
  readonly after: Parts<N>;
  readonly cleanup: Parts<N>;
}

/** A statement with a label a `break` or a `continue` can go to. */
interface Labelled<N> {
  readonly does: "labelled";
  readonly label: string;
  readonly body: N;
}

/** A function or a class: `body` runs at any time after this, and the rest now. */
interface Later<N> {
  readonly does: "later";
  readonly now: Parts<N>;
  readonly body: Parts<N>;
  /** Runs right after the function is made, as a class's static parts do. */
  readonly after?: Parts<N>;
  /** The name other code calls it by, when it can't run before that name is mentioned. */
  readonly name: N | null;
}

/** How one construct runs. */
export type Flow<N> =
  | InlineFlow<N>
  | Scope<N>
  | Repeat<N>
  | Switch<N>
  | Guard<N>
  | Labelled<N>
  | Later<N>
  | { readonly does: "read" }
  | { readonly does: "nothing" }
  /** A statement the table doesn't cover. */
  | { readonly does: "unknown" };

/** What an adapter says about one language, and about the names a caller asked for. */
export interface Language<N extends object> {
  /** Undefined for a node whose children run in order. */
  flowOf(node: N): Flow<N> | undefined;
  childrenOf(node: N): readonly N[];
  /**
   * The key of the name a node reads or writes, or null for a name nobody
   * asked about and for a write that leaves the name what it was.
   */
  nameAt(node: N, use: "read" | "write"): string | null;
  keyOf(node: N): string;
  /** Whether each run of this function, or each round of this loop, has a new one of the name. */
  startsNew(name: string, inside: N): boolean;
  /** The name a function is called by when this node is one, and null for any other name. */
  functionNamed(node: N): string | null;
  /**
   * Whether any of this can happen in a node, or a path can leave there.
   * The walk goes past a node where it can't, and most of a body is like
   * that. Without this it looks into every node.
   */
  matters?(node: N): boolean;
}

/** Where a jump goes from inside a construct. */
interface Around<N> {
  /** The label the source writes, and the statement it is on. */
  readonly label?: string;
  readonly on?: N;
  /** The block each jump leaves. */
  readonly goesTo: Partial<Record<Jump, string>>;
}

type OfKind<N, K extends Flow<N>["does"]> = Extract<Flow<N>, { does: K }>;

type InlineKind = InlineFlow<object>["does"];

/** What a body does to the names `language` was asked about. */
export function statementsOf<N extends object>(
  roots: Parts<N>,
  language: Language<N>,
): Statement[] {
  return new Lowering(language).scope(roots);
}

class Lowering<N extends object> {
  private labels = 0;
  /** The blocks something leaves. One that nothing leaves is written without its label. */
  private readonly left = new Set<string>();
  private around: Around<N>[] = [];

  constructor(private readonly language: Language<N>) {}

  scope(parts: Parts<N>): Statement[] {
    return placeAtMention(this.all(parts));
  }

  private all(parts: Parts<N>): Statement[] {
    const found: Statement[] = [];
    for (const part of parts) {
      if (part !== null && part !== undefined) {
        for (const statement of this.one(part)) {
          found.push(statement);
        }
      }
    }
    return found;
  }

  private one(part: N | InlineFlow<N>): readonly Statement[] {
    if (isFlow(part)) {
      const lower = this.inline[part.does] as (
        flow: InlineFlow<N>,
      ) => readonly Statement[];
      return lower(part);
    }
    if (this.language.matters?.(part) === false) {
      return NOTHING;
    }
    const flow = this.language.flowOf(part);
    if (flow === undefined) {
      return this.all(this.language.childrenOf(part));
    }
    const lower = this.table[flow.does] as (
      flow: Flow<N>,
      node: N,
    ) => readonly Statement[];
    return lower(flow, part);
  }

  private readonly inline: {
    readonly [K in InlineKind]: (flow: OfKind<N, K>) => readonly Statement[];
  } = {
    inOrder: ({ parts }) => this.all(parts),

    choose: ({ first, arms: [left, right] }) => [
      ...this.all(first),
      ...either(this.all(left), this.all(right)),
    ],

    write: ({ target }) => this.nameLine("write", target),

    leave: ({ first, how, to }) => [...this.all(first), this.jump(how, to)],

    rerun: ({ body }) => {
      const again = this.newLabel();
      return this.again(
        again,
        this.inside({ goesTo: { redo: again } }, () => this.all(body)),
      );
    },
  };

  private readonly table: {
    readonly [K in Flow<N>["does"]]: (
      flow: OfKind<N, K>,
      node: N,
    ) => readonly Statement[];
  } = {
    ...this.inline,

    scope: ({ statements }) => this.scope(statements),

    repeat: (flow, node) => this.repeat(flow, node),

    switch: (flow) => this.switch(flow),

    guard: (flow) => this.guard(flow),

    labelled: ({ label, body }) => {
      const done = this.newLabel();
      return this.block(
        done,
        this.inside({ label, on: body, goesTo: { break: done } }, () =>
          this.one(body),
        ),
      );
    },

    later: ({ now, body, after = [], name }, node) => {
      const { around } = this;
      this.around = [];
      const statements = this.scope(body);
      this.around = around;
      return [
        ...this.all(now),
        ...(hasLines(statements)
          ? [this.functionMade(statements, node, name)]
          : []),
        ...this.all(after),
      ];
    },

    read: (_flow, node) => {
      const mentioned = this.language.functionNamed(node);
      return [
        ...this.nameLine("read", node),
        ...(mentioned === null
          ? []
          : [lineOf({ kind: "mention", name: mentioned })]),
      ];
    },

    nothing: () => [],

    unknown: (_flow, node) => {
      const parts = this.language
        .childrenOf(node)
        .map((child) => this.one(child))
        .filter((part) => part.length > 0);
      if (parts.length === 0) {
        return [];
      }
      const done = this.newLabel();
      return this.block(done, [
        this.loop(node, [
          ...sometimes([this.leave(done)]),
          ...parts.flatMap(sometimes),
        ]),
      ]);
    },
  };

  // The constructs with more than one part.

  private repeat(
    {
      before,
      test = [],
      testLast = false,
      endless = false,
      round,
      step = [],
      after = [],
    }: Repeat<N>,
    node: N,
  ): Statement[] {
    const first = this.all(before);
    const testFailed = this.newLabel();
    const next = this.newLabel();
    // A `break` goes past what runs once the test fails.
    const done = after.length === 0 ? testFailed : this.newLabel();
    const outer = this.around.at(-1);
    if (outer?.label !== undefined && outer.on === node) {
      outer.goesTo.continue = next;
    }
    const [check, main] = this.inside(
      { goesTo: { break: done, continue: next } },
      () => [
        [
          ...this.all(test),
          ...(endless ? [] : sometimes([this.leave(testFailed)])),
        ],
        [...this.block(next, this.all(round)), ...this.all(step)],
      ],
    );
    const loop = this.loop(
      node,
      testLast ? [...main, ...check] : [...check, ...main],
    );
    const matters =
      hasLines(loop.body) || leavesPast(loop.body, [testFailed, next]);
    const rounds = matters ? this.block(testFailed, [loop]) : [];
    return after.length === 0
      ? [...first, ...rounds]
      : [...first, ...this.block(done, [...rounds, ...this.all(after)])];
  }

  /** Each test can leave for its body, and the bodies come after all the tests. */
  private switch({
    first,
    cases,
    endsOnBreak,
    throwsWithoutMatch = false,
  }: Switch<N>): Statement[] {
    const done = this.newLabel();
    const entries = cases.map(() => this.newLabel());
    const goTo = (index: number): Statement =>
      this.leave(entries[index] as string);
    const other = cases.findIndex((one) => one.isDefault === true);
    const tests = cases.flatMap((one, index) =>
      index === other
        ? []
        : [
            ...this.all(one.first),
            ...sometimes([
              ...this.all(one.matched ?? []),
              ...(one.mayRefuse === true
                ? sometimes([goTo(index)])
                : [goTo(index)]),
            ]),
          ],
    );
    const withoutMatch = (): Statement =>
      throwsWithoutMatch ? THROW : this.leave(done);

    let whole: Statement[] = [
      ...tests,
      other === -1 ? withoutMatch() : goTo(other),
    ];
    cases.forEach((one, index) => {
      const body = this.inside(
        { goesTo: endsOnBreak ? { break: done } : {} },
        () => this.all(one.body),
      );
      whole = [
        ...this.block(entries[index] as string, whole),
        ...body,
        ...(one.falls ? [] : [this.leave(done)]),
      ];
    });
    return [
      ...this.all(first),
      ...(hasLines(whole) || leavesPast(whole, [done, ...entries])
        ? this.block(done, whole)
        : []),
    ];
  }

  private guard({ body, handlers, after, cleanup }: Guard<N>): Statement[] {
    const again = this.newLabel();
    const main = this.all(body);
    const caught = handlers.map((handler) =>
      this.inside({ goesTo: { retry: again } }, () => this.all(handler)),
    );
    const rest = this.all(after);
    const last = this.all(cleanup);
    const own = { handlers: caught, after: rest };
    if ([main, rest, last, ...caught].every((part) => part.length === 0)) {
      return [];
    }
    if (!this.left.has(again)) {
      return [guarded(main, last, own)];
    }
    // A `retry` starts again without running the cleanup first.
    const tries = this.again(again, [guarded(main, [], own)]);
    return last.length === 0
      ? tries
      : [guarded(tries, last, { handlers: [], after: [] })];
  }

  /** Statements that run again from the start when something in them leaves `label`. */
  private again(label: string, body: Statement[]): Statement[] {
    if (!this.left.has(label)) {
      return body;
    }
    const done = this.newLabel();
    return this.block(done, [
      {
        kind: "loop",
        startsNew: () => false,
        body: this.block(label, [...body, this.leave(done)]),
      },
    ]);
  }

  // The parts they are made of.

  private loop(
    node: N,
    body: readonly Statement[],
  ): Extract<Statement, { kind: "loop" }> {
    return { kind: "loop", body, startsNew: this.startsNewIn(node) };
  }

  private startsNewIn(node: N): StartsNew {
    return (name) => this.language.startsNew(name, node);
  }

  private functionMade(
    statements: readonly Statement[],
    node: N,
    name: N | null,
  ): Statement {
    const body: Body = { statements, startsNew: this.startsNewIn(node) };
    const calledBy = name === null ? null : this.language.functionNamed(name);
    return lineOf({ kind: "function", body, calledBy });
  }

  private nameLine(kind: "read" | "write", node: N): Statement[] {
    const name = this.language.nameAt(node, kind);
    return name === null
      ? []
      : [lineOf({ kind, name, key: this.language.keyOf(node) })];
  }

  private newLabel(): string {
    return `L${this.labels++}`;
  }

  private leave(label: string): Statement {
    this.left.add(label);
    return { kind: "leave", label };
  }

  private block(label: string, body: readonly Statement[]): Statement[] {
    return this.left.has(label) ? [{ kind: "block", label, body }] : [...body];
  }

  private inside<R>(around: Around<N>, work: () => R): R {
    this.around.unshift(around);
    const result = work();
    this.around.shift();
    return result;
  }

  /** A jump to the nearest place it can go. One that finds none leaves the body, as a `return` does. */
  private jump(how: "return" | "throw" | Jump, to?: string): Statement {
    if (how === "return" || how === "throw") {
      return how === "throw" ? THROW : RETURN;
    }
    const goesTo = this.around.find(
      (one) => one.goesTo[how] !== undefined && one.label === to,
    )?.goesTo[how];
    return goesTo === undefined ? RETURN : this.leave(goesTo);
  }
}

const NOTHING: readonly Statement[] = [];
const THROW: Statement = { kind: "throw" };
const RETURN: Statement = { kind: "return" };

/** No parser's node has a member called `does`. */
function isFlow<N extends object>(
  part: N | InlineFlow<N>,
): part is InlineFlow<N> {
  return "does" in part;
}

const lineOf = (line: Line): Statement => ({ kind: "line", line });

function either(
  left: readonly Statement[],
  right: readonly Statement[],
): Statement[] {
  return left.length + right.length === 0
    ? []
    : [{ kind: "either", arms: [left, right] }];
}

const sometimes = (statements: readonly Statement[]): Statement[] =>
  either(statements, []);

function guarded(
  body: readonly Statement[],
  cleanup: readonly Statement[],
  own: {
    readonly handlers: readonly (readonly Statement[])[];
    readonly after: readonly Statement[];
  },
): Statement {
  return {
    kind: "try",
    body,
    ...own,
    cleanup: cleanup.length === 0 ? null : cleanup,
  };
}
