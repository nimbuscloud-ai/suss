/**
 * The Ruby half of the value evaluator. Each tree-sitter node is lowered,
 * when the engine asks for it, to one of the engine's expression or
 * statement kinds.
 *
 * A root is the file, a method, a lambda, a class body, or the block
 * passed to a call. A block is its own root so that a route written
 * inside `namespace :api do ... end` can still read a name the `draw`
 * block bound above it. The block inside a `-> { }` literal belongs to
 * the lambda. A method's last expression is its return value, so the
 * statement lowering marks an expression in tail position as a return.
 * The engine keys nodes by `node.id`, because tree-sitter returns a new
 * wrapper on every read.
 */

import { readSpellingsOf } from "@suss/recognize";
import { BY_NAME_ONLY, readingMethods } from "@suss/values";

import {
  allChildren,
  BLOCK_TYPES,
  bodyStatements,
  enclosingDefinition,
  field,
  hashKeySymbolName,
  isRaiseCall,
  isShorthandKey,
  lastStatement,
  NESTING_TYPES,
  numberLiteralValue,
  pairValue,
  readAsType,
  stringLiteralValue,
  symbolValue,
} from "../ast.js";
import {
  INVOKE_METHOD,
  UNNAMED_KEYWORDS,
  UNNAMED_REST,
} from "../facts/languageWords.js";
import { ownerOfName, paramNameOf } from "../facts/locals.js";
import {
  namedRestNameIn,
  restNameIn,
  SPREADS_LIST,
} from "../facts/restParameters.js";
import { isBareCall } from "../facts/values.js";
import { AFTER_CATCH, RESCUING_BODIES, rescuesAround } from "../handlers.js";
import { ENVIRONMENT } from "../stdlib/environment.js";
import { rubyConstantText } from "./constantText.js";
import { failsAt } from "./failing.js";
import { rubyTruthiness } from "./truthiness.js";

import type {
  Catching,
  Declaration,
  Element,
  Expression,
  Field,
  FunctionShape,
  Handler,
  KeyKind,
  Lowering,
  Origin,
  Parameter,
  Row,
  Site,
  Statement,
  WritesBehind,
} from "@suss/values";
import type { RbNode } from "../parser.js";

export interface EvaluationContext {
  /**
   * The expression a name or call resolves to through the facts, with
   * each project call followed, or null. With a site, only what it
   * resolves to when the receiver behind it is the instance that site
   * made.
   */
  writtenTo(node: RbNode, site?: string): RbNode | null;
  /** `writtenTo` for the evaluator, which runs a call itself, so a name set to one comes to the call. */
  evaluatedAs(node: RbNode, site?: string): RbNode | null;
  /** Where a read of a name may have got its value, as `Lowering.writesBehind` asks. */
  writesBehind(read: RbNode): WritesBehind<RbNode> | null;
  /** Whether `evaluatedAs` without a site gives what some call passes to a parameter. */
  isTakenFromCaller(node: RbNode): boolean;
  /** The method definition a call's callee resolves to, or null. */
  callable(call: RbNode): RbNode | null;
  /** Whether a call the engine can't follow only reads what it is given, as `Lowering.leavesArgumentsAlone` asks. */
  leavesArgumentsAlone?(call: RbNode): boolean;
  /** Whether a `rescue` for these classes takes what `raise` raises, as `Lowering.catches` asks. An empty list is a `rescue` without one. */
  catches?(raise: RbNode | null, classes: readonly RbNode[]): Catching;
}

export interface LoweringOptions {
  readonly context: EvaluationContext | null;
  readonly rows: readonly Row[];
}

/** The named children that are code; tree-sitter lists a comment as a named child too. */
function named(node: RbNode): RbNode[] {
  return bodyStatements(node).filter((child) => child.type !== "comment");
}

const OWN_ROOT_TYPES = new Set([
  "program",
  "method",
  "singleton_method",
  "lambda",
  "class",
  "module",
  "singleton_class",
]);

const METHOD_TYPES = new Set(["method", "singleton_method"]);

const NAME_TYPES = new Set([
  "identifier",
  "constant",
  "instance_variable",
  "class_variable",
  "global_variable",
  "self",
]);

const numberLiteral = (node: RbNode): Expression<RbNode> => {
  const value = numberLiteralValue(node);
  return value === null ? { kind: "opaque" } : { kind: "literal", value };
};

const floatLiteral = (node: RbNode): Expression<RbNode> => {
  const value = numberLiteralValue(node);
  return value === null
    ? { kind: "opaque" }
    : { kind: "literal", value, isFloat: true };
};

const LITERAL_TYPES: Record<string, (node: RbNode) => Expression<RbNode>> = {
  integer: numberLiteral,
  float: floatLiteral,
  true: () => ({ kind: "literal", value: true }),
  false: () => ({ kind: "literal", value: false }),
  nil: () => ({ kind: "literal", value: null }),
  simple_symbol: (node) => ({ kind: "literal", value: node.text.slice(1) }),
  bare_string: (node) => ({ kind: "literal", value: node.text }),
  bare_symbol: (node) => ({ kind: "literal", value: node.text }),
};

/** The calls a block literal makes a callable value with. */
const LAMBDA_CALLS = new Set(["lambda", "proc"]);

export function rubyLowering(options: LoweringOptions): Lowering<RbNode> {
  const { context, rows } = options;
  // Any method call on a name but a read the rows model may write to
  // it, so a nested call widens the name.
  const reading = readingMethods(rows);
  const mutatedByRoot = new Map<number, Set<string>>();
  const callable = (node: RbNode): RbNode | null => {
    if (!isInlinableCall(node)) {
      return null;
    }
    const resolved =
      (context === null ? null : context.callable(node)) ??
      sameFileCallable(node);
    return resolved === null || isEmptyMethod(resolved) ? null : resolved;
  };
  /** `@rows ||= {}`, where nothing else writes `@rows`, so what's there already is from the same line. */
  const writtenOnlyHere = (read: Statement<RbNode>): boolean =>
    read.kind === "assign" &&
    read.operator === "||" &&
    context?.evaluatedAs(read.target)?.id === peelValue(read.value).id;

  return {
    idOf: (node) => node.id,
    expression: (node) => {
      const read = expressionOf(node);
      return read.kind === "name" && callable(peelValue(node)) !== null
        ? bareCall(read.text)
        : read;
    },
    // A library's class macro reads what it is handed and leaves it as it
    // was, so a list handed to one keeps its items for the next reader.
    statement: (node) => {
      if (isClassMacro(node) && callable(node) === null) {
        return OPAQUE;
      }
      const read = statementOf(node);
      return writtenOnlyHere(read) ? { ...read, operator: null } : read;
    },
    siteOf,
    functionOf,
    writtenTo: (node, site) =>
      context === null ? null : context.evaluatedAs(node, site),
    writesBehind: (read) =>
      context === null ? null : context.writesBehind(peelValue(read)),
    ownerOf: (read) => {
      const name = peelValue(read);
      return name.type === "identifier"
        ? ownerOfName(name, name.text, enclosingDefinition(name))
        : null;
    },
    isTakenFromCaller: (node) => context?.isTakenFromCaller(node) === true,
    callable,
    mutatedInNestedFunction: (root, name) => {
      let mutated = mutatedByRoot.get(root.id);
      if (mutated === undefined) {
        mutated = namesMutatedInNestedFunctions(root, reading);
        mutatedByRoot.set(root.id, mutated);
      }
      return mutated.has(name);
    },
    leavesArgumentsAlone: (call) =>
      context?.leavesArgumentsAlone?.(peelValue(call)) === true,
    failsAt,
    catches: (raise, classes) => context?.catches?.(raise, classes) ?? "maybe",
    freeNamesOf,
    keyKindOf: (key, { kind }) =>
      kind === "constant" ? kind : writtenKeyKind(key),
    holeNameOf: placeholderName,
    mayBeEnvironment: (node) => {
      const read = peelValue(node);
      const object =
        read.type === "element_reference" ? field(read, "object") : null;
      return isEnvironment(object ?? read) ? () => true : null;
    },
    truthiness: rubyTruthiness,
    constantText: rubyConstantText,
    rows,
  };
}

/** The name a hole takes for an expression nothing could read. */
export function placeholderName(node: RbNode): string {
  const peeled = peelValue(node);
  if (NAME_TYPES.has(readAsType(peeled))) {
    return peeled.text.replace(/^@+|^\$/, "");
  }
  const environmentVariable = environmentVariableOf(peeled);
  if (environmentVariable !== null) {
    return environmentVariable;
  }
  if (peeled.type === "call" || peeled.type === "scope_resolution") {
    const name = field(peeled, peeled.type === "call" ? "method" : "name");
    return name === null ? "param" : name.text;
  }
  return "param";
}

/** Parentheses around a single expression do not change what a value is. */
export function peelValue(node: RbNode): RbNode {
  if (node.type !== "parenthesized_statements") {
    return node;
  }
  const inner = named(node);
  const only = inner[0];
  return inner.length === 1 && only !== undefined ? peelValue(only) : node;
}

const OPAQUE = { kind: "opaque" } as const;

/** Build from a node's named fields, or fall back when the parse left one out. */
function fromFields<T>(
  node: RbNode,
  names: readonly string[],
  fallback: T,
  build: (...parts: RbNode[]) => T,
): T {
  const found = names.map((name) => field(node, name));
  if (found.some((part) => part === null)) {
    return fallback;
  }
  return build(...(found as RbNode[]));
}

/** Build from a pair's key and the value it passes, or fall back when the parse left one out. */
function fromPair<T>(
  pair: RbNode,
  fallback: T,
  build: (key: RbNode, value: RbNode) => T,
): T {
  const key = field(pair, "key");
  const value = pairValue(pair);
  return key === null || value === null ? fallback : build(key, value);
}

/** The paths the environment is written as, `ENV`, which an element reference reads a variable off. */
const ENVIRONMENT_PATHS: ReadonlySet<string> = new Set(
  readSpellingsOf(ENVIRONMENT.declared).paths,
);

function isEnvironment(node: RbNode): boolean {
  return node.type === "constant" && ENVIRONMENT_PATHS.has(node.text);
}

/** `ENV["X"]` reads the environment variable `X`; `ENV.fetch` is a row. */
function environmentVariableOf(node: RbNode): string | null {
  if (node.type !== "element_reference") {
    return null;
  }
  const receiver = field(node, "object");
  if (receiver === null || !isEnvironment(receiver)) {
    return null;
  }
  const index = named(node).find((child) => child.id !== receiver.id);
  return index === undefined ? null : stringLiteralValue(index);
}

/** An `*` or `**` written alone reads the parameter that has no name either. */
const unnamed =
  (text: string) =>
  (node: RbNode): Expression<RbNode> =>
    named(node).length === 0 ? { kind: "name", text } : OPAQUE;

const EXPRESSION_TYPES: Record<string, (node: RbNode) => Expression<RbNode>> = {
  splat_argument: unnamed(UNNAMED_REST),
  forward_argument: unnamed(UNNAMED_REST),
  hash_splat_argument: unnamed(UNNAMED_KEYWORDS),
  forward_parameter: unnamed(UNNAMED_KEYWORDS),
  // A pair in a call whose key isn't a name, such as `"key" => value`.
  pair: (node) => ({ kind: "record", fields: fieldOf(node) }),
  string: stringExpression,
  // `:"a#{b}"` comes down to the same string `"a#{b}"` does, and its
  // parts are written the way a string's are.
  delimited_symbol: stringExpression,
  chained_string: (node) => ({
    kind: "template",
    parts: named(node).map((part) => ({ expression: part })),
  }),
  // A constant path is never bound locally, so the read falls through to
  // the `binds` fact that points at the constant's definition.
  scope_resolution: (node) => ({ kind: "name", text: node.text }),
  element_reference: (node) => {
    const object = field(node, "object");
    const indexes =
      object === null
        ? []
        : named(node).filter((child) => child.id !== object.id);
    const index = indexes[0];
    if (object === null || index === undefined || indexes.length !== 1) {
      return OPAQUE;
    }
    if (ENVIRONMENT_PATHS.has(object.text)) {
      return OPAQUE;
    }
    return { kind: "element", object, index };
  },
  array: arrayExpression,
  string_array: arrayExpression,
  symbol_array: arrayExpression,
  right_assignment_list: arrayExpression,
  hash: (node) => ({
    kind: "record",
    fields: named(node).flatMap(fieldOf),
  }),
  call: callExpression,
  binary: (node) =>
    fromFields<Expression<RbNode>>(
      node,
      ["left", "operator", "right"],
      OPAQUE,
      (left, operator, right) =>
        operator.text === "<<"
          ? shiftCall(left, right)
          : {
              kind: "operator",
              operator: operator.text,
              operands: [left, right],
            },
    ),
  unary: (node) => {
    const operand = field(node, "operand");
    const operator = allChildren(node).find((child) => !child.isNamed);
    if (operand === null || operator === undefined) {
      return OPAQUE;
    }
    return { kind: "operator", operator: operator.text, operands: [operand] };
  },
  conditional: (node) =>
    fromFields<Expression<RbNode>>(
      node,
      ["condition", "consequence", "alternative"],
      OPAQUE,
      (condition, whenTrue, whenFalse) => ({
        kind: "conditional",
        condition,
        whenTrue,
        whenFalse,
      }),
    ),
  lambda: (node) => ({ kind: "function", node }),
};

function expressionOf(node: RbNode): Expression<RbNode> {
  const peeled = peelValue(node);
  const literal = LITERAL_TYPES[peeled.type];
  if (literal !== undefined) {
    return literal(peeled);
  }
  if (NAME_TYPES.has(readAsType(peeled))) {
    return { kind: "name", text: peeled.text };
  }
  const lower = EXPRESSION_TYPES[peeled.type];
  return lower === undefined ? OPAQUE : lower(peeled);
}

/** A plain string is a literal; one with interpolation is a template over its parts. */
function stringExpression(node: RbNode): Expression<RbNode> {
  const plain = stringLiteralValue(node);
  if (plain !== null) {
    return { kind: "literal", value: plain };
  }
  const parts: ({ text: string } | { expression: RbNode })[] = [];
  for (const child of named(node)) {
    if (child.type === "string_content") {
      parts.push({ text: child.text });
      continue;
    }
    if (child.type === "interpolation") {
      const expression = named(child)[0];
      if (expression !== undefined) {
        parts.push({ expression });
      }
    }
  }
  return { kind: "template", parts };
}

function arrayExpression(node: RbNode): Expression<RbNode> {
  return { kind: "array", items: named(node).map(elementOf) };
}

/**
 * `x.call(...)` is a call like any other, and a block literal passed to
 * `lambda` or `proc` is a function value. `a.b` is a call too, since
 * Ruby cannot refer to a method without running it. Only the target of
 * an assignment, as in `a.b = 1`, is a member.
 */
function callExpression(node: RbNode): Expression<RbNode> {
  const receiver = field(node, "receiver");
  const block = blockOf(node);
  // `load.("KEY")` is `load.call("KEY")`.
  const name = field(node, "method")?.text ?? INVOKE_METHOD;
  if (receiver === null && block !== null && LAMBDA_CALLS.has(name)) {
    return { kind: "function", node: block };
  }
  if (isAssignmentTarget(node) && receiver !== null) {
    return { kind: "member", object: receiver, name };
  }
  const spreadsNames = hashesSpreadBy(node);
  return {
    kind: "call",
    callee: {
      receiver,
      name,
      origin: () => originOf(node),
    },
    args: argumentsOf(node),
    constructs: name === "new",
    ...(block === null ? {} : { leavesOut: true as const }),
    ...(spreadsNames.length > 0
      ? { leavesOut: true as const, spreadsNames }
      : {}),
  };
}

/** `status` on its own, where the project has a method of that name. Ruby reads it as `status()`. */
function bareCall(name: string): Expression<RbNode> {
  return {
    kind: "call",
    callee: {
      receiver: null,
      name,
      origin: () => ({ module: "Kernel", name }),
    },
    args: [],
    constructs: false,
  };
}

/** `a << b` is a method call on `a`, so an array on the heap is written in place. */
function shiftCall(left: RbNode, right: RbNode): Expression<RbNode> {
  return {
    kind: "call",
    callee: { receiver: left, name: "<<", origin: () => null },
    args: [elementOf(right)],
    constructs: false,
  };
}

function isAssignmentTarget(node: RbNode): boolean {
  const parent = node.parent;
  return (
    parent !== null &&
    (parent.type === "assignment" || parent.type === "operator_assignment") &&
    field(parent, "left")?.id === node.id
  );
}

/**
 * Where a callee comes from is syntactic in Ruby: `File.join` is the
 * `join` of `File`, `A::B.m` the `m` of `A::B`, and a receiverless call
 * is one of `Kernel`'s.
 */
function originOf(call: RbNode): Origin | null {
  const method = field(call, "method");
  const receiver = field(call, "receiver");
  if (method === null) {
    return null;
  }
  if (receiver === null) {
    return { module: "Kernel", name: method.text };
  }
  const module = constantPathOf(receiver);
  return module === null ? null : { module, name: method.text };
}

/** `File`, `A::B` or `::A::B` as the text a callee row states, or null for anything else. */
function constantPathOf(node: RbNode): string | null {
  if (node.type === "constant") {
    return node.text;
  }
  if (node.type !== "scope_resolution") {
    return null;
  }
  const name = field(node, "name");
  const scope = field(node, "scope");
  if (name === null) {
    return null;
  }
  if (scope === null) {
    return name.text;
  }
  const outer = constantPathOf(scope);
  return outer === null ? null : `${outer}::${name.text}`;
}

function blockOf(call: RbNode): RbNode | null {
  return field(call, "block");
}

/** Every argument of a call. A `key: value` pair is a keyword argument; a `**opts` could fill any parameter, so it is left out. */
function argumentsOf(call: RbNode): Element<RbNode>[] {
  return writtenArguments(call).flatMap((argument) => {
    if (argument.type === "hash_splat_argument") {
      return [];
    }
    if (argument.type !== "pair") {
      return [elementOf(argument)];
    }
    return fromPair(argument, [], (key, value) => {
      const name = pairName(key);
      return name === null ? [] : [{ kind: "named", name, node: value }];
    });
  });
}

function writtenArguments(call: RbNode): RbNode[] {
  const list = field(call, "arguments");
  return list === null ? [] : named(list);
}

/** What `argumentsOf` leaves out: a `**opts`, the keywords in `...`, and a pair whose key isn't a name. */
function hashesSpreadBy(call: RbNode): RbNode[] {
  return writtenArguments(call).flatMap(
    (argument) => SPREADS_NAMES[argument.type]?.(argument) ?? [],
  );
}

const SPREADS_NAMES: Record<string, (argument: RbNode) => RbNode[]> = {
  hash_splat_argument: (argument) => [named(argument)[0] ?? argument],
  // `...` passes a list as well, so the parameter it is written for says
  // which hash this is.
  forward_argument: (argument) => [forwardParameterOf(argument) ?? argument],
  pair: (argument) =>
    fromPair(argument, true, (key) => pairName(key) === null) ? [argument] : [],
};

function forwardParameterOf(argument: RbNode): RbNode | null {
  let around = argument.parent;
  while (around !== null && !METHOD_TYPES.has(around.type)) {
    around = around.parent;
  }
  const list = around === null ? null : field(around, "parameters");
  const parameters = list === null ? [] : named(list);
  return parameters.find(({ type }) => type === "forward_parameter") ?? null;
}

function pairName(key: RbNode): string | null {
  return hashKeySymbolName(key) ?? symbolValue(key);
}

const SPREADS_KEYWORDS = new Set(["hash_splat_argument", "forward_argument"]);

/** A call the engine can run the callee's body for: no `**opts` or `...`, and no block to yield to. */
function isInlinableCall(call: RbNode): boolean {
  if (call.type === "identifier") {
    return isBareCall(call, enclosingDefinition(call));
  }
  return (
    call.type === "call" &&
    blockOf(call) === null &&
    writtenArguments(call).every(({ type }) => !SPREADS_KEYWORDS.has(type))
  );
}

/**
 * A call with no receiver and no block, written as a statement of a
 * class or module body, such as `before_action :load, only: ACTIONS`.
 * Ruby runs it once as the class loads.
 */
function isClassMacro(node: RbNode): boolean {
  const body = node.parent;
  return (
    node.type === "call" &&
    field(node, "receiver") === null &&
    blockOf(node) === null &&
    body?.type === "body_statement" &&
    NESTING_TYPES.has(body.parent?.type ?? "")
  );
}

function elementOf(node: RbNode): Element<RbNode> {
  return SPREADS_LIST.has(node.type)
    ? { kind: "spread", node: named(node)[0] ?? node }
    : { kind: "value", node };
}

function fieldOf(node: RbNode): Field<RbNode>[] {
  if (node.type === "hash_splat_argument") {
    return [{ kind: "spread", node: named(node)[0] ?? node }];
  }
  if (node.type !== "pair") {
    return [];
  }
  return fromPair(node, [], (key, value) => {
    const name =
      hashKeySymbolName(key) ?? symbolValue(key) ?? stringLiteralValue(key);
    return name === null
      ? [{ kind: "computed", name: key, value }]
      : [{ kind: "field", name, value, keyKind: writtenKeyKind(key) }];
  });
}

const SYMBOL_TYPES: ReadonlySet<string> = new Set([
  "hash_key_symbol",
  "simple_symbol",
  "delimited_symbol",
]);

/** What a hash key is, for one the source writes out. `"id": 1` has a symbol for its key, and the `key` of `hash[key]` can be either. */
function writtenKeyKind(key: RbNode): KeyKind | undefined {
  const { type } = peelValue(key);
  const hasColonAfter =
    key.parent?.type === "pair" &&
    allChildren(key.parent).some((child) => child.type === ":");
  if (SYMBOL_TYPES.has(type) || hasColonAfter) {
    return "symbol";
  }
  return type === "string" ? "string" : undefined;
}

const STATEMENT_TYPES: Record<string, (node: RbNode) => Statement<RbNode>> = {
  assignment: (node) => assignment(node, null),
  operator_assignment: (node) =>
    assignment(node, field(node, "operator")?.text.slice(0, -1) ?? null),
  if: ifStatement,
  elsif: ifStatement,
  unless: (node) => ifStatement(node, true),
  if_modifier: modifierStatement,
  unless_modifier: (node) => modifierStatement(node, true),
  case: caseStatement,
  while: loopStatement,
  until: loopStatement,
  for: loopStatement,
  return: (node) => ({
    kind: "return",
    value: returnedValue(node),
  }),
  begin: beginStatement,
  body_statement: beginStatement,
  // The name a `rescue` gives its error, as the first step of its handler.
  exception_variable: (node) => ({
    kind: "declare",
    bindings: patternNames(node).map((name) => ({ name, value: null })),
  }),
  method: () => OPAQUE,
  singleton_method: () => OPAQUE,
  class: () => OPAQUE,
  module: () => OPAQUE,
  singleton_class: () => OPAQUE,
};

function statementOf(node: RbNode): Statement<RbNode> {
  const lower = STATEMENT_TYPES[node.type];
  if (lower !== undefined) {
    const read = lower(node);
    // Otherwise a method that ends on it would seem to give `nil`.
    return read.kind === "opaque" && isTailExpression(node)
      ? { kind: "return", value: node }
      : read;
  }
  const appending = appendingStatement(node);
  if (appending !== null) {
    return appending;
  }
  if (isRaiseCall(node)) {
    return { kind: "throw" };
  }
  return isTailExpression(node)
    ? { kind: "return", value: node }
    : { kind: "expression", value: node };
}

/** Whether a `rescue` in the same method or block surrounds the statement. */
export function rescuedInSameFunction(node: RbNode): boolean {
  return rescuesAround(node, isRoot).length > 0;
}

/** `a << b` on its own line rebinds `a`, which matters when `a` is a string. */
function appendingStatement(node: RbNode): Statement<RbNode> | null {
  if (node.type !== "binary" || field(node, "operator")?.text !== "<<") {
    return null;
  }
  const left = field(node, "left");
  if (left === null || !NAME_TYPES.has(left.type)) {
    return null;
  }
  const isResult = isTailExpression(node);
  return {
    kind: "assign",
    target: left,
    operator: null,
    value: node,
    isResult,
    inPlace: true,
  };
}

/** `a = b` is an assignment; `a, b = c` declares each name with nothing readable behind it. */
function assignment(node: RbNode, operator: string | null): Statement<RbNode> {
  return fromFields<Statement<RbNode>>(
    node,
    ["left", "right"],
    OPAQUE,
    (target, value) => {
      if (target.type !== "left_assignment_list") {
        return assigning(node, target, operator, value);
      }
      return isTailExpression(node)
        ? { kind: "return", value }
        : { kind: "declare", bindings: namesTakenOut(target, value, []) };
    },
  );
}

function assigning(
  statement: RbNode,
  target: RbNode,
  operator: string | null,
  value: RbNode,
): Statement<RbNode> {
  const isResult = isTailExpression(statement);
  return { kind: "assign", target, operator, value, isResult };
}

function patternNames(pattern: RbNode): string[] {
  return named(pattern).flatMap((child) =>
    NAME_TYPES.has(child.type) ? [child.text] : patternNames(child),
  );
}

/**
 * The names in `method, (host, port) = args`. A starred name, and any
 * after it, gets an entry the source doesn't count, and a name in
 * `config.host` gets none.
 */
function namesTakenOut(
  pattern: RbNode,
  value: RbNode | null,
  before: readonly string[],
): Declaration<RbNode>[] {
  const parts = named(pattern);
  const starred = parts.findIndex((part) => part.type === "rest_assignment");
  return parts.flatMap((part, position) => {
    const isName = NAME_TYPES.has(part.type);
    const isCounted =
      (isName || part.type === "destructured_left_assignment") &&
      (starred === -1 || position < starred);
    const from = isCounted ? value : null;
    const takes = [...before, String(position)];
    return isName
      ? [
          {
            name: part.text,
            value: from,
            takes,
            ...(from === null ? {} : { at: part }),
          },
        ]
      : namesTakenOut(part, from, takes);
  });
}

/** `if`/`elsif`/`else`: the other arm is the next clause. `unless` swaps the arms. */
function ifStatement(node: RbNode, negated = false): Statement<RbNode> {
  return fromFields<Statement<RbNode>>(
    node,
    ["condition"],
    OPAQUE,
    (condition) => {
      const consequence = field(node, "consequence");
      const taken = consequence === null ? [] : named(consequence);
      const other = otherArm(field(node, "alternative"));
      return {
        kind: "branch",
        condition,
        arms: negated ? [other, taken] : [taken, other],
      };
    },
  );
}

/** An `elsif` is a branch of its own; an `else` is the statements it wraps. */
function otherArm(alternative: RbNode | null): RbNode[] {
  if (alternative === null) {
    return [];
  }
  return alternative.type === "elsif" ? [alternative] : named(alternative);
}

function modifierStatement(node: RbNode, negated = false): Statement<RbNode> {
  return fromFields<Statement<RbNode>>(
    node,
    ["body", "condition"],
    OPAQUE,
    (body, condition) => ({
      kind: "branch",
      condition,
      arms: negated ? [[], [body]] : [[body], []],
    }),
  );
}

/** A `case` is a branch over every `when` and the `else`, with no one condition the engine can settle. */
function caseStatement(node: RbNode): Statement<RbNode> {
  const arms: RbNode[][] = [];
  let hasElse = false;
  for (const clause of named(node)) {
    if (clause.type === "when") {
      const body = field(clause, "body");
      arms.push(body === null ? [] : named(body));
    }
    if (clause.type === "else") {
      hasElse = true;
      arms.push(named(clause));
    }
  }
  if (!hasElse) {
    arms.push([]);
  }
  return { kind: "branch", condition: null, arms };
}

function loopStatement(node: RbNode): Statement<RbNode> {
  const body = field(node, "body");
  return { kind: "loop", body: body === null ? [] : named(body) };
}

function returnedValue(node: RbNode): RbNode | null {
  const argumentList = named(node)[0];
  if (argumentList === undefined) {
    return null;
  }
  const values = named(argumentList);
  return values.length === 1 ? (values[0] ?? null) : null;
}

/** What a body runs first, before any clause of its own. */
function mainStatements(node: RbNode): RbNode[] {
  return named(node).filter((child) => !AFTER_CATCH.has(child.type));
}

function clausesOf(node: RbNode, type: string): RbNode[] {
  return named(node).filter((child) => child.type === type);
}

function beginStatement(node: RbNode): Statement<RbNode> {
  return {
    kind: "try",
    steps: mainStatements(node),
    handlers: clausesOf(node, "rescue").map(handlerOf),
    otherwise: clausesOf(node, "else").flatMap(named),
    cleanup: clausesOf(node, "ensure").flatMap(named),
  };
}

/** A `rescue` without a class list doesn't take every error, so it lowers to an empty list. */
function handlerOf(clause: RbNode): Handler<RbNode> {
  const listed = field(clause, "exceptions");
  const caught = field(clause, "variable");
  const body = field(clause, "body");
  return {
    takes: {
      kind: "classes",
      classes: listed === null ? [] : named(listed),
    },
    steps: [
      ...(caught === null ? [] : [caught]),
      ...(body === null ? [] : named(body)),
    ],
  };
}

/** Whether a body has a clause of its own, which makes it a single statement, like a `begin`. */
function hasClauses(body: RbNode): boolean {
  return named(body).some((child) => AFTER_CATCH.has(child.type));
}

/** The statements of a method or a block. */
function statementsIn(body: RbNode): RbNode[] {
  return hasClauses(body) ? [body] : named(body);
}

/** Statements whose arms or body end in tail position only when the statement itself is in tail position. */
const TAIL_BRANCH_TYPES = new Set([
  "if",
  "unless",
  "elsif",
  "case",
  "if_modifier",
  "unless_modifier",
  "begin",
  "parenthesized_statements",
]);

/** The parents whose last statement is the value of the thing around them. */
const TAIL_BODY_TYPES = new Set([
  "then",
  "else",
  "body_statement",
  "block_body",
]);

/**
 * Whether a statement's value is what its method, lambda or block
 * returns: the last statement of the body, or the last one of a
 * branch arm that is itself in tail position.
 */
export function isTailExpression(node: RbNode): boolean {
  const parent = node.parent;
  if (parent === null) {
    return false;
  }
  if (node.type === "elsif") {
    return isTailExpression(parent);
  }
  if (parent.type === "if_modifier" || parent.type === "unless_modifier") {
    return field(parent, "body")?.id === node.id && isTailExpression(parent);
  }
  if (parent.type === "elsif" || parent.type === "when") {
    return false;
  }
  if (parent.type === "parenthesized_statements") {
    return isLastStatement(node, named(parent)) && isTailExpression(parent);
  }
  return (
    (parent.type === "begin" || TAIL_BODY_TYPES.has(parent.type)) &&
    givesValueOf(node, parent) &&
    isTailBody(parent)
  );
}

/** Whether a body evaluates to `node` when nothing in it raised. An `else` gives the value in place of the statement before it. */
function givesValueOf(node: RbNode, body: RbNode): boolean {
  return (
    clausesOf(body, "else").length === 0 &&
    isLastStatement(node, mainStatements(body))
  );
}

/** Whether a body's value is what its method, lambda or block returns. */
function isTailBody(body: RbNode): boolean {
  if (body.type === "begin") {
    return isTailExpression(body);
  }
  const owner = body.parent;
  if (owner === null) {
    return false;
  }
  if (owner.type === "rescue") {
    return owner.parent !== null && isTailBody(owner.parent);
  }
  if (RESCUING_BODIES.has(owner.type)) {
    return isTailBody(owner);
  }
  if (owner.type === "block" && owner.parent?.type === "lambda") {
    return true;
  }
  if (METHOD_TYPES.has(owner.type) || BLOCK_TYPES.has(owner.type)) {
    return true;
  }
  if (owner.type === "when") {
    return owner.parent !== null && isTailExpression(owner.parent);
  }
  if (owner.type === "elsif") {
    return isTailExpression(owner);
  }
  return TAIL_BRANCH_TYPES.has(owner.type) && isTailExpression(owner);
}

function isLastStatement(node: RbNode, statements: readonly RbNode[]): boolean {
  return lastStatement(statements)?.id === node.id;
}

/** A block handed to a call runs as its own scope; the block inside a `-> {}` is the lambda's. */
export function isRoot(node: RbNode): boolean {
  if (OWN_ROOT_TYPES.has(node.type)) {
    return true;
  }
  return BLOCK_TYPES.has(node.type) && node.parent?.type === "call";
}

/**
 * Whether `node` is one of the statements a branch, loop or block
 * lowers to: a child of the file or of a body, an `elsif`, which the
 * clause before it lists as its other arm, or the body of a modifier.
 */
function isPathStatement(node: RbNode, parent: RbNode): boolean {
  if (node.type === "elsif") {
    return true;
  }
  if (node.type === "body_statement") {
    return hasClauses(node);
  }
  if (RESCUING_BODIES.has(parent.type) && AFTER_CATCH.has(node.type)) {
    return false;
  }
  if (parent.type === "if_modifier" || parent.type === "unless_modifier") {
    return field(parent, "body")?.id === node.id;
  }
  return (
    parent.type === "program" ||
    parent.type === "begin" ||
    parent.type === "ensure" ||
    parent.type === "do" ||
    TAIL_BODY_TYPES.has(parent.type)
  );
}

function siteOf(node: RbNode): Site<RbNode> | null {
  const path: RbNode[] = [];
  let current = node;
  for (;;) {
    const parent = current.parent;
    if (parent === null) {
      return null;
    }
    if (isPathStatement(current, parent)) {
      path.unshift(current);
    }
    if (isRoot(parent)) {
      return { root: parent, path };
    }
    current = parent;
  }
}

/** The parameters that no argument written by position fills. */
const NEVER_BY_POSITION = new Set([
  "keyword_parameter",
  "hash_splat_parameter",
  "hash_splat_nil",
  "block_parameter",
]);

/** The parameters that take keywords, so a call's keywords don't arrive as one hash. */
const TAKES_KEYWORDS = new Set([
  "keyword_parameter",
  "hash_splat_parameter",
  "hash_splat_nil",
  "forward_parameter",
]);

/**
 * The parameters a list declares, in order, with the position of the
 * argument that fills each one. `(a, b)` destructures one argument by
 * position, and the evaluator only reads a property by name, so it
 * binds nothing, but the argument it took still moves every parameter
 * after it up by one. One written after `*rest` counts from the last
 * argument.
 */
function parametersOf(written: readonly RbNode[]): Parameter<RbNode>[] {
  const placed = written.filter(({ type }) => !NEVER_BY_POSITION.has(type));
  const restAt = placed.findIndex((one) => restNameIn(one) !== null);
  return written.flatMap((parameter) => {
    const index = placed.indexOf(parameter);
    const pastRest = restAt !== -1 && index > restAt;
    const position = pastRest ? index - placed.length : index;
    const rest = restNameIn(parameter);
    const namedRest = namedRestNameIn(parameter);
    const name = paramNameOf(parameter);
    const at = name === null ? {} : { at: name };
    if (rest !== null || namedRest !== null) {
      return [
        ...(rest === null
          ? []
          : [
              {
                name: rest,
                default: null,
                position,
                rest: "byPosition" as const,
                ...at,
              },
            ]),
        ...(namedRest === null
          ? []
          : [
              {
                name: namedRest,
                default: null,
                position: BY_NAME_ONLY,
                rest: "byName" as const,
                ...at,
              },
            ]),
      ];
    }
    return name === null
      ? []
      : [
          {
            name: name.text,
            ...at,
            default: field(parameter, "value"),
            ...(index === -1
              ? { position: BY_NAME_ONLY }
              : { position, byPositionOnly: true as const }),
          },
        ];
  });
}

/** What a method, a lambda or a block binds when a call runs it. */
function parametersIn(
  owner: RbNode,
): Pick<FunctionShape<RbNode>, "parameters" | "namesArriveTogether"> {
  const list = field(owner, "parameters");
  const written = list === null ? [] : named(list);
  return {
    parameters: parametersOf(written),
    ...(written.some(({ type }) => TAKES_KEYWORDS.has(type))
      ? {}
      : { namesArriveTogether: true as const }),
  };
}

/** The parameters a method, lambda or block declares, as the evaluator binds them. */
export function declaredParameters(node: RbNode): readonly Parameter<RbNode>[] {
  return functionOf(node)?.parameters ?? [];
}

function functionOf(node: RbNode): FunctionShape<RbNode> | null {
  if (node.type === "program") {
    return { parameters: [], body: named(node) };
  }
  if (node.type === "lambda") {
    const block = field(node, "body");
    if (block === null) {
      return null;
    }
    return { ...parametersIn(node), body: bodyOf(block) };
  }
  if (BLOCK_TYPES.has(node.type)) {
    return { ...parametersIn(node), body: bodyOf(node) };
  }
  if (METHOD_TYPES.has(node.type)) {
    const body = field(node, "body");
    const parameters = parametersIn(node);
    if (body === null) {
      return { ...parameters, body: [] };
    }
    return body.type === "body_statement"
      ? { ...parameters, body: statementsIn(body) }
      : { ...parameters, body: { expression: body } };
  }
  if (OWN_ROOT_TYPES.has(node.type)) {
    const body = field(node, "body");
    return { parameters: [], body: body === null ? [] : statementsIn(body) };
  }
  return null;
}

function bodyOf(block: RbNode): RbNode[] {
  const body = field(block, "body");
  return body === null ? [] : statementsIn(body);
}

/** A method without a line in it is usually there for a subclass to define, so its `nil` isn't what the call gives. */
function isEmptyMethod(method: RbNode): boolean {
  if (!METHOD_TYPES.has(method.type)) {
    return false;
  }
  const body = field(method, "body");
  return (
    body === null ||
    (body.type === "body_statement" && named(body).length === 0)
  );
}

/**
 * The definition a call reaches within its own file: `def name` in the
 * enclosing class or at the top of the file, or the lambda a name was
 * assigned before `name.call(...)`.
 */
function sameFileCallable(call: RbNode): RbNode | null {
  const method = call.type === "identifier" ? call : field(call, "method");
  const receiver = field(call, "receiver");
  if (method === null) {
    return null;
  }
  if (receiver !== null && method.text === "call") {
    return NAME_TYPES.has(receiver.type)
      ? lambdaAssignedTo(receiver.text, call)
      : null;
  }
  if (receiver !== null && receiver.type !== "self") {
    return null;
  }
  // A class macro runs on the class itself, so it reaches `def self.name`.
  return definitionNamed(
    method.text,
    call,
    receiver !== null || isClassMacro(call),
  );
}

function definitionNamed(
  name: string,
  from: RbNode,
  singleton: boolean,
): RbNode | null {
  let scope = from.parent;
  while (scope !== null) {
    if (
      scope.type === "program" ||
      scope.type === "class" ||
      scope.type === "module"
    ) {
      const body = scope.type === "program" ? scope : field(scope, "body");
      const found =
        body === null
          ? undefined
          : named(body).find(
              (statement) =>
                statement.type ===
                  (singleton ? "singleton_method" : "method") &&
                field(statement, "name")?.text === name,
            );
      if (found !== undefined) {
        return found;
      }
    }
    scope = scope.parent;
  }
  return null;
}

/** The lambda or `proc` block assigned to `name` in a body around `from`, taking the nearest. */
function lambdaAssignedTo(name: string, from: RbNode): RbNode | null {
  let scope = from.parent;
  while (scope !== null) {
    for (const statement of named(scope)) {
      if (statement.startIndex >= from.startIndex) {
        break;
      }
      if (
        statement.type !== "assignment" ||
        field(statement, "left")?.text !== name
      ) {
        continue;
      }
      const value = field(statement, "right");
      const shape = value === null ? OPAQUE : expressionOf(value);
      if (shape.kind === "function") {
        return shape.node;
      }
    }
    scope = scope.parent;
  }
  return null;
}

function namesMutatedInNestedFunctions(
  root: RbNode,
  readingMethods: ReadonlySet<string>,
): Set<string> {
  const mutated = new Set<string>();
  const visit = (node: RbNode, nested: boolean): void => {
    const name = writtenNameOf(node, readingMethods);
    if (nested && name !== null) {
      mutated.add(name);
    }
    for (const child of named(node)) {
      visit(child, nested || isRoot(child));
    }
  };
  for (const child of named(root)) {
    visit(child, isRoot(child));
  }
  return mutated;
}

function writtenNameOf(
  node: RbNode,
  readingMethods: ReadonlySet<string>,
): string | null {
  if (node.type === "assignment" || node.type === "operator_assignment") {
    const target = field(node, "left");
    return target !== null && NAME_TYPES.has(target.type) ? target.text : null;
  }
  if (node.type === "binary" && field(node, "operator")?.text === "<<") {
    const target = field(node, "left");
    return target !== null && NAME_TYPES.has(target.type) ? target.text : null;
  }
  if (node.type === "call") {
    const receiver = field(node, "receiver");
    const method = field(node, "method");
    if (
      receiver !== null &&
      NAME_TYPES.has(receiver.type) &&
      method !== null &&
      !readingMethods.has(method.text)
    ) {
      return receiver.text;
    }
  }
  return null;
}

const DECLARING_PARENTS = new Set([
  "method_parameters",
  "lambda_parameters",
  "block_parameters",
  "optional_parameter",
  "keyword_parameter",
  "splat_parameter",
  "hash_splat_parameter",
  "block_parameter",
  "left_assignment_list",
  "destructured_parameter",
  "for",
]);

function freeNamesOf(fn: RbNode): readonly string[] {
  const declared = new Set<string>();
  const read = new Set<string>();
  const visit = (node: RbNode): void => {
    for (const child of named(node)) {
      if (!NAME_TYPES.has(readAsType(child, node))) {
        visit(child);
        continue;
      }
      if (node.type === "call" && field(node, "method")?.id === child.id) {
        continue;
      }
      if (
        node.type === "pair" &&
        field(node, "key")?.id === child.id &&
        !isShorthandKey(child, node)
      ) {
        continue;
      }
      if (
        DECLARING_PARENTS.has(node.type) ||
        (node.type === "assignment" && field(node, "left")?.id === child.id)
      ) {
        declared.add(child.text);
        continue;
      }
      read.add(child.text);
    }
  };
  visit(fn);
  return [...read].filter((name) => !declared.has(name));
}
