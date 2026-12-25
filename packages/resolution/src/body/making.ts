/**
 * Collects the steps of one body, in the order they run, for any adapter.
 *
 * An expression in a body has no branch in it, so reading one can add
 * steps before the statement it's in. Whatever runs before such a step in
 * the same statement is written to a variable first.
 */

import { NOT_COUNTED } from "./body.js";
import {
  type Visitor,
  visitExpression,
  visitStep,
  visitTest,
} from "./visit.js";

import type {
  Block,
  Expression,
  Leave,
  Place,
  Read,
  Step,
  StepPlace,
  Steps,
  Test,
  Variable,
} from "./body.js";
import type { MadeBody } from "./madeBody.js";

export abstract class BodyMaking<Node> {
  private into: Step[] = [];

  /** The body that a variable nobody wrote belongs to. */
  protected abstract readonly body: MadeBody;

  /** Reads one expression of the language, and adds the steps it needs. */
  abstract expression(node: Node): Expression;

  protected abstract placeOf(node: Node): Place;

  // ---------------------------------------------------------------------------
  // Expressions
  // ---------------------------------------------------------------------------

  /** Several expressions in the order they run. */
  inOrder(nodes: readonly Node[]): Expression[] {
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
  withoutSteps(node: Node): Expression {
    const { steps, value } = this.apart(() => this.expression(node));
    return steps.length === 0
      ? value
      : {
          kind: "unknown",
          ...this.placeOf(node),
          parts: [...valuesIn(steps), value],
        };
  }

  // ---------------------------------------------------------------------------
  // Steps
  // ---------------------------------------------------------------------------

  push(...steps: Steps): void {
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

  /** Whether the last step so far goes somewhere else, so nothing after it runs. */
  get hasLeft(): boolean {
    const last = this.into.at(-1);
    return last !== undefined && LEAVES.has(last.kind);
  }

  // ---------------------------------------------------------------------------
  // Variables nobody wrote
  // ---------------------------------------------------------------------------

  temporary(): Variable {
    return this.body.temporary();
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
      ...sameSyntax(value),
      isWritten: false,
      to: readOf(variable, value),
      value,
      changesValue: false,
    });
  }

  // ---------------------------------------------------------------------------
  // Tests
  // ---------------------------------------------------------------------------

  /**
   * `a and b` or `a or b`. The second part only runs when the first left the
   * result open, so one that does more than read is written out as a branch.
   */
  bothTests(
    kind: "every" | "some",
    place: Place,
    first: Test,
    second: () => Test,
  ): Test {
    const here = sameSyntax(place);
    const { steps, value: rest } = this.apart(second);
    if (steps.length === 0 && onlyReads(rest)) {
      return { kind, ...here, tests: [first, rest] };
    }
    const result = this.temporary();
    const isSet = (): Test => isTrue(place, readOf(result, place));
    this.writeAdded(result, testValue(first));
    this.push({
      kind: "if",
      ...here,
      isWritten: false,
      test: kind === "every" ? isSet() : not(place, isSet()),
      steps: this.steps(() => {
        this.push(...steps);
        this.writeAdded(result, testValue(rest));
      }),
      otherwise: [],
    });
    return isSet();
  }
}

const LEAVES: ReadonlySet<Step["kind"]> = new Set(["return", "throw", "leave"]);

/** A block that steps can leave. It's only there when one of them does. */
export class Exit {
  private readonly steps: Step[] = [];
  private readonly block: Block;
  private isLeft = false;

  constructor(place: Place) {
    this.block = {
      kind: "block",
      ...sameSyntax(place),
      isWritten: false,
      steps: this.steps,
    };
  }

  /** Whether a step leaves it so far. */
  get isUsed(): boolean {
    return this.isLeft;
  }

  leave(from: StepPlace): Leave {
    this.isLeft = true;
    return { kind: "leave", ...from, block: this.block };
  }

  around(steps: Steps): Steps {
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

/** A node of a tree-sitter grammar, as far as a place needs it. */
interface Parsed {
  readonly startIndex: number;
  readonly endIndex: number;
}

export const at = ({ startIndex, endIndex }: Parsed): Place => ({
  number: NOT_COUNTED,
  start: startIndex,
  end: endIndex,
});

export const written = (node: Parsed): StepPlace => ({
  ...at(node),
  isWritten: true,
});

/** For a step that nobody wrote. */
export const added = (node: Parsed): StepPlace => ({
  ...at(node),
  isWritten: false,
});

/** The place of another part, without its number. */
const sameSyntax = ({ start, end }: Place): Place => ({
  number: NOT_COUNTED,
  start,
  end,
});

export const readOf = (variable: Variable, place: Place): Read => ({
  kind: "read",
  ...sameSyntax(place),
  variable,
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

export const isTrue = (place: Place, of: Expression): Test => ({
  kind: "isTrue",
  ...sameSyntax(place),
  of,
});

export const not = (place: Place, test: Test): Test => ({
  kind: "not",
  ...sameSyntax(place),
  test,
});

/** A test as a value, and the value of one that only asks whether a value is true. */
export function testValue(test: Test): Expression {
  return test.kind === "isTrue"
    ? test.of
    : { kind: "test", ...sameSyntax(test), test };
}

function onlyReads(test: Test): boolean {
  let runsCode = false;
  const visitor: Visitor = {
    step: () => {},
    expression: (expression) => {
      runsCode ||= expression.kind === "call" || expression.kind === "wait";
      visitExpression(expression, visitor);
    },
    target: () => {},
    test: (inner) => visitTest(inner, visitor),
    fragment: () => {},
  };
  visitor.test(test);
  return !runsCode;
}

// ---------------------------------------------------------------------------
// Small questions
// ---------------------------------------------------------------------------

/** Whether nothing that runs later can change what an expression gives. */
function staysTheSame(value: Expression): boolean {
  if (value.kind === "read") {
    const { name, declaredBy } = value.variable;
    return name === null || declaredBy === "outside";
  }
  return value.kind === "literal" || value.kind === "function";
}

/** The outermost expressions in some steps. */
function valuesIn(steps: Steps): Expression[] {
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
