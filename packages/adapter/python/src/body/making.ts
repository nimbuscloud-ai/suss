/**
 * Collects the steps of one body, in the order they run.
 *
 * An expression in a body has no branch in it, so reading one can add
 * steps before the statement it's in. Whatever runs before such a step in
 * the same statement is written to a variable first.
 */

import { NOT_COUNTED, visitStep, visitTest } from "@suss/resolution/body";

import { allChildren, children } from "../ast.js";

import type {
  Block,
  Expression,
  Leave,
  Place,
  Read,
  Step,
  StepPlace,
  Test,
  Variable,
  Visitor,
} from "@suss/resolution/body";
import type { PyNode } from "../parser.js";
import type { FileScopes, Scope } from "./scopes.js";

/** What reads each sort of syntax. Each adds the steps it needs to the body being made. */
export interface Syntax {
  statement(node: PyNode, making: Making): void;
  expression(node: PyNode, making: Making): Expression;
  test(node: PyNode, making: Making): Test;
}

/** Where `break` and `continue` go. */
export interface LoopExits {
  readonly breaks: Exit;
  readonly continues: Exit;
}

export class Making {
  private into: Step[] = [];
  private loop: LoopExits | null = null;

  constructor(
    public scope: Scope,
    readonly file: FileScopes,
    private readonly syntax: Syntax,
  ) {}

  // ---------------------------------------------------------------------------
  // Reading syntax
  // ---------------------------------------------------------------------------

  expression(node: PyNode): Expression {
    return this.syntax.expression(node, this);
  }

  test(node: PyNode): Test {
    return this.syntax.test(node, this);
  }

  statement(node: PyNode): void {
    this.syntax.statement(node, this);
  }

  /** The steps of a block of statements, which is null for an `else` nobody wrote. */
  block(block: PyNode | null | undefined): Step[] {
    return this.steps(() => {
      for (const statement of partsOf(block)) {
        this.statement(statement);
      }
    });
  }

  /** Several expressions in the order they run. */
  inOrder(nodes: readonly PyNode[]): Expression[] {
    return this.eachInOrder(nodes.map((node) => () => this.expression(node)));
  }

  /** The same for anything that makes an expression. */
  eachInOrder(parts: readonly (() => Expression)[]): Expression[] {
    const made = parts.map((part) => this.apart(part));
    const last = made.map(({ steps }) => steps.length > 0).lastIndexOf(true);
    return made.map(({ steps, value }, index) => {
      this.push(...steps);
      return index < last ? this.kept(value) : value;
    });
  }

  /**
   * An expression in a place that can't have steps before it, such as a
   * type. One that needs steps becomes `unknown`, with their values as parts.
   */
  withoutSteps(node: PyNode): Expression {
    const { steps, value } = this.apart(() => this.expression(node));
    return steps.length === 0
      ? value
      : { kind: "unknown", ...at(node), parts: [...valuesIn(steps), value] };
  }

  // ---------------------------------------------------------------------------
  // Steps
  // ---------------------------------------------------------------------------

  push(...steps: readonly Step[]): void {
    for (const step of steps) {
      this.into.push(step);
    }
  }

  /** The steps that `work` adds, in a list of their own. */
  steps(work: () => void): Step[] {
    return this.apart(work).steps;
  }

  /** What `work` gives, with the steps it needs in a list of their own. */
  apart<Made>(work: () => Made): {
    readonly steps: Step[];
    readonly value: Made;
  } {
    const outer = this.into;
    const steps: Step[] = [];
    this.into = steps;
    const value = work();
    this.into = outer;
    return { steps, value };
  }

  inScope<Made>(scope: Scope, work: () => Made): Made {
    const outer = this.scope;
    this.scope = scope;
    const made = work();
    this.scope = outer;
    return made;
  }

  // ---------------------------------------------------------------------------
  // Variables nobody wrote
  // ---------------------------------------------------------------------------

  temporary(): Variable {
    return this.scope.body.temporary();
  }

  /** The value as it is now, whatever runs before somebody reads it. */
  kept(value: Expression): Expression {
    return staysTheSame(value) ? value : this.readable(value)();
  }

  /** Writes the value to a variable, which can then be read any number of times. */
  readable(value: Expression): () => Read {
    if (value.kind === "read" && value.variable.name === null) {
      return () => ({ ...value });
    }
    const variable = this.temporary();
    this.writeAdded(variable, value);
    return () => readOf(variable, value);
  }

  writeAdded(variable: Variable, value: Expression): void {
    this.push({
      kind: "write",
      ...placeOf(value),
      isWritten: false,
      to: readOf(variable, value),
      value,
      changesValue: false,
    });
  }

  // ---------------------------------------------------------------------------
  // Loops
  // ---------------------------------------------------------------------------

  get isInLoop(): boolean {
    return this.loop !== null;
  }

  inLoop(exits: LoopExits, work: () => void): Step[] {
    const outer = this.loop;
    this.loop = exits;
    const steps = this.steps(work);
    this.loop = outer;
    return steps;
  }

  /** `break` and `continue`. Outside a loop, neither is Python. */
  leaveLoop(by: keyof LoopExits, node: PyNode): void {
    if (this.loop !== null) {
      this.push(this.loop[by].leave(written(node)));
    }
  }
}

/** A block that steps can leave. It's only there when one of them does. */
export class Exit {
  private readonly steps: Step[] = [];
  private readonly block: Block;
  private isLeft = false;

  constructor(node: PyNode) {
    this.block = { kind: "block", ...added(node), steps: this.steps };
  }

  leave(from: StepPlace): Leave {
    this.isLeft = true;
    return { kind: "leave", ...from, block: this.block };
  }

  around(steps: readonly Step[]): readonly Step[] {
    if (!this.isLeft) {
      return steps;
    }
    this.steps.push(...steps);
    return [this.block];
  }
}

// ---------------------------------------------------------------------------
// Places
// ---------------------------------------------------------------------------

export const at = ({ startIndex, endIndex }: PyNode): Place => ({
  number: NOT_COUNTED,
  start: startIndex,
  end: endIndex,
});

export const written = (node: PyNode): StepPlace => ({
  ...at(node),
  isWritten: true,
});

/** For a step that nobody wrote. */
export const added = (node: PyNode): StepPlace => ({
  ...at(node),
  isWritten: false,
});

const placeOf = ({ start, end }: Place): Place => ({
  number: NOT_COUNTED,
  start,
  end,
});

export const readOf = (variable: Variable, place: Place): Read => ({
  kind: "read",
  ...placeOf(place),
  variable,
});

// ---------------------------------------------------------------------------
// Small questions
// ---------------------------------------------------------------------------

/** The parts of a construct that have a name in the grammar, without its comments. */
export function partsOf(node: PyNode | null | undefined): PyNode[] {
  return children(node).filter(
    ({ type }) => type !== "comment" && type !== "line_continuation",
  );
}

/** Whether a construct has this word in it, as `async` in `async for` and `from` in `yield from`. */
export function hasWord(node: PyNode, word: string): boolean {
  return allChildren(node).some(({ type }) => type === word);
}

/** Whether nothing that runs later can change what an expression gives. */
function staysTheSame(value: Expression): boolean {
  if (value.kind === "read") {
    const { name, declaredBy } = value.variable;
    return name === null || declaredBy === "outside";
  }
  return value.kind === "literal" || value.kind === "function";
}

/** The outermost expressions in some steps. */
function valuesIn(steps: readonly Step[]): Expression[] {
  const found: Expression[] = [];
  const visitor: Visitor = {
    step: (step) => visitStep(step, visitor),
    expression: (expression) => {
      found.push(expression);
    },
    target: () => {},
    test: (test) => visitTest(test, visitor),
    fragment: () => {},
  };
  for (const step of steps) {
    visitor.step(step);
  }
  return found;
}
