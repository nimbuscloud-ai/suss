/**
 * Go statements as the value engine's statement kinds. Several Go forms
 * are more than one engine statement, so the lowering makes up nodes for
 * the parts: an `if`, `switch` or `for` with an initializer is a block
 * of the initializer and the statement after it, and several names on
 * the left of `=` or `:=` each take their value in a statement of their
 * own. The package's DESIGN.md says how each form is read.
 */

import {
  BLANK,
  declaresWithColon,
  enclosingFunction,
  specsOf,
} from "../facts/names.js";
import { deferredCallsOf, recoveringDeferOf } from "../paths/deferred.js";
import { endingCallKind } from "../paths/exits.js";
import {
  jumpTargetOf,
  labeledStatementOf,
  statementsOf,
} from "../paths/syntax.js";
import {
  bindingNameOf,
  localDeclarationFor,
  outsideNameOf,
} from "./bindings.js";
import { isCommaOk, namedResultsOf, specValueOf } from "./expressions.js";
import { builtGivenFromArm } from "./givenBack.js";
import { addressesHandedOn, pointeeOf, readAfterCalls } from "./handedOn.js";
import { derived, isDerived, namedOf, tempName } from "./nodes.js";
import {
  caseValuesOf,
  clausesOf,
  defaultOf,
  tagOf,
  testedCasesOf,
} from "./switches.js";

import type { Declaration, Statement } from "@suss/values";
import type { GoFileNames } from "../facts/names.js";
import type { GoNode } from "../parser.js";
import type { CalledFunction } from "../paths/deferred.js";
import type { ReadContext } from "./expressions.js";
import type { DerivedKind, GoValueNode } from "./nodes.js";

export interface StatementContext extends ReadContext {
  /** The project function a call runs, or null when nobody can tell. */
  readonly calledFunction: (call: GoNode) => GoNode | null;
}

type Lowered = Statement<GoValueNode>;

const OPAQUE: Lowered = { kind: "opaque" };
const NO_OP: Lowered = { kind: "block", body: [] };
const THROW: Lowered = { kind: "throw" };

/** The name a local identifier is bound under, whether it declares, writes or reads it. */
export function boundNameOf(identifier: GoNode): string {
  const local = localDeclarationFor(identifier);
  return local === null ? outsideNameOf(identifier) : bindingNameOf(local.name);
}

function isBlank(node: GoNode): boolean {
  return node.type === "identifier" && node.text === BLANK;
}

function leftsOf(statement: GoNode): GoNode[] {
  return namedOf(statement.childForFieldName("left"));
}

function rightsOf(statement: GoNode): GoNode[] {
  return namedOf(statement.childForFieldName("right"));
}

/** `*p = v` writes through a pointer, which no binding the engine keeps follows. */
function writesThroughPointer(target: GoNode): boolean {
  return (
    target.type === "unary_expression" &&
    target.childForFieldName("operator")?.text === "*"
  );
}

/** After `*p = v`, the pointer and the local `p := &x` declared it to point at are holes. */
function throughPointer(target: GoNode): Lowered {
  const pointer = target.childForFieldName("operand");
  if (pointer === null) {
    return OPAQUE;
  }
  const pointee = pointeeOf(pointer);
  return {
    kind: "block",
    body: [pointer, ...(pointee === null ? [] : [pointee])].map((written) =>
      derived("pointedAt", written),
    ),
  };
}

/** One value to one target: an assignment, or the value alone for `_`. */
function single(target: GoNode, value: GoValueNode): Lowered {
  if (writesThroughPointer(target)) {
    return throughPointer(target);
  }
  return isBlank(target)
    ? { kind: "expression", value }
    : { kind: "assign", target, operator: null, value };
}

/** The identifier an assignment target writes through: `s` for `s.f[i]`. */
function rootNameOf(target: GoNode): string | null {
  if (target.type === "identifier") {
    return target.text;
  }
  const operand = target.childForFieldName("operand");
  return operand === null ? null : rootNameOf(operand);
}

/** Whether a value on the right reads a name that an earlier target on the left writes. */
function readsAnEarlierTarget(
  lefts: readonly GoNode[],
  rights: readonly GoNode[],
): boolean {
  return rights.some((right, at) => {
    const written = new Set(
      lefts.slice(0, at).flatMap((left) => rootNameOf(left) ?? []),
    );
    const reads = [right, ...right.descendantsOfType("identifier")];
    return reads.some(
      (read) => read.type === "identifier" && written.has(read.text),
    );
  });
}

/**
 * How the values of a multi-assignment reach its targets: in order when
 * no value reads a target written before it, through names of their own
 * when one does, or as the positions of the one call that gives them all.
 */
type Form = "direct" | "temps" | "parts";

function formOf(statement: GoNode): Form {
  const lefts = leftsOf(statement);
  const rights = rightsOf(statement);
  if (rights.length === 1 && lefts.length > 1) {
    return "parts";
  }
  return readsAnEarlierTarget(lefts, rights) ? "temps" : "direct";
}

/** The values on the right of an assignment, with each one Go reads after a call that may change it unknown. */
function valuesGiven(
  statement: GoNode,
  context: StatementContext,
): GoValueNode[] {
  const rights = rightsOf(statement);
  const late = new Set(
    readAfterCalls(rights, context).map((value) => value.id),
  );
  return rights.map((value) =>
    late.has(value.id) ? derived("unknown", value) : value,
  );
}

function assignment(statement: GoNode, context: StatementContext): Lowered {
  const lefts = leftsOf(statement);
  const [left] = lefts;
  const [right] = valuesGiven(statement, context);
  if (lefts.length === 1 && rightsOf(statement).length === 1 && left && right) {
    return single(left, right);
  }
  const form = formOf(statement);
  const writes = lefts.map((_left, index) =>
    derived("assignAt", statement, index),
  );
  return {
    kind: "block",
    body: form === "direct" ? writes : [derived("temps", statement), ...writes],
  };
}

/** What the target at `index` of a multi-assignment is given. */
function givenAt(
  statement: GoNode,
  index: number,
  form: Form,
  context: StatementContext,
): GoValueNode {
  if (form === "direct") {
    return valuesGiven(statement, context)[index] ?? derived("unknown", null);
  }
  if (form === "temps") {
    return derived("temp", statement, index);
  }
  const [only] = rightsOf(statement);
  if (only !== undefined && isCommaOk(only)) {
    return index === 0
      ? derived("temp", statement, 0)
      : derived("unknown", null);
  }
  return derived("tempPart", statement, index);
}

function assignAt(
  statement: GoNode,
  index: number,
  context: StatementContext,
): Lowered {
  const target = leftsOf(statement)[index];
  return target === undefined
    ? OPAQUE
    : single(target, givenAt(statement, index, formOf(statement), context));
}

function temps(
  statement: GoNode,
  _index: number,
  context: StatementContext,
): Lowered {
  return {
    kind: "declare",
    bindings: valuesGiven(statement, context).map((value, index) => ({
      name: tempName(statement, index),
      value,
    })),
  };
}

/** `x op= v` as an assignment with the operator before its `=`. Go allows only one target there. */
function assignmentStatement(
  statement: GoNode,
  context: StatementContext,
): Lowered {
  const operator = statement.childForFieldName("operator")?.text ?? "=";
  if (operator === "=") {
    return assignment(statement, context);
  }
  const [target] = leftsOf(statement);
  const [value] = rightsOf(statement);
  return target === undefined || value === undefined
    ? OPAQUE
    : { kind: "assign", target, operator: operator.slice(0, -1), value };
}

/** `x++` and `x--`, as `x += 1` and `x -= 1`. */
function step(operator: string): (statement: GoNode) => Lowered {
  return (statement) => {
    const [target] = namedOf(statement);
    return target === undefined
      ? OPAQUE
      : { kind: "assign", target, operator, value: derived("number", null, 1) };
  };
}

/** A var or const spec in a function: each name takes its value, or its type's zero value. */
function specStatement(spec: GoNode): Lowered {
  const bindings: Declaration<GoValueNode>[] = spec
    .childrenForFieldName("name")
    .filter((name) => !isBlank(name))
    .map((name) => ({ name: bindingNameOf(name), value: specValueOf(name) }));
  return { kind: "declare", bindings };
}

/** Whether a deferred call of the function a statement is in calls `recover`. */
function recovers(
  statement: GoNode,
  names: GoFileNames,
  context: StatementContext,
): boolean {
  const functionsOf = (call: GoNode): CalledFunction[] => {
    const called = context.calledFunction(call);
    const calledNames = called === null ? null : context.viewOf(called).names;
    return called === null || calledNames === null
      ? []
      : [{ fn: called, names: calledNames }];
  };
  const fn = enclosingFunction(statement);
  return (
    fn !== null &&
    recoveringDeferOf(deferredCallsOf(fn), names, functionsOf) !== null
  );
}

/** A call statement, or the end of the path for `panic`, `log.Fatal` and `os.Exit`. A recovered panic is opaque. */
function expressionStatement(
  statement: GoNode,
  context: StatementContext,
): Lowered {
  const [value] = namedOf(statement);
  if (value === undefined) {
    return OPAQUE;
  }
  const names = context.viewOf(statement).names;
  const ending = names === null ? null : endingCallKind(statement, names);
  if (names === null || ending === null) {
    return { kind: "expression", value };
  }
  return ending === "panic" && recovers(statement, names, context)
    ? OPAQUE
    : THROW;
}

function hasNamedResults(statement: GoNode): boolean {
  const fn = enclosingFunction(statement);
  return fn !== null && namedResultsOf(fn).length > 0;
}

/**
 * What a `return` with values gives back. One value is its own node, so
 * a name read there is looked up where it is written. A value Go reads
 * after a call that may change it is unknown, and so is each of
 * `unknown`.
 */
function returnedValue(
  values: GoNode,
  unknown: readonly GoNode[],
  context: StatementContext,
): GoValueNode {
  const items = namedOf(values);
  const late = [...readAfterCalls(items, context), ...unknown];
  const [only] = items;
  if (items.length === 1 && only) {
    return late.length === 0 ? only : derived("unknown", only);
  }
  return late.length === 0 ? values : derived("afterCalls", values, 0, late);
}

/** A bare `return` in a function with named results gives those back, each of `unknown` as a value nobody knows. */
function returnStatement(
  statement: GoNode,
  context: StatementContext,
  unknown: readonly GoNode[] = [],
): Lowered {
  const [values] = namedOf(statement);
  if (values !== undefined) {
    return { kind: "return", value: returnedValue(values, unknown, context) };
  }
  const fn = enclosingFunction(statement);
  return {
    kind: "return",
    value:
      fn !== null && hasNamedResults(statement)
        ? derived("results", fn, 0, unknown)
        : null,
  };
}

/** The plain reader's `return`, which leaves unknown what an arm gives back of a value the function built. */
function plainReturn(statement: GoNode, context: StatementContext): Lowered {
  const fn = enclosingFunction(statement);
  const unknown = fn === null ? [] : builtGivenFromArm(statement, fn, context);
  return returnStatement(statement, context, unknown);
}

/** The initializer of an `if`, a `switch` or a `for` clause. */
export function initializerOf(statement: GoNode): GoNode | null {
  if (statement.type !== "for_statement") {
    return statement.childForFieldName("initializer");
  }
  return forClauseOf(statement)?.childForFieldName("initializer") ?? null;
}

function forClauseOf(statement: GoNode): GoNode | null {
  return (
    namedOf(statement).find((child) => child.type === "for_clause") ?? null
  );
}

function rangeClauseOf(statement: GoNode): GoNode | null {
  return (
    namedOf(statement).find((child) => child.type === "range_clause") ?? null
  );
}

/** The condition a loop tests before each pass, from its clause or written bare. */
export function loopConditionOf(statement: GoNode): GoNode | null {
  const clause = forClauseOf(statement);
  if (clause !== null) {
    return clause.childForFieldName("condition");
  }
  const body = statement.childForFieldName("body");
  return (
    namedOf(statement).find(
      (child) => child !== body && child.type !== "range_clause",
    ) ?? null
  );
}

function ifBranch(statement: GoNode): Lowered {
  const condition = statement.childForFieldName("condition");
  if (condition === null) {
    return OPAQUE;
  }
  const alternative = statement.childForFieldName("alternative");
  const otherwise =
    alternative?.type === "if_statement"
      ? [alternative]
      : statementsOf(alternative);
  return {
    kind: "branch",
    condition,
    arms: [statementsOf(statement.childForFieldName("consequence")), otherwise],
  };
}

/**
 * The statements a clause runs, with the next clause's after them when it
 * ends in `fallthrough`. A `break` that ends the clause and leaves this
 * switch changes nothing, so it is left out.
 */
export function armOf(statement: GoNode, clause: GoNode): GoValueNode[] {
  const own = statementsOf(clause);
  const last = own.at(-1);
  if (last?.type === "fallthrough_statement") {
    const clauses = clausesOf(statement);
    const next = clauses[clauses.indexOf(clause) + 1];
    return [
      ...own.slice(0, -1),
      ...(next === undefined ? [] : armOf(statement, next)),
    ];
  }
  const ends =
    last?.type === "break_statement" && jumpTargetOf(last) === statement;
  const body = ends ? own.slice(0, -1) : own;
  const alias =
    statement.childForFieldName("alias") === null
      ? []
      : [derived("caseAlias", clause)];
  return [...alias, ...body];
}

/** What runs once the cases before `index` didn't match: that case's test, else the default, else nothing. */
function fromCase(statement: GoNode, index: number): GoValueNode[] {
  if (testedCasesOf(statement).length > index) {
    return [derived("caseLink", statement, index)];
  }
  const fallback = defaultOf(statement);
  return fallback === null ? [] : armOf(statement, fallback);
}

/** An expression switch: its value bound once, then the first case as an `if`. */
function expressionSwitch(statement: GoNode): Lowered {
  const tag = tagOf(statement) === null ? [] : [derived("tag", statement)];
  return { kind: "block", body: [...tag, ...fromCase(statement, 0)] };
}

/** The case at `index` of the order Go tests them, as an `if` whose `else` runs the cases after it. */
function caseLink(statement: GoNode, index: number): Lowered {
  const clause = testedCasesOf(statement)[index];
  if (clause === undefined) {
    return OPAQUE;
  }
  return {
    kind: "branch",
    condition: derived("caseTest", statement, index, caseValuesOf(clause)),
    arms: [armOf(statement, clause), fromCase(statement, index + 1)],
  };
}

function tag(statement: GoNode): Lowered {
  const value = tagOf(statement);
  return value === null
    ? NO_OP
    : { kind: "declare", bindings: [{ name: tempName(statement, 0), value }] };
}

/** A type switch: one arm for each clause, and an empty one for no clause matching when there is no default. */
function typeSwitch(statement: GoNode): Lowered {
  const clauses = clausesOf(statement);
  const arms = clauses.map((clause) => armOf(statement, clause));
  return {
    kind: "branch",
    condition: null,
    arms: defaultOf(statement) === null ? [...arms, []] : arms,
  };
}

function loop(statement: GoNode): Lowered {
  const body = statementsOf(statement.childForFieldName("body"));
  const update = forClauseOf(statement)?.childForFieldName("update") ?? null;
  const test =
    loopConditionOf(statement) === null ? [] : [derived("loopTest", statement)];
  const range = rangeClauseOf(statement);
  const bound =
    range !== null && namedOf(range.childForFieldName("left")).length > 0
      ? [derived("rangeBind", statement)]
      : [];
  return {
    kind: "loop",
    body: [...test, ...bound, ...body, ...(update === null ? [] : [update])],
  };
}

/** What an `if`, a `switch` or a `for` is once its initializer has run. */
const WITHOUT_INITIALIZER: Record<string, (statement: GoNode) => Lowered> = {
  if_statement: ifBranch,
  expression_switch_statement: expressionSwitch,
  type_switch_statement: typeSwitch,
  for_statement: loop,
};

function withoutInitializer(statement: GoNode): Lowered {
  return WITHOUT_INITIALIZER[statement.type]?.(statement) ?? OPAQUE;
}

function withInitializer(statement: GoNode): Lowered {
  const initializer = initializerOf(statement);
  return initializer === null
    ? withoutInitializer(statement)
    : { kind: "block", body: [initializer, derived("afterInit", statement)] };
}

/** The variables a range clause writes, each bound to a value nothing reads. */
function rangeBind(statement: GoNode): Lowered {
  const range = rangeClauseOf(statement);
  const names = namedOf(range?.childForFieldName("left") ?? null).filter(
    (name) => name.type === "identifier" && !isBlank(name),
  );
  const declares = range !== null && declaresWithColon(range);
  return {
    kind: "declare",
    bindings: names.map((name) => ({
      name: declares ? bindingNameOf(name) : boundNameOf(name),
      value: null,
    })),
  };
}

/** A type switch's alias, which each clause declares again as the value the switch tests. */
function caseAlias(clause: GoNode): Lowered {
  const statement = clause.parent;
  const value = statement?.childForFieldName("value") ?? null;
  const aliases = namedOf(statement?.childForFieldName("alias") ?? null);
  return {
    kind: "declare",
    bindings: aliases.map((alias) => ({ name: bindingNameOf(alias), value })),
  };
}

/** A variadic parameter, which no one argument fills, and named results at their zero values. */
function prelude(fn: GoNode): Lowered {
  const variadic = namedOf(fn.childForFieldName("parameters"))
    .filter((parameter) => parameter.type === "variadic_parameter_declaration")
    .flatMap((parameter) => parameter.childrenForFieldName("name"));
  const results = namedResultsOf(fn).filter((name) => !isBlank(name));
  return {
    kind: "declare",
    bindings: [
      ...variadic.map((name) => ({ name: bindingNameOf(name), value: null })),
      ...results.map((name) => {
        const type = name.parent?.childForFieldName("type") ?? null;
        return {
          name: bindingNameOf(name),
          value: type === null ? null : derived("zero", type),
        };
      }),
    ],
  };
}

/** Whether a function binds any variable before its first statement. */
export function hasPrelude(fn: GoNode): boolean {
  const variadic = namedOf(fn.childForFieldName("parameters")).some(
    (parameter) =>
      parameter.type === "variadic_parameter_declaration" &&
      parameter.childForFieldName("name") !== null,
  );
  return variadic || namedResultsOf(fn).length > 0;
}

function loopTest(statement: GoNode): Lowered {
  const condition = loopConditionOf(statement);
  return condition === null ? NO_OP : { kind: "expression", value: condition };
}

function block(statement: GoNode): Lowered {
  return { kind: "block", body: statementsOf(statement) };
}

/** A label is the statement it is written on. */
function labeled(statement: GoNode): Lowered {
  const inner = labeledStatementOf(statement);
  return inner === null ? NO_OP : { kind: "block", body: [inner] };
}

/**
 * A deferred call runs after the function returns, where it can change
 * only the named results and what its arguments refer to. The sound
 * lowering lets those arguments go, so the call is opaque only where it
 * could change a result.
 */
function deferStatement(statement: GoNode): Lowered {
  return hasNamedResults(statement) ? OPAQUE : NO_OP;
}

const STATEMENTS: Record<
  string,
  (statement: GoNode, context: StatementContext) => Lowered
> = {
  expression_statement: expressionStatement,
  short_var_declaration: assignment,
  assignment_statement: assignmentStatement,
  inc_statement: step("+"),
  dec_statement: step("-"),
  var_declaration: (statement) => ({ kind: "block", body: specsOf(statement) }),
  const_declaration: (statement) => ({
    kind: "block",
    body: specsOf(statement),
  }),
  var_spec: specStatement,
  const_spec: specStatement,
  if_statement: withInitializer,
  expression_switch_statement: withInitializer,
  type_switch_statement: withInitializer,
  for_statement: withInitializer,
  return_statement: returnStatement,
  block,
  labeled_statement: labeled,
  defer_statement: deferStatement,
  go_statement: () => NO_OP,
  send_statement: () => NO_OP,
  break_statement: () => NO_OP,
  continue_statement: () => NO_OP,
  empty_statement: () => NO_OP,
  type_declaration: () => NO_OP,
};

const DERIVED_STATEMENTS: Partial<
  Record<
    DerivedKind,
    (node: GoNode, index: number, context: StatementContext) => Lowered
  >
> = {
  afterInit: withoutInitializer,
  temps,
  assignAt,
  prelude,
  rangeBind,
  caseAlias,
  loopTest,
  tag,
  caseLink,
  asWritten: (statement, _index, context) =>
    STATEMENTS[statement.type]?.(statement, context) ?? OPAQUE,
  pointedAt: (target) => ({
    kind: "assign",
    target,
    operator: null,
    value: derived("unknown", target),
  }),
};

/** Any node the engine runs as a statement, as one of its statement kinds. */
export function lowerStatement(
  node: GoValueNode,
  context: StatementContext,
): Lowered {
  if (!isDerived(node)) {
    return STATEMENTS[node.type]?.(node, context) ?? OPAQUE;
  }
  const lower = DERIVED_STATEMENTS[node.derived];
  return node.node === null || lower === undefined
    ? OPAQUE
    : lower(node.node, node.index, context);
}

/** The statements that can hand a call a local's address. */
const SIMPLE_STATEMENTS = new Set([
  "expression_statement",
  "short_var_declaration",
  "assignment_statement",
  "var_spec",
]);

/**
 * The plain reader's statement. One that hands a call a local's address
 * is the statement, and then a write of a value nobody knows to that
 * local, since the call may have written through the address.
 */
export function plainStatement(
  node: GoValueNode,
  context: StatementContext,
): Lowered {
  if (!isDerived(node) && node.type === "return_statement") {
    return plainReturn(node, context);
  }
  if (isDerived(node) || !SIMPLE_STATEMENTS.has(node.type)) {
    return lowerStatement(node, context);
  }
  const handed = addressesHandedOn(node, context);
  if (handed.length === 0) {
    return lowerStatement(node, context);
  }
  return {
    kind: "block",
    body: [
      derived("asWritten", node),
      ...handed.map((target) => derived("pointedAt", target)),
    ],
  };
}
