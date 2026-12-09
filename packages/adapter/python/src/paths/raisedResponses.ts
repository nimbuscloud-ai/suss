/**
 * The places a route body, or a function a route calls, ends the request
 * by raising.
 *
 * A pack lists the library callables that end a request with a status. A
 * `raise` of one of them, or a bare call to one written as a statement on
 * its own, becomes a throw terminal that the extractor reads as the
 * response the library sends. A callable the pack says raises does so
 * anywhere in an expression. Any other `raise` becomes a throw terminal
 * with no status, so the outcome is still reported and no status is
 * claimed for it.
 *
 * The match goes through the file's own imports, so a project function
 * called `abort` is not mistaken for Flask's.
 */

import { absentReading, writtenReading } from "@suss/extractor";
import { settledConstantOf } from "@suss/values";

import { children, field, rangeOf, stringLiteralValue } from "../ast.js";
import { classRaisedAt, classRaisedBy } from "../exceptionClasses.js";
import {
  evaluatedValue,
  moduleOf,
  writtenNodeOf,
} from "../values/evaluator.js";
import { originOf } from "../values/origin.js";
import { evaluatedBodyShape } from "./returnedShape.js";

import type { RaisedClass, TypeShape } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { RawTerminal, Reading } from "@suss/extractor";
import type { PyStatusCall, PythonDiscoveryPattern } from "../pack.js";
import type { PyNode } from "../parser.js";
import type { ModuleBinding } from "../scope.js";

export interface RaisedResponse {
  /** What the path engine gives conditions to: a statement, or a call that raises inside an expression. */
  statement: PyNode;
  /** True when it is not a `raise`, so the lowering has to be told that it ends the unit. */
  thrownByCall: boolean;
  terminal: RawTerminal;
  /** The class it raises, where the run can place it. */
  raised?: RaisedClass;
}

export interface RaisedResponseOptions {
  readonly calls: readonly PyStatusCall[];
  readonly module: ModuleBinding;
  readonly facts: Database | undefined;
  /** The library's status constants, from the pattern's `statusCodeConstants`. */
  readonly constants?: Readonly<Record<string, number>>;
}

/**
 * The number a status argument comes to: what the evaluator settles it
 * to, or else the library constant it is imported as. Null for anything
 * else.
 */
export function statusNumberOf(
  node: PyNode,
  options: Pick<RaisedResponseOptions, "module" | "facts" | "constants">,
): number | null {
  const value = settledConstantOf(evaluatedValue(node, options.facts));
  if (typeof value === "number") {
    return value;
  }
  const origin = originOf(node, options.module);
  return origin === null
    ? null
    : (options.constants?.[`${origin.module}.${origin.name}`] ?? null);
}

/** A body written in one of these belongs to the function it declares. */
const NESTED_DEFINITION_TYPES = new Set(["function_definition", "lambda"]);

/**
 * Every raise this function's own body writes, plus every statement that
 * is a bare call to something the pack declared, in source order. Empty
 * when the pack declares no status calls.
 */
export function raisedResponses(
  body: PyNode | null,
  options: RaisedResponseOptions,
): RaisedResponse[] {
  if (options.calls.length === 0) {
    return [];
  }
  return raisesIn(body, options);
}

/** The status calls every pack in the run declares, with the constants a status may be written as. */
export interface StatusCallsOfRun {
  readonly calls: readonly PyStatusCall[];
  readonly constants: Readonly<Record<string, number>>;
}

export function statusCallsOfRun(
  patterns: readonly PythonDiscoveryPattern[],
): StatusCallsOfRun {
  return {
    calls: patterns.flatMap((pattern) => pattern.responseStatusCalls ?? []),
    constants: Object.assign(
      {},
      ...patterns.map((pattern) => pattern.statusCodeConstants ?? {}),
    ),
  };
}

/**
 * The raises in a function no pack discovered that end the request with
 * a status some pack in the run declares, or raise a class the run can
 * place, which an exception handler may send a status for. Any other
 * raise is left out.
 */
export function declaredRaisesIn(
  body: PyNode | null,
  module: ModuleBinding,
  facts: Database | undefined,
  run: StatusCallsOfRun,
): RaisedResponse[] {
  return raisedResponses(body, {
    calls: run.calls,
    module,
    facts,
    constants: run.constants,
  }).filter(
    (response) =>
      response.terminal.producesResponse === true ||
      response.raised?.exceptionAncestors !== undefined,
  );
}

/**
 * The same, with every raise kept when the pack declares no status calls.
 * A client caller that raises on a failed response ends there the same
 * way a route does, with no status claimed.
 */
export function raisesIn(
  body: PyNode | null,
  options: RaisedResponseOptions,
): RaisedResponse[] {
  if (body === null) {
    return [];
  }

  const found: RaisedResponse[] = [];
  const walk = (node: PyNode): void => {
    for (const child of children(node)) {
      if (child === null || NESTED_DEFINITION_TYPES.has(child.type)) {
        continue;
      }
      const response = raisedResponseOf(child, options);
      if (response !== null) {
        found.push(response);
      }
      walk(child);
    }
  };
  walk(body);
  return found;
}

/** What a path ends at when it ends at this call: the statement that is only the call, or else the call itself. */
export function callStatementOf(call: PyNode): PyNode {
  const parent = call.parent;
  return parent?.type === "expression_statement" &&
    parent.namedChildren.length === 1
    ? parent
    : call;
}

/** The expression a node ends the request with, per kind of node. */
const ENDING_EXPRESSION: Record<string, (node: PyNode) => PyNode | null> = {
  raise_statement: (node) => node.namedChild(0) ?? null,
  expression_statement: (node) => {
    const only = node.namedChild(0);
    return only?.type === "call" ? only : null;
  },
};

/** A call that raises wherever it is written, in an expression that does more than call it. */
function raisedInsideExpression(
  call: PyNode,
  options: RaisedResponseOptions,
): RaisedResponse | null {
  const parent = call.parent;
  if (parent?.type === "raise_statement" || callStatementOf(call) !== call) {
    return null;
  }
  const callee = calleeOf(call, call);
  const declared = declaredCallFor(callee, options);
  return declared?.raises === true
    ? {
        statement: call,
        thrownByCall: true,
        ...endingOf(call, callee, call, declared, options),
      }
    : null;
}

function raisedResponseOf(
  statement: PyNode,
  options: RaisedResponseOptions,
): RaisedResponse | null {
  if (statement.type === "call") {
    return raisedInsideExpression(statement, options);
  }
  const expression = ENDING_EXPRESSION[statement.type]?.(statement) ?? null;
  if (expression === null) {
    return null;
  }

  const thrownByCall = statement.type !== "raise_statement";
  const prebuilt = thrownByCall ? null : prebuiltCallOf(expression, options);
  if (prebuilt !== null) {
    return {
      statement,
      thrownByCall,
      ...endingOf(
        statement,
        calleeOf(prebuilt.call, prebuilt.call),
        prebuilt.call,
        prebuilt.declared,
        prebuilt.options,
      ),
    };
  }
  const call = expression.type === "call" ? expression : null;
  const callee = calleeOf(expression, call);
  const declared = declaredCallFor(callee, options);
  const subclassed =
    declared === undefined && !thrownByCall
      ? subclassedEnding(statement, callee, call, options)
      : null;
  if (subclassed !== null) {
    return { statement, thrownByCall, ...subclassed };
  }
  // A bare call ends the request only when the pack declares it does.
  // Any other bare call is an ordinary step in the body.
  if (declared === undefined && thrownByCall) {
    return null;
  }

  return {
    statement,
    thrownByCall,
    ...endingOf(statement, callee, call, declared, options),
  };
}

/**
 * `raise CredentialsError` where the name was assigned `HTTPException(401)`
 * once, at the top of some module, or `raise gone()` where the project
 * function returns `HTTPException(410)`: the call that built it, read in
 * the scope of the file it is written in. Null for anything else.
 */
function prebuiltCallOf(
  expression: PyNode,
  options: RaisedResponseOptions,
): ResponseCall | null {
  if (!buildsElsewhere(expression, options)) {
    return null;
  }
  const written = writtenNodeOf(expression, options.facts);
  if (written === null || written.type !== "call") {
    return null;
  }
  const inItsFile = { ...options, module: moduleOf(written) };
  const declared = declaredCallFor(calleeOf(written, written), inItsFile);
  return declared === undefined
    ? null
    : { call: written, declared, options: inItsFile };
}

/**
 * `raise Gone()` where the project's `Gone` subclasses a class the pack
 * declares, such as FastAPI's `HTTPException`: the status the nearest
 * `__init__` on the way passes to `super().__init__`, or the raise's own
 * argument when no class on the way defines one. The class raised is the
 * project's own, so a handler registered for it matches.
 */
function subclassedEnding(
  statement: PyNode,
  callee: PyNode,
  call: PyNode | null,
  options: RaisedResponseOptions,
): Pick<RaisedResponse, "terminal" | "raised"> | null {
  const definition = writtenNodeOf(callee, options.facts);
  const found =
    definition?.type === "class_definition"
      ? declaredBaseOf(definition, options, new Set())
      : null;
  if (found === null) {
    return null;
  }
  const statusCall = found.init === null ? call : superInitCallIn(found.init);
  const inItsFile =
    statusCall === null
      ? options
      : { ...options, module: moduleOf(statusCall) };
  const terminal = terminalOf(
    statement,
    callee,
    statusCall,
    found.declared,
    inItsFile,
  );
  const raised = classRaisedAt(call ?? callee, options.facts);
  return {
    terminal: {
      ...terminal,
      exceptionType: lastSegmentOf(callee.text),
      message:
        terminal.message ?? (call === null ? null : writtenMessageOf(call)),
    },
    ...(raised === null ? {} : { raised }),
  };
}

/** The class a pack declares that a project class inherits from, and the nearest `__init__` on the way to it. */
function declaredBaseOf(
  definition: PyNode,
  options: RaisedResponseOptions,
  seen: Set<number>,
): { declared: PyStatusCall; init: PyNode | null } | null {
  seen.add(definition.id);
  const init = initOf(definition);
  for (const base of children(field(definition, "superclasses"))) {
    const declared = declaredCallFor(base, {
      ...options,
      module: moduleOf(base),
    });
    if (declared !== undefined) {
      return { declared, init };
    }

    const above = writtenNodeOf(base, options.facts);
    const found =
      above?.type === "class_definition" && !seen.has(above.id)
        ? declaredBaseOf(above, options, seen)
        : null;
    if (found !== null) {
      return { declared: found.declared, init: init ?? found.init };
    }
  }
  return null;
}

/** The `__init__` a class body defines. */
function initOf(definition: PyNode): PyNode | null {
  for (const member of children(field(definition, "body"))) {
    const func =
      member.type === "decorated_definition"
        ? field(member, "definition")
        : member;
    if (
      func?.type === "function_definition" &&
      field(func, "name")?.text === "__init__"
    ) {
      return func;
    }
  }
  return null;
}

/** `super().__init__(...)` in a constructor's body, outside any function written inside it. */
function superInitCallIn(init: PyNode): PyNode | null {
  const visit = (node: PyNode): PyNode | null => {
    for (const child of children(node)) {
      if (NESTED_DEFINITION_TYPES.has(child.type)) {
        continue;
      }
      if (isSuperInit(child)) {
        return child;
      }
      const inner = visit(child);
      if (inner !== null) {
        return inner;
      }
    }
    return null;
  };
  return visit(field(init, "body") ?? init);
}

function isSuperInit(node: PyNode): boolean {
  const callee = node.type === "call" ? field(node, "function") : null;
  const receiver =
    callee?.type === "attribute" ? field(callee, "object") : null;
  return (
    callee?.type === "attribute" &&
    field(callee, "attribute")?.text === "__init__" &&
    receiver?.type === "call" &&
    field(receiver, "function")?.text === "super"
  );
}

/** A name, or a call to something the pack does not declare, whose value was built somewhere else. */
function buildsElsewhere(
  expression: PyNode,
  options: RaisedResponseOptions,
): boolean {
  if (expression.type === "identifier" || expression.type === "attribute") {
    return true;
  }
  return (
    expression.type === "call" &&
    declaredCallFor(calleeOf(expression, expression), options) === undefined
  );
}

interface ResponseCall {
  call: PyNode;
  declared: PyStatusCall;
  /** The options for the file the call is written in. */
  options: RaisedResponseOptions;
}

/**
 * The call that builds the library response a `return` sends, built in
 * place or through a name or a project call. Null when the return sends
 * no response the pack declares.
 */
function returnedResponseCall(
  statement: PyNode,
  options: RaisedResponseOptions,
): ResponseCall | null {
  const returned = statement.namedChild(0);
  if (
    options.calls.length === 0 ||
    returned === undefined ||
    returned === null
  ) {
    return null;
  }
  const prebuilt = prebuiltCallOf(returned, options);
  if (prebuilt !== null) {
    return prebuilt;
  }
  const callee = returned.type === "call" ? field(returned, "function") : null;
  if (callee === null) {
    return null;
  }
  const declared = declaredCallFor(callee, options);
  return declared === undefined ? null : { call: returned, declared, options };
}

/** The status a `return` states by returning one of the library's own response objects. */
export function returnedResponseStatus(
  statement: PyNode,
  options: RaisedResponseOptions,
): RawTerminal["statusCode"] | null {
  const response = returnedResponseCall(statement, options);
  return response === null
    ? null
    : statusOf(response.declared, response.call, response.options);
}

/**
 * The body a `return` sends by returning one of the library's own
 * response objects: the shape of the value the pack says the library
 * sends as JSON. Absent when the response has no such value or the value
 * doesn't settle, and null when the return sends no library response.
 */
export function returnedResponseBody(
  statement: PyNode,
  options: RaisedResponseOptions,
): Reading<TypeShape> | null {
  const response = returnedResponseCall(statement, options);
  if (response === null) {
    return null;
  }
  const { call, declared } = response;
  const written = argumentOf(call, declared.bodyKeyword, declared.bodyArgument);
  if (written === null) {
    return absentReading;
  }
  const shape = evaluatedBodyShape(written, response.options.facts);
  return shape === null
    ? absentReading
    : writtenReading(shape, rangeOf(written));
}

/** The name being called, which for a class written without parentheses is the class itself. */
function calleeOf(expression: PyNode, call: PyNode | null): PyNode {
  return call === null ? expression : (field(call, "function") ?? expression);
}

/** The pattern this callee matches, read through what the file imported the name from. */
function declaredCallFor(
  callee: PyNode,
  options: RaisedResponseOptions,
): PyStatusCall | undefined {
  const origin = originOf(callee, options.module);
  if (origin === null) {
    return undefined;
  }

  const qualified = `${origin.module}.${origin.name}`;
  return options.calls.find((call) => call.callee === qualified);
}

/** The throw a statement ends with, and the class it raises where the run can place it. */
function endingOf(
  statement: PyNode,
  callee: PyNode,
  call: PyNode | null,
  declared: PyStatusCall | undefined,
  options: RaisedResponseOptions,
): Pick<RaisedResponse, "terminal" | "raised"> {
  const terminal = terminalOf(statement, callee, call, declared, options);
  if (declared === undefined) {
    const raised = classRaisedAt(call ?? callee, options.facts);
    return raised === null ? { terminal } : { terminal, raised };
  }
  const { statusCode } = terminal;
  const status = statusCode?.type === "literal" ? statusCode.value : null;
  return { terminal, raised: classRaisedBy(declared, status, options.facts) };
}

function terminalOf(
  statement: PyNode,
  callee: PyNode,
  call: PyNode | null,
  declared: PyStatusCall | undefined,
  options: RaisedResponseOptions,
): RawTerminal {
  return {
    kind: "throw",
    statusCode:
      declared === undefined ? null : statusOf(declared, call, options),
    body: null,
    exceptionType: lastSegmentOf(declared?.callee ?? callee.text),
    message: call === null ? null : writtenMessageOf(call),
    ...(declared === undefined ? {} : { producesResponse: true }),
    component: null,
    renderTree: null,
    delegateTarget: null,
    emitEvent: null,
    location: rangeOf(statement),
  };
}

function lastSegmentOf(dotted: string): string | null {
  const segment = dotted.split(".").pop();
  return segment === undefined || segment === "" ? null : segment;
}

/**
 * The status the call ends the request with. An argument that does not
 * evaluate to a number is reported as its source text, so the summary
 * records that a status was set without claiming one the app may not send.
 */
function statusOf(
  declared: PyStatusCall,
  call: PyNode | null,
  options: RaisedResponseOptions,
): RawTerminal["statusCode"] {
  const written =
    call === null
      ? null
      : argumentOf(call, declared.statusKeyword, declared.statusArgument);
  if (written === null) {
    return declared.defaultStatusCode === undefined
      ? null
      : { type: "literal", value: declared.defaultStatusCode };
  }

  const value = statusNumberOf(written, options);
  return value === null
    ? { type: "dynamic", sourceText: written.text }
    : { type: "literal", value };
}

function argumentsOf(call: PyNode): PyNode[] {
  return children(field(call, "arguments"));
}

/** The argument a call passes under `keyword`, or else at `position` among its positional ones. */
function argumentOf(
  call: PyNode,
  keyword: string | undefined,
  position: number | undefined,
): PyNode | null {
  const args = argumentsOf(call);
  const keyed = args.find(
    (arg) =>
      keyword !== undefined &&
      arg.type === "keyword_argument" &&
      field(arg, "name")?.text === keyword,
  );
  if (keyed !== undefined) {
    return field(keyed, "value");
  }

  if (position === undefined) {
    return null;
  }
  const positional = args.filter((arg) => arg.type !== "keyword_argument");
  return positional[position] ?? null;
}

/**
 * The first string literal the call was given, wherever it was written.
 * Each library takes its message in a different argument, and the first
 * literal finds it in all of them without a pack declaring where.
 */
function writtenMessageOf(call: PyNode): string | null {
  for (const arg of argumentsOf(call)) {
    const value = arg.type === "keyword_argument" ? field(arg, "value") : arg;
    const literal = value === null ? null : stringLiteralValue(value);
    if (literal !== null) {
      return literal;
    }
  }
  return null;
}
