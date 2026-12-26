/**
 * The calls a body makes, as invocation effects. A call written under an
 * `if` records that test as a precondition, and the IR treats a call
 * with preconditions as one that does not always run.
 */

import { withSecrets } from "@suss/behavioral-ir";
import { sharedGatingConditions, statementSites } from "@suss/extractor";
import { classMemberName, hasMemberNamed } from "@suss/resolution";
import { secretsIn, settledLiteralOf } from "@suss/values";

import {
  children,
  field,
  hashKeyName,
  isLambdaArgument,
  MODULE_SCOPE_STOPS,
  type NodeSet,
  OWN_BODY_TYPES,
  pairValue,
  rangeOf,
  readAsType,
  runsInPlace,
  spanOf,
  statementsOf,
} from "../ast.js";
import { catchersIn } from "../caughtBy.js";
import { claimedBodyOf, claimedIn, isClaimed } from "../claims.js";
import { RUBY_EXCEPTIONS } from "../exceptionClasses.js";
import { SUBSCRIPT_METHOD } from "../facts/languageWords.js";
import { evaluatedValue } from "../values/evaluator.js";
import {
  isBareMethodCall,
  localNamesIn,
  localsVisibleIn,
} from "./bareCalls.js";
import { raisingCallsIn } from "./callsThatRaise.js";
import { type Catchers, lowerRubyBody, outsideStatements } from "./lowering.js";
import { placeOfTest } from "./testPlaces.js";

import type { Effect } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  ConditionInfo,
  EffectArg,
  PlacedEffect,
  RawEffect,
  StatementSites,
} from "@suss/extractor";
import type { RbFormatSwitch } from "../pack.js";
import type { RbNode } from "../parser.js";

type InvocationEffect = Extract<RawEffect, { type: "invocation" }>;

/** `raise` is a call in Ruby, but it leaves the method instead of doing work. */
const RAISE_NAMES = new Set(["raise", "fail"]);

/** The literal an argument comes down to, or null when it does not come down to one. */
function literalArgOf(
  node: RbNode,
  facts: Database | undefined,
): EffectArg | null {
  // The evaluator settles `ENV.fetch("KEY", nil)` on nil, so only a nil the caller wrote counts.
  if (node.type === "nil") {
    return { kind: "null" };
  }
  const value = evaluatedValue(node, facts);
  const literal = settledLiteralOf(value);
  if (typeof literal === "string") {
    return withSecrets({ kind: "string", value: literal }, secretsIn(value));
  }
  if (typeof literal === "number") {
    return { kind: "number", value: literal };
  }
  if (typeof literal === "boolean") {
    return { kind: "boolean", value: literal };
  }
  return null;
}

/** The calls another call's text already shows, so each counts on its own only when the walk follows it. */
export function innerLinks(calls: readonly RbNode[]): ReadonlySet<number> {
  const listed = new Set(calls.map((call) => call.id));
  const links = new Set<number>();
  for (const call of calls) {
    const receiver = field(call, "receiver");
    // A call with no arguments keeps the rule for those calls, gaps and all.
    if (
      receiver === null ||
      !listed.has(receiver.id) ||
      mayBeNoCall(receiver)
    ) {
      continue;
    }
    if (readAsType(receiver) === "identifier" || !isArglessReceiverCall(call)) {
      links.add(receiver.id);
    }
  }
  return links;
}

/**
 * The calls to report out of everything a body writes: one per chain,
 * plus the calls only the walk can settle that `keeps` accepts. Those are
 * a call with no arguments, which may be a property read, a subscript,
 * which may take an entry out of a hash, and a link of a chain, which may
 * run a project method.
 */
export function callsReported(
  written: readonly RbNode[],
  keeps: (call: RbNode) => boolean,
): RbNode[] {
  const links = innerLinks(written);
  return written.filter((call) =>
    mayBeNoCall(call) || links.has(call.id) ? keeps(call) : true,
  );
}

/** Whether only what the receiver turns out to be says that this is a call. */
export function mayBeNoCall(node: RbNode): boolean {
  return isSubscript(node) || isArglessReceiverCall(node);
}

/** `config["PORT"]`, which runs the `[]` of config's class when it has one. */
export function isSubscript(node: RbNode): boolean {
  return node.type === "element_reference";
}

/** What a call is sent to, or null for one written as a bare name. */
export function receiverOf(call: RbNode): RbNode | null {
  return field(call, isSubscript(call) ? "object" : "receiver");
}

/**
 * The method name a call invokes. A bare call is an identifier, and its
 * text is the name. The `.()` shorthand has no `method` field, so it is
 * reported as `call`; without that branch the fallback would take the
 * receiver's text as the method name.
 */
export function calleeMethodName(call: RbNode): string | undefined {
  if (readAsType(call) === "identifier") {
    return call.text;
  }

  if (isSubscript(call)) {
    return SUBSCRIPT_METHOD;
  }
  const method = field(call, "method");
  if (method !== null) {
    return method.text;
  }
  return field(call, "receiver") !== null ? "call" : children(call)[0]?.text;
}

/**
 * Whether a call has a receiver and no argument list. Ruby has no
 * separate syntax for a property read, so `config.host` and `c.run`
 * parse the same way, and which one a call is depends on what its
 * receiver turns out to be. `bodyCalls` keeps these calls, and each
 * reader decides which of them count. `handler.call` is excluded,
 * because it runs the Proc the receiver refers to, and the walk resolves
 * it through the caller.
 */
export function isArglessReceiverCall(node: RbNode): boolean {
  if (field(node, "receiver") === null || field(node, "arguments") !== null) {
    return false;
  }
  return calleeMethodName(node) !== "call";
}

function isRaise(node: RbNode): boolean {
  const method = field(node, "method") ?? children(node)[0] ?? null;
  return (
    field(node, "receiver") === null &&
    method !== null &&
    RAISE_NAMES.has(method.text)
  );
}

/** Methods the pack says the library defines, so a receiverless call to one of them is not project work. */
export type InheritedMethods = ReadonlySet<string>;

const NO_INHERITED_METHODS: InheritedMethods = new Set<string>();

/** For a reader with no reach walk behind it, no call without arguments counts, and no link of a chain. */
const NO_ARGLESS_CALLS = (): boolean => false;

/** For a reader whose list the reach walk finishes, every call without arguments and every link of a chain counts until the walk removes the ones that reach nothing. */
export const EVERY_ARGLESS_CALL = (): boolean => true;

/** Whether this is a receiverless call to a method the library defines. */
function isInherited(node: RbNode, inherited: InheritedMethods): boolean {
  const method = field(node, "method");
  return (
    field(node, "receiver") === null &&
    method !== null &&
    inherited.has(method.text)
  );
}

function isCall(
  node: RbNode,
  { locals, inherited, facts }: CallsWanted,
): boolean {
  if (node.type === "call") {
    return !isRaise(node) && !isInherited(node, inherited);
  }

  if (isSubscript(node)) {
    return !isAssigned(node) && facts !== undefined && writesSubscripts(facts);
  }
  return (
    isBareMethodCall(node, locals) &&
    !RAISE_NAMES.has(node.text) &&
    !inherited.has(node.text)
  );
}

/** `config["PORT"] = port` runs `[]=`, which isn't read as a call. */
function isAssigned(subscript: RbNode): boolean {
  const { parent } = subscript;
  return (
    parent?.type === "left_assignment_list" ||
    (parent?.type === "assignment" &&
      field(parent, "left")?.id === subscript.id)
  );
}

/** Whether any class of the run writes a `[]`, on its instances or on itself. */
function writesSubscripts(facts: Database): boolean {
  const onInstances = hasMemberNamed(facts, SUBSCRIPT_METHOD);
  const onClasses = hasMemberNamed(facts, classMemberName(SUBSCRIPT_METHOD));
  return onInstances || onClasses;
}

/** A body, and what decides which of its nodes are calls. */
interface CallsWanted extends ReadableBody {
  readonly inherited: InheritedMethods;
}

function collectCalls(
  node: RbNode,
  read: CallsWanted,
  found: RbNode[],
): RbNode[] {
  for (const child of children(node)) {
    if (
      (read.stops.has(child.type) &&
        !isLambdaArgument(child) &&
        read.runsNow?.(child) !== true) ||
      isClaimed(child, read.claimed)
    ) {
      continue;
    }
    if (isCall(child, read)) {
      found.push(child);
    }
    collectCalls(child, read, found);
  }
  return found;
}

/** The statements a reader walks, the names that are locals in them, and the child types whose statements belong to something else. */
export interface ReadableBody {
  readonly body: RbNode;
  readonly locals: ReadonlySet<string>;
  readonly stops: ReadonlySet<string>;
  /** The blocks and lambdas a pack claims as units of their own, by node id. Their statements are read on their own summaries. */
  readonly claimed?: ReadonlySet<number>;
  /** Whether a node of one of the `stops` types runs with the body anyway, so its statements are read as part of it. */
  readonly runsNow?: (node: RbNode) => boolean;
  /** The pack's format switch, when the body is an action or a filter. Its arms then guard the calls in them. */
  readonly formatSwitch?: RbFormatSwitch | undefined;
  /** Which `rescue` clauses may catch each raise in the body. */
  readonly catchers?: Catchers;
  /** The calls in the body of project methods that always raise. */
  readonly raisingCalls?: NodeSet;
  /** The run's facts, which say which calls rescue what their block raises. */
  readonly facts?: Database | undefined;
}

/** What a reader knows about the run, and about the method, when it asks for a method's body. */
export interface MethodBodyOptions {
  readonly facts?: Database | undefined;
  readonly formatSwitch?: RbFormatSwitch | undefined;
}

/**
 * A method's own body to read, or null when the method has none. Given
 * the run's facts, the blocks a pack claims are left out of it, and a
 * claimed block's own body is read with its method's locals.
 */
export function methodBody(
  definitionNode: RbNode,
  { facts, formatSwitch }: MethodBodyOptions = {},
): ReadableBody | null {
  // Ruby's own classes are enough here: a class the run reads further may
  // be caught on fewer paths, and those paths are the branches' own.
  const catchers = catchersIn(definitionNode, RUBY_EXCEPTIONS, facts);
  const passed = {
    ...(formatSwitch === undefined ? {} : { formatSwitch }),
    ...(facts === undefined ? {} : { facts }),
    ...(catchers === undefined ? {} : { catchers }),
    raisingCalls: raisingCallsIn(definitionNode, facts),
  };
  const ownBody = claimedBodyOf(definitionNode, facts);
  if (ownBody !== null) {
    return { ...ownBody, ...passed };
  }
  const body = statementsOf(definitionNode);
  if (body === null) {
    return null;
  }

  const claimed = claimedIn(definitionNode, facts);
  return {
    body,
    locals: localsVisibleIn(definitionNode),
    stops: OWN_BODY_TYPES,
    ...(claimed === undefined ? {} : { claimed }),
    ...passed,
  };
}

/**
 * What a file runs as it loads: the statements written outside every
 * definition, and outside every block other than one Ruby runs in place.
 */
export function moduleScopeBody(root: RbNode): ReadableBody {
  return {
    body: root,
    locals: localNamesIn(root, MODULE_SCOPE_STOPS, runsInPlace),
    stops: MODULE_SCOPE_STOPS,
    runsNow: runsInPlace,
  };
}

/**
 * The calls a file writes at module scope inside a block it hands to a
 * method that decides whether the block runs, such as a Rake `task`. They
 * are not what the file does as it loads, so the walk records each one
 * that lands in the project as a call it did not follow. A block a pack
 * claims as a unit of its own is read on that unit.
 */
export function handedBlockCalls(
  root: RbNode,
  facts: Database | undefined,
  inherited: InheritedMethods = NO_INHERITED_METHODS,
): RbNode[] {
  const outer = moduleScopeBody(root);
  const claimed = claimedIn(root, facts);
  return handedBlocksIn(root, claimed, []).flatMap((block) =>
    bodyCalls(
      {
        ...outer,
        body: block,
        locals: new Set([
          ...outer.locals,
          ...localNamesIn(block, MODULE_SCOPE_STOPS, runsInPlace),
        ]),
        ...(claimed === undefined ? {} : { claimed }),
      },
      inherited,
      facts,
    ),
  );
}

/** The module-scope blocks that do not run in place, in source order. */
function handedBlocksIn(
  node: RbNode,
  claimed: ReadonlySet<number> | undefined,
  found: RbNode[],
): RbNode[] {
  for (const child of children(node)) {
    if (isClaimed(child, claimed) || OWN_BODY_TYPES.has(child.type)) {
      continue;
    }
    if (MODULE_SCOPE_STOPS.has(child.type) && !runsInPlace(child)) {
      found.push(child);
      continue;
    }
    handedBlocksIn(child, claimed, found);
  }
  return found;
}

/**
 * Every call this body makes. A raise does not count, and neither does a
 * call to a method the pack says the library defines. Calls with no
 * arguments are included, and so are the subscripts when `facts` says that
 * a class of the run has a `[]`. `mayBeNoCall` identifies both, so each
 * reader can decide whether they count.
 */
export function bodyCalls(
  read: ReadableBody,
  inherited: InheritedMethods = NO_INHERITED_METHODS,
  facts?: Database | undefined,
): RbNode[] {
  return collectCalls(read.body, { ...read, inherited, facts }, []);
}

/** The callee as written, for a reader to match against. A subscript's is the call it stands for, `config.[]`. */
export function calleeText(call: RbNode): string {
  const receiver = receiverOf(call);
  const method = calleeMethodName(call);
  if (method === undefined) {
    return call.text;
  }

  return receiver === null ? method : `${receiver.text}.${method}`;
}

export function argOf(node: RbNode, facts: Database | undefined): EffectArg {
  const literal = literalArgOf(node, facts);
  if (literal !== null) {
    return literal;
  }
  if (node.type === "call" && !isArglessReceiverCall(node)) {
    return {
      kind: "call",
      callee: calleeText(node),
      args: argsOf(node, facts),
    };
  }
  return { kind: "identifier", name: node.text };
}

/**
 * The positional arguments in order, then the keyword arguments in one
 * entry by name, since a keyword fills the parameter of its name and
 * not the one at its place. A key the call computes goes under its text.
 */
function argsOf(call: RbNode, facts: Database | undefined): EffectArg[] {
  const written = argumentNodes(call).filter(
    (child) => child.type !== "comment",
  );
  const positional = written
    .filter((child) => child.type !== "pair")
    .map((child) => argOf(child, facts));
  const fields: Record<string, EffectArg> = {};
  for (const pair of written) {
    const key = pair.type === "pair" ? field(pair, "key") : null;
    const value = key === null ? null : pairValue(pair);
    if (key !== null && value !== null) {
      fields[hashKeyName(key) ?? key.text] = argOf(value, facts);
    }
  }
  return Object.keys(fields).length === 0
    ? positional
    : [...positional, { kind: "keywords", fields }];
}

function argumentNodes(call: RbNode): readonly RbNode[] {
  if (!isSubscript(call)) {
    return children(field(call, "arguments"));
  }
  const object = receiverOf(call);
  return children(call).filter((child) => child.id !== object?.id);
}

/**
 * The calls a body makes, each with the conditions that must hold for it
 * to run. A call with no gate has no preconditions, and the IR treats it
 * as always running.
 *
 * `keepsArglessCall` decides which calls with no arguments count. Ruby
 * writes a property read the same way, and only the reach walk settles
 * which one an expression is. A caller whose list the walk finishes
 * keeps them all, and a caller with no walk keeps none.
 */
export function invocationEffects(
  definitionNode: RbNode,
  inherited: InheritedMethods = NO_INHERITED_METHODS,
  keepsArglessCall: (call: RbNode) => boolean = NO_ARGLESS_CALLS,
  facts?: Database | undefined,
): InvocationEffect[] {
  return invocationSites(
    definitionNode,
    inherited,
    keepsArglessCall,
    facts,
  ).map((site) => site.effect);
}

/** An effect a reader built from the source, and the node it built it from. */
export interface EffectAt {
  effect: Effect;
  at: RbNode;
}

/** One call a body makes, beside the effect recorded for it and where it is written. */
export interface InvocationSite extends PlacedEffect<InvocationEffect> {
  call: RbNode;
}

/** The same, keeping each effect's call, for a reader that has to go back to it. */
export function invocationSites(
  definitionNode: RbNode,
  inherited: InheritedMethods = NO_INHERITED_METHODS,
  keepsArglessCall: (call: RbNode) => boolean = NO_ARGLESS_CALLS,
  facts?: Database | undefined,
): InvocationSite[] {
  const read = methodBody(definitionNode, { facts });
  if (read === null) {
    return [];
  }
  return invocationSitesIn(read, inherited, keepsArglessCall, facts);
}

/** The same, for the statements a file runs as it loads. */
export function moduleScopeInvocationEffects(
  root: RbNode,
  inherited: InheritedMethods = NO_INHERITED_METHODS,
  keepsArglessCall: (call: RbNode) => boolean = NO_ARGLESS_CALLS,
  facts?: Database | undefined,
): InvocationEffect[] {
  return invocationSitesIn(
    moduleScopeBody(root),
    inherited,
    keepsArglessCall,
    facts,
  ).map((site) => site.effect);
}

/**
 * The same, for a body already read, such as a block a pack claims as a
 * unit of its own. `runFacts` say which subscripts are calls, for a reader
 * that leaves the arguments as they are written and passes no `facts`.
 */
export function invocationSitesIn(
  read: ReadableBody,
  inherited: InheritedMethods = NO_INHERITED_METHODS,
  keepsArglessCall: (call: RbNode) => boolean = NO_ARGLESS_CALLS,
  facts?: Database | undefined,
  runFacts: Database | undefined = facts,
): InvocationSite[] {
  const calls = callsReported(
    bodyCalls(read, inherited, runFacts),
    keepsArglessCall,
  );
  if (calls.length === 0) {
    return [];
  }

  const sites = sitesIn(read, calls);
  return calls.map((call) => {
    const conditions = sharedGatingConditions(sites.pathsTo(call), placeOfTest);
    const location = rangeOf(call);
    placeByLocation.set(location, callPlace(call));
    return {
      call,
      effect: {
        type: "invocation",
        callee: calleeText(call),
        args: argsOf(call, facts),
        async: false,
        ...(conditions.length > 0 ? { preconditions: conditions } : {}),
        location,
      },
      site: sites.siteOf(call, conditions),
    };
  });
}

/** An effect records only its lines, which two calls with the same text can share, so each call's offsets are kept by the location its effect has. */
const placeByLocation = new WeakMap<object, string>();

/** What tells one call in a file from every other call in it. */
export function callPlace(call: RbNode): string {
  const { start, end } = spanOf(call);
  return `${calleeText(call)}\u0000${start}\u0000${end}`;
}

/** The `callPlace` of the call an effect was built from. */
export function placeOfEffect(effect: InvocationEffect): string | undefined {
  return effect.location === undefined
    ? undefined
    : placeByLocation.get(effect.location);
}

/** The paths to the statement each of these nodes is written in, and where each one is. */
function sitesIn(
  read: ReadableBody,
  nodes: readonly RbNode[],
): StatementSites<RbNode, RbNode> {
  const { body } = read;
  return statementSites(nodes, {
    body: outsideStatements(body),
    lower: (terminals) =>
      lowerRubyBody(body, terminals, {
        claimed: read.claimed,
        formatSwitch: read.formatSwitch,
        catchers: read.catchers,
        raisingCalls: read.raisingCalls,
        facts: read.facts,
      }),
    firstLine: (node) => rangeOf(node).start,
  });
}

/**
 * The paths through a method to the statement one call is written in,
 * for a reader that builds the conditions on them itself.
 */
export function pathsToCall(
  definitionNode: RbNode,
  call: RbNode,
  facts: Database | undefined,
): readonly ConditionInfo<RbNode>[][] | undefined {
  const read = methodBody(definitionNode, { facts });
  return read === null ? undefined : sitesIn(read, [call]).pathsTo(call);
}

/**
 * Where each of these nodes is written in the body, for an effect a pack
 * recognized at one of them to be placed on branches by.
 */
export function effectSitesIn(
  read: ReadableBody | null,
  nodes: readonly RbNode[],
): StatementSites<RbNode, RbNode>["plainSiteOf"] {
  if (read === null || nodes.length === 0) {
    return (node) => ({ line: rangeOf(node).start });
  }
  const sites = sitesIn(read, nodes);
  return (node, readGuard) => sites.plainSiteOf(node, readGuard, placeOfTest);
}
