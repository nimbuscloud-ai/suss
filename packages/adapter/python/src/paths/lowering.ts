/**
 * Lowers Python statements into the `StructuredStatement` form the shared
 * path engine walks. The table of what each construct lowers to is in the
 * package's DESIGN.md, under "What a body lowers to".
 */

import { leavesOnEveryPath } from "@suss/extractor";

import { children, field, NodeMap, NodeSet, rangeOf } from "../ast.js";
import { exceptClausesOf } from "../handlers.js";
import { suppressorsOf } from "../suppressors.js";
import { caseArmOf, caseArmText, matchesAnything } from "./caseArms.js";

import type {
  CaseGroup,
  CaughtIn,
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

/** The tries around a raise whose handlers may catch it, innermost first. */
export type Catchers = (raise: PyNode) => readonly CaughtIn[];

const CAUGHT_NOWHERE: Catchers = () => [];

/** Where a path splits inside one statement. */
export interface Splits {
  /** The calls in `thrown` that raise only sometimes. Each is lowered as a test, with the call as its condition, that raises when it is false. */
  mayReturn?: { has(node: PyNode): boolean };
  /** The tests of an `a if test else b` to list both ways through, for the client whose test is on a status. */
  onTest?: ((test: PyNode) => boolean) | undefined;
  /** The same for a test that is what a `return` gives back, `return r.ok`. */
  onReturned?: ((value: PyNode) => boolean) | undefined;
}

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

export const LOOP_TYPES = new Set(["while_statement", "for_statement"]);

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

/** The part of a statement that runs before the bodies written in it, by the field that has it. */
const HEADER_FIELDS: ReadonlyMap<string, string> = new Map([
  ["if_statement", "condition"],
  ["while_statement", "condition"],
  ["for_statement", "right"],
  ["match_statement", "subject"],
]);

/** Statements whose expressions are all in the bodies written in them, or run when a function is defined. */
const BODIES_ONLY = new Set([
  "try_statement",
  "function_definition",
  "class_definition",
  "decorated_definition",
]);

/** The expressions a statement evaluates before it does anything else. */
function evaluatedFirst(node: PyNode): PyNode[] {
  if (BODIES_ONLY.has(node.type)) {
    return [];
  }
  if (node.type === "with_statement") {
    return children(node).filter((child) => child.type === "with_clause");
  }
  const header = HEADER_FIELDS.get(node.type);
  return header === undefined
    ? children(node)
    : [field(node, header)].flatMap((part) => part ?? []);
}

/** A test whose arms do nothing the engine reads, so a path goes on from each. */
function bothWays(test: PyNode): StructuredStatement<PyNode> {
  return {
    kind: "if",
    condition: handleOf(test),
    thenBody: [],
    elseBody: null,
    exitKind: null,
  };
}

class Lowerer {
  readonly terminalsByStmt = new Map<
    StructuredStatement<PyNode>,
    readonly PyNode[]
  >();
  readonly terminalHome = new NodeMap<StructuredStatement<PyNode>>();
  private managersMaySwallow = false;

  /** The expressions that may skip a part of themselves, or run one more than once. */
  private readonly flowOf: Record<
    string,
    (node: PyNode) => StatementBlock<PyNode>
  > = {
    boolean_operator: (node) => this.flowOfOperator(node),
    conditional_expression: (node) => this.flowOfConditional(node),
    list_comprehension: (node) => this.flowOfComprehension(node),
    set_comprehension: (node) => this.flowOfComprehension(node),
    dictionary_comprehension: (node) => this.flowOfComprehension(node),
    generator_expression: (node) => this.flowOfComprehension(node),
  };

  constructor(
    private readonly terminals: ReadonlyMap<number, PyNode>,
    private readonly thrown: NodeSet,
    private readonly catchers: Catchers,
    private readonly splits: Splits,
  ) {}

  private raiseAt(
    node: PyNode,
    exitKind: ExitKind,
  ): StructuredStatement<PyNode> {
    const caughtIn = this.catchers(node);
    return {
      kind: "exit",
      exit: "throw",
      exitKind,
      ...(caughtIn.length === 0 ? {} : { caughtIn }),
    };
  }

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

  /**
   * What one statement puts in the list it is written in. A `with` and a
   * loop's `else` put several there, and so does an expression with a call
   * in it that raises.
   */
  private lowerInBlock(node: PyNode): StatementBlock<PyNode> {
    const nothingToRead =
      this.thrown.size === 0 && this.splits.onTest === undefined;
    const before =
      nothingToRead || this.thrown.has(node)
        ? []
        : this.inOrder(evaluatedFirst(node));
    return this.followedBy(before, () => [
      ...this.splitOnReturned(node),
      ...this.lowerStatement(node),
    ]);
  }

  /** `return r.ok`, which gives back true on one path and false on the other. */
  private splitOnReturned(node: PyNode): StatementBlock<PyNode> {
    const value = node.type === "return_statement" ? node.namedChild(0) : null;
    return value !== null && this.splits.onReturned?.(value) === true
      ? [bothWays(value)]
      : [];
  }

  /** The calls that raise in an expression, as statements in the order Python evaluates them. */
  private flowIn(node: PyNode): StatementBlock<PyNode> {
    if (!this.flowsIn(node)) {
      return [];
    }
    if (this.thrown.has(node)) {
      return this.followedBy(this.inOrder(children(node)), () =>
        this.splits.mayReturn?.has(node) === true
          ? this.branchOn(node, [], [this.lower(node)])
          : [this.lower(node)],
      );
    }
    const read = this.flowOf[node.type];
    return read === undefined ? this.inOrder(children(node)) : read(node);
  }

  /** Whether an expression has a call that raises in it, or a test to split on. */
  private flowsIn(node: PyNode): boolean {
    return (
      this.thrown.has(node) ||
      this.splitsOn(node) ||
      (!NESTED_FUNCTION_TYPES.has(node.type) &&
        children(node).some((child) => this.flowsIn(child)))
    );
  }

  private splitsOn(node: PyNode): boolean {
    const test =
      node.type === "conditional_expression" ? children(node)[1] : undefined;
    return test !== undefined && this.splits.onTest?.(test) === true;
  }

  private inOrder(nodes: readonly PyNode[]): StatementBlock<PyNode> {
    return nodes.reduce<StatementBlock<PyNode>>(
      (before, node) => this.followedBy(before, () => this.flowIn(node)),
      [],
    );
  }

  /** The statements with what runs after them, unless they all leave first. */
  private followedBy(
    before: StatementBlock<PyNode>,
    after: () => StatementBlock<PyNode>,
  ): StatementBlock<PyNode> {
    return before.length > 0 && leavesOnEveryPath(before)
      ? before
      : [...before, ...after()];
  }

  /** `find(id) or abort(404)`, whose right side runs only when the left is falsy. `and` runs it only when the left is truthy. */
  private flowOfOperator(node: PyNode): StatementBlock<PyNode> {
    const [left, right] = children(node);
    const operator = field(node, "operator")?.text;
    return this.followedBy(this.flowIfAny(left), () => {
      const raising = this.flowIfAny(right);
      return operator === "and"
        ? this.branchOn(left, raising, [])
        : this.branchOn(left, [], raising);
    });
  }

  /** `a if test else b`, whose parts are in that order in the tree. */
  private flowOfConditional(node: PyNode): StatementBlock<PyNode> {
    const [whenTrue, test, whenFalse] = children(node);
    return this.followedBy(this.flowIfAny(test), () => {
      const branched = this.branchOn(
        test,
        this.flowIfAny(whenTrue),
        this.flowIfAny(whenFalse),
      );
      return branched.length === 0 && test !== undefined && this.splitsOn(node)
        ? [bothWays(test)]
        : branched;
    });
  }

  /** A comprehension's `for` and `if` clauses nest in the order they are written, around its element. */
  private flowOfComprehension(node: PyNode): StatementBlock<PyNode> {
    const [element, ...clauses] = children(node);
    return clauses.reduceRight<StatementBlock<PyNode>>(
      (inner, clause) => this.flowOfClause(clause, inner),
      this.flowIfAny(element),
    );
  }

  private flowOfClause(
    clause: PyNode,
    inner: StatementBlock<PyNode>,
  ): StatementBlock<PyNode> {
    if (clause.type !== "for_in_clause") {
      const test = children(clause)[0];
      return this.followedBy(this.flowIfAny(test), () =>
        this.branchOn(test, inner, []),
      );
    }
    const items = field(clause, "right");
    return this.followedBy(this.flowIfAny(items), () =>
      inner.length === 0
        ? []
        : [
            {
              kind: "loop",
              condition: handleOf(items),
              body: inner,
              exitKind: "throw",
            },
          ],
    );
  }

  private flowIfAny(node: PyNode | null | undefined): StatementBlock<PyNode> {
    return node === null || node === undefined ? [] : this.flowIn(node);
  }

  private branchOn(
    test: PyNode | undefined,
    thenBody: StatementBlock<PyNode>,
    elseBody: StatementBlock<PyNode>,
  ): StatementBlock<PyNode> {
    if (thenBody.length === 0 && elseBody.length === 0) {
      return [];
    }
    return [
      {
        kind: "if",
        condition: handleOf(test ?? null),
        thenBody,
        elseBody: elseBody.length === 0 ? null : elseBody,
        exitKind: "throw",
      },
    ];
  }

  private lowerStatement(node: PyNode): StatementBlock<PyNode> {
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
      suppressorsOf(node).length > 0 ||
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

  /** A loop's `else` runs when the loop ended by itself and not through a `break`. */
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
    return this.followedBy(
      this.inOrder([field(clause, "condition")].flatMap((part) => part ?? [])),
      () => [nested],
    );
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
    const excepts = exceptClausesOf(node);
    const finallyClause =
      children(node).find(
        (child): child is PyNode =>
          child !== null && child.type === "finally_clause",
      ) ?? null;
    const elseClause = elseClauseOf(node);

    return {
      kind: "try",
      site: node.id,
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
      return this.attach(this.raiseAt(node, "throw"), [node]);
    }

    const exit = EXIT_KINDS[node.type];
    if (exit === "throw") {
      return this.attach(this.raiseAt(node, exitKindOf(node, this.thrown)), [
        node,
      ]);
    }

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
 * `thrown` is the set of statements and calls that end the unit without
 * being written as a `raise`, such as a call to Flask's `abort`.
 * `catchers` says which `except` clauses may catch each raise, so the
 * path to it goes on into them.
 */
export function lowerPythonBody(
  body: PyNode | null,
  terminals: readonly PyNode[],
  thrown: NodeSet = new NodeSet(),
  catchers: Catchers = CAUGHT_NOWHERE,
  splits: Splits = {},
): PythonLowering {
  const lowerer = new Lowerer(
    new Map(terminals.map((terminal) => [terminal.id, terminal])),
    thrown,
    catchers,
    splits,
  );
  return {
    statements: lowerer.lowerBlock(body),
    terminalsByStmt: lowerer.terminalsByStmt,
    terminalHome: lowerer.terminalHome,
  };
}
