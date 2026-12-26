/**
 * Collects the steps of one TypeScript body. The shared class keeps what
 * runs in order, and this one knows which scope a name is in and where
 * `break` and `continue` go.
 */

import {
  added,
  at,
  BodyMaking,
  type Exit,
  readOf,
  written,
} from "@suss/resolution/body";

import type {
  Expression,
  MadeBody,
  Place,
  Read,
  Step,
  StepPlace,
  Test,
  Variable,
} from "@suss/resolution/body";
import type { ts } from "ts-morph";
import type { FileScopes, Scope } from "./scopes.js";

/** What reads each sort of syntax. Each adds the steps it needs to the body being made. */
export interface Syntax {
  statement(node: ts.Statement, making: Making): void;
  statements(nodes: readonly ts.Statement[], making: Making): void;
  expression(node: ts.Expression, making: Making): Expression;
  test(node: ts.Expression, making: Making): Test;
  /** An expression whose value nobody uses. */
  run(node: ts.Expression, making: Making): void;
}

/** Where `break` and `continue` go from inside a loop, a `switch` or a statement with a label. */
export interface Exits {
  readonly labels: readonly string[];
  /** Whether only `break orders` leaves it, as for a block with the label `orders`. */
  readonly onlyByLabel: boolean;
  readonly breaks: Exit;
  /** Null where nothing goes on to a next round. */
  readonly continues: Exit | null;
}

export class Making extends BodyMaking<ts.Expression> {
  private exits: readonly Exits[] = [];

  constructor(
    public scope: Scope,
    readonly file: FileScopes,
    private readonly syntax: Syntax,
  ) {
    super();
  }

  protected get body(): MadeBody {
    return this.scope.body;
  }

  // ---------------------------------------------------------------------------
  // Places
  // ---------------------------------------------------------------------------

  protected placeOf(node: ts.Expression): Place {
    return this.at(node);
  }

  private offsetsOf(node: ts.Node) {
    return {
      startIndex: node.getStart(this.file.source),
      endIndex: node.end,
    };
  }

  at(node: ts.Node): Place {
    return at(this.offsetsOf(node));
  }

  written(node: ts.Node): StepPlace {
    return written(this.offsetsOf(node));
  }

  /** For a step that nobody wrote. */
  added(node: ts.Node): StepPlace {
    return added(this.offsetsOf(node));
  }

  readAt(variable: Variable, node: ts.Node): Read {
    return readOf(variable, this.at(node));
  }

  // ---------------------------------------------------------------------------
  // Syntax
  // ---------------------------------------------------------------------------

  expression(node: ts.Expression): Expression {
    return this.syntax.expression(node, this);
  }

  test(node: ts.Expression): Test {
    return this.syntax.test(node, this);
  }

  run(node: ts.Expression): void {
    this.syntax.run(node, this);
  }

  statement(node: ts.Statement): void {
    this.syntax.statement(node, this);
  }

  /** The steps of a list of statements, with its functions first. */
  statements(nodes: readonly ts.Statement[]): Step[] {
    return this.steps(() => this.syntax.statements(nodes, this));
  }

  /** The statements of a scope that can have `var`s of its own. */
  ownStatements(scope: Scope, nodes: readonly ts.Statement[]): void {
    this.inScope(scope, () => {
      this.declareVars();
      this.push(...this.statements(nodes));
    });
  }

  /** Every `var` of a scope exists from its start, without a value. */
  declareVars(): void {
    for (const [variable, name] of this.scope.vars) {
      this.push({
        kind: "declare",
        ...this.added(name),
        variable,
        type: null,
      });
    }
  }

  /** The steps of a statement that belongs to another one, such as the `else` of an `if`. */
  stepsOf(node: ts.Statement | undefined): Step[] {
    return this.steps(() => {
      if (node !== undefined) {
        this.statement(node);
      }
    });
  }

  inScope<Made>(scope: Scope, work: () => Made): Made {
    const outer = this.scope;
    this.scope = scope;
    const made = work();
    this.scope = outer;
    return made;
  }

  // ---------------------------------------------------------------------------
  // Ways out
  // ---------------------------------------------------------------------------

  /** The steps that `work` adds, where `break` and `continue` can use these ways out. */
  within(exits: Exits, work: () => void): Step[] {
    const outer = this.exits;
    this.exits = [exits, ...outer];
    const steps = this.steps(work);
    this.exits = outer;
    return steps;
  }

  /** Outside of anything it can leave, neither of the two is JavaScript. */
  leave(by: "breaks" | "continues", node: ts.BreakOrContinueStatement): void {
    const label = node.label?.text;
    const left = this.exits.find(
      (exits) =>
        exits[by] !== null &&
        (label === undefined
          ? !exits.onlyByLabel
          : exits.labels.includes(label)),
    );
    const exit = left?.[by];
    if (exit) {
      this.push(exit.leave(this.written(node)));
    }
  }
}
