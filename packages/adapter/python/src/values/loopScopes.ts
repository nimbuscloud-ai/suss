/**
 * What Python says to `TimesRun` in `@suss/values`: which loops,
 * comprehensions and functions are around a place, what gives their names a
 * value, and which conditions come before it. It reads one file by its
 * syntax, so it can run before any fact is stated.
 */

import {
  allChildren,
  children,
  field,
  parameterIdentifier,
  splatPatternOf,
} from "../ast.js";
import { callArguments } from "../facts/values.js";
import { resolveName, scopeAt } from "../scope.js";
import { peelValue } from "./lowering.js";

import type {
  CallInFile,
  ConditionFor,
  NameSet,
  NamesGiven,
  ScopesOf,
} from "@suss/values";
import type { PyNode } from "../parser.js";
import type { ModuleBinding } from "../scope.js";

const COMPREHENSIONS = new Set([
  "list_comprehension",
  "set_comprehension",
  "generator_expression",
]);

const PATTERNS = new Set(["pattern_list", "tuple_pattern", "list_pattern"]);

/** `*rest` in a pattern. */
export const STARRED = "list_splat_pattern";

/** The key of a part that no value has. */
export const UNKNOWN_PART = "*";

const NOTHING: NamesGiven<PyNode> = { kind: "nothing" };

/** A comprehension with one `for` in it, taken apart. */
export interface Comprehension {
  /** The `for` clause, whose names each item is given to. */
  readonly each: PyNode;
  readonly over: PyNode;
  readonly names: PyNode;
  readonly made: PyNode;
  readonly conditions: readonly PyNode[];
}

/** The parts of a comprehension, or null for any other node and for one that loops twice. */
export function comprehensionAt(node: PyNode): Comprehension | null {
  if (!COMPREHENSIONS.has(node.type)) {
    return null;
  }

  const clauses = children(node).filter((one) => one.type === "for_in_clause");
  const [each] = clauses;
  const made = field(node, "body");
  const over = each === undefined ? null : field(each, "right");
  const names = each === undefined ? null : field(each, "left");
  return each === undefined ||
    clauses.length > 1 ||
    made === null ||
    over === null ||
    names === null
    ? null
    : {
        each,
        over,
        names,
        made,
        conditions: children(node).filter((one) => one.type === "if_clause"),
      };
}

/** Each name a pattern sets, with the positions that lead to its part of the value. */
export function namesIn(
  pattern: PyNode,
  path: readonly string[] = [],
): NameSet<PyNode>[] {
  if (pattern.type === "identifier") {
    return [{ name: pattern, path }];
  }

  if (pattern.type === STARRED) {
    return children(pattern).flatMap((one) => namesIn(one, path));
  }
  return PATTERNS.has(pattern.type)
    ? children(pattern).flatMap((one, at) =>
        namesIn(one, [...path, partOfPatternAt(pattern, at)]),
      )
    : [];
}

/**
 * The key a pattern's part at a position reads. In `first, *rest, last` the
 * length of the value decides what `rest` and `last` get, so both are unknown.
 */
export function partOfPatternAt(pattern: PyNode, at: number): string {
  return children(pattern)
    .slice(0, at + 1)
    .some((one) => one.type === STARRED)
    ? UNKNOWN_PART
    : String(at);
}

/** The loops, the comprehensions and the functions of one file. */
export function loopScopesOf(
  root: PyNode,
  module: ModuleBinding,
): ScopesOf<PyNode> {
  let calls: Map<number, PyNode[]> | undefined;
  const callsTo = (fn: PyNode): readonly PyNode[] => {
    calls ??= callsByFunction(root, module);
    return calls.get(fn.id) ?? [];
  };
  return {
    around: scopeAround,
    namesGiven: (scope) => namesGivenIn(scope, callsTo),
    conditionsBefore,
    namesSetBy: (declared) => namesIn(declared),
    readsOf,
    idOf: (node) => node.id,
  };
}

/** The loop or the function whose body has the node in it. */
function scopeAround(node: PyNode): PyNode | null {
  let child = node;
  for (let parent = node.parent; parent !== null; parent = parent.parent) {
    if (runsBodyOf(parent, child)) {
      return parent;
    }
    child = parent;
  }
  return null;
}

function runsBodyOf(parent: PyNode, child: PyNode): boolean {
  if (parent.type === "for_statement" || parent.type === "lambda") {
    return field(parent, "body")?.id === child.id;
  }
  if (parent.type === "function_definition") {
    return field(parent, "body")?.id === child.id;
  }
  return COMPREHENSIONS.has(parent.type) && child.type !== "for_in_clause";
}

function namesGivenIn(
  scope: PyNode,
  callsTo: (fn: PyNode) => readonly PyNode[],
): NamesGiven<PyNode> {
  if (scope.type === "for_statement") {
    const over = field(scope, "right");
    return over === null
      ? NOTHING
      : { kind: "each", over, element: field(scope, "left") };
  }

  const comprehension = comprehensionAt(scope);
  if (comprehension !== null) {
    const { over, names } = comprehension;
    return { kind: "each", over, element: names };
  }

  if (scope.type !== "function_definition") {
    return NOTHING;
  }
  const parameters = parametersOf(scope);
  return {
    kind: "calls",
    parameters: parameters.map(({ name }) => name),
    calls: callsTo(scope).map((at) => callOf(parameters, at)),
  };
}

interface DeclaredParameter {
  readonly name: PyNode;
  readonly default: PyNode | null;
}

/** The parameters a caller fills one by one, in order. */
function parametersOf(fn: PyNode): DeclaredParameter[] {
  return children(field(fn, "parameters")).flatMap((one) => {
    const name = splatPatternOf(one) === null ? parameterIdentifier(one) : null;
    return name === null ? [] : [{ name, default: field(one, "value") }];
  });
}

function callOf(
  parameters: readonly DeclaredParameter[],
  at: PyNode,
): CallInFile<PyNode> {
  const args = callArguments(at);
  return {
    at,
    passes: parameters.map(
      (parameter, position) =>
        args.find((one) =>
          one.kind === "keyword"
            ? one.name === parameter.name.text
            : one.position === position,
        )?.node ?? parameter.default,
    ),
  };
}

/** The calls in a file to each function it defines, by the function's id. */
function callsByFunction(
  root: PyNode,
  module: ModuleBinding,
): Map<number, PyNode[]> {
  const byFunction = new Map<number, PyNode[]>();
  for (const call of descendantsOf(root, "call")) {
    const callee = field(call, "function");
    const binding =
      callee?.type === "identifier"
        ? resolveName(scopeAt(callee, module), callee.text)
        : null;
    if (binding?.kind === "functionDef") {
      const known = byFunction.get(binding.node.id) ?? [];
      known.push(call);
      byFunction.set(binding.node.id, known);
    }
  }
  return byFunction;
}

/** The statements that run some of the statements inside them. */
const HAS_STATEMENTS = new Set([
  "try_statement",
  "if_statement",
  "elif_clause",
  "else_clause",
  "with_statement",
  "block",
]);

/**
 * What the statements before a name gave it last, or nothing for a name that
 * a loop, a parameter or an import sets.
 */
export function valuesGiven(name: PyNode): readonly PyNode[] {
  let child = name;
  for (let parent = name.parent; parent !== null; parent = parent.parent) {
    if (declaresFor(parent, child).some((one) => one.text === name.text)) {
      return [];
    }

    const statements =
      parent.type === "block" || parent.type === "module"
        ? children(parent)
        : [];
    const at = statements.findIndex((one) => one.id === child.id);
    for (const statement of statements.slice(0, Math.max(at, 0)).reverse()) {
      const given = assignedIn(statement, name.text);
      if (given.length > 0) {
        return given;
      }
    }
    child = parent;
  }
  return [];
}

/** The names a loop or a function declares for a part of it. */
function declaresFor(scope: PyNode, child: PyNode): readonly PyNode[] {
  if (!runsBodyOf(scope, child)) {
    return [];
  }

  if (scope.type === "function_definition") {
    return parametersOf(scope).map((one) => one.name);
  }
  const names = field(scope, "left") ?? comprehensionAt(scope)?.names ?? null;
  return names === null ? [] : namesIn(names).map((one) => one.name);
}

function assignedIn(statement: PyNode, name: string): PyNode[] {
  if (HAS_STATEMENTS.has(statement.type)) {
    return children(statement).flatMap((one) => assignedIn(one, name));
  }

  const [assignment] = children(statement);
  const target =
    assignment?.type === "assignment" ? field(assignment, "left") : null;
  const value =
    target?.type === "identifier" && target.text === name
      ? field(assignment, "right")
      : null;
  return value === null ? [] : [value];
}

/** Every node of a type below another one, in the order they are written. */
export function descendantsOf(node: PyNode, type: string): PyNode[] {
  return children(node).flatMap((child) => [
    ...(child.type === type ? [child] : []),
    ...descendantsOf(child, type),
  ]);
}

function readsOf(name: PyNode, scope: PyNode): PyNode[] {
  return descendantsOf(scope, "identifier").filter(
    (one) => one.text === name.text && one.id !== name.id && !isLabel(one),
  );
}

/** Whether an identifier says which attribute or which keyword, and isn't a name that is read. */
function isLabel(name: PyNode): boolean {
  const { parent } = name;
  if (parent?.type === "attribute") {
    return field(parent, "attribute")?.id === name.id;
  }
  return (
    parent?.type === "keyword_argument" && field(parent, "name")?.id === name.id
  );
}

function conditionsBefore(node: PyNode, scope: PyNode): ConditionFor<PyNode>[] {
  const conditions: ConditionFor<PyNode>[] = [];
  let child = node;
  for (let parent = node.parent; parent !== null; parent = parent.parent) {
    conditions.push(...conditionsIn(parent, child));
    if (parent.id === scope.id) {
      return conditions;
    }
    child = parent;
  }
  return conditions;
}

type ConditionsOf = (parent: PyNode, child: PyNode) => ConditionFor<PyNode>[];

/** What has to come out one way for the child to run once the parent does, by the type of the parent. */
const CONDITIONS: Readonly<Record<string, ConditionsOf>> = {
  if_statement: conditionsOfArm,
  elif_clause: (clause, child) =>
    field(clause, "consequence")?.id === child.id ? isTrue(clause) : [],
  block: guardsBefore,
  boolean_operator: (operator, child) => {
    const left = field(operator, "left");
    return left !== null && field(operator, "right")?.id === child.id
      ? [
          {
            condition: left,
            comesOut: field(operator, "operator")?.text === "and",
          },
        ]
      : [];
  },
  conditional_expression: (expression, child) => {
    const [whenTrue, condition] = children(expression);
    return condition === undefined || child.id === condition.id
      ? []
      : [{ condition, comesOut: child.id === whenTrue?.id }];
  },
};

function conditionsIn(parent: PyNode, child: PyNode): ConditionFor<PyNode>[] {
  const comprehension = comprehensionAt(parent);
  if (comprehension !== null) {
    return child.id === comprehension.made.id
      ? comprehension.conditions.flatMap((one) => {
          const [condition] = children(one);
          return condition === undefined ? [] : [{ condition, comesOut: true }];
        })
      : [];
  }
  return CONDITIONS[parent.type]?.(parent, child) ?? [];
}

function isTrue(clause: PyNode): ConditionFor<PyNode>[] {
  const condition = field(clause, "condition");
  return condition === null ? [] : [{ condition, comesOut: true }];
}

function isFalse(clause: PyNode): ConditionFor<PyNode>[] {
  const condition = field(clause, "condition");
  return condition === null ? [] : [{ condition, comesOut: false }];
}

/** For an `elif` or the `else`, every condition before it came out false. */
function conditionsOfArm(
  statement: PyNode,
  child: PyNode,
): ConditionFor<PyNode>[] {
  if (field(statement, "consequence")?.id === child.id) {
    return isTrue(statement);
  }

  const clauses = children(statement).filter(
    (one) => one.type === "elif_clause" || one.type === "else_clause",
  );
  const at = clauses.findIndex((one) => one.id === child.id);
  return at === -1
    ? []
    : [statement, ...clauses.slice(0, at)].flatMap((one) => isFalse(one));
}

/** `if name.startswith("_"): continue` lets the statements after it run for the other names. */
function guardsBefore(block: PyNode, child: PyNode): ConditionFor<PyNode>[] {
  const statements = children(block);
  const at = statements.findIndex((one) => one.id === child.id);
  return statements
    .slice(0, Math.max(at, 0))
    .flatMap((one) =>
      one.type === "if_statement" && leaves(field(one, "consequence"))
        ? isFalse(one)
        : [],
    );
}

const LEAVING = new Set([
  "continue_statement",
  "break_statement",
  "return_statement",
  "raise_statement",
]);

function leaves(block: PyNode | null): boolean {
  const last = children(block).at(-1);
  return last !== undefined && LEAVING.has(last.type);
}

/** The two ends of a slice, each null when it isn't written, or null for one with a step. */
export function sliceEnds(
  slice: PyNode,
): { start: PyNode | null; end: PyNode | null } | null {
  const parts: (PyNode | null)[] = [null];
  for (const one of allChildren(slice)) {
    if (one.text === ":") {
      parts.push(null);
    } else {
      parts[parts.length - 1] = peelValue(one);
    }
  }
  const [start = null, end = null, step = null] = parts;
  return step === null ? { start, end } : null;
}
