/**
 * How each Ruby construct runs, for the shared walk that finds what a
 * name has where it is read.
 *
 * Ruby has no statements apart from its expressions, so every kind of
 * node is either in the table or in the list of kinds that run their
 * parts in order. One in neither counts as unknown: any part of it may
 * run, and nothing before it is hidden.
 *
 * A method and a class have locals of their own, so each method is walked
 * by itself, and one written inside another does nothing here.
 */

import {
  BLOCK_TYPES,
  children,
  enclosingDefinition,
  field,
  groupsWrittenBy,
  isRaiseCall,
  LAMBDA_TYPE,
  namesBoundBy,
  runsInPlace,
  statementsOf,
} from "../ast.js";
import {
  isLocalName,
  namesDeclaredBy,
  parametersOf,
  TARGET_LIST_TYPES,
  WHOLE_VALUE_OPERATORS,
} from "./locals.js";

import type { Case, Flow, InlineFlow, Parts } from "@suss/resolution";
import type { RbNode, RbTree } from "../parser.js";

/** A local that a named group of a regular expression writes. No node in the tree is that name. */
export interface NamedGroup {
  readonly groupName: string;
  readonly match: RbNode;
}

/** What the walk reads or writes a name at. */
export type NamePlace = RbNode | NamedGroup;

type RbFlow = Flow<NamePlace>;
type RbParts = Parts<NamePlace>;
type Inline = InlineFlow<NamePlace>;
type FlowFor = (node: RbNode) => RbFlow;

const NOTHING: RbFlow = { does: "nothing" };
const UNKNOWN: RbFlow = { does: "unknown" };

const inOrder = (...parts: RbParts): Inline => ({ does: "inOrder", parts });

const write = (target: NamePlace): Inline => ({ does: "write", target });

/** The second list runs only sometimes, once the first has. */
const maybe = (first: RbParts, then: RbParts): Inline => ({
  does: "choose",
  first,
  arms: [then, []],
});

/** What `redo` starts again: a round of a loop, or the statements of a block or a lambda. */
const redoable = (body: RbNode | null): Inline => ({
  does: "rerun",
  body: [body],
});

/** What a node does, or undefined for its parts in order. */
export function flowOf(node: RbNode): RbFlow | undefined {
  const flow = FLOWS.get(node.type);
  if (flow !== undefined) {
    return flow(node);
  }
  return RUNS_ITS_PARTS.has(node.type) ? undefined : UNKNOWN;
}

/** Whether the table or the list says how a kind of node runs. */
export function hasFlow(type: string): boolean {
  return FLOWS.has(type) || RUNS_ITS_PARTS.has(type);
}

/** Every word a path can leave by. A `case` with `in` raises when nothing matches. */
export const WORDS_THAT_LEAVE: readonly string[] = [
  "return",
  "next",
  "break",
  "redo",
  "retry",
  "raise",
  "fail",
  "in",
];

const runsNothing: FlowFor = () => NOTHING;

const FLOWS: ReadonlyMap<string, FlowFor> = new Map<string, FlowFor>([
  // Names.
  [
    "identifier",
    (node) =>
      isRaiseCall(node) &&
      !isLocalName(node, node.text, enclosingDefinition(node))
        ? { does: "leave", first: [], how: "throw" }
        : { does: "read" },
  ],
  ["hash_key_symbol", () => ({ does: "read" })],
  [
    "pair",
    (node) => {
      const [key, value] = [field(node, "key"), field(node, "value")];
      return value !== null && key?.type === "hash_key_symbol"
        ? inOrder(value)
        : inOrder(key, value);
    },
  ],
  ["comment", runsNothing],
  ["undef", runsNothing],
  ["alias", runsNothing],
  ["heredoc_beginning", (node) => inOrder(...heredocOf(node))],
  // Its parts run where the statement starts it.
  ["heredoc_body", runsNothing],

  // Writes.
  [
    "assignment",
    (node) => {
      const { reads, writes } = targetsIn(field(node, "left"));
      return inOrder(...reads, field(node, "right"), ...writes);
    },
  ],
  ["operator_assignment", operatorAssignmentFlow],
  [
    "match_pattern",
    (node) => {
      const { reads, writes } = patternIn(node);
      return inOrder(field(node, "value"), ...reads, ...writes);
    },
  ],
  [
    "test_pattern",
    (node) => {
      const { reads, writes } = patternIn(node);
      return maybe([field(node, "value"), ...reads], writes);
    },
  ],

  // Calls.
  ["call", callFlow],
  ["binary", binaryFlow],

  // Branches.
  ["if", branchFlow],
  ["unless", branchFlow],
  ["elsif", branchFlow],
  ["conditional", branchFlow],
  ["if_modifier", modifierFlow],
  ["unless_modifier", modifierFlow],
  ["case", caseFlow],
  ["case_match", caseFlow],

  // Loops.
  ["while", loopFlow],
  ["until", loopFlow],
  ["while_modifier", loopFlow],
  ["until_modifier", loopFlow],
  [
    "for",
    (node) => {
      const { reads, writes } = targetsIn(field(node, "pattern"));
      return {
        does: "repeat",
        before: [field(node, "value")],
        round: [...reads, ...writes, redoable(field(node, "body"))],
      };
    },
  ],

  // Places a path leaves by.
  ["return", leaveFlow("return")],
  ["next", leaveFlow("continue")],
  ["break", leaveFlow("break")],
  ["redo", leaveFlow("redo")],
  ["retry", leaveFlow("retry")],

  // Statements that a `rescue` can come after.
  ["begin", guardedFlow],
  ["body_statement", guardedFlow],
  ["block_body", guardedFlow],
  [
    "rescue",
    (node) => {
      const [variable] = children(field(node, "variable"));
      const { reads, writes } = targetsIn(variable ?? null);
      return inOrder(
        field(node, "exceptions"),
        ...reads,
        ...writes,
        field(node, "body"),
      );
    },
  ],
  [
    "rescue_modifier",
    (node) => ({
      does: "guard",
      body: [field(node, "body")],
      handlers: [[field(node, "handler")]],
      after: [],
      cleanup: [],
    }),
  ],

  // Code that runs later, and code with locals of its own.
  ["block", blockFlow],
  ["do_block", blockFlow],
  [LAMBDA_TYPE, laterFlow],
  [
    "end_block",
    (node) => ({ does: "later", now: [], body: children(node), name: null }),
  ],
  ["method", runsNothing],
  ["singleton_method", runsNothing],
  ["module", runsNothing],
  ["class", (node) => inOrder(field(node, "superclass"))],
  ["singleton_class", (node) => inOrder(field(node, "value"))],
]);

/** Kinds of node that run their parts in the order they are written, or have none. */
const RUNS_ITS_PARTS: ReadonlySet<string> = new Set([
  "program",
  "begin_block",
  "parenthesized_statements",
  "then",
  "else",
  "do",
  "in",
  "ensure",
  "exceptions",
  "exception_variable",
  "superclass",
  "empty_statement",
  "uninterpreted",

  "argument_list",
  "splat_argument",
  "hash_splat_argument",
  "block_argument",
  "forward_argument",
  "element_reference",
  "scope_resolution",
  "yield",
  "unary",
  "range",
  "array",
  "hash",
  "right_assignment_list",
  "setter",
  "operator",

  "string",
  "chained_string",
  "subshell",
  "regex",
  "interpolation",
  "delimited_symbol",
  "string_array",
  "symbol_array",
  "bare_string",
  "bare_symbol",
  "string_content",
  "escape_sequence",
  "heredoc_content",
  "heredoc_end",

  "constant",
  "instance_variable",
  "class_variable",
  "global_variable",
  "self",
  "super",
  "simple_symbol",
  "character",
  "integer",
  "float",
  "rational",
  "complex",
  "true",
  "false",
  "nil",
  "line",
  "file",
  "encoding",

  // Read through the construct they are part of. A `^id` and a guard are parts of their own.
  "when",
  "in_clause",
  "pattern",
  "if_guard",
  "unless_guard",
  "as_pattern",
  "alternative_pattern",
  "array_pattern",
  "find_pattern",
  "keyword_pattern",
  "hash_pattern",
  "parenthesized_pattern",
  "variable_reference_pattern",
  "expression_reference_pattern",
  "left_assignment_list",
  "destructured_left_assignment",
  "rest_assignment",
  "method_parameters",
  "block_parameters",
  "lambda_parameters",
  "forward_parameter",
  "splat_parameter",
  "hash_splat_parameter",
  "hash_splat_nil",
  "block_parameter",
  "keyword_parameter",
  "optional_parameter",
  "destructured_parameter",
]);

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/** What giving a target a value runs: the names it writes, and before them what it reads to find where to put the value. */
interface Targets {
  readonly reads: RbParts;
  readonly writes: RbParts;
}

function targetsIn(target: RbNode | null): Targets {
  const reads: RbNode[] = [];
  const writes: Inline[] = [];
  const visit = (node: RbNode): void => {
    if (node.type === "identifier") {
      writes.push(write(node));
      return;
    }
    if (TARGET_LIST_TYPES.has(node.type)) {
      children(node).forEach(visit);
      return;
    }
    // `row.total` and `rows[at]` read the object and the key.
    reads.push(node);
  };
  if (target !== null) {
    visit(target);
  }
  return { reads, writes };
}

/** `^seen` in a pattern reads a name, and every other name in it is written. */
function patternIn(node: RbNode): Targets {
  const pattern = field(node, "pattern");
  return pattern === null
    ? { reads: [], writes: [] }
    : {
        reads: pattern.descendantsOfType([
          "variable_reference_pattern",
          "expression_reference_pattern",
        ]),
        writes: namesBoundBy(pattern).map(write),
      };
}

/** `total += 1` always writes, and `total ||= 1` only when `total` is nil or false. */
function operatorAssignmentFlow(node: RbNode): RbFlow {
  const left = field(node, "left");
  const writes = [field(node, "right"), ...targetsIn(left).writes];
  return WHOLE_VALUE_OPERATORS.has(field(node, "operator")?.text ?? "")
    ? maybe([left], writes)
    : inOrder(left, ...writes);
}

const SKIPS_ITS_RIGHT: ReadonlySet<string> = new Set(["&&", "||", "and", "or"]);

function binaryFlow(node: RbNode): RbFlow {
  const [left, right] = [field(node, "left"), field(node, "right")];
  if (SKIPS_ITS_RIGHT.has(field(node, "operator")?.text ?? "")) {
    return maybe([left], [right]);
  }
  const groups = groupsWrittenBy(node).map((groupName) =>
    write({ groupName, match: node }),
  );
  return inOrder(left, right, ...groups);
}

// ---------------------------------------------------------------------------
// Branches and loops
// ---------------------------------------------------------------------------

function branchFlow(node: RbNode): RbFlow {
  return {
    does: "choose",
    first: [field(node, "condition")],
    arms: [[field(node, "consequence")], [field(node, "alternative")]],
  };
}

function modifierFlow(node: RbNode): RbFlow {
  return maybe([field(node, "condition")], [field(node, "body")]);
}

function loopFlow(node: RbNode): RbFlow {
  const [test, body] = [field(node, "condition"), field(node, "body")];
  const goesOnWhile = node.type.startsWith("while") ? "true" : "false";
  return {
    does: "repeat",
    before: [],
    test: [test],
    // `begin ... end while test` runs its body before the first test.
    testLast: node.type.endsWith("_modifier") && body?.type === "begin",
    endless: test?.text === goesOnWhile,
    round: [redoable(body)],
  };
}

const childrenOfType = (node: RbNode, ...types: string[]): RbNode[] =>
  children(node).filter((child) => types.includes(child.type));

function caseFlow(node: RbNode): RbFlow {
  const others = childrenOfType(node, "else").map(
    (other): Case<NamePlace> => ({
      first: [],
      isDefault: true,
      body: [other],
      falls: false,
    }),
  );
  return {
    does: "switch",
    first: [field(node, "value")],
    cases: [
      ...childrenOfType(node, "when", "in_clause").map((arm) =>
        arm.type === "when" ? whenCase(arm) : inCase(arm),
      ),
      ...others,
    ],
    endsOnBreak: false,
    throwsWithoutMatch: node.type === "case_match",
  };
}

function whenCase(arm: RbNode): Case<NamePlace> {
  return {
    first: anyOf(childrenOfType(arm, "pattern")),
    body: [field(arm, "body")],
    falls: false,
  };
}

/** `when a, b` works `b` out only when `a` didn't match. */
function anyOf([first, ...rest]: readonly RbNode[]): RbParts {
  return first === undefined || rest.length === 0
    ? [first]
    : [maybe([first], anyOf(rest))];
}

/** A pattern gives its first names their values before the rest of it, or its guard, turns the value down. */
function inCase(arm: RbNode): Case<NamePlace> {
  const { reads, writes } = patternIn(arm);
  return {
    first: reads,
    matched: [...writes, field(arm, "guard")],
    mayRefuse: true,
    body: [field(arm, "body")],
    falls: false,
  };
}

// ---------------------------------------------------------------------------
// Calls, blocks and what a rescue comes after
// ---------------------------------------------------------------------------

function callFlow(node: RbNode): RbFlow {
  const given = field(node, "arguments");
  return isRaiseCall(node)
    ? { does: "leave", first: [given], how: "throw" }
    : inOrder(field(node, "receiver"), given, field(node, "block"));
}

function leaveFlow(
  how: "return" | "continue" | "break" | "redo" | "retry",
): FlowFor {
  return (node) => ({ does: "leave", first: children(node), how });
}

/** Statements with the clauses that rescue what they raise, when they have any. */
function guardedFlow(node: RbNode): RbFlow {
  const handlers = childrenOfType(node, "rescue");
  const after = childrenOfType(node, "else");
  const cleanup = childrenOfType(node, "ensure");
  const clauses = new Set([...handlers, ...after, ...cleanup]);
  if (clauses.size === 0) {
    return inOrder(...children(node));
  }
  return {
    does: "guard",
    body: children(node).filter((child) => !clauses.has(child)),
    handlers: handlers.map((handler) => [handler]),
    after,
    cleanup,
  };
}

/** The parameters of a method, a block or a lambda getting their values, each after its own default. */
export function parametersGiven(owner: RbNode): RbParts {
  return parametersOf(owner).flatMap((param) => [
    field(param, "value"),
    ...namesDeclaredBy(param).map(write),
  ]);
}

/** `rows.each { ... }` runs its block then and there, once for each element. Any other call may keep it for later. */
function blockFlow(block: RbNode): RbFlow {
  return runsInPlace(block)
    ? { does: "repeat", before: [], round: runsOf(block) }
    : laterFlow(block);
}

function laterFlow(body: RbNode): RbFlow {
  return {
    does: "later",
    now: [],
    body: runsOf(body),
    name: nameOfLambda(body),
  };
}

const runsOf = (body: RbNode): RbParts => [
  ...parametersGiven(body),
  redoable(statementsOf(body)),
];

const MAKES_A_LAMBDA: ReadonlySet<string> = new Set(["lambda", "proc"]);

/** Bodies whose statements give their value to nothing but the code that runs the body. */
const STATEMENT_LISTS: ReadonlySet<string> = new Set([
  "program",
  "body_statement",
  "block_body",
  "then",
  "else",
  "do",
  "ensure",
]);

/**
 * The name an arrow lambda, or the block of `lambda { }` or `proc { }`,
 * is assigned to in a statement of its own. The lambda runs no earlier
 * than the first mention of the name.
 */
export function nameOfLambda(body: RbNode): RbNode | null {
  const made = BLOCK_TYPES.has(body.type) ? lambdaMadeOf(body) : body;
  const assignment = made?.parent;
  const name =
    assignment?.type === "assignment" &&
    STATEMENT_LISTS.has(assignment.parent?.type ?? "")
      ? field(assignment, "left")
      : null;
  return name?.type === "identifier" ? name : null;
}

function lambdaMadeOf(block: RbNode): RbNode | null {
  const call = block.parent;
  return call?.type === "call" &&
    field(call, "receiver") === null &&
    MAKES_A_LAMBDA.has(field(call, "method")?.text ?? "")
    ? call
    : null;
}

// ---------------------------------------------------------------------------
// Heredocs
// ---------------------------------------------------------------------------

const heredocsByTree = new WeakMap<RbTree, ReadonlyMap<number, RbNode>>();

/** The parts of the text that `<<~SQL` starts, which the tree puts after the statement. */
function heredocOf(beginning: RbNode): RbNode[] {
  const { tree } = beginning;
  let bodies = heredocsByTree.get(tree);
  if (bodies === undefined) {
    bodies = heredocBodies(tree.rootNode);
    heredocsByTree.set(tree, bodies);
  }
  return children(bodies.get(beginning.id));
}

/** Each heredoc's body, by the id of the node that starts it. Several started on one line have their bodies in that order. */
function heredocBodies(root: RbNode): Map<number, RbNode> {
  const bodies = new Map<number, RbNode>();
  const waiting: RbNode[] = [];
  for (const node of root.descendantsOfType([
    "heredoc_beginning",
    "heredoc_body",
  ])) {
    if (node.type === "heredoc_beginning") {
      waiting.push(node);
      continue;
    }
    const beginning = waiting.shift();
    if (beginning !== undefined) {
      bodies.set(beginning.id, node);
    }
  }
  return bodies;
}
