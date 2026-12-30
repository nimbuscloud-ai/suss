/**
 * What a controller action responds with, one outcome per path through its
 * body.
 *
 * A pack says which receiverless calls send a response and where each one
 * takes its status, so this module contains no library's call names.
 *
 * The shared path engine walks the body once. Every declared response call
 * is a terminal, and the statement it is written in ends its path, because
 * Rails raises on a second render. A path that reaches the end of the body,
 * or that ends in a bare `return`, is the implicit render and does not
 * claim a status of its own.
 */

import {
  absentReading,
  carryRethrows,
  effectsFiringOn,
  enumerateWithCalls,
  handOffAt,
  MAX_HELPER_PATHS,
  onHelperNamesAsText,
  rawConditionOf,
  reachingEnd,
  sharedGatingConditions,
  skippedBy,
  splitAtHandOffs,
  unreadableReading,
  withSettledCondition,
  writtenReading,
} from "@suss/extractor";
import { constantOf, literalOf, takenOverUnread } from "@suss/values";

import {
  type CallArgs,
  children,
  field,
  NodeMap,
  NodeSet,
  OWN_BODY_TYPES,
  rangeOf,
  readAsType,
  readCallArgs,
  statementsOf,
} from "./ast.js";
import { catchersIn, rethrownBegin } from "./caughtBy.js";
import { claimedIn, claimingMethodOf } from "./claims.js";
import { RUBY_EXCEPTIONS } from "./exceptionClasses.js";
import { isBareMethodCall, localNamesIn } from "./paths/bareCalls.js";
import { effectSitesIn, methodBody } from "./paths/effects.js";
import { lowerRubyBody, outsideStatements } from "./paths/lowering.js";
import {
  type GuardInputs,
  operandsOf,
  predicateOf,
} from "./paths/predicates.js";
import {
  negationsAround,
  settledConditionOf,
} from "./paths/settledConditions.js";
import { placeOfTest } from "./paths/testPlaces.js";
import { guardInputs } from "./provenance.js";
import { raisedTerminal, raisingCallsAmong } from "./raisedStatuses.js";
import { raisesIn } from "./raises.js";
import { bodyReadingOfCall } from "./responseBody.js";
import { evaluatedValue } from "./values/evaluator.js";

import type {
  Effect,
  Predicate,
  RaisedClass,
  TypeShape,
} from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  BranchOnPath,
  CaughtThrow,
  ConditionInfo,
  HandOffCall,
  KeepsArms,
  PlacedEffect,
  RawBranch,
  RawCondition,
  RawEffect,
  RawTerminal,
  Reading,
  SettledCondition,
} from "@suss/extractor";
import type { Range } from "./ast.js";
import type { UnderHandlers } from "./caughtBy.js";
import type { RunExceptions } from "./exceptionClasses.js";
import type { ControllerActions, RbStatusCall, RbStatusWrite } from "./pack.js";
import type { RbNode } from "./parser.js";
import type { InvocationSite } from "./paths/effects.js";
import type { RaiseRead, RaisesRead } from "./raisedStatuses.js";

/** The argument giving this call's status, or null when the call writes none. */
function statusArgumentOf(
  call: RbNode,
  declaration: RbStatusCall,
): RbNode | null {
  const args = readCallArgs(field(call, "arguments"));
  const keyword =
    declaration.statusKeyword === undefined
      ? undefined
      : args.keyword[declaration.statusKeyword];
  if (keyword !== undefined) {
    return keyword;
  }
  if (declaration.statusArgument === undefined) {
    return null;
  }
  return args.positional[declaration.statusArgument] ?? null;
}

/**
 * The number a status argument comes down to, written either as a number
 * or as one of the names the library accepts. `bound` gives the status a
 * helper's caller passed for each of its parameters.
 */
function statusNumberOf(
  node: RbNode,
  names: Record<string, number>,
  facts: Database | undefined,
  bound: ReadonlyMap<string, number> = new Map(),
): number | null {
  const passed =
    readAsType(node) === "identifier" ? bound.get(node.text) : undefined;
  if (passed !== undefined) {
    return passed;
  }
  const value = evaluatedValue(node, facts);
  if (takenOverUnread(value)) {
    return null;
  }
  const constant = constantOf(value);
  if (typeof constant === "number") {
    return constant;
  }
  const name = literalOf(value);
  return name === null ? null : (names[name] ?? null);
}

function declarationsByName(
  declarations: readonly RbStatusCall[],
): Map<string, RbStatusCall> {
  return new Map(
    declarations.map((declaration) => [declaration.name, declaration]),
  );
}

/**
 * The declaration matching a node, when the node is a call with no
 * receiver, as an action writes a response call. `render` written alone
 * with no arguments parses as an identifier and not as a call, so both
 * forms are matched.
 */
function declarationOf(
  node: RbNode,
  byName: ReadonlyMap<string, RbStatusCall>,
  locals: ReadonlySet<string>,
): RbStatusCall | undefined {
  if (node.type === "identifier") {
    return isBareMethodCall(node, locals) ? byName.get(node.text) : undefined;
  }
  if (node.type !== "call" || field(node, "receiver") !== null) {
    return undefined;
  }
  const name = field(node, "method")?.text;
  return name === undefined ? undefined : byName.get(name);
}

/**
 * What a project method responds with, read for one call to it: one
 * status when every path through it responds, or its paths when only some
 * of them do and the rest return to the caller.
 */
export type HelperResponse =
  | { kind: "always"; reading: Reading<number> }
  | { kind: "sometimes"; branches: readonly RawBranch[] };

/** What a project method responds with for one call to it, or null when it does not respond. */
export type RespondingHelper = (
  name: string,
  call: RbNode,
) => HelperResponse | null;

/** What decides whether a call in a body sends the response. */
interface Responders {
  byName: ReadonlyMap<string, RbStatusCall>;
  locals: ReadonlySet<string>;
  helper: RespondingHelper | undefined;
  /** What the library sends for a declared call that responds only when its check fails. */
  check: (call: RbNode, declaration: RbStatusCall) => HelperResponse;
}

/** A call that sends the response: one the pack declares, or a project helper that always responds. */
type Responder =
  | { kind: "declared"; declaration: RbStatusCall }
  | { kind: "helper"; reading: Reading<number> };

function responderOf(
  node: RbNode,
  responders: Responders,
): Responder | undefined {
  const declaration = declarationOf(node, responders.byName, responders.locals);
  if (declaration !== undefined && declaration.checksTheRequest !== true) {
    return { kind: "declared", declaration };
  }
  const helper = helperResponseAt(node, responders);
  return helper?.kind === "always"
    ? { kind: "helper", reading: helper.reading }
    : undefined;
}

function helperResponseAt(
  node: RbNode,
  responders: Responders,
): HelperResponse | null {
  const name = receiverlessName(node, responders.locals);
  if (name === null) {
    return null;
  }
  const declaration = responders.byName.get(name);
  if (declaration?.checksTheRequest === true) {
    return responders.check(node, declaration);
  }
  return responders.helper?.(name, node) ?? null;
}

/** The calls in a body to a helper that responds on some of its paths, with those paths. */
function sometimesResponding(
  node: RbNode,
  responders: Responders,
  found: Map<RbNode, readonly RawBranch[]>,
): Map<RbNode, readonly RawBranch[]> {
  const helper =
    node.type === "call" || node.type === "identifier"
      ? helperResponseAt(node, responders)
      : null;
  if (helper?.kind === "sometimes") {
    found.set(node, helper.branches);
    return found;
  }
  for (const child of children(node)) {
    if (!OWN_BODY_TYPES.has(child.type)) {
      sometimesResponding(child, responders, found);
    }
  }
  return found;
}

/** The method a call with no receiver invokes, written with or without arguments. */
function receiverlessName(
  node: RbNode,
  locals: ReadonlySet<string>,
): string | null {
  if (node.type === "identifier") {
    return isBareMethodCall(node, locals) ? node.text : null;
  }
  if (node.type !== "call" || field(node, "receiver") !== null) {
    return null;
  }
  return field(node, "method")?.text ?? null;
}

function readingOfResponder(
  call: RbNode,
  responder: Responder,
  names: Record<string, number>,
  options: BranchOptions,
): Reading<number> {
  return responder.kind === "helper"
    ? responder.reading
    : readingOfCall(call, responder.declaration, names, options);
}

/** Every call written in a body that sends the response, in source order. The body of an endless method can be one. */
function collectResponseCalls(
  node: RbNode,
  responders: Responders,
  found: RbNode[],
): RbNode[] {
  if (responderOf(node, responders) !== undefined) {
    found.push(node);
    return found;
  }
  for (const child of children(node)) {
    if (!OWN_BODY_TYPES.has(child.type)) {
      collectResponseCalls(child, responders, found);
    }
  }
  return found;
}

/** Every `return` written in a body, in source order. One can have another in its value, `return begin ... return x ... end`. */
function collectReturns(node: RbNode, found: RbNode[]): RbNode[] {
  for (const child of children(node)) {
    if (OWN_BODY_TYPES.has(child.type)) {
      continue;
    }
    if (child.type === "return") {
      found.push(child);
    }
    collectReturns(child, found);
  }
  return found;
}

/** One assignment that sets the status before the action responds. */
interface StatusWrite {
  node: RbNode;
  reading: Reading<number>;
}

/** Every assignment in a body to one of the pack's status setters, in source order. */
function statusWritesIn(
  node: RbNode,
  declared: readonly RbStatusWrite[],
  locals: ReadonlySet<string>,
  read: { names: Record<string, number>; facts: Database | undefined },
  found: StatusWrite[] = [],
): StatusWrite[] {
  for (const child of children(node)) {
    if (OWN_BODY_TYPES.has(child.type)) {
      continue;
    }
    const value =
      child.type === "assignment" &&
      setsStatus(field(child, "left"), declared, locals)
        ? field(child, "right")
        : null;
    if (value !== null) {
      const status = statusNumberOf(value, read.names, read.facts);
      found.push({
        node: child,
        reading:
          status === null
            ? unreadableReading(
                "This action sets a status that does not come to a number here, so this outcome has no status here",
                rangeOf(value),
              )
            : writtenReading(status, rangeOf(value)),
      });
    }
    statusWritesIn(child, declared, locals, read, found);
  }
  return found;
}

/** Whether the left side of an assignment is one of the pack's status setters, on `self` or on a method rather than a local. */
function setsStatus(
  left: RbNode | null,
  declared: readonly RbStatusWrite[],
  locals: ReadonlySet<string>,
): boolean {
  const receiver = left?.type === "call" ? field(left, "receiver") : null;
  const attribute = left === null ? null : field(left, "method");
  if (receiver === null || attribute === null) {
    return false;
  }
  const onSelfOrMethod =
    receiver.type === "self" || isBareMethodCall(receiver, locals);
  return (
    onSelfOrMethod &&
    declared.some(
      (write) =>
        write.receiver === receiver.text && write.attribute === attribute.text,
    )
  );
}

/** The status the last write a path passed sets, or the response's own reading when it states one or the path set none. */
function withStatusSet(
  reading: Reading<number>,
  passed: readonly RbNode[] | undefined,
  writesAt: ReadonlyMap<number, Reading<number>>,
): Reading<number> {
  if (reading.kind !== "absent") {
    return reading;
  }
  const last = [...(passed ?? [])]
    .reverse()
    .find((mark) => writesAt.has(mark.id));
  return last === undefined ? reading : (writesAt.get(last.id) ?? reading);
}

/** What one response call claims about the status it sends. */
function readingOfCall(
  call: RbNode,
  declaration: RbStatusCall,
  names: Record<string, number>,
  options: BranchOptions,
): Reading<number> {
  const argument = statusArgumentOf(call, declaration);
  if (argument === null) {
    return declaration.defaultStatusCode === undefined
      ? absentReading
      : writtenReading(declaration.defaultStatusCode, rangeOf(call));
  }
  const status = statusNumberOf(
    argument,
    names,
    options.facts,
    options.boundStatuses,
  );
  if (status === null) {
    return unreadableReading(
      "This response writes a status that does not come to a number here, so this outcome has no status here",
      rangeOf(argument),
    );
  }
  return writtenReading(status, rangeOf(argument));
}

/** The calls a body makes and what its recognizers read, each with where it is written. */
export interface PlacedBodyEffects {
  effects: readonly PlacedEffect<RawEffect>[];
  extraEffects?: readonly PlacedEffect<Effect>[] | undefined;
}

/** The branch with the body's effects that can run before its terminal. */
export function withEffectsThatRun(
  branch: RawBranch,
  body: PlacedBodyEffects,
): RawBranch {
  const extra = effectsFiringOn(body.extraEffects ?? [], branch);
  return {
    ...branch,
    effects: effectsFiringOn(body.effects, branch),
    ...(extra.length === 0 ? {} : { extraEffects: extra }),
  };
}

/** A condition as the path engine hands it over. */
interface PathCondition {
  sourceText: string;
  polarity: "positive" | "negative";
  source: RawCondition["source"];
  expression: RbNode | null;
}

/** What one method's conditions are read with: the inputs their subjects come from, and what each one always comes to. */
interface ConditionReading {
  readonly inputs: GuardInputs | undefined;
  readonly facts: Database | undefined;
  readonly settled: Map<number, SettledCondition | null>;
  /** The pack's "already responded" query, for an action whose paths end at a response. */
  readonly responded?: RespondedQuery | undefined;
  /** The test on which a library's call that may raise comes back, or undefined for any other expression. */
  readonly comesBackWhen?: (call: RbNode) => Predicate | undefined;
}

interface RespondedQuery {
  readonly name: string;
  readonly locals: ReadonlySet<string>;
}

/** One of the engine's conditions as a raw condition, with the predicate read out of its Ruby expression when it has one. */
function conditionOf(
  condition: PathCondition,
  reading: ConditionReading,
): RawCondition {
  const expression = condition.expression;
  const comesBack =
    expression === null ? undefined : reading.comesBackWhen?.(expression);
  if (comesBack !== undefined) {
    return rawConditionOf(condition, comesBack, placeOfTest);
  }
  const responded =
    expression === null ? null : respondedTest(expression, reading.responded);
  const raw = rawConditionOf(
    condition,
    responded?.predicate ??
      (expression === null
        ? null
        : predicateOf(expression, reading.inputs, reading.facts)),
    placeOfTest,
  );
  return withSettledCondition(
    raw,
    expression?.id ?? null,
    reading.settled,
    () =>
      responded?.settled ??
      (expression === null
        ? null
        : settledConditionOf(expression, reading.facts)),
  );
}

/**
 * A test of whether the action already responded, such as Rails'
 * `performed?`, read as a test of the call's truth. A response ends the
 * path it is on, so every path still being read has not responded, and
 * the call comes out false there.
 */
function respondedTest(
  expression: RbNode,
  responded: RespondedQuery | undefined,
): { predicate: Predicate; settled: SettledCondition } | null {
  if (responded === undefined) {
    return null;
  }
  const { tested, negated } = negationsAround(expression);
  if (
    receiverlessName(tested, responded.locals) !== responded.name ||
    field(tested, "arguments") !== null
  ) {
    return null;
  }
  const test: Predicate = {
    type: "truthinessCheck",
    subject: { type: "unresolved", sourceText: tested.text },
    negated: false,
  };
  return {
    predicate: negated ? { type: "negation", operand: test } : test,
    settled: {
      truth: negated,
      values: { type: "literal", value: false },
      every: "falsy",
    },
  };
}

/**
 * The input each subject of a method's conditions reads, asked once for
 * every path through it. `known` has what the caller worked out already.
 */
function conditionInputs(
  method: RbNode,
  paths: ReadonlyArray<readonly PathCondition[]>,
  facts: Database | undefined,
  known?: GuardInputs,
): GuardInputs | undefined {
  if (facts === undefined) {
    return undefined;
  }
  const operands = paths.flatMap((path) =>
    path.flatMap((condition) =>
      condition.expression === null ? [] : operandsOf(condition.expression),
    ),
  );
  return operands.length === 0
    ? known
    : new Map([
        ...(known ?? []),
        ...guardInputs(operands, { facts, unit: method }),
      ]);
}

interface Outcome {
  conditions: RawCondition[];
  reading: Reading<number>;
  body?: Reading<TypeShape>;
  location: Range;
  /** The lines of the outermost loop the response is written in. */
  loopAround?: Range | undefined;
  /** True for a path that reached no response call of its own. */
  fellThrough?: boolean;
  skipped?: RawBranch["skipped"];
}

function skippedOf(outcome: Outcome): Pick<RawBranch, "skipped"> {
  return outcome.skipped === undefined ? {} : { skipped: outcome.skipped };
}

/** `fallthrough` says what a path that writes no response of its own does. A filter hands the request on, and an action responds with the library's default. */
export interface BranchOptions {
  fallthrough?: "respond" | "handOn";
  /** The project's facts, so a status written as a constant another file defines resolves. */
  facts?: Database | undefined;
  respondingHelper?: RespondingHelper;
  /** The status a helper's caller passed for each of the helper's parameters, when the body read is a helper. */
  boundStatuses?: ReadonlyMap<string, number>;
  /** What the raises that leave the body raise. Without it, a path that raises is left out. */
  raises?: RaisesRead;
}

/**
 * The status a call passes for each of the helper's parameters, where it
 * settles on one, as `404` does in `respond_with_error(404)`. A parameter
 * the call leaves out takes its default, so `status: :found` binds 302
 * when the call passes no status.
 */
export function boundStatusArguments(
  helper: RbNode,
  call: RbNode,
  pattern: ControllerActions,
  facts: Database | undefined,
): ReadonlyMap<string, number> {
  const args: CallArgs =
    call.type === "call"
      ? readCallArgs(field(call, "arguments"))
      : { positional: [], keyword: {} };
  const bound = new Map<string, number>();
  let position = 0;
  for (const parameter of children(field(helper, "parameters"))) {
    const passed = PASSED_FOR[parameter.type]?.(parameter, args, position);
    if (passed === undefined) {
      continue;
    }
    position += passed.takesPosition ? 1 : 0;
    const status =
      passed.written === null
        ? null
        : statusNumberOf(passed.written, pattern.statusCodeNames ?? {}, facts);
    if (passed.name !== null && status !== null) {
      bound.set(passed.name.text, status);
    }
  }
  return bound;
}

/** A parameter's name, what the call passes for it or else its default, and whether it takes the next positional argument. */
interface Passed {
  readonly name: RbNode | null;
  readonly written: RbNode | null;
  readonly takesPosition: boolean;
}

/** How each kind of parameter takes its value from a call. */
const PASSED_FOR: Record<
  string,
  (parameter: RbNode, args: CallArgs, position: number) => Passed
> = {
  identifier: (parameter, args, position) => ({
    name: parameter,
    written: args.positional[position] ?? null,
    takesPosition: true,
  }),
  optional_parameter: (parameter, args, position) => ({
    name: field(parameter, "name"),
    written: args.positional[position] ?? field(parameter, "value"),
    takesPosition: true,
  }),
  keyword_parameter: (parameter, args) => {
    const name = field(parameter, "name");
    return {
      name,
      written:
        (name === null ? undefined : args.keyword[name.text]) ??
        field(parameter, "value"),
      takesPosition: false,
    };
  },
};

/**
 * What a helper method responds with, read one hop deep. When every path
 * through it ends at a call the pack declares, that is one status, and a
 * status that differs between paths is reported as unread. When only
 * some do, the caller is split along the helper's paths. A status the
 * caller passes in counts when this call passes a number.
 */
export function helperResponse(
  helper: RbNode,
  pattern: ControllerActions,
  facts: Database | undefined,
  boundStatuses: ReadonlyMap<string, number> = new Map(),
): HelperResponse | null {
  const branches = responseBranches(helper, pattern, [], undefined, {
    fallthrough: "handOn",
    facts,
    boundStatuses,
  });
  if (
    branches === null ||
    !branches.some((branch) => branch.terminal.kind === "response")
  ) {
    return null;
  }
  if (branches.some((branch) => branch.terminal.kind !== "response")) {
    return branches.length > MAX_HELPER_PATHS
      ? null
      : { kind: "sometimes", branches: asTheCallerSees(helper, branches) };
  }
  return { kind: "always", reading: oneStatusOf(helper, branches) };
}

function asTheCallerSees(
  helper: RbNode,
  branches: readonly RawBranch[],
): RawBranch[] {
  const names = localNamesIn(helper);
  return branches.map((branch) => ({
    ...branch,
    conditions: branch.conditions.map((condition) =>
      onHelperNamesAsText(condition, names),
    ),
  }));
}

/** The status every path of a helper responds with, or unread when they differ. */
function oneStatusOf(
  helper: RbNode,
  branches: readonly RawBranch[],
): Reading<number> {
  const statuses = new Set(
    branches.map((branch) => {
      const reading = branch.statusCodeReading?.reading;
      if (reading?.kind === "absent") {
        return branch.statusCodeReading?.libraryDefault ?? null;
      }
      return reading?.kind === "written" ? reading.value : null;
    }),
  );
  const [only] = [...statuses];
  return statuses.size === 1 && typeof only === "number"
    ? writtenReading(only, rangeOf(helper))
    : unreadableReading(
        "This response is sent by a helper whose status does not come to one number here, so this outcome has no status here",
        rangeOf(helper),
      );
}

function branchOf(
  outcome: Outcome,
  pattern: ControllerActions,
  body: PlacedBodyEffects,
  options: BranchOptions,
): RawBranch {
  if (outcome.fellThrough === true && options.fallthrough === "handOn") {
    return handsOnBranch(outcome, body);
  }
  return withEffectsThatRun(
    {
      conditions: outcome.conditions,
      terminal: {
        kind: "response",
        statusCode: null,
        body: null,
        exceptionType: null,
        message: null,
        component: null,
        renderTree: null,
        delegateTarget: null,
        emitEvent: null,
        location: outcome.location,
      },
      statusCodeReading: {
        reading: outcome.reading,
        libraryDefault: pattern.defaultStatusCode,
      },
      ...(outcome.body === undefined
        ? {}
        : { bodyShapeReading: { reading: outcome.body } }),
      effects: [],
      location: outcome.location,
      ...loopAroundOf(outcome),
      ...skippedOf(outcome),
      isDefault: outcome.conditions.length === 0,
    },
    body,
  );
}

/**
 * The two paths through a check the library makes itself: a request that
 * fails it gets the library's response, and any other goes on. The
 * condition is the name of the call alone, since its arguments can
 * contain a password.
 */
export function checkedByLibrary(
  call: RbNode,
  name: string,
  reading: Reading<number>,
  pattern: ControllerActions,
): RawBranch[] {
  const location = rangeOf(call);
  const checked = (polarity: RawCondition["polarity"]): RawCondition => ({
    sourceText: name,
    structured: null,
    polarity,
    source: "earlyReturn",
    testedByFramework: true,
  });
  return [
    branchOf(
      { conditions: [checked("negative")], reading, location },
      pattern,
      NO_EFFECTS,
      {},
    ),
    handsOnBranch(
      { conditions: [checked("positive")], reading, location },
      NO_EFFECTS,
    ),
  ];
}

/** A path through a filter that wrote no response: the request goes on to whatever the filter wraps. */
function handsOnBranch(outcome: Outcome, body: PlacedBodyEffects): RawBranch {
  return withEffectsThatRun(
    {
      conditions: outcome.conditions,
      terminal: {
        kind: "delegate",
        statusCode: null,
        body: null,
        exceptionType: null,
        message: null,
        component: null,
        renderTree: null,
        delegateTarget: null,
        emitEvent: null,
        location: outcome.location,
      },
      effects: [],
      location: outcome.location,
      ...loopAroundOf(outcome),
      ...skippedOf(outcome),
      isDefault: outcome.conditions.length === 0,
    },
    body,
  );
}

function loopAroundOf(placed: {
  loopAround?: Range | undefined;
}): Pick<RawBranch, "loopAround"> {
  return placed.loopAround === undefined
    ? {}
    : { loopAround: placed.loopAround };
}

/**
 * One branch per path a method, or a block a pack claims, returns on,
 * with the conditions that reach it and no status reading. A client of
 * another service ends every path by returning what it got, so the tests
 * along each path show which statuses it handles. Each of `reached` also
 * gets a branch per path to its call, ending in its terminal.
 */
export function returnPathBranches(
  method: RbNode,
  effects: readonly InvocationSite[],
  exits: readonly EndingCall[] = [],
  facts?: Database,
  keepsArms?: KeepsArms<RbNode>,
  everyRaise: readonly EndingCall[] = [],
  endingOfReturn: ReturnEnding = returnWithoutValue,
  reached: readonly EndingCall[] = [],
  exceptions: RunExceptions = RUBY_EXCEPTIONS,
  known?: GuardInputs,
): RawBranch[] | null {
  const body = statementsOf(method);
  if (body === null) {
    return null;
  }
  const returns = collectReturns(body, []);
  const exitCalls = exits.map((exit) => exit.call);
  const raisingCalls = withoutHandedOver(
    raisingCallsAmong(everyRaise),
    reached.map((one) => one.call),
  );
  const raises = everyRaise.filter(
    ({ call, raisedAtCalls }) =>
      raisedAtCalls !== true || raisingCalls.has(call),
  );
  const rescues = rescuesOf(body);
  // A path that runs off the end of a clause ends on that clause's value,
  // which only matters to a caller that reads one.
  const clauseEnds =
    endingOfReturn === returnWithoutValue || rescues.length === 0
      ? []
      : [body, ...rescues];
  // A raise of what a rescue caught ends once for each class it may raise.
  const terminals = [
    ...returns,
    ...exitCalls,
    ...new NodeSet(raises.map((raise) => raise.call)),
    ...clauseEnds,
  ];
  const claimed = claimedIn(method, facts);
  const sometimes = new NodeMap<NonNullable<EndingCall["sometimes"]>>();
  for (const ending of raises) {
    if (ending.sometimes !== undefined) {
      sometimes.set(ending.call, ending.sometimes);
    }
  }
  const catchers = catchersIn(
    method,
    exceptions,
    facts,
    (raise) => sometimes.get(raise)?.raises,
  );
  // The lowering already knows a raise leaves the method, so only an
  // exit call is passed as one that ends it.
  const enumerated = enumerateWithCalls({
    body: outsideStatements(body),
    own: terminals,
    calls: reached.map((one) => one.call),
    lower: (asked) =>
      lowerRubyBody(body, asked, {
        responseCalls: exitCalls,
        claimed,
        endings: true,
        raisingCalls,
        mayRaise: sometimes,
        catchers,
        facts,
        splitsOn: keepsArms,
      }),
    keepsArms:
      keepsArms === undefined
        ? undefined
        : (condition) => sometimes.has(condition) || keepsArms(condition),
  });

  // A claimed block reads the locals of the method it is written in.
  const reading: ConditionReading = {
    inputs: conditionInputs(
      claimingMethodOf(method, facts) ?? method,
      [...enumerated.byTerminal.values(), enumerated.fallthrough].flat(),
      facts,
      known,
    ),
    facts,
    settled: new Map(),
    comesBackWhen: (call) => sometimes.get(call)?.unless,
  };
  const branches: BranchOnPath<RbNode | null>[] = [];
  const push = (
    reached: PathsReached,
    terminal: RawTerminal,
    at: RbNode | null,
    ending?: EndingCall,
    raise: RbNode | null = null,
  ): void => {
    const placement = at === null ? undefined : enumerated.placement.get(at);
    reached.paths.forEach((path, index) => {
      const conditions = path.map((condition) =>
        conditionOf(condition, reading),
      );
      const caughtThrows = reached.caughtThrows[index] ?? [];
      const branch = withEffectsThatRun(
        {
          conditions,
          terminal,
          effects: [],
          location: terminal.location,
          ...loopAroundOf({ loopAround: placement?.loopAround }),
          ...skippedBy(caughtThrows),
          ...(ending === undefined ? {} : underRaise(ending, effects)),
          isDefault: conditions.length === 0,
        },
        { effects },
      );
      branches.push({ branch, terminal: raise, caughtThrows });
    });
  };
  const pathsTo = (key: RbNode): PathsReached => ({
    paths: enumerated.byTerminal.get(key) ?? [],
    caughtThrows: enumerated.caughtThrows.get(key) ?? [],
  });

  for (const statement of returns) {
    push(
      pathsTo(statement),
      endingOfReturn(statement, rangeOf(statement)),
      statement,
    );
  }
  for (const ending of exits) {
    push(pathsTo(ending.call), ending.terminal, ending.call, ending);
  }
  for (const ending of raises) {
    push(
      pathsTo(ending.call),
      ending.terminal,
      ending.call,
      ending,
      ending.call,
    );
  }
  for (const rescue of clauseEnds.length === 0 ? [] : rescues) {
    push(pathsTo(rescue), endingOfReturn(rescue, rangeOf(rescue)), rescue);
  }
  push(
    clauseEnds.length === 0
      ? {
          paths: enumerated.fallthrough,
          caughtThrows: enumerated.fallthroughCaughtThrows,
        }
      : pathsTo(body),
    endingOfReturn(null, rangeOf(method)),
    null,
  );
  reached.forEach((one, index) => {
    const key = enumerated.keys[index];
    if (key !== undefined) {
      push(pathsTo(key), one.terminal, key);
    }
  });
  const carried = carryRethrows(branches, (raise) =>
    raise === null ? undefined : rethrownBegin(raise, facts),
  );
  return carried.length === 0 ? null : carried;
}

/** The paths to one terminal, and the throws a handler caught on each. */
interface PathsReached {
  paths: readonly ConditionInfo<RbNode>[][];
  caughtThrows: readonly (readonly CaughtThrow<RbNode>[])[];
}

/** Each class a raise may raise, as the body's reading has it, or one the source computes when the reading has none. */
function raisedAt(
  read: RaisesRead | undefined,
  call: RbNode,
): readonly RaiseRead[] {
  return read?.raised.get(call) ?? [{ call, exception: null, under: {} }];
}

/** What a branch says about the raise it ends at: the handlers around it, and the call when the raise is in the method that runs. */
function underRaise(
  { call, under, raisedAtCalls }: Omit<EndingCall, "terminal">,
  effects: readonly InvocationSite[],
): Pick<RawBranch, "raised" | "caughtBy" | "raisedAtCalls" | "endedBy"> {
  if (raisedAtCalls === undefined) {
    return under ?? {};
  }
  const site = effects.find((one) => one.call.id === call.id);
  return {
    ...under,
    raisedAtCalls,
    ...(site === undefined ? {} : { endedBy: site.effect }),
  };
}

/** The calls that end a path, without the ones whose own paths take the place of the call. */
function withoutHandedOver(
  calls: Iterable<RbNode>,
  handedOver: readonly RbNode[],
): NodeSet {
  const handed = new NodeSet(handedOver);
  return new NodeSet([...calls].filter((call) => !handed.has(call)));
}

/** The `rescue` clauses a method or a block has of its own. */
function rescuesOf(body: RbNode): RbNode[] {
  return children(body).filter((child) => child.type === "rescue");
}

/** A call that ends the method's run, with the terminal it ends on. */
export interface EndingCall {
  call: RbNode;
  terminal: RawTerminal;
  /** Set for a raise: the handlers written around it. */
  under?: UnderHandlers;
  /** Set for a call of a project method that always raises. */
  raisedAtCalls?: true;
  /** Set for a library's call that raises on some runs: the test on which it comes back, and the class it raises otherwise. */
  sometimes?: { readonly unless: Predicate; readonly raises: RaisedClass };
}

/**
 * The terminal for a path that returns at `statement`, or runs off the
 * end of a `rescue` clause when `statement` is one, or of the body when
 * it is null. A caller whose library reads the value a method returns
 * decides what each path ends on.
 */
export type ReturnEnding = (
  statement: RbNode | null,
  location: Range,
) => RawTerminal;

/** The ending for a caller that doesn't read the returned value. A path off the end of a clause doesn't need its own then. */
function returnWithoutValue(
  _statement: RbNode | null,
  location: Range,
): RawTerminal {
  return returnTerminal(location);
}

export function returnTerminal(location: Range): RawTerminal {
  return {
    kind: "return",
    statusCode: null,
    body: null,
    exceptionType: null,
    message: null,
    component: null,
    renderTree: null,
    delegateTarget: null,
    emitEvent: null,
    location,
  };
}

/**
 * One branch per path a body can respond on. Null when the pack declares no
 * response calls, or when the method has no body, and then the caller keeps
 * its own single branch.
 */
export function responseBranches(
  method: RbNode,
  pattern: ControllerActions,
  effects: readonly InvocationSite[],
  extraEffects: readonly PlacedEffect<Effect>[] | undefined,
  options: BranchOptions = {},
): RawBranch[] | null {
  const declarations = pattern.responseStatusCalls ?? [];
  const body = field(method, "body");
  if (declarations.length === 0 || body === null) {
    return null;
  }

  const responders: Responders = {
    byName: declarationsByName(declarations),
    locals: localNamesIn(method),
    helper: options.respondingHelper,
    check: (call, declaration) => ({
      kind: "sometimes",
      branches: checkedByLibrary(
        call,
        declaration.name,
        readingOfCall(
          call,
          declaration,
          pattern.statusCodeNames ?? {},
          options,
        ),
        pattern,
      ),
    }),
  };
  const claimed = claimedIn(method, options.facts);
  const responses = collectResponseCalls(body, responders, []);
  const returns = collectReturns(body, []);
  const handOffs = sometimesRespondingCalls(
    method,
    responders,
    pattern,
    options,
  );
  const raisingCalls = withoutHandedOver(
    options.raises?.raisingCalls ?? [],
    handOffs.map(({ call }) => call),
  );
  const raises =
    options.raises === undefined ? [] : raisesIn(method, claimed, raisingCalls);
  const statusNames = pattern.statusCodeNames ?? {};
  const writes = statusWritesIn(
    body,
    pattern.statusWrites ?? [],
    responders.locals,
    { names: statusNames, facts: options.facts },
  );
  const enumerated = enumerateWithCalls({
    body: outsideStatements(body),
    own: [...responses, ...returns, ...raises],
    sent: responses,
    asked: [...returns, ...raises],
    calls: handOffs.map(({ call }) => call),
    marks: writes.map((write) => write.node),
    lower: (asked) =>
      lowerRubyBody(body, asked, {
        responseCalls: responses,
        formatSwitch: pattern.formatSwitch,
        claimed,
        endings: true,
        raisingCalls,
        catchers: options.raises?.catchers,
        facts: options.facts,
      }),
  });
  const homes = enumerated.lowered.terminalHome;
  // Two writes in one statement share a key, and the later one counts.
  const writesAt = new Map<number, Reading<number>>();
  writes.forEach((write, index) => {
    const key = enumerated.markKeys[index];
    if (key !== undefined) {
      writesAt.set(key.id, write.reading);
    }
  });

  // A `return` responds with whatever Rails renders implicitly, so it is
  // an outcome of its own. One whose value is a response call is that
  // call's outcome and not a second one.
  const responding = new Set(responses.map((node) => homes.get(node)));
  const bareReturns = returns.filter((node) => {
    const home = homes.get(node);
    return home !== undefined && !responding.has(home);
  });
  const terminals = [...responses, ...bareReturns];

  const reading: ConditionReading = {
    inputs: conditionInputs(
      method,
      [...enumerated.byTerminal.values(), enumerated.fallthrough].flat(),
      options.facts,
    ),
    facts: options.facts,
    settled: new Map(),
    responded:
      pattern.respondedQuery === undefined
        ? undefined
        : { name: pattern.respondedQuery, locals: responders.locals },
  };
  const conditionsOf = (path: readonly PathCondition[]): RawCondition[] =>
    path.map((condition) => conditionOf(condition, reading));
  const outcomes: Outcome[] = [];
  for (const terminal of terminals) {
    const responder = responderOf(terminal, responders);
    const reading =
      responder === undefined
        ? absentReading
        : readingOfResponder(terminal, responder, statusNames, options);
    const body =
      responder?.kind === "declared"
        ? bodyReadingOfCall(terminal, responder.declaration, options.facts)
        : undefined;
    const loopAround = enumerated.placement.get(terminal)?.loopAround;
    const passed = enumerated.marks.get(terminal) ?? [];
    const caught = enumerated.caughtThrows.get(terminal) ?? [];
    for (const [at, path] of (
      enumerated.byTerminal.get(terminal) ?? []
    ).entries()) {
      outcomes.push({
        conditions: conditionsOf(path),
        reading: withStatusSet(reading, passed[at], writesAt),
        ...(body === undefined ? {} : { body }),
        location: rangeOf(terminal),
        loopAround,
        ...skippedBy(caught[at]),
        // A bare `return` wrote no response, so a filter that takes it
        // hands the request on the same as one that reaches its end.
        ...(responder === undefined ? { fellThrough: true } : {}),
      });
    }
  }
  for (const [at, path] of enumerated.fallthrough.entries()) {
    outcomes.push({
      conditions: conditionsOf(path),
      reading: withStatusSet(
        absentReading,
        enumerated.fallthroughMarks[at],
        writesAt,
      ),
      location: rangeOf(method),
      fellThrough: true,
      ...skippedBy(enumerated.fallthroughCaughtThrows[at]),
    });
  }

  const read = options.raises;
  const placed: PlacedBodyEffects = { effects, extraEffects };
  const raisedOnPaths = raises.flatMap((call) => {
    const loopAround = enumerated.placement.get(call)?.loopAround;
    const paths = enumerated.byTerminal.get(call) ?? [];
    const caughtOnPaths = enumerated.caughtThrows.get(call) ?? [];
    return raisedAt(read, call).flatMap((raise) => {
      const terminal = raisedTerminal(
        pattern,
        raise.exception,
        read?.handlers ?? [],
        rangeOf(call),
      );
      const ending = underRaise(raise, effects);
      return paths.map((path, index): BranchOnPath<RbNode> => {
        const caughtThrows = caughtOnPaths[index] ?? [];
        const branch = withEffectsThatRun(
          {
            conditions: conditionsOf(path),
            terminal,
            effects: [],
            location: terminal.location,
            ...loopAroundOf({ loopAround }),
            ...skippedBy(caughtThrows),
            ...ending,
            isDefault: false,
          },
          placed,
        );
        return { branch, terminal: call, caughtThrows };
      });
    });
  });
  const raised = carryRethrows(raisedOnPaths, (call) =>
    rethrownBegin(call, options.facts),
  );

  if (outcomes.length === 0 && raised.length === 0) {
    return null;
  }
  const own = outcomes.map((outcome) =>
    branchOf(outcome, pattern, NO_EFFECTS, options),
  );
  const pathsTo = (key: RbNode | undefined) =>
    key === undefined ? [] : (enumerated.byTerminal.get(key) ?? []);
  // This walk splits a ternary or an `or` that has a response in one arm,
  // so it knows the test a helper in the other arm runs under.
  const sites = handOffs.map(({ site }, index) => ({
    ...site,
    preconditions: sharedGatingConditions(
      pathsTo(enumerated.keys[index]),
      placeOfTest,
    ),
  }));
  const reaching = sites.flatMap((site, index) => {
    const key = enumerated.keys[index];
    const loopAround =
      key === undefined ? undefined : enumerated.placement.get(key)?.loopAround;
    const paths = pathsTo(key);
    const caught =
      key === undefined ? [] : (enumerated.caughtThrows.get(key) ?? []);
    return paths.map(
      (path, at): RawBranch => ({
        conditions: conditionsOf(path),
        ...reachingEnd(site),
        effects: [],
        ...loopAroundOf({ loopAround }),
        ...skippedBy(caught[at]),
        isDefault: false,
      }),
    );
  });
  return [
    ...splitAtHandOffs([...own, ...reaching], sites).map((branch) =>
      withEffectsThatRun(branch, placed),
    ),
    ...raised,
  ];
}

const NO_EFFECTS: PlacedBodyEffects = { effects: [] };

/**
 * Each call in the body to a helper that responds on some of its paths.
 * A path on which the helper responds ends at the call, the way a path
 * ends at a response the action writes itself.
 */
function sometimesRespondingCalls(
  method: RbNode,
  responders: Responders,
  pattern: ControllerActions,
  options: BranchOptions,
): HandOffCall<RbNode>[] {
  const body = methodBody(method, {
    facts: options.facts,
    formatSwitch: pattern.formatSwitch,
  });
  const calls =
    body === null
      ? new Map<RbNode, readonly RawBranch[]>()
      : sometimesResponding(body.body, responders, new Map());
  if (calls.size === 0) {
    return [];
  }
  const siteOf = effectSitesIn(body, [...calls.keys()]);
  return [...calls].map(([call, helper]) => {
    const handed = handOffAt(call, siteOf(call), helper, rangeOf(call));
    return { ...handed, site: { ...handed.site, writesResponse: true } };
  });
}
