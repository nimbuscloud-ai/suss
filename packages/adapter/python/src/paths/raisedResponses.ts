/**
 * The places a route body, or a function a route calls, ends the request
 * by raising.
 *
 * A pack lists the library callables that end a request with a status. A
 * `raise` of one of them, or a bare call to one written as a statement on
 * its own, becomes a throw terminal that the extractor reads as the
 * response the library sends. A callable the pack says raises does so
 * anywhere in an expression, and so does a project function that raises on
 * every path. Any other `raise` becomes a throw terminal with no status.
 *
 * The match goes through the file's own imports, so a project function
 * called `abort` is not mistaken for Flask's.
 */

import { absentReading, writtenReading } from "@suss/extractor";
import { factCallOps } from "@suss/recognize/ops";
import { settledConstantOf } from "@suss/values";

import { children, field, rangeOf, stringLiteralValue } from "../ast.js";
import {
  argumentFor,
  type FieldSource,
  fieldSource,
  ownInit,
  type Parameter,
  superInitCall,
} from "../constructions.js";
import {
  classesRaisedAgain,
  classRaisedAt,
  classRaisedBy,
  withStatusAttribute,
} from "../exceptionClasses.js";
import { factSourceOf } from "../factSource.js";
import {
  evaluatedValue,
  moduleOf,
  resolutionKeyOf,
  writtenNodeOf,
} from "../values/evaluator.js";
import { peelValue } from "../values/lowering.js";
import { originOf } from "../values/origin.js";
import { alwaysRaises } from "./callsThatRaise.js";
import { evaluatedBodyShape } from "./returnedShape.js";
import { callStatementOf, importedStatusCall } from "./statusCalls.js";

import type { Predicate, RaisedClass, TypeShape } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { RawTerminal, Reading } from "@suss/extractor";
import type {
  PyStatusCall,
  PyStatusOrder,
  PythonDiscoveryPattern,
} from "../pack.js";
import type { PyNode } from "../parser.js";
import type { ModuleBinding } from "../scope.js";

export interface RaisedResponse {
  /** What the path engine gives conditions to: a statement, or a call that raises inside an expression. */
  statement: PyNode;
  /** True when it is not a `raise`, so the reader of paths has to be told that it ends the unit. */
  thrownByCall: boolean;
  terminal: RawTerminal;
  /** The class it raises, where the run can place it. */
  raised?: RaisedClass;
  /** Set for a call of a project function that always raises, whose own summary says what. */
  raisedAtCalls?: true;
  /** Set for a call that returns when this is true, as `r.raise_for_status()` does for a status that passes. */
  unless?: Predicate;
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
 * place, which an exception handler may send a status for, and its calls
 * of a project function that always raises. Any other raise is left out.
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
      response.raisedAtCalls === true ||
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
      found.push(...raisedResponsesAt(child, options));
      walk(child);
    }
  };
  walk(body);
  return found;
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
  if (declared === undefined) {
    return raisedByProject(call, options);
  }
  return declared.raises === true
    ? {
        statement: call,
        thrownByCall: true,
        ...endingOf(call, callee, call, declared, options),
      }
    : null;
}

/** What a call of a project function that always raises ends with. Null for any other call, which is an ordinary step in the body. */
function raisedByProject(
  call: PyNode,
  options: RaisedResponseOptions,
): RaisedResponse | null {
  const statement = callStatementOf(call);
  return alwaysRaises(call, options.facts)
    ? {
        statement,
        thrownByCall: true,
        raisedAtCalls: true,
        terminal: {
          ...terminalOf(statement, call, null, undefined, options),
          exceptionType: null,
        },
      }
    : null;
}

/** What a statement ends with: once for each class a raise of a caught error may raise, or else one ending or none. */
function raisedResponsesAt(
  statement: PyNode,
  options: RaisedResponseOptions,
): RaisedResponse[] {
  const again = raisedAgainAt(statement, options);
  if (again !== null) {
    return again;
  }
  const response = raisedResponseOf(statement, options);
  return response === null ? [] : [response];
}

/** A raise of what an `except` caught, once for each class it may raise. Null for any other statement. */
function raisedAgainAt(
  statement: PyNode,
  options: RaisedResponseOptions,
): RaisedResponse[] | null {
  const raised =
    statement.type === "raise_statement"
      ? (ENDING_EXPRESSION.raise_statement?.(statement) ?? null)
      : null;
  const classes =
    raised === null ? null : classesRaisedAgain(raised, options.facts);
  if (raised === null || classes === null) {
    return null;
  }
  const terminal = terminalOf(statement, raised, null, undefined, options);
  return classes.map((one) => ({
    statement,
    thrownByCall: false,
    terminal: {
      ...terminal,
      exceptionType: one === null ? null : lastSegmentOf(one.exceptionType),
      ...(one?.mayBeSubclass === undefined
        ? {}
        : { mayBeSubclass: one.mayBeSubclass }),
    },
    ...(one === null ? {} : { raised: one }),
  }));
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
  if (declared === undefined && thrownByCall) {
    return raisedByProject(expression, options);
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
 * declares, such as FastAPI's `HTTPException`: the status the raise's
 * arguments come to once each `__init__` on the way hands them on to the
 * declared class. The class raised is the project's own, so a handler
 * registered for it matches.
 */
function subclassedEnding(
  statement: PyNode,
  callee: PyNode,
  call: PyNode | null,
  options: RaisedResponseOptions,
): Pick<RaisedResponse, "terminal" | "raised"> | null {
  const definition = writtenNodeOf(callee, options.facts);
  const way =
    definition?.type === "class_definition"
      ? wayToDeclared(definition, options)
      : null;
  if (definition === null || way === null) {
    return null;
  }
  const status = writtenStatusOf(definition, call, way.declared, options);
  const placed = classRaisedAt(call ?? callee, options.facts);
  const raised =
    placed === null
      ? null
      : withStatusAttribute(placed, literalStatusOf(status), options.facts);
  return {
    terminal: {
      ...terminalOf(statement, callee, null, undefined, options),
      statusCode: status,
      producesResponse: true,
      message: subclassMessageOf(definition, call, options),
    },
    ...(raised === null ? {} : { raised }),
  };
}

/**
 * The status a construction of a project subclass passes to the declared
 * class, read where it is written: the raise's own argument, a parameter's
 * default it left out, or a value an `__init__` on the way passes.
 */
function writtenStatusOf(
  definition: PyNode,
  call: PyNode | null,
  declared: PyStatusCall,
  options: RaisedResponseOptions,
): RawTerminal["statusCode"] {
  const source = fieldSource(definition, {
    name: declared.statusKeyword ?? null,
    baseOf: (cls) => constructedBaseOf(cls, options),
  });
  const written =
    source === null
      ? spreadHandedOn(definition, options)
      : writtenNodeOfSource(source, call);
  if (written === null) {
    return statusOf(declared, null, options);
  }
  const value = statusNumberOf(written, {
    ...options,
    module: moduleOf(written),
  });
  return value === null
    ? { type: "dynamic", sourceText: written.text }
    : { type: "literal", value };
}

/** The `*args` or `**kwargs` the class's constructor hands on, which may pass the status. */
function spreadHandedOn(
  definition: PyNode,
  options: RaisedResponseOptions,
): PyNode | null {
  const init = nearestInit(definition, options);
  const handedOn = init === null ? null : superInitCall(init);
  return handedOn === null ? null : spreadIn(handedOn);
}

function writtenNodeOfSource(
  source: FieldSource,
  call: PyNode | null,
): PyNode | null {
  if ("fixed" in source) {
    return source.fixed;
  }
  return (
    (call === null ? null : argumentOrSpread(call, source)) ??
    source.default ??
    null
  );
}

/** The first literal message the nearest `super().__init__` on the way passes, else the raise's own. */
function subclassMessageOf(
  definition: PyNode,
  call: PyNode | null,
  options: RaisedResponseOptions,
): string | null {
  const init = nearestInit(definition, options);
  const handedOn = init === null ? null : superInitCall(init);
  const passed = handedOn === null ? null : writtenMessageOf(handedOn);
  return passed ?? (call === null ? null : writtenMessageOf(call));
}

/** The `__init__` a construction of the class runs: its own, else the nearest one on the way to the declared class. */
function nearestInit(
  definition: PyNode,
  options: RaisedResponseOptions,
): PyNode | null {
  const seen = new Set<number>();
  let current: PyNode | null = definition;
  while (current !== null && !seen.has(current.id)) {
    seen.add(current.id);
    const init = ownInit(current);
    if (init !== null) {
      return init;
    }
    const base = constructedBaseOf(current, options);
    current = base !== null && "cls" in base ? base.cls : null;
  }
  return null;
}

/**
 * The base a class's constructor hands on to, on the way to a class the
 * pack declares: the declared class itself, which takes the status where
 * the pack says, or the first project class whose own bases lead there.
 */
function constructedBaseOf(
  cls: PyNode,
  options: RaisedResponseOptions,
): { cls: PyNode } | { source: FieldSource } | null {
  const way = wayToDeclared(cls, options);
  if (way === null) {
    return null;
  }

  return way.through === null
    ? { source: statusParameterOf(way.declared) }
    : { cls: way.through };
}

/**
 * The class a pack declares that a project class inherits from, and the
 * project class on the way to it that the class lists as its base. That
 * is null when the class subclasses the declared class directly.
 */
function wayToDeclared(
  cls: PyNode,
  options: RaisedResponseOptions,
  seen: Set<number> = new Set(),
): { declared: PyStatusCall; through: PyNode | null } | null {
  seen.add(cls.id);
  for (const base of children(field(cls, "superclasses"))) {
    const declared = declaredCallFor(base, {
      ...options,
      module: moduleOf(base),
    });
    if (declared !== undefined) {
      return { declared, through: null };
    }

    const above = writtenNodeOf(base, options.facts);
    if (above?.type !== "class_definition" || seen.has(above.id)) {
      continue;
    }

    const found = wayToDeclared(above, options, seen);
    if (found !== null) {
      return { declared: found.declared, through: above };
    }
  }
  return null;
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

/** A library response, and the project class it is an instance of when that subclasses the library's. */
interface BuiltResponse extends ResponseCall {
  subclass: PyNode | null;
}

/**
 * The call that builds the library response a returned value is, built in
 * place or through a name or a project call. Null when the value is no
 * response the pack declares.
 */
function returnedResponseCall(
  returned: PyNode | null,
  options: RaisedResponseOptions,
): BuiltResponse | null {
  if (returned === null || options.calls.length === 0) {
    return null;
  }
  const value = peelValue(returned);
  const elsewhere = buildsElsewhere(value, options)
    ? writtenNodeOf(value, options.facts)
    : null;
  const built = elsewhere ?? value;
  if (built.type !== "call") {
    return null;
  }

  const inItsFile = { ...options, module: moduleOf(built) };
  const callee = calleeOf(built, built);
  const declared = declaredCallFor(callee, inItsFile);
  if (declared !== undefined) {
    return { call: built, declared, options: inItsFile, subclass: null };
  }
  const definition = writtenNodeOf(callee, options.facts);
  const way =
    definition?.type === "class_definition"
      ? wayToDeclared(definition, inItsFile)
      : null;
  return way === null
    ? null
    : {
        call: built,
        declared: way.declared,
        options: inItsFile,
        subclass: definition,
      };
}

/** The argument a returned library response object takes its status from, as written. */
export function returnedResponseStatusArgument(
  statement: PyNode,
  options: RaisedResponseOptions,
): PyNode | null {
  const response = returnedResponseCall(statement.namedChild(0), options);
  if (response === null || response.subclass !== null) {
    return null;
  }
  const { call, declared } = response;
  const parameter = statusParameterAt(call, declared, response.options);
  return parameter === null ? null : argumentFor(call, parameter);
}

/** Whether a `return` sends one of the library's own response objects, built in place or before it. */
export function returnsLibraryResponse(
  statement: PyNode,
  options: RaisedResponseOptions,
): boolean {
  return returnedResponseCall(statement.namedChild(0), options) !== null;
}

/**
 * The variable a `return` gives back when a library response was built
 * into it earlier, `resp` in `resp = make_response(body)` and `return resp`.
 */
export function returnedResponseName(
  statement: PyNode,
  options: RaisedResponseOptions,
): string | null {
  const returned = statement.namedChild(0);
  return returned?.type === "identifier" &&
    returnedResponseCall(returned, options) !== null
    ? returned.text
    : null;
}

export interface ReturnedResponseStatus {
  statusCode: NonNullable<RawTerminal["statusCode"]>;
  /** Why the library may send another status. */
  doubt?: string;
}

/** The status a returned value states by being one of the library's own response objects. */
export function returnedResponseStatus(
  returned: PyNode,
  options: RaisedResponseOptions,
): ReturnedResponseStatus | null {
  const response = returnedResponseCall(returned, options);
  if (response === null) {
    return null;
  }
  const { call, declared, subclass } = response;
  const statusCode =
    subclass === null
      ? statusOf(declared, call, response.options)
      : writtenStatusOf(subclass, call, declared, response.options);
  const doubt =
    subclass === null
      ? orderDoubtOf(call, declared, response.options)
      : undefined;
  return statusCode === null
    ? null
    : { statusCode, ...(doubt === undefined ? {} : { doubt }) };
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
  const response = returnedResponseCall(statement.namedChild(0), options);
  if (response === null) {
    return null;
  }
  const { call, declared, subclass } = response;
  // A project subclass may put what it is given inside a body of its own.
  const written =
    subclass === null
      ? argumentFor(call, {
          ...(declared.bodyArgument === undefined
            ? {}
            : { index: declared.bodyArgument }),
          ...(declared.bodyKeyword === undefined
            ? {}
            : { name: declared.bodyKeyword }),
        })
      : null;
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

/**
 * The pattern this callee matches, read through what the file imported
 * the name from, or through what built the object a method is called on.
 */
function declaredCallFor(
  callee: PyNode,
  options: RaisedResponseOptions,
): PyStatusCall | undefined {
  return (
    importedStatusCall(callee, options.calls, options.module) ??
    declaredMethodFor(callee, options)
  );
}

function declaredMethodFor(
  callee: PyNode,
  options: RaisedResponseOptions,
): PyStatusCall | undefined {
  const method =
    callee.type === "attribute" ? field(callee, "attribute")?.text : undefined;
  const named = options.calls.filter(
    (call) => call.on !== undefined && call.callee === method,
  );
  const { facts } = options;
  const call = callee.parent;
  if (named.length === 0 || facts === undefined || call?.type !== "call") {
    return undefined;
  }
  const key = resolutionKeyOf(call, facts);
  const ops = key === null ? null : factCallOps(key, factSourceOf(facts));
  return named.find(
    ({ on }) => on !== undefined && ops?.receiverIsFrom(on) === true,
  );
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
  const status = literalStatusOf(terminal.statusCode);
  return {
    terminal,
    raised: withStatusAttribute(
      classRaisedBy(declared, status, options.facts),
      status,
      options.facts,
    ),
  };
}

function literalStatusOf(statusCode: RawTerminal["statusCode"]): number | null {
  return statusCode?.type === "literal" ? statusCode.value : null;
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
  const parameter =
    call === null
      ? statusParameterOf(declared)
      : statusParameterAt(call, declared, options);
  if (parameter === null) {
    return { type: "dynamic", sourceText: call?.text ?? "" };
  }

  const written = call === null ? null : argumentOrSpread(call, parameter);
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

/**
 * Where this call takes its status. Null when the callee takes more than
 * one order, the call may be in several, and they disagree about the
 * status.
 */
function statusParameterAt(
  call: PyNode,
  declared: PyStatusCall,
  options: RaisedResponseOptions,
): Parameter | null {
  const parameter = statusParameterOf(declared);
  if (
    declared.statusOrders === undefined ||
    argumentFor(call, parameter) !== null
  ) {
    return parameter;
  }
  const orders = ordersOf(call, declared.statusOrders, options);
  const [only] = orders;
  if (orders.length === 1 && only !== undefined) {
    return { ...parameter, index: only.status };
  }
  return orders.some(
    ({ status }) => argumentFor(call, { index: status }) !== null,
  )
    ? null
    : parameter;
}

/** The pack's reason to doubt a status, when the call gives it by position to a callee that takes several orders. */
function orderDoubtOf(
  call: PyNode,
  declared: PyStatusCall,
  options: RaisedResponseOptions,
): string | undefined {
  const { statusOrders, statusOrderDoubt } = declared;
  if (statusOrders === undefined || statusOrderDoubt === undefined) {
    return undefined;
  }
  const index = statusParameterAt(call, declared, options)?.index;
  return index !== undefined && argumentFor(call, { index }) !== null
    ? statusOrderDoubt
    : undefined;
}

/** The orders a call's arguments may be written in, by what suss can tell about each one. */
function ordersOf(
  call: PyNode,
  orders: readonly PyStatusOrder[],
  options: RaisedResponseOptions,
): readonly PyStatusOrder[] {
  const kindAt = (index: number) => {
    const written = argumentFor(call, { index });
    return written === null
      ? null
      : evaluatedValue(written, options.facts).kind;
  };
  const sure = orders.find(({ text }) => kindAt(text) === "string");
  if (sure !== undefined) {
    return [sure];
  }
  return orders.filter(({ text, status }) => {
    const given = kindAt(status);
    return (
      kindAt(text) === "hole" &&
      (given === null || given === "hole" || given === "constant")
    );
  });
}

function argumentsOf(call: PyNode): PyNode[] {
  return children(field(call, "arguments"));
}

function statusParameterOf({
  statusArgument,
  statusKeyword,
}: PyStatusCall): Parameter {
  return {
    ...(statusArgument === undefined ? {} : { index: statusArgument }),
    ...(statusKeyword === undefined ? {} : { name: statusKeyword }),
  };
}

/** The argument a call passes at a parameter, or else the `*args` or `**kwargs` that may pass one there. */
function argumentOrSpread(call: PyNode, parameter: Parameter): PyNode | null {
  return argumentFor(call, parameter) ?? spreadIn(call);
}

const SPREADS = new Set(["list_splat", "dictionary_splat"]);

function spreadIn(call: PyNode): PyNode | null {
  return argumentsOf(call).find((arg) => SPREADS.has(arg.type)) ?? null;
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
