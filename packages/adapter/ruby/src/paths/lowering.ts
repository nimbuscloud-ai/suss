/**
 * Lowers Ruby tree-sitter statements into the `StructuredStatement<RbNode>`
 * form the shared path engine walks. The engine is generic over each
 * language's condition handle, so what each Ruby construct lowers to is
 * the whole contract between this module and the engine.
 */

import { leavesOnEveryPath } from "@suss/extractor";

import {
  BLOCK_TYPES,
  children,
  field,
  isRaiseCall,
  lastStatement,
  METHOD_TYPES,
  NodeMap,
  NodeSet,
  OWN_BODY_TYPES,
  rangeOf,
  readCallArgs,
} from "../ast.js";
import { mayRescueAny } from "../caughtBy.js";
import { suppressionAt } from "../suppressingCalls.js";
import { isTailExpression } from "../values/lowering.js";
import { isBareMethodCall, localNamesIn } from "./bareCalls.js";
import {
  caseArmOf,
  caseArmText,
  matchesAnything,
  whenArmOf,
} from "./caseArms.js";

import type { Database } from "@suss/datalog";
import type {
  CaseGroup,
  CaughtIn,
  ConditionHandle,
  ExitKind,
  StatementBlock,
  StructuredStatement,
} from "@suss/extractor";
import type { RbFormatSwitch } from "../pack.js";
import type { RbNode } from "../parser.js";
import type { Suppression } from "../suppressingCalls.js";

/**
 * A `return` written in a block belongs to the method the block is written
 * in, so the scan descends into `do_block`. A lambda captures its own
 * return, and a nested method or class starts a new one.
 */
const CAPTURES_RETURN = new Set([
  "method",
  "singleton_method",
  "lambda",
  "class",
  "module",
  "singleton_class",
]);

const KEYWORD_EXITS: Record<string, "return" | "break" | "continue"> = {
  return: "return",
  break: "break",
  next: "continue",
  redo: "continue",
  // It runs the body of its `begin` again, whose own ways out are read there.
  retry: "continue",
};

export interface RubyLowering {
  statements: StatementBlock<RbNode>;
  terminalsByStmt: Map<StructuredStatement<RbNode>, readonly RbNode[]>;
  /** Where each terminal ended up, so a caller can stop an ancestor walk there. */
  terminalHome: NodeMap<StructuredStatement<RbNode>>;
}

/** Whether this call states what it raises, as a raise that leaves the method does. A bare `raise` raises again what its `rescue` caught. */
export function isRaise(node: RbNode): boolean {
  return node.type === "call" && isRaiseCall(node);
}

const NOTHING_CLAIMED: ReadonlySet<number> = new Set<number>();

/** What a caller says about the body it asks to have lowered. */
export interface RubyLoweringOptions {
  /**
   * The calls that end a path, for a caller reading what an action
   * responds with. Each one is a terminal, and the statement it is in
   * leaves the method instead of falling through to the next one.
   */
  readonly responseCalls?: readonly RbNode[];
  readonly formatSwitch?: RbFormatSwitch | undefined;
  /** The blocks a pack claims as units of their own, which are not read as part of this body. */
  readonly claimed?: ReadonlySet<number> | undefined;
  /**
   * Set when the terminals are the ways out of the body, so the ones
   * written inside an expression get paths too. A caller that asks where
   * its calls are leaves it out, since a call in the left side of an `or`
   * runs whichever side the path goes on from.
   */
  readonly endings?: boolean;
  /** The calls of project methods that always raise. A path ends at one as it does at a raise. */
  readonly raisingCalls?: NodeSet | undefined;
  /** The library's calls that raise on some runs and come back on others. The call itself is the test of whether it came back. */
  readonly mayRaise?: { has(call: RbNode): boolean } | undefined;
  /** Which `rescue` clauses may catch each raise, so the path to it goes on into them. */
  readonly catchers?: Catchers | undefined;
  /** The run's facts, which say which calls rescue what their block raises. */
  readonly facts?: Database | undefined;
  /**
   * The tests to list both ways through when they are inside a statement:
   * `r.success? ? r.body : nil`, or `r.success?` as what the method gives
   * back. A client asks this for its tests on a status.
   */
  readonly splitsOn?: ((test: RbNode) => boolean) | undefined;
}

/** The begins around a raise whose rescues may catch it, innermost first. */
export type Catchers = (raise: RbNode) => readonly CaughtIn[];

function handleOf(node: RbNode | null): ConditionHandle<RbNode> {
  return node === null
    ? { sourceText: "", expression: null }
    : { sourceText: node.text, expression: node };
}

/**
 * The condition text for a call with a block stops where the block
 * starts, so a reader sees `respond_to` and not the whole block under it.
 */
function callHeaderOf(call: RbNode, block: RbNode): ConditionHandle<RbNode> {
  const header = call.text.slice(0, block.startIndex - call.startIndex).trim();
  return {
    sourceText: header === "" ? call.text : header,
    expression: call,
  };
}

/**
 * The test of whether a call that may not run its block ran it. Only the
 * library knows, so the test has no expression for the run to read.
 */
function blockRanTest(call: RbNode, block: RbNode): ConditionHandle<RbNode> {
  return {
    sourceText: `${callHeaderOf(call, block).sourceText} runs its block`,
    expression: null,
  };
}

/** The keywords that end one run of a block or a loop. */
const LOOP_EXITS = new Set(["break", "next", "redo"]);

/** What a keyword in `LOOP_EXITS` ends one run of. */
const REPEATING_TYPES = new Set([
  "block",
  "do_block",
  "while",
  "until",
  "for",
  "while_modifier",
  "until_modifier",
]);

/** The constructs `lower` reads, by node type, with the field each one evaluates first. */
const STATEMENT_HEADERS: ReadonlyMap<string, string | null> = new Map([
  ["if", "condition"],
  ["unless", "condition"],
  ["if_modifier", "condition"],
  ["unless_modifier", "condition"],
  ["while", "condition"],
  ["until", "condition"],
  ["while_modifier", "condition"],
  ["until_modifier", "condition"],
  ["for", "value"],
  ["case", "value"],
  ["case_match", "value"],
  ["begin", null],
  ["rescue_modifier", null],
]);

/** What the operators that may skip their right side need the left to be to run it. */
const RUNS_RIGHT_WHEN: Record<string, "true" | "false"> = {
  "&&": "true",
  and: "true",
  "&&=": "true",
  "||": "false",
  or: "false",
  "||=": "false",
};

/** The right side of an operator that runs it only when the left is truthy, or only when it is falsy. */
interface RightSide {
  readonly left: RbNode;
  readonly right: RbNode;
  readonly runsWhen: "true" | "false";
}

/** The right side of an `and`, an `or` or an `x ||= y`, or null for any other node. */
function rightSideOf(node: RbNode): RightSide | null {
  if (node.type !== "binary" && node.type !== "operator_assignment") {
    return null;
  }
  const runsWhen = RUNS_RIGHT_WHEN[field(node, "operator")?.text ?? ""];
  const left = field(node, "left");
  const right = field(node, "right");
  return runsWhen === undefined || left === null || right === null
    ? null
    : { left, right, runsWhen };
}

/** A branch written inside an expression, with what it runs on each side of its test. */
interface ExpressionBranch {
  readonly test: RbNode;
  readonly whenTrue: RbNode | null;
  readonly whenFalse: RbNode | null;
}

/** The branch a `test ? a : b`, a `test && a` or a `test || a` makes, or null for any other node. */
function expressionBranchOf(node: RbNode): ExpressionBranch | null {
  const side = rightSideOf(node);
  if (side !== null) {
    const runsWhenTrue = side.runsWhen === "true";
    return {
      test: side.left,
      whenTrue: runsWhenTrue ? side.right : null,
      whenFalse: runsWhenTrue ? null : side.right,
    };
  }
  const test = node.type === "conditional" ? field(node, "condition") : null;
  return test === null
    ? null
    : {
        test,
        whenTrue: field(node, "consequence"),
        whenFalse: field(node, "alternative"),
      };
}

/** An `if` that a path goes on from whichever way it went. */
const bothWays = (
  test: RbNode,
  thenBody: StatementBlock<RbNode>,
  elseBody: StatementBlock<RbNode>,
): StructuredStatement<RbNode> => ({
  kind: "if",
  condition: handleOf(test),
  thenBody,
  elseBody: elseBody.length === 0 ? null : elseBody,
  exitKind: null,
});

function fieldsOf(node: RbNode, names: readonly string[]): RbNode[] {
  return names.flatMap((name) => field(node, name) ?? []);
}

/** The branches a body lowers, by node type, with the field their test is written in. */
const BRANCH_HEADERS: Record<string, string> = {
  if: "condition",
  unless: "condition",
  case: "value",
  case_match: "value",
};

const ASSIGNMENTS = new Set(["assignment", "operator_assignment"]);

interface AssignedBranch {
  readonly branch: RbNode;
  readonly header: RbNode | null;
}

/** The branch whose value an assignment stores, `res = case method ... end`, or null. */
function branchAssignedBy(node: RbNode): AssignedBranch | null {
  const value = ASSIGNMENTS.has(node.type) ? field(node, "right") : null;
  if (value === null) {
    return null;
  }
  if (ASSIGNMENTS.has(value.type)) {
    return branchAssignedBy(value);
  }
  const header = BRANCH_HEADERS[value.type];
  return header === undefined
    ? null
    : { branch: value, header: field(value, header) };
}

/** What a body lists after its statements when it handles its own exceptions. */
const CLAUSES = new Set(["rescue", "ensure", "else"]);

/** The expression a statement gives back or assigns, and the statement itself when it is only an expression. */
function valueWrittenBy(node: RbNode): RbNode | null {
  if (node.type === "return") {
    return node.namedChild(0)?.namedChild(0) ?? null;
  }
  return ASSIGNMENTS.has(node.type) ? field(node, "right") : node;
}

/**
 * `case ... in` with no `else` raises when no arm matches, so that path
 * ends there.
 */
const NO_PATTERN_MATCHED: CaseGroup<RbNode> = {
  condition: null,
  hasTrailingBreak: true,
  body: [{ kind: "exit", exit: "throw", exitKind: "throw" }],
};

/** A throw anywhere wins over a return anywhere, as the engine expects. */
function strongestExit(kinds: readonly ExitKind[]): ExitKind {
  if (kinds.includes("throw")) {
    return "throw";
  }
  return kinds.includes("return") ? "return" : null;
}

/** What one arm runs, already lowered, and how it can leave the method. */
interface ArmRuns {
  readonly body: StatementBlock<RbNode>;
  readonly exitKind: ExitKind;
}

/** One arm of a chain that runs the first arm whose test passes. */
interface ChainArm extends ArmRuns {
  readonly condition: ConditionHandle<RbNode>;
}

/** What a chain runs when no arm's test passes. A null body runs nothing. */
interface ChainOtherwise {
  readonly body: StatementBlock<RbNode> | null;
  readonly exitKind: ExitKind;
}

/**
 * The first arm as an `if`, with the arms after it nested in its else, the
 * way `elsif` reads. A path into a later arm then states every earlier
 * test false.
 */
function armChain(
  first: ChainArm,
  rest: readonly ChainArm[],
  otherwise: ChainOtherwise,
): StructuredStatement<RbNode> {
  const [next, ...after] = rest;
  return {
    kind: "if",
    condition: first.condition,
    thenBody: first.body,
    elseBody:
      next === undefined ? otherwise.body : [armChain(next, after, otherwise)],
    exitKind: strongestExit(
      [first, ...rest, otherwise].map((arm) => arm.exitKind),
    ),
  };
}

/**
 * A body that always runs, as the one statement its construct lowers to.
 * The engine has no plain block, and a switch whose only group is the
 * default runs its body on every path.
 */
function alwaysRuns(runs: ArmRuns): StructuredStatement<RbNode> {
  return {
    kind: "switch",
    groups: [{ condition: null, hasTrailingBreak: true, body: runs.body }],
    exitKind: runs.exitKind,
  };
}

/** The clauses written after the statements of a `begin`, a method body or a block's body. */
const TRY_CLAUSES = new Set(["rescue", "else", "ensure"]);

/** Whether a body other than a `begin` rescues or cleans up after its own statements. */
function hasTryClauses(block: RbNode): boolean {
  return children(block).some(
    (child) => child.type === "rescue" || child.type === "ensure",
  );
}

/** `then`, `else` and a bare body all read as a list of statements. */
function blockStatements(block: RbNode | null): RbNode[] {
  return block === null ? [] : children(block);
}

/** One `format.json { ... }` in a format switch. */
interface FormatArm {
  format: string;
  /** The arm as written up to its block, `format.json`. */
  header: string;
  listsFormats: boolean;
  block: RbNode | null;
}

function attachedBlockOf(call: RbNode): RbNode | null {
  return (
    children(call).find(
      (child): child is RbNode => child !== null && BLOCK_TYPES.has(child.type),
    ) ?? null
  );
}

/**
 * Whether a suppressing call runs its block at most once, so the block's
 * statements are the call's own and not a loop's: a call a pack lists,
 * unless a `next` or `break` ends the block early.
 */
export function runsBlockOnce(
  suppression: Suppression,
  block: RbNode,
): boolean {
  return suppression.runsBlock !== "anyNumberOfTimes" && !endsOwnRun(block);
}

/** Whether a `next`, `break` or `redo` in the block ends a run of the block itself, and not of a loop inside it. */
function endsOwnRun(block: RbNode): boolean {
  return children(block).some((child) => {
    if (LOOP_EXITS.has(child.type)) {
      return true;
    }
    return (
      !REPEATING_TYPES.has(child.type) &&
      !OWN_BODY_TYPES.has(child.type) &&
      endsOwnRun(child)
    );
  });
}

/** The one parameter a block takes, `format` in `do |format|`. */
function soleBlockParameter(block: RbNode): string | null {
  const names = children(field(block, "parameters")).filter(
    (child) => child.type === "identifier",
  );
  return names.length === 1 ? (names[0] as RbNode).text : null;
}

/** A block's statements, without its parameter list. */
function blockBodyStatements(block: RbNode): RbNode[] {
  const body = field(block, "body");
  if (body !== null) {
    return children(body);
  }
  return children(block).filter((child) => child.type !== "block_parameters");
}

/** The node whose statements an arm's block runs. */
function armBody(block: RbNode): RbNode {
  return field(block, "body") ?? block;
}

/** Whether a format call lists formats, as `format.any(:html, :atom)` does. A block passed with `&` isn't a format. */
function listsFormats(call: RbNode): boolean {
  return readCallArgs(field(call, "arguments")).positional.some(
    (argument) => argument.type !== "block_argument",
  );
}

/** The arm that runs when no other arm accepts the request. */
function isCatchAllArm(arm: FormatArm, declared: RbFormatSwitch): boolean {
  return (
    !arm.listsFormats && (declared.matchesEvery ?? []).includes(arm.format)
  );
}

/** Without a catch-all arm, a request no arm accepts makes the library raise. */
const NO_FORMAT_ACCEPTED: ArmRuns = {
  body: [{ kind: "exit", exit: "throw", exitKind: "throw" }],
  exitKind: null,
};

/** The arm a statement is when it is a call on the block's parameter, or null. */
function formatArmOf(statement: RbNode, parameter: string): FormatArm | null {
  if (statement.type !== "call") {
    return null;
  }
  const receiver = field(statement, "receiver");
  const format = field(statement, "method")?.text;
  if (receiver?.text !== parameter || format === undefined) {
    return null;
  }
  const block = attachedBlockOf(statement);
  return {
    format,
    header:
      block === null
        ? statement.text
        : callHeaderOf(statement, block).sourceText,
    listsFormats: listsFormats(statement),
    block,
  };
}

class Lowerer {
  readonly terminalsByStmt = new Map<
    StructuredStatement<RbNode>,
    readonly RbNode[]
  >();
  readonly terminalHome = new NodeMap<StructuredStatement<RbNode>>();

  private locals: ReadonlySet<string> | null = null;

  private readonly responseCalls: NodeSet;
  private readonly claimed: ReadonlySet<number>;

  constructor(
    private readonly body: RbNode | null,
    private readonly terminals: ReadonlyMap<number, RbNode>,
    private readonly options: RubyLoweringOptions,
  ) {
    this.responseCalls = new NodeSet(options.responseCalls ?? []);
    this.claimed = options.claimed ?? NOTHING_CLAIMED;
  }

  /** A bare `raise` parses as an identifier, as a local with that name would. */
  private raisesAt(node: RbNode): boolean {
    if (!isRaiseCall(node)) {
      return this.options.raisingCalls?.has(node) === true;
    }
    if (node.type === "call") {
      return true;
    }
    this.locals ??= this.body === null ? new Set() : localNamesIn(this.body);
    return isBareMethodCall(node, this.locals);
  }

  private exitOf(
    node: RbNode,
  ): "return" | "throw" | "break" | "continue" | null {
    return this.raisesAt(node) ? "throw" : (KEYWORD_EXITS[node.type] ?? null);
  }

  /**
   * A raise anywhere in the node wins over a return anywhere, as the engine
   * expects. A claimed block runs as a unit of its own, so what it does
   * does not leave this body.
   */
  private exitKindOf(node: RbNode): ExitKind {
    let sawReturn = false;
    const raises = (current: RbNode): boolean => {
      for (const child of children(current)) {
        if (
          child === null ||
          CAPTURES_RETURN.has(child.type) ||
          this.claimed.has(child.id)
        ) {
          continue;
        }
        if (this.raisesAt(child)) {
          return true;
        }
        if (child.type === "return") {
          sawReturn = true;
        }
        if (raises(child)) {
          return true;
        }
      }
      return false;
    };

    if (this.raisesAt(node) || raises(node)) {
      return "throw";
    }
    return node.type === "return" || sawReturn ? "return" : null;
  }

  private mayRescueFrom(call: RbNode, block: RbNode): boolean {
    const raises = this.raisesWithin(block);
    return raises.length > 0 && mayRescueAny(call, raises, this.options.facts);
  }

  /** The raises written in a node, except those inside a lambda, a nested definition or a claimed block. */
  private raisesWithin(node: RbNode): RbNode[] {
    return children(node).flatMap((child) => {
      if (
        child === null ||
        CAPTURES_RETURN.has(child.type) ||
        this.claimed.has(child.id)
      ) {
        return [];
      }
      return this.raisesAt(child) ? [child] : this.raisesWithin(child);
    });
  }

  /** The block written with this call, unless a pack claims it as a unit of its own. */
  private blockRunBy(call: RbNode): RbNode | null {
    const block = attachedBlockOf(call);
    return block === null || this.claimed.has(block.id) ? null : block;
  }

  private attachTerminals(
    statement: StructuredStatement<RbNode>,
    found: readonly RbNode[],
  ): StructuredStatement<RbNode> {
    if (found.length === 0) {
      return statement;
    }
    const already = this.terminalsByStmt.get(statement) ?? [];
    this.terminalsByStmt.set(statement, [...already, ...found]);
    for (const node of found) {
      this.terminalHome.set(node, statement);
    }
    return statement;
  }

  private attach(
    statement: StructuredStatement<RbNode>,
    candidates: readonly (RbNode | null)[],
  ): StructuredStatement<RbNode> {
    const found = candidates.flatMap((node) => {
      const match = node === null ? undefined : this.terminals.get(node.id);
      return match === undefined ? [] : [match];
    });
    return this.attachTerminals(statement, found);
  }

  /** The response calls inside one statement. The caller passed these as the calls that end a path. */
  private responsesIn(node: RbNode, found: RbNode[] = []): RbNode[] {
    if (this.responseCalls.size === 0) {
      return found;
    }
    const own = this.responseCalls.get(node);
    if (own !== undefined) {
      found.push(own);
      return found;
    }
    for (const child of children(node)) {
      if (
        child !== null &&
        !OWN_BODY_TYPES.has(child.type) &&
        !this.claimed.has(child.id)
      ) {
        this.responsesIn(child, found);
      }
    }
    return found;
  }

  lowerBlock(block: RbNode | null): StatementBlock<RbNode> {
    return block !== null && hasTryClauses(block)
      ? [this.lowerBegin(block)]
      : this.lowerAll(blockStatements(block));
  }

  private lowerAll(statements: readonly RbNode[]): StatementBlock<RbNode> {
    return statements.flatMap((statement) => this.lowerInBlock(statement));
  }

  /**
   * What one statement puts in the list it is written in. A branch written
   * inside its expressions that can leave the method, such as the `or` in
   * `x = read or return missing`, is a statement of its own there.
   */
  lowerInBlock(node: RbNode): StatementBlock<RbNode> {
    if (!this.options.endings) {
      return [this.lower(node)];
    }
    const headers = this.headersOf(node);
    if (headers === null) {
      return this.exitsWithin(node)
        ? this.flowIn(node)
        : [...this.splitWithin(node), this.lower(node)];
    }
    const before = this.inOrder(
      headers.filter((header) => this.exitsWithin(header)),
    );
    return before.length === 0
      ? [...this.splitWithin(node), this.lower(node)]
      : this.followedBy(before, () => [this.lower(node)]);
  }

  /** The tests inside a statement whose arms do nothing the engine reads, so a path goes on from each. */
  private splitWithin(node: RbNode): StatementBlock<RbNode> {
    if (this.options.splitsOn === undefined) {
      return [];
    }
    const isBranch =
      STATEMENT_HEADERS.has(node.type) || branchAssignedBy(node) !== null;
    const within = isBranch ? [] : this.splitsIn(node);
    const value = this.isResult(node) ? valueWrittenBy(node) : null;
    return within.length === 0 && value !== null && this.isSplit(value)
      ? [bothWays(value, [], [])]
      : within;
  }

  private isSplit(test: RbNode): boolean {
    return this.options.splitsOn?.(test) === true;
  }

  /**
   * An `if` for each `?`, `&&` and `||` whose test is one to split on, or
   * with such a test in what runs after its own. A test that is split on
   * is one condition, so nothing in it is split again.
   */
  private splitsIn(node: RbNode): StatementBlock<RbNode> {
    if (OWN_BODY_TYPES.has(node.type) || this.claimed.has(node.id)) {
      return [];
    }
    const branch = expressionBranchOf(node);
    if (branch === null) {
      return children(node).flatMap((child) => this.splitsIn(child));
    }
    const { test, whenTrue, whenFalse } = branch;
    const [ifTrue, ifFalse] = [whenTrue, whenFalse].map((arm) =>
      arm === null ? [] : this.splitsIn(arm),
    );
    if (this.isSplit(test)) {
      return [bothWays(test, ifTrue ?? [], ifFalse ?? [])];
    }
    return [
      ...this.splitsIn(test),
      ...((ifTrue ?? []).length + (ifFalse ?? []).length === 0
        ? []
        : [bothWays(test, ifTrue ?? [], ifFalse ?? [])]),
    ];
  }

  /** Whether a statement's value is what the method gives back: a `return`, or the last one on its path. */
  private isResult(node: RbNode): boolean {
    // A method's own `rescue` and `ensure` are written after its last statement.
    const last =
      this.body === null
        ? undefined
        : lastStatement(
            children(this.body).filter((child) => !CLAUSES.has(child.type)),
          );
    return (
      node.type === "return" ||
      last?.id === node.id ||
      this.body?.id === node.id ||
      isTailExpression(node)
    );
  }

  /** The expressions a statement evaluates before anything `lower` reads of it, or null for a statement that is only an expression. */
  private headersOf(node: RbNode): RbNode[] | null {
    if (this.exitOf(node) !== null) {
      return children(node);
    }
    if (STATEMENT_HEADERS.has(node.type)) {
      const header = STATEMENT_HEADERS.get(node.type) ?? null;
      return fieldsOf(node, header === null ? [] : [header]);
    }
    if (this.blockRunBy(node) !== null) {
      return fieldsOf(node, ["receiver", "arguments"]);
    }
    const assigned = branchAssignedBy(node);
    if (assigned === null || rightSideOf(node) !== null) {
      return null;
    }
    return assigned.header === null ? [] : [assigned.header];
  }

  /** The exits an expression can take, as statements in the order Ruby evaluates them. */
  private flowIn(node: RbNode): StatementBlock<RbNode> {
    if (!this.leaves(node)) {
      return this.terminals.has(node.id)
        ? [this.attach({ kind: "opaque", exitKind: null }, [node])]
        : [];
    }
    const response = this.responseCalls.get(node);
    if (response !== undefined) {
      return this.followedBy(this.inOrder(children(node)), () => [
        this.attachTerminals(
          { kind: "exit", exit: "return", exitKind: "return" },
          [response],
        ),
      ]);
    }
    if (this.mayRaiseAt(node)) {
      return this.followedBy(this.inOrder(children(node)), () => [
        this.raisedUnless(node),
      ]);
    }
    if (this.headersOf(node) !== null) {
      return this.lowerInBlock(node);
    }
    const right = rightSideOf(node);
    if (right !== null) {
      return this.lowerShortCircuit(right);
    }
    return node.type === "conditional"
      ? this.lowerConditional(node)
      : this.inOrder(children(node));
  }

  private mayRaiseAt(node: RbNode): boolean {
    return this.options.mayRaise?.has(node) === true;
  }

  /** `response.value`, which raises when it does not come back. */
  private raisedUnless(call: RbNode): StructuredStatement<RbNode> {
    const caughtIn = this.options.catchers?.(call) ?? [];
    const raise = this.attach(
      {
        kind: "exit",
        exit: "throw",
        exitKind: "throw",
        ...(caughtIn.length === 0 ? {} : { caughtIn }),
      },
      [call],
    );
    return {
      kind: "if",
      condition: handleOf(call),
      thenBody: [],
      elseBody: [raise],
      exitKind: "throw",
    };
  }

  private inOrder(nodes: readonly RbNode[]): StatementBlock<RbNode> {
    return nodes.reduce<StatementBlock<RbNode>>(
      (before, node) => this.followedBy(before, () => this.flowIn(node)),
      [],
    );
  }

  /** The statements with what runs after them, unless they all leave first. */
  private followedBy(
    before: StatementBlock<RbNode>,
    after: () => StatementBlock<RbNode>,
  ): StatementBlock<RbNode> {
    return before.length > 0 && leavesOnEveryPath(before)
      ? before
      : [...before, ...after()];
  }

  /** `read or return missing`, whose right side only runs when `read` gives nil or false. */
  private lowerShortCircuit(side: RightSide): StatementBlock<RbNode> {
    return this.followedBy(this.flowIn(side.left), () => {
      const right = this.flowIn(side.right);
      if (right.length === 0) {
        return [];
      }
      return [
        {
          kind: "if",
          condition: handleOf(side.left),
          thenBody: side.runsWhen === "true" ? right : [],
          elseBody: side.runsWhen === "true" ? null : right,
          exitKind: this.exitKindOf(side.right),
        },
      ];
    });
  }

  private lowerConditional(node: RbNode): StatementBlock<RbNode> {
    const condition = field(node, "condition");
    const arm = (name: string) => this.inOrder(fieldsOf(node, [name]));
    return this.followedBy(this.inOrder(fieldsOf(node, ["condition"])), () => [
      {
        kind: "if",
        condition: handleOf(condition),
        thenBody: arm("consequence"),
        elseBody: arm("alternative"),
        exitKind: this.exitKindOf(node),
      },
    ]);
  }

  /**
   * Whether this expression has an exit written in it, or a branch that leaves
   * on one of its arms. `lower` itself reads a response in a plain expression.
   */
  private exitsWithin(node: RbNode): boolean {
    if (!this.leaves(node)) {
      return false;
    }
    return (
      this.exitOf(node) !== null ||
      this.mayRaiseAt(node) ||
      node.type === "conditional" ||
      rightSideOf(node) !== null ||
      STATEMENT_HEADERS.has(node.type) ||
      this.blockRunBy(node) !== null ||
      children(node).some((child) => this.exitsWithin(child))
    );
  }

  /** Whether running this node can end the method or an iteration of the loop around it. */
  private leaves(node: RbNode, inLoop = false): boolean {
    if (OWN_BODY_TYPES.has(node.type) || this.claimed.has(node.id)) {
      return false;
    }
    if (this.responseCalls.has(node) || this.mayRaiseAt(node)) {
      return true;
    }
    const endsOwnLoop = inLoop && LOOP_EXITS.has(node.type);
    if (!endsOwnLoop && this.exitOf(node) !== null) {
      return true;
    }
    const within = inLoop || REPEATING_TYPES.has(node.type);
    return children(node).some((child) => this.leaves(child, within));
  }

  /** An elsif chain reads as an if nested in the previous else arm. */
  private lowerAlternative(node: RbNode | null): StatementBlock<RbNode> | null {
    if (node === null) {
      return null;
    }
    if (node.type !== "elsif") {
      return this.lowerBlock(node);
    }

    const condition = field(node, "condition");
    const nested: StructuredStatement<RbNode> = {
      kind: "if",
      condition: handleOf(condition),
      thenBody: this.lowerBlock(field(node, "consequence")),
      elseBody: this.lowerAlternative(field(node, "alternative")),
      exitKind: this.exitKindOf(node),
    };
    this.attach(nested, [condition]);
    const tested =
      this.options.endings && condition !== null && this.exitsWithin(condition)
        ? this.flowIn(condition)
        : [];
    return this.followedBy(tested, () => [nested]);
  }

  /**
   * `unless ok` runs its body when `ok` is false, so it lowers to an `if` on
   * the same test with the two arms the other way around. Without the swap
   * a summary would say a branch runs on the test that skips it.
   */
  private lowerIf(node: RbNode): StructuredStatement<RbNode> {
    const consequence = this.lowerBlock(field(node, "consequence"));
    const alternative = this.lowerAlternative(field(node, "alternative"));
    const inverted = node.type === "unless";
    return {
      kind: "if",
      condition: handleOf(field(node, "condition")),
      thenBody: inverted ? (alternative ?? []) : consequence,
      elseBody: inverted ? consequence : alternative,
      exitKind: this.exitKindOf(node),
    };
  }

  /** `render :gone if expired?` lowers to an `if` with one arm, on whichever side of the test the modifier puts the statement. */
  private lowerIfModifier(node: RbNode): StructuredStatement<RbNode> {
    const body = field(node, "body");
    const gated = body === null ? [] : this.lowerInBlock(body);
    const inverted = node.type === "unless_modifier";
    return {
      kind: "if",
      condition: handleOf(field(node, "condition")),
      thenBody: inverted ? [] : gated,
      elseBody: inverted ? gated : null,
      exitKind: this.exitKindOf(node),
    };
  }

  /** A `begin`, or the body of a method or a block that has `rescue` or `ensure` clauses of its own. */
  private lowerBegin(node: RbNode): StructuredStatement<RbNode> {
    const written = children(node);
    const rescues = written.filter((child) => child.type === "rescue");
    const elseClause = written.find((child) => child.type === "else") ?? null;
    const ensureClause =
      written.find((child) => child.type === "ensure") ?? null;
    const replaced = ensureClause !== null && this.leaves(ensureClause);

    return {
      kind: "try",
      site: node.id,
      lines: rangeOf(node),
      tryBody: this.lowerAll(
        written.filter((child) => !TRY_CLAUSES.has(child.type)),
      ),
      handlers: rescues.map((clause) => [
        ...this.lowerBlock(field(clause, "body")),
        ...this.endOf(clause, replaced),
      ]),
      elseBody: [...this.lowerBlock(elseClause), ...this.endOf(node, replaced)],
      clauseLines: [
        ...rescues,
        ...(elseClause === null ? [] : [elseClause]),
      ].map(rangeOf),
      finallyBody: ensureClause === null ? null : this.lowerBlock(ensureClause),
      exitKind: this.exitKindOf(node),
    };
  }

  /**
   * Where a clause, or the body it belongs to, runs to its end, for a caller
   * that asked for paths to that. The method gives back the clause's value
   * there, so an `ensure` that may return replaces it as it does a `return`.
   */
  private endOf(node: RbNode, replaced: boolean): StatementBlock<RbNode> {
    if (!this.terminals.has(node.id)) {
      return [];
    }
    return [
      this.attach(
        replaced
          ? { kind: "exit", exit: "return", exitKind: "return" }
          : { kind: "opaque", exitKind: null },
        [node],
      ),
    ];
  }

  /** `find_order rescue render_missing`, whose handler is one expression. */
  private lowerRescueModifier(node: RbNode): StructuredStatement<RbNode> {
    return {
      kind: "try",
      site: node.id,
      lines: rangeOf(node),
      tryBody: this.lowerAll(fieldsOf(node, ["body"])),
      handlers: [this.lowerAll(fieldsOf(node, ["handler"]))],
      elseBody: null,
      finallyBody: null,
      exitKind: this.exitKindOf(node),
    };
  }

  /**
   * Ruby runs one arm of a `case` and never falls into the next, so each
   * arm is a group that ends with an implicit break. With no subject,
   * each arm tests a condition of its own in order, which is what an
   * `elsif` chain does, so it lowers the same way.
   */
  private lowerCase(node: RbNode): StructuredStatement<RbNode> {
    const arms = children(node).filter(
      (child) => child.type === "when" || child.type === "in_clause",
    );
    const otherwise = children(node).find((child) => child.type === "else");
    const [first, ...rest] = arms;
    if (field(node, "value") === null) {
      return first === undefined
        ? { kind: "opaque", exitKind: this.exitKindOf(node) }
        : armChain(
            this.conditionArm(first),
            rest.map((arm) => this.conditionArm(arm)),
            this.caseOtherwise(otherwise ?? null),
          );
    }

    const groups = arms.map((arm) => this.caseGroupOf(arm));
    if (otherwise !== undefined) {
      groups.push({
        condition: null,
        hasTrailingBreak: true,
        body: this.lowerBlock(otherwise),
      });
    }
    // An arm that matches anything leaves the ones after it unreachable.
    const fallback = groups.findIndex((group) => group.condition === null);
    const reachable = fallback === -1 ? groups : groups.slice(0, fallback + 1);
    const raisesUnmatched = fallback === -1 && node.type === "case_match";
    return {
      kind: "switch",
      groups: raisesUnmatched ? [...reachable, NO_PATTERN_MATCHED] : reachable,
      exitKind: this.exitKindOf(node),
    };
  }

  private caseGroupOf(arm: RbNode): CaseGroup<RbNode> {
    const read = caseArmOf(arm);
    return {
      condition:
        read === null || matchesAnything(read)
          ? null
          : { sourceText: caseArmText(read), expression: arm },
      hasTrailingBreak: true,
      body: this.lowerBlock(field(arm, "body")),
    };
  }

  /** An arm of a `case` with no subject, which tests a condition of its own. */
  private conditionArm(arm: RbNode): ChainArm {
    return {
      condition: { sourceText: caseArmText(whenArmOf(arm)), expression: arm },
      body: this.lowerBlock(field(arm, "body")),
      exitKind: this.exitKindOf(arm),
    };
  }

  private caseOtherwise(otherwise: RbNode | null): ChainOtherwise {
    return otherwise === null
      ? { body: null, exitKind: null }
      : {
          body: this.lowerBlock(otherwise),
          exitKind: this.exitKindOf(otherwise),
        };
  }

  /** The construct a branch written as a statement or as an assignment's value lowers to. */
  private lowerBranch(node: RbNode): StructuredStatement<RbNode> {
    return node.type === "case" || node.type === "case_match"
      ? this.lowerCase(node)
      : this.lowerIf(node);
  }

  /**
   * `respond_to do |format| ... end` runs one arm per request. The named
   * arms lower as an `elsif` chain that ends in the catch-all arm, or in
   * the library's raise without one. Null for anything besides arms.
   */
  private lowerFormatSwitch(
    node: RbNode,
    block: RbNode,
  ): StructuredStatement<RbNode> | null {
    const declared = this.options.formatSwitch;
    if (
      declared === undefined ||
      node.type !== "call" ||
      field(node, "receiver") !== null ||
      field(node, "method")?.text !== declared.name
    ) {
      return null;
    }

    const parameter = soleBlockParameter(block);
    if (parameter === null) {
      return null;
    }

    const arms = blockBodyStatements(block).map((statement) =>
      formatArmOf(statement, parameter),
    );
    if (arms.length === 0 || arms.some((arm) => arm === null)) {
      return null;
    }

    const formatArms = arms as FormatArm[];
    const catchAll = formatArms.find((arm) => isCatchAllArm(arm, declared));
    const [first, ...rest] = formatArms
      .filter((arm) => !isCatchAllArm(arm, declared))
      .map((arm) => ({
        condition: { sourceText: arm.header, expression: null },
        ...this.formatArmRuns(arm),
      }));
    const otherwise =
      catchAll === undefined
        ? NO_FORMAT_ACCEPTED
        : this.formatArmRuns(catchAll);
    return first === undefined
      ? alwaysRuns(otherwise)
      : armChain(first, rest, otherwise);
  }

  private formatArmRuns(arm: FormatArm): ArmRuns {
    return arm.block === null
      ? { body: [], exitKind: null }
      : {
          body: this.lowerBlock(armBody(arm.block)),
          exitKind: this.exitKindOf(arm.block),
        };
  }

  /**
   * A call with a block runs it any number of times, as a loop does. A
   * call that rescues what its block raises lowers to a try whose handler
   * is empty, since the code after the call runs whether the block raised
   * or not. Without a raise in the block of a class the call may rescue,
   * the try has no handler. A call a pack lists runs its block once, so
   * the block's statements are the try's own, unless a `next` or `break`
   * ends the block early. One that runs it once or not at all puts the try
   * under a test the run can't read. A project method may run its block
   * any number of times.
   */
  private lowerCallWithBlock(
    node: RbNode,
    block: RbNode,
  ): StructuredStatement<RbNode> {
    const body = field(block, "body") ?? block;
    const loop = (): StructuredStatement<RbNode> => ({
      kind: "loop",
      condition: callHeaderOf(node, block),
      body: this.lowerBlock(body),
      exitKind: this.exitKindOf(node),
      lines: rangeOf(node),
    });
    const suppression = suppressionAt(node, this.options.facts);
    if (suppression === null) {
      return loop();
    }
    // A raise finds the handler by the try's site, so a try without a handler gets no site.
    const handled = this.mayRescueFrom(node, block);
    const tried = (
      tryBody: StatementBlock<RbNode>,
    ): StructuredStatement<RbNode> => ({
      kind: "try",
      ...(handled ? { site: node.id } : {}),
      lines: rangeOf(node),
      tryBody,
      handlers: handled ? [[]] : [],
      elseBody: null,
      finallyBody: null,
      exitKind: this.exitKindOf(node),
    });
    if (!runsBlockOnce(suppression, block)) {
      return tried([loop()]);
    }
    const once = tried(this.lowerBlock(body));
    if (suppression.runsBlock === "always") {
      return once;
    }
    return {
      kind: "if",
      condition: blockRanTest(node, block),
      thenBody: [once],
      elseBody: null,
      exitKind: this.exitKindOf(node),
    };
  }

  lower(node: RbNode): StructuredStatement<RbNode> {
    const exit = this.exitOf(node);
    if (exit !== null) {
      const caughtIn =
        exit === "throw" ? (this.options.catchers?.(node) ?? []) : [];
      const statement = this.attach(
        {
          kind: "exit",
          exit,
          exitKind: this.exitKindOf(node),
          ...(caughtIn.length === 0 ? {} : { caughtIn }),
        },
        [node],
      );
      // One in a branch inside the value already ended the path it is on.
      const own = this.responsesIn(node).filter(
        (response) => !this.terminalHome.has(response),
      );
      return this.attachTerminals(statement, own);
    }

    if (node.type === "if" || node.type === "unless") {
      return this.attach(this.lowerIf(node), [field(node, "condition")]);
    }

    if (node.type === "if_modifier" || node.type === "unless_modifier") {
      return this.attach(this.lowerIfModifier(node), [
        field(node, "condition"),
      ]);
    }

    if (node.type === "while" || node.type === "until" || node.type === "for") {
      const header = field(node, "condition") ?? field(node, "value");
      return this.attach(
        {
          kind: "loop",
          condition: handleOf(header),
          body: this.lowerBlock(field(node, "body")),
          exitKind: this.exitKindOf(node),
          lines: rangeOf(node),
        },
        [header],
      );
    }

    if (node.type === "while_modifier" || node.type === "until_modifier") {
      const header = field(node, "condition");
      return this.attach(
        {
          kind: "loop",
          condition: handleOf(header),
          body: this.lowerAll(fieldsOf(node, ["body"])),
          exitKind: this.exitKindOf(node),
          lines: rangeOf(node),
        },
        [node, header],
      );
    }

    // `items.each do |i| ... end` runs its block once per item, and a
    // return inside it returns from the method. The engine treats a loop
    // the same way.
    const attachedBlock = this.blockRunBy(node);
    const formatSwitch =
      attachedBlock === null
        ? null
        : this.lowerFormatSwitch(node, attachedBlock);
    if (formatSwitch !== null) {
      return this.attach(formatSwitch, [node]);
    }

    if (node.type === "call" && attachedBlock !== null) {
      return this.attach(this.lowerCallWithBlock(node, attachedBlock), [node]);
    }

    if (node.type === "begin") {
      return this.lowerBegin(node);
    }

    if (node.type === "rescue_modifier") {
      return this.lowerRescueModifier(node);
    }

    if (node.type === "case" || node.type === "case_match") {
      return this.attach(this.lowerCase(node), [field(node, "value")]);
    }

    // `res = case method ... end` runs one arm the same as the statement
    // would, and the calls in each arm are statements of their own.
    const assigned = branchAssignedBy(node);
    if (assigned !== null) {
      return this.attach(this.lowerBranch(assigned.branch), [
        node,
        assigned.header,
      ]);
    }

    // Rails raises on a second render, so a statement that responds is the
    // last thing its path does.
    const responses = this.responsesIn(node);
    if (responses.length > 0) {
      return this.attachTerminals(
        { kind: "exit", exit: "return", exitKind: "return" },
        responses,
      );
    }

    return this.attach({ kind: "opaque", exitKind: this.exitKindOf(node) }, [
      node,
    ]);
  }
}

/**
 * Lowers one method body and records where each terminal ended up. The
 * terminals are whatever the caller wants paths to. For a resolver those
 * are its return statements and its raises.
 *
 */
export function lowerRubyBody(
  body: RbNode | null,
  terminals: readonly RbNode[],
  options: RubyLoweringOptions = {},
): RubyLowering {
  const lowerer = new Lowerer(
    body,
    new Map(terminals.map((terminal) => [terminal.id, terminal])),
    options,
  );
  return {
    statements:
      body !== null && isSoleExpression(body)
        ? lowerer.lowerInBlock(body)
        : lowerer.lowerBlock(body),
    terminalsByStmt: lowerer.terminalsByStmt,
    terminalHome: lowerer.terminalHome,
  };
}

/**
 * The node outside a body's statements, where a walk up from a call in
 * one of them stops. The expression an endless `def` gives back is the
 * statement itself, so that walk stops at the `def`.
 */
export function outsideStatements(body: RbNode): RbNode {
  return isSoleExpression(body) ? (body.parent ?? body) : body;
}

/** Whether this body is the expression an endless `def show = render(...)` gives back. */
function isSoleExpression(body: RbNode): boolean {
  return (
    body.type !== "body_statement" &&
    body.parent !== null &&
    METHOD_TYPES.has(body.parent.type)
  );
}
