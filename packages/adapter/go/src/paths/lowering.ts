/**
 * Lowers a Go function body into the `StructuredStatement` form the
 * shared path engine in `@suss/extractor` walks. The table of what each
 * construct lowers to, and the reasons behind the ones that do not lower
 * the way they are written, is in this folder's README.
 *
 * A function literal is a function of its own, so its body is never
 * walked here: a `return` inside `func() { .. }` does not end the
 * function around it. A deferred call and a `go` statement do not branch
 * the path either; `deferred.ts` and `spawned.ts` list them.
 */

import { IdMap, IdSet } from "@suss/extractor";

import { FUNCTION_TYPES } from "../facts/names.js";
import {
  firstLineOf,
  gotoTargetOf,
  jumpTargetOf,
  labeledStatementOf,
  lastLineOf,
  leavesThroughSwitch,
  ownNodesOfType,
  statementsOf,
} from "./syntax.js";

import type {
  CaseGroup,
  ConditionHandle,
  ExitKind,
  StatementBlock,
  StructuredStatement,
} from "@suss/extractor";
import type { GoNode } from "../parser.js";

type Piece = StructuredStatement<GoNode>;

export interface GoLowering {
  readonly statements: StatementBlock<GoNode>;
  readonly terminalsByStmt: Map<Piece, readonly GoNode[]>;
  /** The first statement each terminal was lowered into. A case body that another case falls into is lowered once for each. */
  readonly terminalHome: IdMap<GoNode, Piece>;
  /** The labeled statements a `goto` in the body jumps to. */
  readonly gotoLabels: readonly GoNode[];
  /**
   * Each `break` that ends a switch or a select from a place the
   * lowering cannot follow to the end of the case, such as from inside a
   * loop in the case. The paths through its function are not read.
   */
  readonly unplacedBreaks: readonly GoNode[];
}

export interface GoLoweringOptions {
  /** The nodes the caller wants paths to: statements, or the headers `pathKeyOf` gives. */
  readonly terminals?: readonly GoNode[];
  /** The statements that end the path through a call: `panic`, `log.Fatal` and `os.Exit`. */
  readonly endsByCall?: IdSet<GoNode>;
}

const BREAK_TYPES = new Set(["break_statement"]);

function combinedExit(kinds: readonly ExitKind[]): ExitKind {
  if (kinds.includes("throw")) {
    return "throw";
  }
  return kinds.includes("return") ? "return" : null;
}

function exitOfBlock(block: StatementBlock<GoNode> | null): ExitKind {
  return combinedExit((block ?? []).map((piece) => piece.exitKind));
}

function handleOf(node: GoNode | null, text?: string): ConditionHandle<GoNode> {
  return { sourceText: text ?? node?.text ?? "", expression: node };
}

function namedOf(node: GoNode | null): GoNode[] {
  return (node?.namedChildren ?? []).filter(
    (child) => child.type !== "comment",
  );
}

/** A switch's clauses, and the default's place among them. */
function clausesOf(
  node: GoNode,
  caseType: string,
): { clauses: GoNode[]; defaultAt: number } {
  const clauses = node.namedChildren.filter(
    (child) => child.type === caseType || child.type === "default_case",
  );
  return {
    clauses,
    defaultAt: clauses.findIndex((clause) => clause.type === "default_case"),
  };
}

/**
 * The statements a case runs: its own, and when it ends in
 * `fallthrough`, the next case's after them, since Go runs that body
 * without testing the next case.
 */
function caseStatements(clauses: readonly GoNode[], at: number): GoNode[] {
  const own = statementsOf(clauses[at] ?? null);
  if (own.at(-1)?.type !== "fallthrough_statement") {
    return own;
  }
  return [...own.slice(0, -1), ...caseStatements(clauses, at + 1)];
}

/** The groups in run order: Go takes the default only when no case matches, wherever it is written. */
function defaultLast<T>(groups: readonly T[], defaultAt: number): T[] {
  const fallback = groups[defaultAt];
  if (fallback === undefined) {
    return [...groups];
  }
  return [...groups.filter((_, at) => at !== defaultAt), fallback];
}

function containsBreakTo(node: GoNode, target: GoNode): boolean {
  return ownNodesOfType(node, BREAK_TYPES).some(
    (jump) => jumpTargetOf(jump) === target,
  );
}

class Lowerer {
  readonly terminalsByStmt = new Map<Piece, readonly GoNode[]>();
  readonly terminalHome = new IdMap<GoNode, Piece>();
  readonly gotoLabels = new IdSet<GoNode>();
  readonly unplacedBreaks = new IdSet<GoNode>();

  private readonly byType: Record<
    string,
    (node: GoNode, target: GoNode | null) => Piece[]
  > = {
    return_statement: (node) => [this.exit(node, "return")],
    expression_statement: (node) =>
      this.endsByCall.has(node)
        ? [this.exit(node, "throw")]
        : [this.opaque(node)],
    if_statement: (node, target) => this.lowerIf(node, target, []),
    expression_switch_statement: (node) => this.lowerExpressionSwitch(node),
    type_switch_statement: (node) => this.lowerTypeSwitch(node),
    select_statement: (node) => this.lowerSelect(node),
    for_statement: (node) => this.lowerFor(node),
    labeled_statement: (node, target) => {
      const inner = labeledStatementOf(node);
      return this.attachFirst(
        inner === null ? [] : this.lowerStatement(inner, target),
        [node],
      );
    },
    block: (node, target) =>
      this.attachFirst(this.lowerSequence(statementsOf(node), target), [node]),
    break_statement: (node) => [this.lowerBreak(node)],
    continue_statement: (node) => [this.jump(node, "continue")],
    goto_statement: (node) => {
      const label = gotoTargetOf(node, this.fn);
      if (label !== null) {
        this.gotoLabels.add(label);
      }
      // The path stops here, and the paths past the label are read as
      // opaque, so the jump itself needs no target.
      return [this.jump(node, "continue")];
    },
    // A case lowering folds the next case's body in, so the statement itself lowers to nothing.
    fallthrough_statement: () => [],
  };

  constructor(
    private readonly fn: GoNode,
    private readonly terminals: IdSet<GoNode>,
    private readonly endsByCall: IdSet<GoNode>,
  ) {}

  private attach(piece: Piece, nodes: readonly (GoNode | null)[]): Piece {
    const found = nodes.flatMap((node) => {
      const terminal = node === null ? undefined : this.terminals.get(node);
      return terminal === undefined ? [] : [terminal];
    });
    if (found.length === 0) {
      return piece;
    }

    this.terminalsByStmt.set(piece, [
      ...(this.terminalsByStmt.get(piece) ?? []),
      ...found,
    ]);
    for (const terminal of found) {
      if (!this.terminalHome.has(terminal)) {
        this.terminalHome.set(terminal, piece);
      }
    }
    return piece;
  }

  /** Attaches nodes to the first piece, or to a piece of their own when a statement lowered to nothing. */
  private attachFirst(
    pieces: Piece[],
    nodes: readonly (GoNode | null)[],
  ): Piece[] {
    const [first] = pieces;
    if (first !== undefined) {
      this.attach(first, nodes);
      return pieces;
    }

    const wanted = nodes.some(
      (node) => node !== null && this.terminals.has(node),
    );
    return wanted
      ? [this.attach({ kind: "opaque", exitKind: null }, nodes)]
      : [];
  }

  private opaque(node: GoNode): Piece {
    return this.attach({ kind: "opaque", exitKind: null }, [node]);
  }

  private exit(node: GoNode, exit: "return" | "throw"): Piece {
    return this.attach({ kind: "exit", exit, exitKind: exit }, [node]);
  }

  private jump(node: GoNode, exit: "break" | "continue"): Piece {
    return this.attach({ kind: "exit", exit, exitKind: null }, [node]);
  }

  lowerStatement(node: GoNode, target: GoNode | null): Piece[] {
    const lower = this.byType[node.type];
    return lower === undefined ? [this.opaque(node)] : lower(node, target);
  }

  /**
   * Lowers statements in order. `target` is the switch or select whose
   * case these statements are in, so a `break` here ends that case: the
   * statements after it are dropped, and an `if` that breaks gets the
   * rest of the case in each of its arms, where the arm that breaks
   * drops it again.
   */
  lowerSequence(nodes: readonly GoNode[], target: GoNode | null): Piece[] {
    const out: Piece[] = [];
    for (const [at, node] of nodes.entries()) {
      const rest = nodes.slice(at + 1);
      if (node.type === "block") {
        // A block only scopes names, so its statements run in line with
        // the ones after it, and a break inside it skips those too.
        return [
          ...out,
          ...this.attachFirst(
            this.lowerSequence([...statementsOf(node), ...rest], target),
            [node],
          ),
        ];
      }

      if (
        target !== null &&
        node.type === "break_statement" &&
        jumpTargetOf(node) === target
      ) {
        return out;
      }

      if (
        target !== null &&
        node.type === "if_statement" &&
        containsBreakTo(node, target)
      ) {
        return [...out, ...this.lowerIf(node, target, rest)];
      }
      out.push(...this.lowerStatement(node, target));
    }
    return out;
  }

  /** `tail` is the rest of a case, written into both arms when an arm can break out of the case. */
  private lowerIf(
    node: GoNode,
    target: GoNode | null,
    tail: readonly GoNode[],
  ): Piece[] {
    const initializer = node.childForFieldName("initializer");
    const condition = node.childForFieldName("condition");
    const alternative = node.childForFieldName("alternative");
    const thenBody = this.lowerSequence(
      [...statementsOf(node.childForFieldName("consequence")), ...tail],
      target,
    );
    const elseBody =
      alternative === null && tail.length === 0
        ? null
        : this.lowerSequence(
            alternative === null ? tail : [alternative, ...tail],
            target,
          );
    const branch = this.attach(
      {
        kind: "if",
        condition: handleOf(condition),
        thenBody,
        elseBody,
        exitKind: combinedExit([exitOfBlock(thenBody), exitOfBlock(elseBody)]),
      },
      [condition],
    );
    // The initializer runs on every path through the if, before its test.
    const pieces =
      initializer === null ? [branch] : [this.opaque(initializer), branch];
    return this.attachFirst(pieces, [node]);
  }

  private withInitializer(node: GoNode, pieces: Piece[]): Piece[] {
    const initializer = node.childForFieldName("initializer");
    return this.attachFirst(
      initializer === null ? pieces : [this.opaque(initializer), ...pieces],
      [node],
    );
  }

  private switchPiece(
    groups: readonly CaseGroup<GoNode>[],
    headers: readonly (GoNode | null)[],
  ): Piece {
    return this.attach(
      {
        kind: "switch",
        groups,
        exitKind: combinedExit(groups.map((group) => exitOfBlock(group.body))),
      },
      headers,
    );
  }

  private lowerExpressionSwitch(node: GoNode): Piece[] {
    const tag = node.childForFieldName("value");
    const { clauses, defaultAt } = clausesOf(node, "expression_case");
    const bodies = clauses.map((_, at) => caseStatements(clauses, at));
    if (tag === null) {
      return this.withInitializer(
        node,
        this.caseChain(node, clauses, bodies, defaultAt, 0) ?? [],
      );
    }

    const groups = clauses.map(
      (clause, at): CaseGroup<GoNode> => ({
        condition:
          clause.type === "default_case"
            ? null
            : handleOf(
                clause,
                namedOf(clause.childForFieldName("value"))
                  .map((value) => `${tag.text} == ${value.text}`)
                  .join(" || "),
              ),
        hasTrailingBreak: true,
        body: this.lowerSequence(bodies[at] ?? [], node),
      }),
    );
    const headers = [
      tag,
      ...clauses.map((clause) => clause.childForFieldName("value")),
    ];
    return this.withInitializer(node, [
      this.switchPiece(defaultLast(groups, defaultAt), headers),
    ]);
  }

  /**
   * A switch with no tag tests each case in turn, the way an else-if
   * chain does, so it lowers to one: the first case's `if`, with the
   * next case's in its else arm, and the default's body last.
   */
  private caseChain(
    node: GoNode,
    clauses: readonly GoNode[],
    bodies: readonly GoNode[][],
    defaultAt: number,
    from: number,
  ): Piece[] | null {
    const at = clauses.findIndex(
      (clause, index) => index >= from && clause.type !== "default_case",
    );
    const clause = clauses[at];
    if (clause === undefined) {
      return defaultAt === -1
        ? null
        : this.lowerSequence(bodies[defaultAt] ?? [], node);
    }

    const values = clause.childForFieldName("value");
    const tests = namedOf(values);
    // A case with several tests reads as their disjunction, which no one node of the source spells.
    const [only] = tests;
    const condition = tests.length === 1 && only !== undefined ? only : clause;
    const thenBody = this.lowerSequence(bodies[at] ?? [], node);
    const elseBody = this.caseChain(node, clauses, bodies, defaultAt, at + 1);
    return [
      this.attach(
        {
          kind: "if",
          condition: handleOf(
            condition,
            tests.map((test) => test.text).join(" || "),
          ),
          thenBody,
          elseBody,
          exitKind: combinedExit([
            exitOfBlock(thenBody),
            exitOfBlock(elseBody),
          ]),
        },
        [values],
      ),
    ];
  }

  private lowerTypeSwitch(node: GoNode): Piece[] {
    const value = node.childForFieldName("value");
    const subject = value?.text ?? "";
    const { clauses, defaultAt } = clausesOf(node, "type_case");
    const groups = clauses.map(
      (clause): CaseGroup<GoNode> => ({
        condition:
          clause.type === "default_case"
            ? null
            : handleOf(
                clause,
                clause
                  .childrenForFieldName("type")
                  .filter((type) => type.isNamed)
                  .map((type) => `${subject} is ${type.text}`)
                  .join(" || "),
              ),
        hasTrailingBreak: true,
        body: this.lowerSequence(statementsOf(clause), node),
      }),
    );
    return this.withInitializer(node, [
      this.switchPiece(defaultLast(groups, defaultAt), [value]),
    ]);
  }

  /**
   * One group per case, each opaque, since which channel is ready is
   * decided at run time. Without a default, a select waits until one of
   * its cases runs, so its last case is the group that runs when no
   * earlier one did. The README says why.
   */
  private lowerSelect(node: GoNode): Piece[] {
    const { clauses, defaultAt } = clausesOf(node, "communication_case");
    if (clauses.length === 0) {
      // `select {}` blocks forever, so no path goes past it.
      return [this.jump(node, "continue")];
    }

    const lastCase = defaultAt === -1 ? clauses.length - 1 : -1;
    const communications = clauses.map((clause) =>
      clause.childForFieldName("communication"),
    );
    const groups = clauses.map(
      (clause, at): CaseGroup<GoNode> => ({
        condition:
          clause.type === "default_case" || at === lastCase
            ? null
            : handleOf(communications[at] ?? null),
        hasTrailingBreak: true,
        body: this.lowerSequence(statementsOf(clause), node),
      }),
    );
    return this.attachFirst(
      [this.switchPiece(defaultLast(groups, defaultAt), communications)],
      [node],
    );
  }

  private lowerFor(node: GoNode): Piece[] {
    const body = node.childForFieldName("body");
    const header =
      node.namedChildren.find(
        (child) => child.fieldName !== "body" && child.type !== "comment",
      ) ?? null;
    const clause = header?.type === "for_clause" ? header : null;
    const forever =
      header === null ||
      (clause !== null && clause.childForFieldName("condition") === null);
    const loopBody = this.lowerSequence(statementsOf(body), null);
    const loop = this.attach(
      {
        kind: "loop",
        condition: handleOf(header, forever ? "for" : undefined),
        body: loopBody,
        exitKind: exitOfBlock(loopBody),
        lines: {
          start: firstLineOf(node),
          end: lastLineOf(body ?? node),
        },
      },
      [header],
    );
    const initializer = clause?.childForFieldName("initializer") ?? null;
    const pieces =
      initializer === null ? [loop] : [this.opaque(initializer), loop];
    if (forever && !containsBreakTo(node, node)) {
      // A loop with no condition that no break leaves never finishes, so
      // no path goes on past it. Only a return, a panic or a goto leaves.
      pieces.push({ kind: "exit", exit: "continue", exitKind: null });
    }
    return this.attachFirst(pieces, [node]);
  }

  private lowerBreak(node: GoNode): Piece {
    const target = jumpTargetOf(node);
    if (target?.type === "for_statement") {
      // Leaving a switch for the loop around it lowers as a continue,
      // since the engine reads a break in a switch as ending the switch.
      return this.jump(
        node,
        leavesThroughSwitch(node, target) ? "continue" : "break",
      );
    }
    this.unplacedBreaks.add(node);
    return this.jump(node, "break");
  }
}

/**
 * Lowers one function's body: a function declaration, a method, or a
 * function literal. Each terminal the caller passes is attached to the
 * statement it is lowered into, and a terminal in a case that another
 * case falls into is attached once for each.
 */
export function lowerGoBody(
  fn: GoNode,
  options: GoLoweringOptions = {},
): GoLowering {
  const lowerer = new Lowerer(
    fn,
    new IdSet(options.terminals ?? []),
    options.endsByCall ?? new IdSet(),
  );
  const statements = lowerer.lowerSequence(statementsOf(fn), null);
  return {
    statements,
    terminalsByStmt: lowerer.terminalsByStmt,
    terminalHome: lowerer.terminalHome,
    gotoLabels: [...lowerer.gotoLabels],
    unplacedBreaks: [...lowerer.unplacedBreaks],
  };
}

/** The parts of a statement that are evaluated before it branches, which a caller can pass as terminals. */
const HEADER_FIELDS: Record<string, ReadonlySet<string>> = {
  if_statement: new Set(["initializer", "condition"]),
  expression_switch_statement: new Set(["initializer", "value"]),
  type_switch_statement: new Set(["initializer", "value"]),
  expression_case: new Set(["value"]),
  communication_case: new Set(["communication"]),
  for_clause: new Set(["initializer"]),
};

/**
 * The node the lowering keys a path on for anything written in a body:
 * the statement it is in, or the header of an `if`, a switch, a case or
 * a loop when it is written there. A node in a function literal gets a
 * statement of the literal's body, which only the literal's own lowering
 * has.
 */
export function pathKeyOf(node: GoNode): GoNode | null {
  for (
    let current: GoNode | null = node;
    current !== null;
    current = current.parent
  ) {
    const parent = current.parent;
    if (parent === null) {
      return null;
    }

    if (parent.type === "statement_list") {
      return current;
    }

    if (HEADER_FIELDS[parent.type]?.has(current.fieldName ?? "") === true) {
      return current;
    }

    if (parent.type === "for_statement" && current.fieldName !== "body") {
      return current;
    }

    if (FUNCTION_TYPES.has(parent.type)) {
      return null;
    }
  }
  return null;
}
