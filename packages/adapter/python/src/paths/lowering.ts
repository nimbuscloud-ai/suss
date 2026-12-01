/**
 * Lowers Python statements into the `StructuredStatement` form the shared
 * path engine walks. The table of what each construct lowers to is in the
 * package's DESIGN.md, under "What a body lowers to".
 */

import { leavesOnEveryPath } from "@suss/extractor";

import { children, field, NodeMap, NodeSet, rangeOf } from "../ast.js";
import { moduleOf } from "../values/evaluator.js";
import { originOf } from "../values/origin.js";
import { caseArmOf, caseArmText, matchesAnything } from "./caseArms.js";

import type {
  CaseGroup,
  ConditionHandle,
  ExitKind,
  StatementBlock,
  StructuredStatement,
} from "@suss/extractor";
import type { PyNode } from "../parser.js";

const EXIT_KINDS: Record<string, "return" | "throw" | "break" | "continue"> = {
  return_statement: "return",
  raise_statement: "throw",
  break_statement: "break",
  continue_statement: "continue",
};

/** A body written in one of these belongs to the function it declares. */
const NESTED_FUNCTION_TYPES = new Set(["function_definition", "lambda"]);

export interface PythonLowering {
  statements: StatementBlock<PyNode>;
  terminalsByStmt: Map<StructuredStatement<PyNode>, readonly PyNode[]>;
  /** Where each terminal ended up, so a caller can stop an ancestor walk there. */
  terminalHome: NodeMap<StructuredStatement<PyNode>>;
}

/** When the subtree has both, the raise wins wherever each one is, as the engine expects. */
function exitKindOf(node: PyNode, thrown: NodeSet): ExitKind {
  let sawReturn = false;
  const raises = (current: PyNode): boolean => {
    for (const child of children(current)) {
      if (child === null || NESTED_FUNCTION_TYPES.has(child.type)) {
        continue;
      }
      if (child.type === "raise_statement" || thrown.has(child)) {
        return true;
      }
      if (child.type === "return_statement") {
        sawReturn = true;
      }
      if (raises(child)) {
        return true;
      }
    }
    return false;
  };

  if (raises(node)) {
    return "throw";
  }
  return sawReturn ? "return" : null;
}

function handleOf(node: PyNode | null): ConditionHandle<PyNode> {
  return node === null
    ? { sourceText: "", expression: null }
    : { sourceText: node.text, expression: node };
}

function blockStatements(block: PyNode | null): PyNode[] {
  if (block === null) {
    return [];
  }
  return children(block);
}

function childBlock(node: PyNode): PyNode | null {
  return children(node).find((child) => child.type === "block") ?? null;
}

function elseClauseOf(node: PyNode): PyNode | null {
  return children(node).find((child) => child.type === "else_clause") ?? null;
}

const LOOP_TYPES = new Set(["while_statement", "for_statement"]);

function loopHeader(loop: PyNode): PyNode | null {
  return field(loop, loop.type === "while_statement" ? "condition" : "right");
}

/** A `break` written in one of these doesn't end a loop around it. */
const NESTED_BODY_TYPES = new Set([
  ...NESTED_FUNCTION_TYPES,
  "class_definition",
]);

/**
 * Whether a `break` written under this node ends the loop the node is the
 * body of. An inner loop's `else` runs after it, so a `break` there ends
 * the outer one.
 */
function breaksOut(node: PyNode): boolean {
  return children(node).some((child) => {
    if (child.type === "break_statement") {
      return true;
    }
    if (NESTED_BODY_TYPES.has(child.type)) {
      return false;
    }
    const part = LOOP_TYPES.has(child.type) ? elseClauseOf(child) : child;
    return part !== null && breaksOut(part);
  });
}

/** Whether the statement is a `with` or has one in it, outside any function it defines. */
function entersManager(statement: PyNode): boolean {
  return (
    statement.type === "with_statement" ||
    (!NESTED_BODY_TYPES.has(statement.type) &&
      children(statement).some(entersManager))
  );
}

/** The managers that end a `with` normally when its body raised. */
const SWALLOWING_MANAGERS = new Set(["contextlib.suppress"]);

/** The expressions a `with` enters, each without its `as` target. */
function managersOf(node: PyNode): PyNode[] {
  const clause = children(node).find((child) => child.type === "with_clause");
  return children(clause ?? null)
    .filter((item) => item.type === "with_item")
    .flatMap((item) => {
      const value = field(item, "value") ?? item.namedChild(0);
      const entered =
        value?.type === "as_pattern" ? value.namedChild(0) : value;
      return entered === null || entered === undefined ? [] : [entered];
    });
}

function swallows(manager: PyNode): boolean {
  const callee = manager.type === "call" ? field(manager, "function") : null;
  const origin = callee === null ? null : originOf(callee, moduleOf(callee));
  return (
    origin !== null &&
    SWALLOWING_MANAGERS.has(`${origin.module}.${origin.name}`)
  );
}

class Lowerer {
  readonly terminalsByStmt = new Map<
    StructuredStatement<PyNode>,
    readonly PyNode[]
  >();
  readonly terminalHome = new NodeMap<StructuredStatement<PyNode>>();
  private managersMaySwallow = false;

  constructor(
    private readonly terminals: ReadonlyMap<number, PyNode>,
    private readonly thrown: NodeSet,
  ) {}

  private attach(
    statement: StructuredStatement<PyNode>,
    candidates: readonly (PyNode | null)[],
  ): StructuredStatement<PyNode> {
    const found = candidates.flatMap((node) => {
      const match = node === null ? undefined : this.terminals.get(node.id);
      return match === undefined ? [] : [match];
    });
    if (found.length > 0) {
      this.terminalsByStmt.set(statement, found);
      for (const node of found) {
        this.terminalHome.set(node, statement);
      }
    }
    return statement;
  }

  lowerBlock(block: PyNode | null): StatementBlock<PyNode> {
    const written = blockStatements(block);
    return written.flatMap((statement, at) => {
      const lowered = this.lowerInBlock(statement);
      const endsTheBlock = written
        .slice(at + 1)
        .every((later) => later.type === "comment");
      const strandsTheRest =
        !endsTheBlock && entersManager(statement) && leavesOnEveryPath(lowered);
      return strandsTheRest ? this.lowerAsSwallowing(statement) : lowered;
    });
  }

  /** The statement lowered again, with each `with` whose body leaves taken to swallow what it raised. */
  private lowerAsSwallowing(statement: PyNode): StatementBlock<PyNode> {
    const before = this.managersMaySwallow;
    this.managersMaySwallow = true;
    const lowered = this.lowerInBlock(statement);
    this.managersMaySwallow = before;
    return lowered;
  }

  /** What one statement puts in the list it is written in. A `with` and a loop's `else` put several there. */
  private lowerInBlock(node: PyNode): StatementBlock<PyNode> {
    if (node.type === "with_statement") {
      return this.lowerWith(node);
    }
    const otherwise = LOOP_TYPES.has(node.type) ? elseClauseOf(node) : null;
    return otherwise === null
      ? [this.lower(node)]
      : [this.lower(node), ...this.lowerLoopElse(node, otherwise)];
  }

  /**
   * A `with` runs its body in order, so the body is spliced into the list
   * around it. A manager may also swallow what the body raises. A raise
   * under one that suss doesn't know is taken to leave the function, and
   * the swallowing is only assumed for the sake of code that couldn't run
   * otherwise.
   */
  private lowerWith(node: PyNode): StatementBlock<PyNode> {
    const header = this.attach({ kind: "opaque", exitKind: null }, [node]);
    const body = this.lowerBlock(field(node, "body"));
    if (
      managersOf(node).some(swallows) ||
      (this.managersMaySwallow && leavesOnEveryPath(body))
    ) {
      return [header, this.tryThatSwallows(node, body)];
    }
    return [header, ...body];
  }

  private tryThatSwallows(
    node: PyNode,
    tryBody: StatementBlock<PyNode>,
  ): StructuredStatement<PyNode> {
    return {
      kind: "try",
      lines: rangeOf(node),
      tryBody,
      handlers: [[]],
      elseBody: null,
      finallyBody: null,
      exitKind: exitKindOf(node, this.thrown),
    };
  }

  /** A loop's `else` runs when the loop ended and no `break` ended it. */
  private lowerLoopElse(
    loop: PyNode,
    otherwise: PyNode,
  ): StatementBlock<PyNode> {
    const body = field(loop, "body");
    const statements = this.lowerBlock(childBlock(otherwise));
    if (body === null || !breaksOut(body)) {
      return statements;
    }
    return [
      {
        kind: "if",
        condition: {
          sourceText: `loop ended without break: ${loopHeader(loop)?.text ?? ""}`,
          expression: null,
        },
        thenBody: statements,
        elseBody: null,
        exitKind: exitKindOf(otherwise, this.thrown),
      },
    ];
  }

  /** An elif chain reads as an if nested in the previous else arm. */
  private lowerIfTail(
    clauses: readonly PyNode[],
    index: number,
  ): StatementBlock<PyNode> | null {
    const clause = clauses[index];
    if (clause === undefined) {
      return null;
    }
    if (clause.type === "else_clause") {
      return this.lowerBlock(childBlock(clause));
    }

    const nested: StructuredStatement<PyNode> = {
      kind: "if",
      condition: handleOf(field(clause, "condition")),
      thenBody: this.lowerBlock(field(clause, "consequence")),
      elseBody: this.lowerIfTail(clauses, index + 1),
      exitKind: exitKindOf(clause, this.thrown),
    };
    this.attach(nested, [field(clause, "condition")]);
    return [nested];
  }

  private lowerIf(node: PyNode): StructuredStatement<PyNode> {
    const clauses = children(node).filter(
      (child): child is PyNode =>
        child !== null &&
        (child.type === "elif_clause" || child.type === "else_clause"),
    );
    return {
      kind: "if",
      condition: handleOf(field(node, "condition")),
      thenBody: this.lowerBlock(field(node, "consequence")),
      elseBody: this.lowerIfTail(clauses, 0),
      exitKind: exitKindOf(node, this.thrown),
    };
  }

  private lowerTry(node: PyNode): StructuredStatement<PyNode> {
    const excepts = children(node).filter(
      (child): child is PyNode =>
        child !== null &&
        (child.type === "except_clause" ||
          child.type === "except_group_clause"),
    );
    const finallyClause =
      children(node).find(
        (child): child is PyNode =>
          child !== null && child.type === "finally_clause",
      ) ?? null;
    const elseClause = elseClauseOf(node);

    return {
      kind: "try",
      lines: rangeOf(node),
      tryBody: this.lowerBlock(field(node, "body")),
      handlers: excepts.map((clause) => this.lowerBlock(childBlock(clause))),
      elseBody:
        elseClause === null ? null : this.lowerBlock(childBlock(elseClause)),
      clauseLines: [
        ...excepts,
        ...(elseClause === null ? [] : [elseClause]),
      ].map(rangeOf),
      finallyBody:
        finallyClause === null
          ? null
          : this.lowerBlock(childBlock(finallyClause)),
      exitKind: exitKindOf(node, this.thrown),
    };
  }

  /** Python runs one case of a `match` and never falls into the next, so each case ends with an implicit break. */
  private lowerMatch(node: PyNode): StructuredStatement<PyNode> {
    const cases = blockStatements(field(node, "body")).filter(
      (child) => child.type === "case_clause",
    );
    const groups: CaseGroup<PyNode>[] = cases.map((clause) => {
      const arm = caseArmOf(clause);
      return {
        condition:
          arm === null || matchesAnything(arm)
            ? null
            : { sourceText: caseArmText(arm), expression: clause },
        hasTrailingBreak: true,
        body: this.lowerBlock(field(clause, "consequence")),
      };
    });
    return { kind: "switch", groups, exitKind: exitKindOf(node, this.thrown) };
  }

  lower(node: PyNode): StructuredStatement<PyNode> {
    // A call that raises inside the library ends the unit the same as a
    // `raise`. The caller passes those calls in, because the pack lists them.
    if (this.thrown.has(node)) {
      return this.attach({ kind: "exit", exit: "throw", exitKind: "throw" }, [
        node,
      ]);
    }

    const exit = EXIT_KINDS[node.type];
    if (exit !== undefined) {
      return this.attach(
        { kind: "exit", exit, exitKind: exitKindOf(node, this.thrown) },
        [node],
      );
    }

    if (node.type === "if_statement") {
      return this.attach(this.lowerIf(node), [field(node, "condition")]);
    }

    if (LOOP_TYPES.has(node.type)) {
      const header = loopHeader(node);
      const body = field(node, "body");
      return this.attach(
        {
          kind: "loop",
          condition: handleOf(header),
          body: this.lowerBlock(body),
          exitKind: exitKindOf(body ?? node, this.thrown),
          // An `else` clause runs once the loop is done, so it is no part
          // of what repeats.
          lines: {
            start: rangeOf(node).start,
            end: rangeOf(body ?? node).end,
          },
        },
        [header],
      );
    }

    if (node.type === "try_statement") {
      return this.attach(this.lowerTry(node), []);
    }

    if (node.type === "match_statement") {
      return this.attach(this.lowerMatch(node), [field(node, "subject")]);
    }

    return this.attach(
      { kind: "opaque", exitKind: exitKindOf(node, this.thrown) },
      [node],
    );
  }
}

/**
 * Lowers one function body and records where each terminal ended up. The
 * terminals are the statements the caller wants paths to. For a route
 * they are its returns and the calls its pack declares end the request.
 *
 * `thrown` is the set of statements that end the unit without being
 * written as a `raise`, such as a call to Flask's `abort`.
 */
export function lowerPythonBody(
  body: PyNode | null,
  terminals: readonly PyNode[],
  thrown: NodeSet = new NodeSet(),
): PythonLowering {
  const lowerer = new Lowerer(
    new Map(terminals.map((terminal) => [terminal.id, terminal])),
    thrown,
  );
  return {
    statements: lowerer.lowerBlock(body),
    terminalsByStmt: lowerer.terminalsByStmt,
    terminalHome: lowerer.terminalHome,
  };
}
