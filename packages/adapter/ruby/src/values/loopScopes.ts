/**
 * What Ruby says to `TimesRun` in `@suss/values`: which loops are around a
 * place in a file, what gives their names a value, and which conditions
 * come before it. A loop is a `for` or a call with a block, such as `each`.
 * A method's parameters are left unread.
 */

import { BLOCK_TYPES, children, field } from "../ast.js";

import type { ConditionFor, NameSet, NamesGiven, ScopesOf } from "@suss/values";
import type { RbNode } from "../parser.js";

const NOTHING: NamesGiven<RbNode> = { kind: "nothing" };

/** The methods that run their block once for each item of the list they're called on. */
const LOOPS_OVER_RECEIVER = new Set([
  "each",
  "each_with_index",
  "each_entry",
  "map",
  "collect",
  "flat_map",
]);

/** The methods that list a folder, and run their block once for each name when they get one. */
const LOOPS_OVER_LISTING = new Set(["glob", "each_child", "foreach"]);

const METHOD_TYPES = new Set(["method", "singleton_method", "lambda"]);

export const LOOP_SCOPES: ScopesOf<RbNode> = {
  around: scopeAround,
  namesGiven,
  conditionsBefore,
  namesSetBy: (declared) => namesIn(declared),
  readsOf: (name, scope) =>
    descendantsOf(scope, "identifier").filter(
      (one) => one.text === name.text && one.id !== name.id && !isMethod(one),
    ),
  idOf: (node) => node.id,
};

/** The nodes that take a list apart, one name for each item. */
const PATTERNS = new Set([
  "block_parameters",
  "destructured_parameter",
  "left_assignment_list",
  "destructured_left_assignment",
]);

/** `*rest` among a block's parameters and in a `for`. */
const STARRED = new Set(["splat_parameter", "rest_assignment"]);

/** The key of a part that no value has. */
export const UNKNOWN_PART = "*";

/**
 * Each name a pattern sets, with the positions that lead to its part of the
 * value. In `|first, *rest, last|` the length of the list decides what `rest`
 * and `last` get, so both are unknown.
 */
export function namesIn(
  pattern: RbNode,
  path: readonly string[] = [],
): NameSet<RbNode>[] {
  if (pattern.type === "identifier") {
    return [{ name: pattern, path }];
  }

  const parts = children(pattern);
  if (STARRED.has(pattern.type)) {
    return parts.flatMap((one) => namesIn(one, path));
  }
  const star = parts.findIndex((one) => STARRED.has(one.type));
  return PATTERNS.has(pattern.type)
    ? parts.flatMap((one, at) =>
        namesIn(one, [
          ...path,
          star !== -1 && at >= star ? UNKNOWN_PART : String(at),
        ]),
      )
    : [];
}

/** The one parameter that a block gets a whole item with, or the list of them when it takes the item apart. */
export function itemTakenBy(parameters: RbNode | null): RbNode | null {
  const [only, ...more] = children(parameters);
  return only === undefined || more.length > 0 || STARRED.has(only.type)
    ? parameters
    : only;
}

/** Every node of a type below another one, in the order they are written. */
export function descendantsOf(node: RbNode, type: string): RbNode[] {
  return children(node).flatMap((child) => [
    ...(child.type === type ? [child] : []),
    ...descendantsOf(child, type),
  ]);
}

/** `file` in `entry.file` is a method that runs, and reads no name. */
function isMethod(name: RbNode): boolean {
  const { parent } = name;
  return (
    parent?.type === "call" &&
    field(parent, "method")?.id === name.id &&
    field(parent, "receiver") !== null
  );
}

function scopeAround(node: RbNode): RbNode | null {
  let child = node;
  for (let parent = node.parent; parent !== null; parent = parent.parent) {
    const isBody =
      parent.type === "for"
        ? field(parent, "body")?.id === child.id
        : METHOD_TYPES.has(parent.type) || BLOCK_TYPES.has(parent.type);
    if (isBody) {
      return parent;
    }
    child = parent;
  }
  return null;
}

function namesGiven(scope: RbNode): NamesGiven<RbNode> {
  if (scope.type === "for") {
    const over = field(scope, "value");
    const [list] = children(over);
    return list === undefined
      ? NOTHING
      : { kind: "each", over: list, element: field(scope, "pattern") };
  }

  const over = loopedOver(scope);
  const parameters = field(scope, "parameters");
  const [element = null, position] = children(parameters);
  if (over === null) {
    return NOTHING;
  }

  const isCounted =
    field(scope.parent ?? scope, "method")?.text === "each_with_index";
  return isCounted && position !== undefined
    ? { kind: "each", over, element, position }
    : { kind: "each", over, element: itemTakenBy(parameters) };
}

/** The list a block runs once for each item of, or null for any other block. */
function loopedOver(block: RbNode): RbNode | null {
  const call = BLOCK_TYPES.has(block.type) ? block.parent : null;
  if (call?.type !== "call") {
    return null;
  }

  const method = field(call, "method")?.text ?? "";
  if (LOOPS_OVER_LISTING.has(method)) {
    return call;
  }
  return LOOPS_OVER_RECEIVER.has(method) ? field(call, "receiver") : null;
}

function conditionsBefore(node: RbNode, scope: RbNode): ConditionFor<RbNode>[] {
  const conditions: ConditionFor<RbNode>[] = [];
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

type ConditionsOf = (parent: RbNode, child: RbNode) => ConditionFor<RbNode>[];

/** What has to come out one way for the child to run once the parent does, by the type of the parent. */
const CONDITIONS: Readonly<Record<string, ConditionsOf>> = {
  if: (statement, child) => ofArm(statement, child, true),
  elsif: (statement, child) => ofArm(statement, child, true),
  unless: (statement, child) => ofArm(statement, child, false),
  conditional: (statement, child) => ofArm(statement, child, true),
  if_modifier: (statement, child) => ofModifier(statement, child, true),
  unless_modifier: (statement, child) => ofModifier(statement, child, false),
};

/** The nodes whose children run one after the other. */
const BODIES = new Set(["body_statement", "block_body", "do", "then"]);

function conditionsIn(parent: RbNode, child: RbNode): ConditionFor<RbNode>[] {
  return BODIES.has(parent.type)
    ? guardsBefore(parent, child)
    : (CONDITIONS[parent.type]?.(parent, child) ?? []);
}

function conditionOf(
  statement: RbNode,
  comesOut: boolean,
): ConditionFor<RbNode>[] {
  const condition = field(statement, "condition");
  return condition === null ? [] : [{ condition, comesOut }];
}

/** `whenTrue` is what the condition has to be for the first arm to run. */
function ofArm(
  statement: RbNode,
  child: RbNode,
  whenTrue: boolean,
): ConditionFor<RbNode>[] {
  if (field(statement, "consequence")?.id === child.id) {
    return conditionOf(statement, whenTrue);
  }
  return field(statement, "alternative")?.id === child.id
    ? conditionOf(statement, !whenTrue)
    : [];
}

function ofModifier(
  statement: RbNode,
  child: RbNode,
  whenTrue: boolean,
): ConditionFor<RbNode>[] {
  return field(statement, "body")?.id === child.id
    ? conditionOf(statement, whenTrue)
    : [];
}

const LEAVING = new Set(["next", "break", "return"]);

/** `next if name.start_with?("_")` lets the statements after it run for the other names. */
function guardsBefore(body: RbNode, child: RbNode): ConditionFor<RbNode>[] {
  const statements = children(body);
  const at = statements.findIndex((one) => one.id === child.id);
  return statements
    .slice(0, Math.max(at, 0))
    .flatMap((one) =>
      (one.type === "if_modifier" || one.type === "unless_modifier") &&
      LEAVING.has(field(one, "body")?.type ?? "")
        ? conditionOf(one, one.type === "unless_modifier")
        : [],
    );
}
