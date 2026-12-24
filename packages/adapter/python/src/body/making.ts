/**
 * Collects the steps of one Python body. The shared class keeps what runs
 * in order, and this one knows which scope a name is in and where `break`
 * and `continue` go.
 */

import { at, BodyMaking, type Exit, written } from "@suss/resolution/body";

import { allChildren, children } from "../ast.js";

import type {
  Expression,
  MadeBody,
  Place,
  Step,
  Test,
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

export class Making extends BodyMaking<PyNode> {
  private loop: LoopExits | null = null;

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

  protected placeOf(node: PyNode): Place {
    return at(node);
  }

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

  inScope<Made>(scope: Scope, work: () => Made): Made {
    const outer = this.scope;
    this.scope = scope;
    const made = work();
    this.scope = outer;
    return made;
  }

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
