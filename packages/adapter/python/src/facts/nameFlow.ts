/**
 * How each Python construct runs, for the shared walk that finds what a
 * name has where it is read.
 *
 * Every kind of statement has an entry. One the table lacks counts as
 * unknown, so any part of it may run and nothing before it is hidden. An
 * expression without an entry runs its children in order.
 */

import { calledName, children, FUNCTION_TYPES, field, fields } from "../ast.js";

import type { Case, Flow, InlineFlow, Parts } from "@suss/resolution";
import type { PyNode } from "../parser.js";

type PyFlow = Flow<PyNode>;
type PyParts = Parts<PyNode>;
type Inline = InlineFlow<PyNode>;
type FlowFor = (node: PyNode) => PyFlow | undefined;

const NOTHING: PyFlow = { does: "nothing" };
const UNKNOWN: PyFlow = { does: "unknown" };

const inOrder = (...parts: PyParts): Inline => ({ does: "inOrder", parts });

const write = (target: PyNode): Inline => ({ does: "write", target });

/** The second list runs only sometimes, once the first has. */
const maybe = (first: PyParts, then: PyParts): Inline => ({
  does: "choose",
  first,
  arms: [then, []],
});

/** What a node does, or undefined for its children in order. */
export function flowOf(node: PyNode): PyFlow | undefined {
  const flow = FLOWS.get(node.type);
  if (flow !== undefined) {
    return flow(node);
  }
  return isStatement(node.type) ? UNKNOWN : undefined;
}

/** Whether the table says how a kind of node runs. */
export function hasFlow(type: string): boolean {
  return FLOWS.has(type);
}

/** Whether the grammar calls this kind of node a statement or a definition. */
export function isStatement(type: string): boolean {
  return /_(statement|definition)$/.test(type);
}

/** Every word a path can leave by. */
export const WORDS_THAT_LEAVE: readonly string[] = [
  "return",
  "raise",
  "assert",
  "break",
  "continue",
];

const childrenInOrder: FlowFor = () => undefined;

const runsNothing: FlowFor = () => NOTHING;

const FLOWS: ReadonlyMap<string, FlowFor> = new Map<string, FlowFor>([
  // Names.
  ["identifier", () => ({ does: "read" })],
  ["attribute", (node) => inOrder(field(node, "object"))],
  ["keyword_argument", (node) => inOrder(field(node, "value"))],
  ["comment", runsNothing],
  ["type", runsNothing],

  // Writes.
  ["assignment", assignmentFlow],
  [
    "augmented_assignment",
    (node) =>
      inOrder(
        field(node, "left"),
        field(node, "right"),
        ...writesTo(field(node, "left")),
      ),
  ],
  [
    "named_expression",
    (node) => inOrder(field(node, "value"), ...writesTo(field(node, "name"))),
  ],
  // `open(path) as file` and `Missing as error`.
  [
    "as_pattern",
    (node) => inOrder(children(node)[0], ...writesTo(field(node, "alias"))),
  ],

  // Expressions that skip a part of themselves.
  [
    "conditional_expression",
    (node) => {
      const [then, test, other] = children(node);
      return { does: "choose", first: [test], arms: [[then], [other]] };
    },
  ],
  [
    "boolean_operator",
    (node) => maybe([field(node, "left")], [field(node, "right")]),
  ],
  // `a < b < c` stops at the first part that is false.
  [
    "comparison_operator",
    (node) => {
      const [left, right, ...rest] = children(node);
      return rest.length === 0 ? undefined : maybe([left, right], rest);
    },
  ],
  ["list_comprehension", comprehensionFlow],
  ["set_comprehension", comprehensionFlow],
  ["dictionary_comprehension", comprehensionFlow],
  ["generator_expression", comprehensionFlow],

  // Statements that run what is written in them, in order.
  ["expression_statement", childrenInOrder],
  ["delete_statement", childrenInOrder],
  ["print_statement", childrenInOrder],
  ["exec_statement", childrenInOrder],

  // Statements that do nothing to a name the walk asks about.
  ["pass_statement", runsNothing],
  ["global_statement", runsNothing],
  ["nonlocal_statement", runsNothing],
  ["type_alias_statement", runsNothing],
  ["import_statement", runsNothing],
  ["import_from_statement", runsNothing],
  ["future_import_statement", runsNothing],

  // Branches.
  [
    "if_statement",
    (node) => ({
      does: "choose",
      first: [field(node, "condition")],
      arms: [
        [field(node, "consequence")],
        otherArms(fields(node, "alternative")),
      ],
    }),
  ],
  ["match_statement", matchFlow],
  [
    "assert_statement",
    (node) => {
      const [test, message] = children(node);
      return maybe([test], [{ does: "leave", first: [message], how: "throw" }]);
    },
  ],

  // Loops.
  [
    "for_statement",
    (node) => ({
      does: "repeat",
      before: [field(node, "right")],
      round: [...writesTo(field(node, "left")), field(node, "body")],
      after: [field(node, "alternative")],
    }),
  ],
  [
    "while_statement",
    (node) => ({
      does: "repeat",
      before: [],
      test: [field(node, "condition")],
      endless: ["True", "1"].includes(field(node, "condition")?.text ?? ""),
      round: [field(node, "body")],
      after: [field(node, "alternative")],
    }),
  ],

  // Places a path leaves by.
  ["return_statement", leaveFlow("return")],
  ["raise_statement", leaveFlow("throw")],
  ["break_statement", leaveFlow("break")],
  ["continue_statement", leaveFlow("continue")],

  ["with_statement", withFlow],
  [
    "try_statement",
    (node) => ({
      does: "guard",
      body: [field(node, "body")],
      handlers: clausesOf(node, "except_clause", "except_group_clause").map(
        children,
      ),
      after: clausesOf(node, "else_clause"),
      cleanup: clausesOf(node, "finally_clause"),
    }),
  ],

  // Functions and classes.
  ["function_definition", functionFlow],
  [
    "lambda",
    (node) => ({
      does: "later",
      now: defaultsOf(node),
      body: [field(node, "body")],
      name: nameOfLambda(node),
    }),
  ],
  ["decorated_definition", childrenInOrder],
  [
    "class_definition",
    (node) =>
      inOrder(
        field(node, "superclasses"),
        field(node, "body"),
        ...writesTo(field(node, "name")),
      ),
  ],
]);

function assignmentFlow(node: PyNode): PyFlow {
  const right = field(node, "right");
  // `retries: int` gives the name a type and no value.
  return right === null
    ? NOTHING
    : inOrder(right, ...writesTo(field(node, "left")));
}

/**
 * What giving a target a value runs: the write to each name in it, and
 * the object and the key of each `row.total` and `rows[at]`.
 */
export function writesTo(target: PyNode | null): PyParts {
  if (target === null) {
    return [];
  }
  if (target.type === "identifier") {
    return [write(target)];
  }
  return target.type === "attribute" || target.type === "subscript"
    ? [target]
    : children(target).flatMap(writesTo);
}

const clausesOf = (node: PyNode, ...types: string[]): PyNode[] =>
  children(node).filter((child) => types.includes(child.type));

/** The `elif`s and the `else` of an `if`, each run when the tests before it failed. */
function otherArms([first, ...rest]: readonly PyNode[]): PyParts {
  if (first === undefined) {
    return [];
  }
  return first.type === "else_clause"
    ? children(first)
    : [
        {
          does: "choose",
          first: [field(first, "condition")],
          arms: [[field(first, "consequence")], otherArms(rest)],
        },
      ];
}

/**
 * The first collection is worked out once. What comes after it runs each
 * round, and an `if` or an empty collection skips the rest of the round.
 */
function comprehensionFlow(node: PyNode): PyFlow {
  const [first, ...clauses] = clausesOf(node, "for_in_clause", "if_clause");
  const round = clauses.reduceRight<PyParts>(
    (rest, clause) => [
      maybe(
        clause.type === "if_clause"
          ? children(clause)
          : [field(clause, "right")],
        rest,
      ),
    ],
    [field(node, "body")],
  );
  return {
    does: "repeat",
    before: [first === undefined ? null : field(first, "right")],
    round,
  };
}

// ---------------------------------------------------------------------------
// match
// ---------------------------------------------------------------------------

function matchFlow(node: PyNode): PyFlow {
  const body = field(node, "body");
  return {
    does: "switch",
    first: fields(node, "subject"),
    cases: (body === null ? [] : clausesOf(body, "case_clause")).map(caseOf),
    endsOnBreak: false,
  };
}

/** A pattern gives its names their values before the guard runs, and they keep them when the guard fails. */
function caseOf(clause: PyNode): Case<PyNode> {
  const patterns = clausesOf(clause, "case_pattern");
  const guard = field(clause, "guard");
  const names = patterns.flatMap(namesBoundBy).map(write);
  const body = [field(clause, "consequence")];
  const [only] = patterns;
  const matchesAll =
    guard === null && patterns.length === 1 && only !== undefined
      ? isNameAlone(only)
      : false;
  return matchesAll
    ? { first: [], isDefault: true, body: [...names, ...body], falls: false }
    : {
        first: [],
        matched: [...names, guard],
        mayRefuse: guard !== null,
        body,
        falls: false,
      };
}

/** `case _` and `case other`, which take whatever is left. */
function isNameAlone(pattern: PyNode): boolean {
  const [inside, ...others] = children(pattern);
  return inside === undefined || (others.length === 0 && isCapture(inside));
}

const isCapture = (node: PyNode): boolean =>
  node.type === "dotted_name" && children(node).length === 1;

/** The names a `case` pattern gives a value. `Color.RED` and the class in `Point(x=x)` are read. */
export function namesBoundBy(pattern: PyNode): PyNode[] {
  if (pattern.type === "identifier") {
    return [pattern];
  }
  if (pattern.type === "dotted_name") {
    return isCapture(pattern) ? children(pattern) : [];
  }
  const parts = children(pattern);
  return (NAMES_FIRST.has(pattern.type) ? parts.slice(1) : parts).flatMap(
    (part) =>
      part.type === "identifier" && !BINDS_ITS_NAME.has(pattern.type)
        ? []
        : namesBoundBy(part),
  );
}

/** Patterns whose first part is a class or a field, `Point(...)` and `x=...`. */
const NAMES_FIRST = new Set(["class_pattern", "keyword_pattern"]);

/** Patterns that write a bare name: `*rest`, `**rest`, `... as found` and `x=found`. */
const BINDS_ITS_NAME = new Set([
  "splat_pattern",
  "as_pattern",
  "keyword_pattern",
]);

// ---------------------------------------------------------------------------
// The rest
// ---------------------------------------------------------------------------

function leaveFlow(how: "return" | "throw" | "break" | "continue"): FlowFor {
  return (node) => ({ does: "leave", first: children(node), how });
}

/** The context managers of the standard library that catch what their body raises. */
const CATCHES = new Set(["suppress", "assertRaises", "assertRaisesRegex"]);

/** Any other context manager is taken to let an exception through. */
function withFlow(node: PyNode): PyFlow {
  const clauses = clausesOf(node, "with_clause");
  const body = [...clauses, field(node, "body")];
  const catches = clauses
    .flatMap(children)
    .map((item) => {
      const value = field(item, "value");
      return value?.type === "as_pattern" ? children(value)[0] : value;
    })
    .some((value) => value?.type === "call" && CATCHES.has(calledName(value)));
  return catches
    ? { does: "guard", body, handlers: [[]], after: [], cleanup: [] }
    : inOrder(...body);
}

function functionFlow(node: PyNode): PyFlow {
  return {
    does: "later",
    now: defaultsOf(node),
    body: [field(node, "body")],
    after: writesTo(field(node, "name")),
    name: nameThatRuns(node),
  };
}

/**
 * The name that code has to mention before a function can run: its own,
 * or for a method the class around it. A decorator is given what it
 * decorates and can call it right away, so nothing has to mention that.
 */
export function nameThatRuns(fn: PyNode): PyNode | null {
  let name = field(fn, "name");
  for (let at = fn.parent; at !== null; at = at.parent) {
    if (at.type === "decorated_definition") {
      return null;
    }
    if (FUNCTION_TYPES.has(at.type)) {
      return name;
    }
    if (at.type === "class_definition") {
      name = field(at, "name");
    }
  }
  return name;
}

/**
 * The one name a lambda is assigned to, so that it runs no earlier than
 * the first mention of the name. In `a = b = lambda: ...` both can call it.
 */
export function nameOfLambda(lambda: PyNode): PyNode | null {
  const assignment = lambda.parent;
  const name =
    assignment?.type === "assignment" &&
    assignment.parent?.type === "expression_statement"
      ? field(assignment, "left")
      : null;
  return name?.type === "identifier" ? name : null;
}

/** The defaults of a function, which run where it is defined. */
function defaultsOf(fn: PyNode): PyNode[] {
  const parameters = field(fn, "parameters");
  return (parameters === null ? [] : children(parameters)).flatMap(
    (one) => field(one, "value") ?? [],
  );
}
