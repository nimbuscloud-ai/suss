/**
 * Lowers a Rust function body into the `StructuredStatement` form the
 * shared path engine in `@suss/extractor` walks. The table of what each
 * construct lowers to is in this folder's README.
 *
 * Rust writes control flow inside expressions, such as a `?` in a call's
 * argument. An expression with none is one opaque statement, and one
 * with some is lowered in the order Rust runs it. The lowering lists the
 * function's exits as it goes, since only it knows which expression a
 * tail returns. A closure and an `async` block are functions of their
 * own, so a `return` or a `?` in one does not end the function around it.
 */

import { IdSet } from "@suss/extractor";

import { stepsOf } from "../blockSteps.js";
import { valuesIn } from "../facts/values.js";
import { armCondition, defaultArmOf, patternParts } from "./matchArms.js";
import {
  bodyOf,
  containsBreakTo,
  FUNCTION_TYPES,
  firstLineOf,
  innerValue,
  isEndingMacro,
  isLoop,
  jumpTargetOf,
  lastLineOf,
  leavesThroughMatch,
  runsInBlock,
  walkOwnBody,
} from "./syntax.js";

import type {
  CaseGroup,
  ConditionHandle,
  ExitKind,
  StatementBlock,
  StructuredStatement,
} from "@suss/extractor";
import type { BlockStep } from "../blockSteps.js";
import type { RustNode } from "../parser.js";
import type { RustExit } from "./exits.js";

type Piece = StructuredStatement<RustNode>;

/** What the engine can be asked for paths to: a node the caller passed, or an exit the lowering found. */
export type RustTerminal = RustNode | RustExit;

/**
 * Flow the engine has no place for, so the paths through its function
 * are not read. The engine reads every `break` as leaving a loop, and a
 * switch group's condition cannot run a `?` partway through.
 */
export interface UnplacedFlow {
  readonly kind: "labeledBreak" | "guard";
  /** The `break`, or the guard with a `?` or a jump in it. */
  readonly node: RustNode;
}

export interface RustLowering {
  readonly statements: StatementBlock<RustNode>;
  readonly terminalsByStmt: Map<Piece, readonly RustTerminal[]>;
  /** Every exit of the function's own body, in the order the lowering met them. An exit in unplaced flow is listed and attached nowhere. */
  readonly exits: readonly RustExit[];
  readonly unplaced: readonly UnplacedFlow[];
}

export interface RustLoweringOptions {
  /** The nodes the caller wants paths to: the ones `pathKeyOf` gives. */
  readonly terminals?: readonly RustNode[];
}

/** Whether an expression's value is what its function returns, or is used some other way. */
type Position = "tail" | "value";

/**
 * The nodes that branch, jump or end a path, and blocks, whose
 * statements a caller can key a path on. An expression with none of
 * these inside it lowers to one opaque statement.
 */
const FLOW_TYPES: ReadonlySet<string> = new Set([
  "if_expression",
  "match_expression",
  "try_expression",
  "return_expression",
  "break_expression",
  "continue_expression",
  "loop_expression",
  "while_expression",
  "for_expression",
  "block",
]);

/** The expressions whose value is the value of one of their parts, so a tail one returns from each of those parts. */
const PASSES_TAIL: ReadonlySet<string> = new Set([
  "if_expression",
  "match_expression",
  "block",
  "unsafe_block",
  "parenthesized_expression",
  "expression_statement",
  "loop_expression",
]);

/** The expressions that never give a value, so a tail one returns nothing. */
const DIVERGES: ReadonlySet<string> = new Set([
  "return_expression",
  "break_expression",
  "continue_expression",
]);

/** The expressions whose value is `()`, so a closure whose tail is one returns nothing worth reading. */
const UNIT_VALUED: ReadonlySet<string> = new Set([
  "assignment_expression",
  "compound_assignment_expr",
  "while_expression",
  "for_expression",
]);

function combinedExit(kinds: readonly ExitKind[]): ExitKind {
  if (kinds.includes("throw")) {
    return "throw";
  }
  return kinds.includes("return") ? "return" : null;
}

function exitOfBlock(block: StatementBlock<RustNode> | null): ExitKind {
  return combinedExit((block ?? []).map((piece) => piece.exitKind));
}

/** The nodes in `fn`'s own body that have flow inside them, with each one around them. */
function flowingIn(fn: RustNode): IdSet<RustNode> {
  const flowing = new IdSet<RustNode>();
  walkOwnBody(fn, (node) => {
    if (!FLOW_TYPES.has(node.type) && !isEndingMacro(node)) {
      return;
    }
    for (
      let at: RustNode | null = node;
      at !== null && !flowing.has(at);
      at = at.parent
    ) {
      flowing.add(at);
      if (at.id === fn.id) {
        break;
      }
    }
  });
  return flowing;
}

/** What a condition tests, with `let P = v` read as `v matches P`. */
function conditionText(condition: RustNode): string {
  if (condition.type === "let_condition") {
    const value = condition.childForFieldName("value")?.text ?? "";
    const pattern = condition.childForFieldName("pattern")?.text ?? "";
    return `${value} matches ${pattern}`;
  }

  if (condition.type === "let_chain") {
    return valuesIn(condition).map(conditionText).join(" && ");
  }
  return condition.text;
}

function handleOf(
  node: RustNode | null,
  text?: string,
): ConditionHandle<RustNode> {
  return {
    sourceText: text ?? (node === null ? "" : conditionText(node)),
    expression: node,
  };
}

/** The text a loop's condition reads as. */
function loopText(node: RustNode): string {
  if (node.type === "for_expression") {
    const pattern = node.childForFieldName("pattern")?.text ?? "";
    const value = node.childForFieldName("value")?.text ?? "";
    return `for ${pattern} in ${value}`;
  }

  const condition = node.childForFieldName("condition");
  return condition === null ? "loop" : conditionText(condition);
}

/** What a loop runs before its first pass: a `while`'s condition, or the value a `for` walks. */
function loopHeaderOf(node: RustNode): RustNode | null {
  return node.childForFieldName("condition") ?? node.childForFieldName("value");
}

/** Whether a function hands its body's value back: every function does unless its declared return type is `()` or `!`. */
export function returnsValue(fn: RustNode): boolean {
  const declared = fn.childForFieldName("return_type");
  if (declared === null) {
    return fn.type !== "function_item";
  }
  return declared.type !== "unit_type" && declared.type !== "never_type";
}

class Lowerer {
  readonly terminalsByStmt = new Map<Piece, readonly RustTerminal[]>();
  readonly exits: RustExit[] = [];
  readonly unplaced: UnplacedFlow[] = [];
  private readonly flowing: IdSet<RustNode>;

  private readonly byType: Record<
    string,
    (node: RustNode, at: Position) => Piece[]
  > = {
    expression_statement: (node, at) => this.lowerInner(node, at),
    parenthesized_expression: (node, at) => this.lowerInner(node, at),
    unsafe_block: (node, at) => this.lowerInner(node, at),
    block: (node, at) => this.lowerBlock(node, at),
    if_expression: (node, at) => this.lowerIf(node, at),
    match_expression: (node, at) => this.lowerMatch(node, at),
    loop_expression: (node, at) => this.lowerLoop(node, at),
    while_expression: (node, at) => this.lowerLoop(node, at),
    for_expression: (node, at) => this.lowerLoop(node, at),
    let_declaration: (node) => this.lowerLet(node),
    try_expression: (node) => this.lowerTry(node),
    return_expression: (node) => this.lowerReturn(node),
    break_expression: (node) => this.lowerBreak(node),
    continue_expression: () => [this.jump("continue")],
    binary_expression: (node) => this.lowerBinary(node),
    macro_invocation: (node) => [
      this.exit({ kind: "panic", node, value: null }),
    ],
  };

  constructor(
    fn: RustNode,
    private readonly terminals: IdSet<RustNode>,
  ) {
    this.flowing = flowingIn(fn);
  }

  private attach(piece: Piece, found: readonly RustTerminal[]): Piece {
    if (found.length === 0) {
      return piece;
    }
    this.terminalsByStmt.set(piece, [
      ...(this.terminalsByStmt.get(piece) ?? []),
      ...found,
    ]);
    return piece;
  }

  /** The caller's own handles for the nodes it asked about. */
  private wanted(nodes: readonly (RustNode | null)[]): RustNode[] {
    return nodes.flatMap((node) => {
      const terminal = node === null ? undefined : this.terminals.get(node);
      return terminal === undefined ? [] : [terminal];
    });
  }

  /**
   * Attaches a node the caller asked about to where its evaluation
   * ends: the last statement it lowered to, or a statement of its own
   * after them when that last one branches, since a path to the branch
   * has not yet taken either arm.
   */
  private attachAfter(pieces: Piece[], node: RustNode): Piece[] {
    const found = this.wanted([node]);
    if (found.length === 0) {
      return pieces;
    }

    const last = pieces.at(-1);
    if (
      last !== undefined &&
      (last.kind === "opaque" || last.kind === "exit")
    ) {
      this.attach(last, found);
      return pieces;
    }
    return [...pieces, this.attach({ kind: "opaque", exitKind: null }, found)];
  }

  private exit(exit: RustExit): Piece {
    this.exits.push(exit);
    const kind = exit.kind === "panic" ? "throw" : "return";
    return this.attach({ kind: "exit", exit: kind, exitKind: kind }, [exit]);
  }

  private returnOf(node: RustNode): Piece {
    return this.exit({ kind: "return", node, value: node });
  }

  private jump(exit: "break" | "continue"): Piece {
    return { kind: "exit", exit, exitKind: null };
  }

  /** Lowers an expression or a statement, with the node attached after it when the caller asked about it. */
  lower(node: RustNode, at: Position): Piece[] {
    return this.attachAfter(this.lowerUnattached(node, at), node);
  }

  private lowerUnattached(node: RustNode, at: Position): Piece[] {
    if (at === "tail" && this.returnsItself(node)) {
      return this.flowing.has(node)
        ? [...this.lowerUnattached(node, "value"), this.returnOf(node)]
        : [this.returnOf(node)];
    }

    if (!this.flowing.has(node)) {
      return [{ kind: "opaque", exitKind: null }];
    }
    const lowerByType = this.byType[node.type];
    return lowerByType === undefined
      ? this.lowerParts(node)
      : lowerByType(node, at);
  }

  /** Whether a tail expression is the value returned, rather than passing the tail on to its parts or giving none. */
  private returnsItself(node: RustNode): boolean {
    return (
      !PASSES_TAIL.has(node.type) &&
      !DIVERGES.has(node.type) &&
      !UNIT_VALUED.has(node.type) &&
      !isEndingMacro(node)
    );
  }

  /** The pieces an expression lowers to when nothing is attached to it on its own, which is none when it has no flow. */
  private flowOf(node: RustNode | null): Piece[] {
    return node === null || !this.flowing.has(node)
      ? []
      : this.lower(node, "value");
  }

  /** An expression with flow somewhere inside it: its parts in the order Rust runs them, which is the order they are written. */
  private lowerParts(node: RustNode): Piece[] {
    return node.namedChildren.flatMap((child) => this.flowOf(child));
  }

  private lowerInner(node: RustNode, at: Position): Piece[] {
    const inner = innerValue(node);
    return inner === null ? [] : this.lower(inner, at);
  }

  lowerBlock(block: RustNode, at: Position): Piece[] {
    return stepsOf(block).flatMap((step) => this.lowerStep(step, at));
  }

  /** The statements a `cfg` picks between are an `if` on it and its `else`s. A condition is left off the last when every build runs one. */
  private lowerStep(
    { arms, always }: Pick<BlockStep, "arms" | "always">,
    at: Position,
  ): Piece[] {
    const [arm, ...later] = arms;
    if (arm === undefined) {
      return [];
    }
    const thenBody = this.lower(
      arm.statement,
      arm.tail === null ? "value" : at,
    );
    if (always && later.length === 0) {
      return thenBody;
    }
    const elseBody =
      later.length === 0 ? null : this.lowerStep({ arms: later, always }, at);
    return [
      {
        kind: "if",
        condition: handleOf(null, arm.cfg),
        thenBody,
        elseBody,
        exitKind: combinedExit([exitOfBlock(thenBody), exitOfBlock(elseBody)]),
      },
    ];
  }

  private lowerIf(node: RustNode, at: Position): Piece[] {
    const condition = node.childForFieldName("condition");
    const consequence = node.childForFieldName("consequence");
    const elseClause = node.childForFieldName("alternative");
    const alternative = elseClause === null ? null : innerValue(elseClause);
    // An `if` with no `else` gives `()`, so neither arm returns a value.
    const armsAt = elseClause === null ? "value" : at;
    const before = condition === null ? [] : this.lower(condition, "value");
    const thenBody =
      consequence === null ? [] : this.lower(consequence, armsAt);
    const elseBody =
      alternative === null ? null : this.lower(alternative, armsAt);
    return [
      ...before,
      {
        kind: "if",
        condition: handleOf(condition),
        thenBody,
        elseBody,
        exitKind: combinedExit([exitOfBlock(thenBody), exitOfBlock(elseBody)]),
      },
    ];
  }

  /**
   * A `switch` with one group per arm, tested in the order written.
   * Each group ends in a break, since an arm never runs into the next.
   * The arms after one that matches everything never run, so they are
   * left out.
   */
  private lowerMatch(node: RustNode, at: Position): Piece[] {
    const value = node.childForFieldName("value");
    const arms = (node.childForFieldName("body")?.namedChildren ?? []).filter(
      (child) => child.type === "match_arm",
    );
    const before = value === null ? [] : this.lower(value, "value");
    const subject = value?.text ?? "";
    const defaultAt = defaultArmOf(arms);
    const reached = defaultAt === -1 ? arms : arms.slice(0, defaultAt + 1);
    for (const arm of reached) {
      this.listGuardExits(arm);
    }
    const groups = reached.map(
      (arm, index): CaseGroup<RustNode> => ({
        condition:
          index === defaultAt
            ? null
            : handleOf(arm, armCondition(subject, arms.slice(0, index), arm)),
        hasTrailingBreak: true,
        body: this.lowerArm(arm, at),
      }),
    );
    const switchPiece = this.attach(
      {
        kind: "switch",
        groups,
        exitKind: combinedExit(groups.map((group) => exitOfBlock(group.body))),
      },
      this.wanted(arms.map((arm) => arm.childForFieldName("pattern"))),
    );
    return [...before, switchPiece];
  }

  /** Lists the exits in an arm's guard, whose pieces have nowhere to go in a group's condition. */
  private listGuardExits(arm: RustNode): void {
    const { guard } = patternParts(arm);
    if (guard === null || !this.flowing.has(guard)) {
      return;
    }
    this.flowOf(guard);
    this.unplaced.push({ kind: "guard", node: guard });
  }

  private lowerArm(arm: RustNode, at: Position): Piece[] {
    const value = arm.childForFieldName("value");
    return value === null ? [] : this.lower(value, at);
  }

  private lowerLoop(node: RustNode, at: Position): Piece[] {
    const header = loopHeaderOf(node);
    const body = node.childForFieldName("body");
    const before = header === null ? [] : this.lower(header, "value");
    const loopBody = body === null ? [] : this.lower(body, "value");
    const pieces: Piece[] = [
      ...before,
      {
        kind: "loop",
        condition: handleOf(header, loopText(node)),
        body: loopBody,
        exitKind: exitOfBlock(loopBody),
        lines: { start: firstLineOf(node), end: lastLineOf(node) },
      },
    ];
    if (node.type !== "loop_expression") {
      return pieces;
    }

    if (!containsBreakTo(node)) {
      // A `loop` that no break leaves never finishes, so no path goes on
      // past it. Only a return, a `?` or a panic leaves.
      return [...pieces, { kind: "exit", exit: "continue", exitKind: null }];
    }
    // The value a tail `loop` returns is what its `break` hands it.
    return at === "tail" ? [...pieces, this.returnOf(node)] : pieces;
  }

  /** `let P = v else { .. };` runs its else block when `v` does not match `P`, and the block must leave. */
  private lowerLet(node: RustNode): Piece[] {
    const value = node.childForFieldName("value");
    const alternative = node.childForFieldName("alternative");
    const before = value === null ? [] : this.lower(value, "value");
    if (alternative === null) {
      return before;
    }
    const pattern = node.childForFieldName("pattern")?.text ?? "";
    const elseBody = this.lower(alternative, "value");
    return [
      ...before,
      {
        kind: "if",
        condition: handleOf(node, `!(${value?.text ?? ""} matches ${pattern})`),
        thenBody: elseBody,
        elseBody: null,
        exitKind: exitOfBlock(elseBody),
      },
    ];
  }

  /** `x?` returns from the function when `x` failed, and gives the value inside `x` when it did not. */
  private lowerTry(node: RustNode): Piece[] {
    const operand = innerValue(node);
    const before = operand === null ? [] : this.lower(operand, "value");
    const thenBody = [this.exit({ kind: "try", node, value: operand })];
    return [
      ...before,
      {
        kind: "if",
        condition: handleOf(node, `${operand?.text ?? ""} failed`),
        thenBody,
        elseBody: null,
        exitKind: "return",
      },
    ];
  }

  /** A `return` of an `if` or a `match` returns the value of whichever arm ran, so each arm is an exit of its own. */
  private lowerReturn(node: RustNode): Piece[] {
    const value = innerValue(node);
    if (
      value !== null &&
      this.flowing.has(value) &&
      PASSES_TAIL.has(value.type)
    ) {
      return this.lower(value, "tail");
    }
    return [...this.flowOf(value), this.exit({ kind: "return", node, value })];
  }

  private lowerBreak(node: RustNode): Piece[] {
    const before = this.flowOf(innerValue(node));
    const target = jumpTargetOf(node);
    if (target === null || !isLoop(target)) {
      this.unplaced.push({ kind: "labeledBreak", node });
      return [...before, this.jump("break")];
    }
    // The engine reads a break in a switch group as ending the switch.
    // Leaving the loop also ends the path in its body, as a continue does.
    return [
      ...before,
      this.jump(leavesThroughMatch(node, target) ? "continue" : "break"),
    ];
  }

  /** `a && b` runs `b` only when `a` is true, and `a || b` only when it is false. */
  private lowerBinary(node: RustNode): Piece[] {
    const operator = node.childForFieldName("operator")?.type ?? "";
    const left = node.childForFieldName("left");
    const right = node.childForFieldName("right");
    if (
      (operator !== "&&" && operator !== "||") ||
      left === null ||
      right === null ||
      !this.flowing.has(right)
    ) {
      return this.lowerParts(node);
    }
    const rightPieces = this.lower(right, "value");
    const runsWhenTrue = operator === "&&";
    return [
      ...this.flowOf(left),
      {
        kind: "if",
        condition: handleOf(left),
        thenBody: runsWhenTrue ? rightPieces : [],
        elseBody: runsWhenTrue ? null : rightPieces,
        exitKind: exitOfBlock(rightPieces),
      },
    ];
  }
}

/**
 * Lowers one function's body: a `fn`, a closure or an `async` block.
 * Each node the caller passes is attached to the statement it is lowered
 * into, and each exit to its own.
 */
export function lowerRustBody(
  fn: RustNode,
  options: RustLoweringOptions = {},
): RustLowering {
  const lowerer = new Lowerer(fn, new IdSet(options.terminals ?? []));
  const body = bodyOf(fn);
  const statements =
    body === null
      ? []
      : lowerer.lower(body, returnsValue(fn) ? "tail" : "value");
  return {
    statements,
    terminalsByStmt: lowerer.terminalsByStmt,
    exits: lowerer.exits,
    unplaced: lowerer.unplaced,
  };
}

/** One function's body lowered for paths to the nodes the caller passes, with its exits left out. */
export function lowerRustNodes(
  fn: RustNode,
  terminals: readonly RustNode[],
): Pick<RustLowering, "statements"> & {
  readonly terminalsByStmt: Map<Piece, readonly RustNode[]>;
} {
  const { statements, terminalsByStmt } = lowerRustBody(fn, { terminals });
  return {
    statements,
    terminalsByStmt: new Map(
      [...terminalsByStmt].map(([piece, found]) => [
        piece,
        found.filter((one): one is RustNode => !("node" in one)),
      ]),
    ),
  };
}

/** The parts of an expression that `pathKeyOf` keys a path on, by the field each is in. */
const KEY_FIELDS: Record<string, ReadonlySet<string>> = {
  if_expression: new Set(["condition"]),
  while_expression: new Set(["condition"]),
  for_expression: new Set(["value"]),
  match_expression: new Set(["value"]),
  match_arm: new Set(["pattern", "value"]),
};

function isKey(node: RustNode, parent: RustNode): boolean {
  if (runsInBlock(node)) {
    return true;
  }

  if (KEY_FIELDS[parent.type]?.has(node.fieldName ?? "") === true) {
    return true;
  }

  if (parent.type === "try_expression") {
    return true;
  }
  // The value of a `let .. else` runs before the test of its pattern.
  return (
    parent.type === "let_declaration" &&
    node.fieldName === "value" &&
    parent.childForFieldName("alternative") !== null
  );
}

/**
 * The node the lowering keys a path on for anything written in a body:
 * the statement it is in, or the part of a branch it is written in, such
 * as an `if`'s condition, a match arm's value or the operand of a `?`. A
 * node in a closure gets a node of the closure's body, which only the
 * closure's own lowering has.
 */
export function pathKeyOf(node: RustNode): RustNode | null {
  let current = node;
  let parent = node.parent;
  while (parent !== null) {
    if (FUNCTION_TYPES.has(parent.type)) {
      // A closure written as one expression returns it, and its lowering keys that expression.
      return parent.type === "closure_expression" &&
        current.fieldName === "body" &&
        current.type !== "block"
        ? current
        : null;
    }

    if (isKey(current, parent)) {
      return current;
    }
    current = parent;
    parent = parent.parent;
  }
  return null;
}
