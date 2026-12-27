/**
 * The Python side of the value evaluator. It lowers each tree-sitter node
 * to one of the engine's expressions or statements when the engine asks.
 *
 * A root is the module, a function or a lambda. A class body is opaque to
 * the module around it. The engine keys nodes by `node.id`. The two
 * questions that cross files, which expression a name was written as and
 * which function a callee is, go to the resolution facts through
 * `EvaluationContext`.
 */

import { readSpellingsOf } from "@suss/recognize";
import { readingMethods, writtenIn } from "@suss/values";

import {
  allChildren,
  children,
  field,
  numberLiteralValue,
  stringContentValue,
  stringLiteralValue,
} from "../ast.js";
import { BUILTINS_LEAVING_ARGUMENTS_ALONE } from "../facts/languageWords.js";
import { ownerOfName, parametersWithRest } from "../facts/values.js";
import {
  bodyOf,
  exceptClausesOf,
  exceptParts,
  exceptsAround,
} from "../handlers.js";
import { takesReceiver, writtenReceiver } from "../receivers.js";
import { ENVIRONMENT } from "../stdlib/environment.js";
import { pythonConstantText } from "./constantText.js";
import { declaredValueOf } from "./declaredType.js";
import { failsAt } from "./failing.js";
import { pythonLetters } from "./formatText.js";
import { pythonTruthiness } from "./truthiness.js";

import type {
  Catching,
  Declaration,
  Element,
  Expression,
  Field,
  FunctionShape,
  Handler,
  Lowering,
  Origin,
  Row,
  Site,
  Statement,
  TemplatePart,
  Value,
  WritesBehind,
} from "@suss/values";
import type { PyNode } from "../parser.js";

export interface EvaluationContext {
  /** The expression a name or call resolves to through the facts, with each project call followed, or null. */
  writtenTo(node: PyNode): PyNode | null;
  /**
   * The expression the evaluator reads for a name or a call, or null. A
   * name set to a call comes to the call. With a site, what it resolves
   * to when its receiver is the instance built at that site.
   */
  evaluatedAs(node: PyNode, site?: string): PyNode | null;
  /** Where a read of a name may have got its value, as `Lowering.writesBehind` asks. */
  writesBehind(read: PyNode): WritesBehind<PyNode> | null;
  /** Whether `evaluatedAs` without a site gives what some call passes to a parameter. */
  isTakenFromCaller(node: PyNode): boolean;
  /** The function definition a call's callee resolves to, or null. */
  callable(call: PyNode): PyNode | null;
  /** Whether a call the engine can't follow only reads what it is given, as `Lowering.leavesArgumentsAlone` asks. */
  leavesArgumentsAlone?(call: PyNode): boolean;
  /** Whether an `except` for these classes takes what `raise` raises, as `Lowering.catches` asks. */
  catches?(raise: PyNode | null, classes: readonly PyNode[]): Catching;
}

export interface LoweringOptions {
  readonly context: EvaluationContext | null;
  /** The module and name a callee was imported as, read off the file's scopes. */
  readonly originOf: (callee: PyNode) => Origin | null;
  readonly rows: readonly Row[];
  /** The numbers libraries give names, by the path each is imported as. */
  readonly constants?: LibraryConstants;
}

/** Named numbers, `http.HTTPStatus.NOT_FOUND`, looked up by the last name first so an ordinary name costs one lookup. */
export interface LibraryConstants {
  readonly byPath: ReadonlyMap<string, number>;
  readonly lastNames: ReadonlySet<string>;
}

export function libraryConstants(
  numbers: Readonly<Record<string, number>>,
): LibraryConstants {
  const byPath = new Map(Object.entries(numbers));
  return {
    byPath,
    lastNames: new Set(
      [...byPath.keys()].map((path) => path.slice(path.lastIndexOf(".") + 1)),
    ),
  };
}

/** The name a dotted read ends in. A `case` pattern writes one as a `dotted_name`. */
const LAST_NAME: Record<string, (node: PyNode) => string | undefined> = {
  identifier: (node) => node.text,
  attribute: (node) => field(node, "attribute")?.text,
  dotted_name: (node) => children(node).at(-1)?.text,
};

/** The number a library gives the name this expression reads, `codes.not_found` after `from requests import codes`. */
function libraryNumberAt(
  node: PyNode,
  { originOf, constants }: LoweringOptions,
): number | null {
  const last = LAST_NAME[node.type]?.(node);
  if (last === undefined || constants?.lastNames.has(last) !== true) {
    return null;
  }
  const origin = originOf(node);
  return origin === null
    ? null
    : (constants.byPath.get(`${origin.module}.${origin.name}`) ?? null);
}

/** The paths the environment is imported as, `os.environ`. */
const ENVIRONMENT_PATHS: ReadonlySet<string> = new Set(
  readSpellingsOf(ENVIRONMENT.declared).paths,
);
const ENVIRONMENT_NAMES: ReadonlySet<string> = new Set(
  [...ENVIRONMENT_PATHS].map((path) => path.slice(path.lastIndexOf(".") + 1)),
);

/** Whether a node is the environment. An import can give it another name, and an attribute read can't. */
function isEnvironment(
  node: PyNode,
  originOf: LoweringOptions["originOf"],
): boolean {
  const attribute =
    node.type === "attribute" ? field(node, "attribute")?.text : undefined;
  const mayBe =
    node.type === "identifier" ||
    (attribute !== undefined && ENVIRONMENT_NAMES.has(attribute));
  const origin = mayBe ? originOf(node) : null;
  return (
    origin !== null && ENVIRONMENT_PATHS.has(`${origin.module}.${origin.name}`)
  );
}

/** The variable a subscript reads, `AREA` for `os.environ["AREA"]`. A deployment that sets it is found by this name. */
function environmentVariableOf(
  node: PyNode,
  originOf: LoweringOptions["originOf"],
): string | null {
  const object = node.type === "subscript" ? field(node, "value") : null;
  const key = field(node, "subscript");
  return object !== null && key !== null && isEnvironment(object, originOf)
    ? stringLiteralValue(key)
    : null;
}

const ROOT_TYPES = new Set(["module", "function_definition", "lambda"]);

const numberLiteral = (node: PyNode): Expression<PyNode> => {
  const value = numberLiteralValue(node);
  return value === null ? { kind: "opaque" } : { kind: "literal", value };
};

const floatLiteral = (node: PyNode): Expression<PyNode> => {
  const value = numberLiteralValue(node);
  return value === null
    ? { kind: "opaque" }
    : { kind: "literal", value, isFloat: true };
};

const LITERAL_TYPES: Record<string, (node: PyNode) => Expression<PyNode>> = {
  integer: numberLiteral,
  float: floatLiteral,
  true: () => ({ kind: "literal", value: true }),
  false: () => ({ kind: "literal", value: false }),
  none: () => ({ kind: "literal", value: null }),
};

export function pythonLowering(options: LoweringOptions): Lowering<PyNode> {
  const { context, originOf, rows } = options;
  // Any method call on a name but a read the rows model may write to
  // it, so a nested call widens the name.
  const reading = readingMethods(rows);
  const mutatedByRoot = new Map<number, Set<string>>();
  const writtenAs = (name: PyNode): PyNode | null =>
    context === null ? null : context.writtenTo(name);

  return {
    idOf: (node) => node.id,
    expression: (node) => {
      const number = libraryNumberAt(peelValue(node), options);
      return number === null
        ? expressionOf(node, originOf)
        : { kind: "literal", value: number };
    },
    statement: statementOf,
    siteOf,
    functionOf,
    writtenTo: (node, site) =>
      context === null ? null : context.evaluatedAs(node, site),
    writesBehind: (read) =>
      context === null ? null : context.writesBehind(peelValue(read)),
    ownerOf: (read) => {
      const name = peelValue(read);
      return name.type === "identifier" ? ownerOfName(name) : null;
    },
    isTakenFromCaller: (node) => context?.isTakenFromCaller(node) === true,
    callable: (node) => {
      if (context === null || dictionariesSpreadBy(node).length > 0) {
        return null;
      }
      return context.callable(node);
    },
    mutatedInNestedFunction: (root, name) => {
      let mutated = mutatedByRoot.get(root.id);
      if (mutated === undefined) {
        mutated = namesMutatedInNestedFunctions(root, reading);
        mutatedByRoot.set(root.id, mutated);
      }
      return mutated.has(name);
    },
    leavesArgumentsAlone: (call) => {
      const peeled = peelValue(call);
      return (
        callsBuiltinLeavingArgumentsAlone(peeled, originOf) ||
        context?.leavesArgumentsAlone?.(peeled) === true
      );
    },
    failsAt,
    catches: (raise, classes) => context?.catches?.(raise, classes) ?? "maybe",
    freeNamesOf,
    keyKindOf: (_key, { kind }) => (kind === "constant" ? kind : "string"),
    raisesOnMissingKey: true,
    holeNameOf: (node) =>
      environmentVariableOf(peelValue(node), originOf) ?? placeholderName(node),
    mayBeEnvironment: (node) => {
      const read = peelValue(node);
      const object = read.type === "subscript" ? field(read, "value") : null;
      return isEnvironment(object ?? read, originOf) ? () => true : null;
    },
    declaredValueOf: (node) => declaredValueOf(peelValue(node), writtenAs),
    truthiness: pythonTruthiness,
    constantText: pythonConstantText,
    rows,
  };
}

/** The name a hole takes for an expression nothing could read. */
export function placeholderName(node: PyNode): string {
  const peeled = peelValue(node);
  if (peeled.type === "identifier") {
    return peeled.text;
  }
  if (peeled.type === "attribute") {
    return field(peeled, "attribute")?.text ?? "param";
  }
  return "param";
}

/** Parentheses and `await` do not change what a value is. */
export function peelValue(node: PyNode): PyNode {
  const wraps =
    node.type === "parenthesized_expression" || node.type === "await";
  const inner = wraps ? children(node)[0] : undefined;
  return inner === undefined ? node : peelValue(inner);
}

function callsBuiltinLeavingArgumentsAlone(
  call: PyNode,
  originOf: (callee: PyNode) => Origin | null,
): boolean {
  const callee = call.type === "call" ? field(call, "function") : null;
  const origin = callee === null ? null : originOf(callee);
  return (
    origin?.module === "builtins" &&
    BUILTINS_LEAVING_ARGUMENTS_ALONE.has(origin.name)
  );
}

const OPAQUE = { kind: "opaque" } as const;

/** Build from a node's named fields, or fall back when the parse left one out. */
function fromFields<T>(
  node: PyNode,
  names: readonly string[],
  fallback: T,
  build: (...parts: PyNode[]) => T,
): T {
  const found = names.map((name) => field(node, name));
  if (found.some((part) => part === null)) {
    return fallback;
  }
  return build(...(found as PyNode[]));
}

function expressionOf(
  node: PyNode,
  originOf: (callee: PyNode) => Origin | null,
): Expression<PyNode> {
  const peeled = peelValue(node);
  const literal = LITERAL_TYPES[peeled.type];
  if (literal !== undefined) {
    return literal(peeled);
  }
  if (peeled.type === "string") {
    return stringExpression(peeled);
  }
  if (peeled.type === "concatenated_string") {
    return {
      kind: "template",
      parts: children(peeled).map((part) => ({ expression: part })),
    };
  }
  if (peeled.type === "identifier") {
    return { kind: "name", text: peeled.text };
  }
  if (peeled.type === "attribute") {
    return fromFields<Expression<PyNode>>(
      peeled,
      ["object", "attribute"],
      OPAQUE,
      (object, name) => ({
        kind: "member",
        object,
        name: name.text,
      }),
    );
  }
  if (peeled.type === "subscript") {
    const object = field(peeled, "value");
    const index = field(peeled, "subscript");
    if (object === null || index === null || index.type === "slice") {
      return { kind: "opaque" };
    }
    return { kind: "element", object, index };
  }
  if (
    peeled.type === "list" ||
    peeled.type === "tuple" ||
    peeled.type === "set" ||
    peeled.type === "expression_list"
  ) {
    return { kind: "array", items: children(peeled).map(elementOf) };
  }
  if (peeled.type === "dictionary") {
    return { kind: "record", fields: children(peeled).flatMap(fieldOf) };
  }
  if (peeled.type === "call") {
    return callExpression(peeled, originOf);
  }
  if (peeled.type === "binary_operator" || peeled.type === "boolean_operator") {
    return fromFields<Expression<PyNode>>(
      peeled,
      ["left", "operator", "right"],
      OPAQUE,
      (left, operator, right) => ({
        kind: "operator",
        operator: operator.text,
        operands: [left, right],
      }),
    );
  }
  if (peeled.type === "comparison_operator") {
    return comparisonExpression(peeled);
  }
  if (peeled.type === "not_operator") {
    return fromFields<Expression<PyNode>>(
      peeled,
      ["argument"],
      OPAQUE,
      (argument) => ({
        kind: "operator",
        operator: "not",
        operands: [argument],
      }),
    );
  }
  if (peeled.type === "conditional_expression") {
    const [whenTrue, condition, whenFalse] = children(peeled);
    if (
      whenTrue === undefined ||
      condition === undefined ||
      whenFalse === undefined
    ) {
      return { kind: "opaque" };
    }
    return { kind: "conditional", condition, whenTrue, whenFalse };
  }
  if (peeled.type === "lambda") {
    return { kind: "function", node: peeled };
  }
  return { kind: "opaque" };
}

/** A plain string is a literal; an f-string is a template over its interpolations. */
function stringExpression(node: PyNode): Expression<PyNode> {
  const plain = stringLiteralValue(node);
  if (plain !== null) {
    return { kind: "literal", value: plain };
  }
  const parts = children(node).flatMap((child): TemplatePart<PyNode>[] => {
    if (child.type === "string_content") {
      return [{ text: stringContentValue(child) }];
    }
    return child.type === "interpolation" ? interpolationParts(child) : [];
  });
  return { kind: "template", parts };
}

/** `{page}`, `{page:02d}` and `{name!r}`, and `{page=}`, which writes `page=` and then the value as `!r` does. */
function interpolationParts(node: PyNode): TemplatePart<PyNode>[] {
  const expression = field(node, "expression") ?? children(node)[0];
  if (expression === undefined) {
    return [];
  }
  const conversion = textOfPart(node, "type_conversion");
  const format = textOfPart(node, "format_specifier");
  const spec = conversion.slice(1) + format.slice(1);
  if (allChildren(node).some((child) => child.type === "=")) {
    const shown = node.text.length - "}".length - (conversion + format).length;
    return [
      { text: node.text.slice("{".length, shown) },
      { expression, written: writtenBy(spec === "" ? "r" : spec) },
    ];
  }
  return spec === ""
    ? [{ expression }]
    : [{ expression, written: writtenBy(spec) }];
}

function writtenBy(spec: string): (value: Value) => Value | null {
  return (value) => writtenIn(spec, value, pythonLetters);
}

function textOfPart(node: PyNode, type: string): string {
  return children(node).find((child) => child.type === type)?.text ?? "";
}

/** `a == b` lowers to the operator; a chain like `a < b < c` is left opaque. */
function comparisonExpression(node: PyNode): Expression<PyNode> {
  const operands = children(node);
  const operators = allChildren(node).filter((child) => !child.isNamed);
  const operator = operators[0];
  if (
    operands.length !== 2 ||
    operators.length !== 1 ||
    operator === undefined
  ) {
    return { kind: "opaque" };
  }
  return {
    kind: "operator",
    operator: operator.text,
    operands: [operands[0] as PyNode, operands[1] as PyNode],
  };
}

function callExpression(
  node: PyNode,
  originOf: (callee: PyNode) => Origin | null,
): Expression<PyNode> {
  return fromFields<Expression<PyNode>>(
    node,
    ["function", "arguments"],
    OPAQUE,
    (callee, argumentList) => {
      const peeledCallee = peelValue(callee);
      const listed = argumentList.type === "argument_list";
      const receiver = listed ? writtenReceiver(node) : null;
      const args = listed ? argumentsOf(argumentList, receiver) : [];
      const spreadsNames = dictionariesSpreadBy(node);
      const isMethod = peeledCallee.type === "attribute";
      return {
        kind: "call",
        callee: {
          receiver: isMethod ? field(peeledCallee, "object") : null,
          name: calleeName(peeledCallee),
          origin: () => originOf(peeledCallee),
        },
        args,
        constructs: false,
        ...(listed ? {} : { leavesOut: true as const }),
        ...(spreadsNames.length > 0
          ? { leavesOut: true as const, spreadsNames }
          : {}),
      };
    },
  );
}

function calleeName(callee: PyNode): string | null {
  if (callee.type === "identifier") {
    return callee.text;
  }
  if (callee.type === "attribute") {
    return field(callee, "attribute")?.text ?? null;
  }
  return null;
}

/**
 * The arguments of a call, but for the receiver when the call writes it.
 * A `**kwargs` splat could fill any parameter, so it is left out.
 */
function argumentsOf(
  argumentList: PyNode,
  receiver: PyNode | null,
): Element<PyNode>[] {
  return children(argumentList).flatMap((argument) => {
    if (argument.type === "dictionary_splat" || argument.id === receiver?.id) {
      return [];
    }
    if (argument.type === "keyword_argument") {
      const name = field(argument, "name");
      const value = field(argument, "value");
      return name === null || value === null
        ? []
        : [{ kind: "named", name: name.text, node: value }];
    }
    return [elementOf(argument)];
  });
}

/** Each `options` that a call passes as `**options`. */
function dictionariesSpreadBy(call: PyNode): PyNode[] {
  return children(field(call, "arguments")).flatMap((argument) =>
    argument.type === "dictionary_splat" ? children(argument) : [],
  );
}

function elementOf(node: PyNode): Element<PyNode> {
  if (node.type === "list_splat") {
    const inner = children(node)[0];
    return inner === undefined
      ? { kind: "value", node }
      : { kind: "spread", node: inner };
  }
  return { kind: "value", node };
}

function fieldOf(node: PyNode): Field<PyNode>[] {
  if (node.type === "dictionary_splat") {
    const inner = children(node)[0];
    return inner === undefined ? [] : [{ kind: "spread", node: inner }];
  }
  if (node.type !== "pair") {
    return [];
  }
  return fromFields(node, ["key", "value"], [], (key, value) => {
    const name = stringLiteralValue(key);
    return name === null
      ? [{ kind: "computed", name: key, value }]
      : [{ kind: "field", name, value, keyKind: "string" }];
  });
}

const STATEMENT_TYPES: Record<string, (node: PyNode) => Statement<PyNode>> = {
  expression_statement: expressionStatement,
  if_statement: ifStatement,
  elif_clause: ifStatement,
  for_statement: loopStatement,
  while_statement: loopStatement,
  return_statement: (node) => ({
    kind: "return",
    value: children(node)[0] ?? null,
  }),
  raise_statement: () => ({ kind: "throw" }),
  try_statement: (node) => ({
    kind: "try",
    steps: blockStatements(field(node, "body")),
    handlers: exceptClausesOf(node).map(handlerOf),
    otherwise: clausesOf(node, "else_clause"),
    cleanup: clausesOf(node, "finally_clause"),
  }),
  // The name an `except` gives its error, as the first step of its handler.
  as_pattern_target: (node) => ({
    kind: "declare",
    bindings: [{ name: node.text, value: null }],
  }),
  with_statement: (node) => ({
    kind: "block",
    body: blockStatements(field(node, "body")),
  }),
};

/** The statements of a `try`'s own `else` or `finally`. */
function clausesOf(node: PyNode, type: string): PyNode[] {
  return children(node).flatMap((clause) =>
    clause.type === type ? blockStatements(bodyOf(clause)) : [],
  );
}

function handlerOf(clause: PyNode): Handler<PyNode> {
  const { listed, target } = exceptParts(clause);
  return {
    takes:
      listed.length === 0
        ? { kind: "every" }
        : { kind: "classes", classes: listed },
    steps: [
      ...(target === null ? [] : [target]),
      ...blockStatements(bodyOf(clause)),
    ],
  };
}

function statementOf(node: PyNode): Statement<PyNode> {
  const lower = STATEMENT_TYPES[node.type];
  return lower === undefined ? { kind: "opaque" } : lower(node);
}

function expressionStatement(node: PyNode): Statement<PyNode> {
  const inner = children(node)[0];
  if (inner === undefined) {
    return { kind: "opaque" };
  }
  if (inner.type === "assignment") {
    return assignment(inner, null);
  }
  if (inner.type === "augmented_assignment") {
    const operator = field(inner, "operator");
    return assignment(
      inner,
      operator === null ? null : operator.text.slice(0, -1),
    );
  }
  return { kind: "expression", value: inner };
}

/** `a = b` is an assignment; `a, b = c` declares each name with nothing readable behind it. */
function assignment(node: PyNode, operator: string | null): Statement<PyNode> {
  return fromFields<Statement<PyNode>>(
    node,
    ["left", "right"],
    OPAQUE,
    (target, value) => {
      if (target.type === "pattern_list" || target.type === "tuple_pattern") {
        return {
          kind: "declare",
          bindings: namesTakenOut(target, value, []),
        };
      }
      return { kind: "assign", target, operator, value };
    },
  );
}

/** The targets of `method, (host, port) = args` that get one entry each. */
const COUNTED_TARGET_TYPES = new Set([
  "identifier",
  "tuple_pattern",
  "list_pattern",
]);

/**
 * The names in `method, (host, port) = args`. A starred name, and any
 * after it, gets an entry the source doesn't count, and a name in
 * `self.host` gets none.
 */
function namesTakenOut(
  pattern: PyNode,
  value: PyNode | null,
  before: readonly string[],
): Declaration<PyNode>[] {
  const parts = children(pattern);
  const starred = parts.findIndex((part) => part.type === "list_splat_pattern");
  return parts.flatMap((part, position) => {
    const isCounted =
      COUNTED_TARGET_TYPES.has(part.type) &&
      (starred === -1 || position < starred);
    const from = isCounted ? value : null;
    const takes = [...before, String(position)];
    return part.type === "identifier"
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

/** `if`/`elif`/`else`: the other arm is the next clause, lowered as a branch of its own. */
function ifStatement(node: PyNode): Statement<PyNode> {
  return fromFields<Statement<PyNode>>(
    node,
    ["condition", "consequence"],
    OPAQUE,
    (condition, consequence) => ({
      kind: "branch",
      condition,
      arms: [blockStatements(consequence), otherArm(node)],
    }),
  );
}

/** The clause after this one within the `if` statement, or nothing when it was the last. */
function otherArm(clause: PyNode): PyNode[] {
  const statement = clause.type === "if_statement" ? clause : clause.parent;
  const clauses = statement === null ? [] : children(statement);
  const next = clauses
    .slice(clauses.findIndex((child) => child.id === clause.id) + 1)
    .find(
      (child) => child.type === "elif_clause" || child.type === "else_clause",
    );
  if (next === undefined) {
    return [];
  }
  return next.type === "elif_clause"
    ? [next]
    : blockStatements(field(next, "body"));
}

function loopStatement(node: PyNode): Statement<PyNode> {
  return { kind: "loop", body: blockStatements(field(node, "body")) };
}

function blockStatements(block: PyNode | null): PyNode[] {
  return block === null ? [] : children(block);
}

/** Whether a node is the module, a function or a lambda, the roots the engine runs a body of. */
export function isRoot(node: PyNode): boolean {
  return ROOT_TYPES.has(node.type);
}

/** Whether a `try` with an `except` in the same function surrounds the statement. */
export function caughtInSameFunction(node: PyNode): boolean {
  return exceptsAround(node, isRoot).length > 0;
}

/**
 * The statements of a path between `parent` and `node`, its child: the
 * node itself in the module or in a block. The clauses of an `if` are
 * siblings in the tree, but each lowers to an arm of the `elif` before
 * it, so the path to one goes through every `elif` that comes earlier.
 */
function pathStepsTo(node: PyNode, parent: PyNode): PyNode[] {
  if (parent.type === "module" || parent.type === "block") {
    return [node];
  }
  return node.type === "elif_clause" || node.type === "else_clause"
    ? children(parent).filter(
        ({ type, startIndex }) =>
          type === "elif_clause" && startIndex <= node.startIndex,
      )
    : [];
}

function siteOf(node: PyNode): Site<PyNode> | null {
  const path: PyNode[] = [];
  let current = node;
  for (;;) {
    const parent = current.parent;
    if (parent === null) {
      return null;
    }
    path.unshift(...pathStepsTo(current, parent));
    if (isRoot(parent)) {
      return { root: parent, path };
    }
    current = parent;
  }
}

/**
 * A method's first parameter is its receiver, which no call passes at a
 * position, so it is left out and reads of it come out as holes.
 */
function functionOf(node: PyNode): FunctionShape<PyNode> | null {
  if (node.type === "module") {
    return { parameters: [], body: children(node) };
  }
  if (node.type === "lambda") {
    const body = field(node, "body");
    if (body === null) {
      return null;
    }
    return { parameters: parametersWithRest(node), body: { expression: body } };
  }
  if (node.type !== "function_definition") {
    return null;
  }
  return {
    parameters: parametersWithRest(node, takesReceiver(node) ? 1 : 0),
    body: blockStatements(field(node, "body")),
  };
}

function namesMutatedInNestedFunctions(
  root: PyNode,
  readingMethods: ReadonlySet<string>,
): Set<string> {
  const mutated = new Set<string>();
  const visit = (node: PyNode, nested: boolean): void => {
    const name = writtenNameOf(node, readingMethods);
    if (nested && name !== null) {
      mutated.add(name);
    }
    for (const child of children(node)) {
      visit(child, nested || isRoot(child));
    }
  };
  for (const child of children(root)) {
    visit(child, isRoot(child));
  }
  return mutated;
}

function writtenNameOf(
  node: PyNode,
  readingMethods: ReadonlySet<string>,
): string | null {
  if (node.type === "assignment" || node.type === "augmented_assignment") {
    const target = field(node, "left");
    return target?.type === "identifier" ? target.text : null;
  }
  if (node.type === "call") {
    const callee = field(node, "function");
    if (callee?.type !== "attribute") {
      return null;
    }
    const receiver = field(callee, "object");
    const method = field(callee, "attribute");
    if (
      receiver?.type === "identifier" &&
      method !== null &&
      !readingMethods.has(method.text)
    ) {
      return receiver.text;
    }
  }
  return null;
}

const DECLARING_PARENTS = new Set([
  "parameters",
  "default_parameter",
  "typed_parameter",
  "typed_default_parameter",
  "lambda_parameters",
  "pattern_list",
  "tuple_pattern",
  "for_statement",
]);

function freeNamesOf(fn: PyNode): readonly string[] {
  const declared = new Set<string>();
  const read = new Set<string>();
  const visit = (node: PyNode): void => {
    for (const child of children(node)) {
      if (child.type !== "identifier") {
        visit(child);
        continue;
      }
      if (
        node.type === "attribute" &&
        field(node, "attribute")?.id === child.id
      ) {
        continue;
      }
      if (
        node.type === "keyword_argument" &&
        field(node, "name")?.id === child.id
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
