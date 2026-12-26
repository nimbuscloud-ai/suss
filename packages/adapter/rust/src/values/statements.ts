/**
 * Rust statements as the value engine's statement kinds. Rust gives
 * values from blocks, so an `if`, a `match` or a block whose value a
 * `let`, an assignment or the function's end takes is written as
 * statements that give each arm's value to where it goes: a `let` is
 * declared first and each arm assigns it, and a function's tail returns
 * from each arm. A `match` is a chain of `if`s, one per arm, whose test
 * is the arm's pattern, so a value settled to one variant runs one arm.
 *
 * `panic!` and the other macros that never return are throws. `break`
 * and `continue` are statements nobody knows, which the engine steps
 * over. An item declared inside a function is read through the facts.
 */

import { stepsOf } from "../blockSteps.js";
import { valuesIn } from "../facts/values.js";
import { identifierName } from "../modules.js";
import { armsOf, diverges } from "./expressions.js";
import {
  derived,
  isDerived,
  missing,
  readsOf,
  requiredField,
  requiredValue,
} from "./nodes.js";
import { bindingsOf, matchesAnything, tempName } from "./patterns.js";

import type { Statement } from "@suss/values";
import type { BlockStep, StepArm } from "../blockSteps.js";
import type { RustNode } from "../parser.js";
import type { Derived, DerivedKind, RustValueNode, Sink } from "./nodes.js";

type Lowered = Statement<RustValueNode>;

const OPAQUE: Lowered = { kind: "opaque" };

/** The expressions that run statements to give their value. */
const RUNS_STATEMENTS: ReadonlySet<string> = new Set([
  "if_expression",
  "match_expression",
  "block",
  "unsafe_block",
  "loop_expression",
  "while_expression",
  "for_expression",
]);

/** A block's statements, with each value it can end with given to `sink`. One only a test build runs is left out. */
export function blockStatements(
  block: RustNode,
  sink: Sink,
  target: RustValueNode | null,
): RustValueNode[] {
  return stepsOf(block).flatMap((step) => {
    const [first, ...others] = step.arms;
    if (first === undefined || step.onlyInTests) {
      return [];
    }
    return step.always && others.length === 0
      ? [armGiven(first, sink, target)]
      : [derived("cfgArm", first.statement, { sink, reads: target })];
  });
}

/** A statement, or when the block can end with it, its value given to the sink. */
function armGiven(
  { statement, tail }: StepArm,
  sink: Sink,
  target: RustValueNode | null,
): RustValueNode {
  return tail === null
    ? statement
    : derived("into", tail, { sink, reads: target });
}

function stepStartingAt(statement: RustNode): BlockStep {
  const steps = statement.parent === null ? [] : stepsOf(statement.parent);
  return (
    steps.find(({ arms }) => arms[0]?.statement.id === statement.id) ??
    missing(`step a ${statement.type} starts`)
  );
}

/** The statements a `cfgArm` node picks between, from its own on. */
export function cfgArmsFrom({ node, index }: Derived): readonly StepArm[] {
  return stepStartingAt(node).arms.slice(index);
}

/** Each statement is an `if` on a condition nobody knows. The last has no `if` when every build runs one of them. */
function cfgArmStatement(node: Derived): Lowered {
  const [arm, ...later] = cfgArmsFrom(node);
  const body = arm === undefined ? [] : [armGiven(arm, node.sink, node.reads)];
  if (later.length === 0 && stepStartingAt(node.node).always) {
    return { kind: "block", body };
  }
  const next = derived("cfgArm", node.node, {
    index: node.index + 1,
    sink: node.sink,
    reads: node.reads,
  });
  return {
    kind: "branch",
    condition: null,
    arms: [body, later.length === 0 ? [] : [next]],
  };
}

/** The statement that gives an expression's value to its sink. */
function given(
  node: RustNode,
  sink: Sink,
  target: RustValueNode | null,
): Lowered {
  const sinks: Record<Sink, () => Lowered> = {
    return: () => ({ kind: "return", value: node }),
    assign: () =>
      target === null
        ? { kind: "expression", value: node }
        : { kind: "assign", target, operator: null, value: node },
    discard: () => ({ kind: "expression", value: node }),
  };
  return sinks[sink]();
}

/** The statements of a branch or an arm, with its value given to the sink. */
function into(
  node: RustNode | null,
  sink: Sink,
  target: RustValueNode | null,
): RustValueNode[] {
  return node === null ? [] : [derived("into", node, { sink, reads: target })];
}

/** What an `else` runs: its block, or the `if` after it. */
function elseBody(clause: RustNode | null): RustNode | null {
  return clause === null ? null : requiredValue(clause);
}

function ifStatement(node: Derived): Lowered {
  const condition = requiredField(node.node, "condition");
  if (condition.type === "let_condition") {
    return {
      kind: "block",
      body: [
        derived("temp", requiredField(condition, "value")),
        derived("ifLet", node.node, { sink: node.sink, reads: node.reads }),
      ],
    };
  }
  return {
    kind: "branch",
    condition: condition.type === "let_chain" ? null : condition,
    arms: [
      into(requiredField(node.node, "consequence"), node.sink, node.reads),
      into(
        elseBody(node.node.childForFieldName("alternative")),
        node.sink,
        node.reads,
      ),
    ],
  };
}

function ifLet(node: Derived): Lowered {
  const condition = requiredField(node.node, "condition");
  const pattern = requiredField(condition, "pattern");
  const scrutinee = derived("tempRead", requiredField(condition, "value"));
  return {
    kind: "branch",
    condition: derived("test", pattern, { reads: scrutinee }),
    arms: [
      [
        derived("bind", pattern, { reads: scrutinee }),
        ...into(requiredField(node.node, "consequence"), node.sink, node.reads),
      ],
      into(
        elseBody(node.node.childForFieldName("alternative")),
        node.sink,
        node.reads,
      ),
    ],
  };
}

function matchStatement(node: Derived): Lowered {
  return {
    kind: "block",
    body: [
      derived("temp", requiredField(node.node, "value")),
      derived("arm", node.node, { sink: node.sink, reads: node.reads }),
    ],
  };
}

/**
 * Arm `index` of a `match` as an `if` on its pattern, whose `else` is the
 * next arm. An arm that matches anything ends the chain, and so does the
 * last arm, since a `match` covers every value. A `match` with no arms,
 * on a type with no values, runs nothing.
 */
function armStatement(node: Derived): Lowered {
  const arms = armsOf(node.node);
  const arm = arms[node.index];
  if (arm === undefined) {
    return { kind: "block", body: [] };
  }
  const pattern = requiredField(arm, "pattern");
  const scrutinee = derived("tempRead", requiredField(node.node, "value"));
  const body = [
    derived("bind", pattern, { reads: scrutinee }),
    ...into(requiredField(arm, "value"), node.sink, node.reads),
  ];
  if (matchesAnything(pattern) || node.index === arms.length - 1) {
    return { kind: "block", body };
  }
  return {
    kind: "branch",
    condition: derived("test", pattern, { reads: scrutinee }),
    arms: [
      body,
      [
        derived("arm", node.node, {
          index: node.index + 1,
          sink: node.sink,
          reads: node.reads,
        }),
      ],
    ],
  };
}

function loopStatement(node: Derived): Lowered {
  const pattern = node.node.childForFieldName("pattern");
  const bound =
    pattern === null
      ? []
      : bindingsOf(pattern, derived("unknown", pattern)).map(({ name }) => ({
          name,
          value: null,
        }));
  return {
    kind: "loop",
    body: [
      ...(bound.length > 0 ? [derived("unset", node.node)] : []),
      ...blockStatements(requiredField(node.node, "body"), "discard", null),
    ],
  };
}

/** How an expression gives its value to a sink, by what it is. */
const INTO: Readonly<Record<string, (node: Derived) => Lowered>> = {
  if_expression: ifStatement,
  match_expression: matchStatement,
  block: (node) => ({
    kind: "block",
    body: blockStatements(node.node, node.sink, node.reads),
  }),
  unsafe_block: (node) => ({
    kind: "block",
    body: blockStatements(requiredValue(node.node), node.sink, node.reads),
  }),
  loop_expression: loopStatement,
  while_expression: loopStatement,
  for_expression: loopStatement,
  return_expression: (node) => returnStatement(node.node),
  break_expression: () => OPAQUE,
  continue_expression: () => OPAQUE,
};

function returnStatement(node: RustNode): Lowered {
  const value = valuesIn(node)[0] ?? null;
  if (value === null) {
    return { kind: "return", value: null };
  }
  return RUNS_STATEMENTS.has(value.type)
    ? { kind: "block", body: into(value, "return", null) }
    : { kind: "return", value };
}

function intoStatement(node: Derived): Lowered {
  if (diverges(node.node) && node.node.type === "macro_invocation") {
    return { kind: "throw" };
  }
  return (
    INTO[node.node.type]?.(node) ?? given(node.node, node.sink, node.reads)
  );
}

/** `let x = v;`, with an `if`, a `match` or a block's value given to x by each arm, and a pattern's names each bound to their part. */
function letStatement(node: RustNode): Lowered {
  const pattern = requiredField(node, "pattern");
  const value = node.childForFieldName("value");
  const binding =
    pattern.type === "identifier" || pattern.type === "mut_pattern";
  const name = binding ? (valuesIn(pattern).at(-1) ?? pattern) : null;
  if (value === null) {
    return {
      kind: "declare",
      bindings: bindingsOf(pattern, derived("unknown", pattern)).map(
        ({ name: bound }) => ({ name: bound, value: null }),
      ),
    };
  }
  if (name !== null && name.type === "identifier") {
    return RUNS_STATEMENTS.has(value.type)
      ? {
          kind: "block",
          body: [
            derived("unset", name),
            derived("into", value, { sink: "assign", reads: name }),
          ],
        }
      : {
          kind: "declare",
          bindings: [{ name: identifierName(name.text), value }],
        };
  }
  return {
    kind: "block",
    body: [
      derived("temp", value),
      derived("bind", pattern, { reads: derived("tempRead", value) }),
    ],
  };
}

function expressionStatement(node: RustNode): Lowered {
  if (node.type === "assignment_expression") {
    const left = requiredField(node, "left");
    const right = requiredField(node, "right");
    return RUNS_STATEMENTS.has(right.type)
      ? { kind: "block", body: into(right, "assign", left) }
      : { kind: "assign", target: left, operator: null, value: right };
  }

  if (node.type === "compound_assignment_expr") {
    return {
      kind: "assign",
      target: requiredField(node, "left"),
      // `+=` adds, so the operator is the token without its `=`.
      operator: requiredField(node, "operator").type.slice(0, -1),
      value: requiredField(node, "right"),
    };
  }
  return intoStatement(derived("into", node));
}

/** The made-up statements, each lowered from what it was made at. */
const DERIVED: Partial<Record<DerivedKind, (node: Derived) => Lowered>> = {
  into: intoStatement,
  arm: armStatement,
  cfgArm: cfgArmStatement,
  ifLet,
  temp: (node) => ({
    kind: "declare",
    bindings: [{ name: tempName(node.node), value: node.node }],
  }),
  bind: (node) => ({
    kind: "declare",
    bindings: bindingsOf(node.node, readsOf(node)),
  }),
  // Made for a `let`'s variable, or for a `for` loop, whose pattern's variables it declares.
  unset: (node) => ({
    kind: "declare",
    bindings:
      node.node.type === "identifier"
        ? [{ name: identifierName(node.node.text), value: null }]
        : bindingsOf(
            requiredField(node.node, "pattern"),
            derived("unknown", node.node),
          ).map(({ name }) => ({ name, value: null })),
  }),
};

export function lowerStatement(node: RustValueNode): Lowered {
  if (isDerived(node)) {
    return DERIVED[node.derived]?.(node) ?? OPAQUE;
  }
  if (node.type === "let_declaration") {
    return letStatement(node);
  }
  return expressionStatement(
    node.type === "expression_statement" ? requiredValue(node) : node,
  );
}
