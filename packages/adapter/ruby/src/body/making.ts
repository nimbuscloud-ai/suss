/**
 * Collects the steps of one Ruby body.
 *
 * Every statement in Ruby has a value, so whoever reads one says what
 * happens with it. An `if` that is the last statement of a method returns
 * from each of its arms, and one that is assigned writes a variable in each.
 */

import { added, at, BodyMaking, Exit, written } from "@suss/resolution/body";

import { children } from "../ast.js";
import { KINDS } from "./kinds.js";

import type {
  Expression,
  MadeBody,
  Place,
  Step,
  Steps,
  Test,
  Variable,
} from "@suss/resolution/body";
import type { RbNode } from "../parser.js";
import type { FileScopes, Scope } from "./scopes.js";

/** Where the value of some syntax goes: nowhere, back to the caller, or into a variable nobody wrote. */
export type Goes = "nowhere" | "back" | Variable;

/** Runs a statement, and puts its value where it goes. */
export type GivesValue = (node: RbNode, to: Goes, making: Making) => void;

/** What reads each sort of syntax. Each adds the steps it needs to the body being made. */
export interface Syntax {
  readonly give: GivesValue;
  expression(node: RbNode, making: Making): Expression;
  list(node: RbNode, parts: readonly RbNode[], making: Making): Expression;
  test(node: RbNode, making: Making): Test;
}

/** Where `break`, `next` and `redo` go in a loop. */
export interface LoopExits {
  readonly breaks: Exit;
  readonly continues: Exit;
  readonly again: Exit;
  /** What `break value` writes, or null when nobody uses the value of the loop. */
  readonly result: Variable | null;
}

export class Making extends BodyMaking<RbNode> {
  /** The loop around the step being made, in this body. */
  loop: LoopExits | null = null;
  /** Where `redo` goes outside of a loop: to the start of the block. */
  readonly startOfBlock: Exit;
  /** Where `retry` goes, in a `rescue`. */
  private retries: Exit | null = null;
  protected readonly body: MadeBody;

  constructor(
    node: RbNode,
    readonly scope: Scope,
    readonly file: FileScopes,
    private readonly syntax: Syntax,
  ) {
    super();
    this.body = scope.body;
    this.startOfBlock = new Exit(at(node));
  }

  protected placeOf(node: RbNode): Place {
    return at(node);
  }

  expression(node: RbNode): Expression {
    return this.syntax.expression(node, this);
  }

  /** `[first, *rest, id: 1]`, and the same between the brackets of `rows[1, 2]`. */
  list(node: RbNode, parts: readonly RbNode[]): Expression {
    return this.syntax.list(node, parts, this);
  }

  test(node: RbNode): Test {
    return this.syntax.test(node, this);
  }

  give(node: RbNode, to: Goes): void {
    this.syntax.give(node, to, this);
  }

  /** Statements in order. The value of the last one goes somewhere, or `nil` when there's none. */
  giveAll(statements: readonly RbNode[], to: Goes, around: RbNode): void {
    const last = statements.at(-1);
    if (last === undefined) {
      this.deliver(nil(around), to, around);
      return;
    }
    for (const statement of statements.slice(0, -1)) {
      this.give(statement, "nowhere");
    }
    this.give(last, to);
  }

  /** Puts a value where it goes. After a `return` or a `raise` that's nowhere, though the code is still in the body. */
  deliver(value: Expression, to: Goes, node: RbNode): void {
    if (to === "nowhere" || this.hasLeft) {
      if (value.kind !== "literal" && value.kind !== "read") {
        this.push({ kind: "run", ...written(node), value });
      }
      return;
    }
    if (to === "back") {
      this.push({
        kind: "return",
        ...added(node),
        values: [value],
        results: [],
        from: this.body,
      });
      return;
    }
    this.writeAdded(to, value);
  }

  // ---------------------------------------------------------------------------
  // Loops
  // ---------------------------------------------------------------------------

  inLoop(exits: LoopExits, work: () => void): Step[] {
    const outer = this.loop;
    this.loop = exits;
    const steps = this.steps(work);
    this.loop = outer;
    return steps;
  }

  /** The steps of a handler, where `retry` starts the whole statement again. */
  inHandler(again: Exit, work: () => void): Step[] {
    const outer = this.retries;
    this.retries = again;
    const steps = this.steps(work);
    this.retries = outer;
    return steps;
  }

  /** `retry`, which isn't Ruby outside of a `rescue`. */
  retry(node: RbNode): void {
    if (this.retries !== null) {
      this.push(this.retries.leave(written(node)));
    }
  }

  /** Steps that can start again. They're in a loop without a test only when something does that. */
  restartable(steps: Steps, again: Exit, node: RbNode): Steps {
    if (!again.isUsed) {
      return steps;
    }
    const done = new Exit(at(node));
    return done.around([
      {
        kind: "loop",
        ...added(node),
        over: null,
        test: null,
        testsLast: false,
        steps: again.around([...steps, done.leave(added(node))]),
        next: [],
      },
    ]);
  }
}

export const nil = (node: RbNode): Expression => ({
  kind: "literal",
  ...at(node),
  is: "nothing",
  text: "nil",
});

/** Nodes that the grammar puts between the parts of any construct. None of them runs there. */
const BETWEEN: ReadonlySet<string> = new Set([
  ...KINDS.nothing,
  "heredoc_body",
]);

/** The parts of a construct that have a name in the grammar, without its comments. */
export function partsOf(node: RbNode | null | undefined): RbNode[] {
  return children(node).filter(({ type }) => !BETWEEN.has(type));
}

export const partsOfType = (node: RbNode, ...types: string[]): RbNode[] =>
  children(node).filter(({ type }) => types.includes(type));
