/**
 * returnedHelper.ts: a return of a call to a project function that
 * builds the response.
 *
 *   return logAndRespond("Done.", { status: 202 });
 *
 * Nothing at the return matches the pack's `new Response(...)`, which is
 * written inside the helper. The helper is read with the caller's
 * response patterns, its parameters replaced by what this call passed,
 * and each response it builds becomes a response of the caller at the
 * caller's own return. The README says which patterns apply in a helper.
 */

import { Node, SyntaxKind } from "ts-morph";

import { predicateRefs } from "@suss/behavioral-ir";
import { handOffEnding } from "@suss/extractor";

import { conditionNodeOf } from "../conditions.js";
import { propertyOf, writtenInObject } from "../discovery/resolveValue.js";
import {
  declarationsOfNamesIn,
  namesAParameter,
  oneLineOf,
} from "../discovery/shared.js";
import { namesTakenAgainIn } from "../helperArguments.js";
import { endLineOf, lineRangeOf, startLineOf } from "../lines.js";
import { inCallerTerms } from "../responseHandOff.js";
import { sharedByUnits } from "../sharedByUnits.js";
import { resolveSubject, takenOff } from "../subjects.js";
import { propertyTakenBy } from "../walk/bindingPattern.js";
import {
  crossesNestedFunctionScope,
  type DescentBarriers,
  isDescentStop,
} from "../walk/descent.js";
import { forEachDescendantOfKinds } from "../walk/rawDescent.js";
import { peelSyntax, peelValue } from "../walk/unwrap.js";
import {
  bindArguments,
  branchCanRun,
  type HelperFunction,
  projectFunctionCalled,
  type ResolveCallee,
} from "./helperResolution.js";
import {
  tryMatchFunctionCall,
  tryMatchParameterMethodCall,
} from "./returns.js";
import { addressesPassed, isOnParameter } from "./shared.js";

import type { Predicate, ValueRef } from "@suss/behavioral-ir";
import type {
  RawBranch,
  RawCondition,
  RawTerminal,
  TerminalPattern,
} from "@suss/extractor";
import type { CallExpression, Expression } from "ts-morph";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";
import type { Substitutions } from "../helperArguments.js";
import type { OriginatesFrom } from "../resolve/invocationEffects.js";
import type { HelperRead } from "../responseHelpers.js";
import type { AddressAt, FoundTerminal } from "./shared.js";

/** What reading a returned response helper gives: its branches and any unread return count. */
export interface ReturnedHelperRead {
  branches: RawBranch[];
  unreadReturns: number;
  /** Active stack keys skipped due to recursion when this helper was read. */
  cyclePrunedKeys?: readonly string[];
}

/** A helper being read for one call: what its parameters were passed, and the functions read on the way to it. */
export interface HelperCall {
  substitutions: Substitutions;
  reading: readonly Node[];
  /** The reads of functions the unit hands its response to, kept for a later call that passes the same. */
  reads?: Map<string, HelperRead>;
  /** The reads of returned response helpers, kept for a later call in the same unit that passes the same. */
  returnedReads?: Map<string, ReturnedHelperRead>;
  /** Keys of active returned-helper calls on the stack, to stop recursion on identical calls. */
  returnedKeys?: readonly string[];
  /** True when reading a helper whose returned value becomes the caller's response. */
  returnedValue?: true;
  /** Active stack keys skipped due to cycle avoidance while reading this call. */
  cyclePrunedKeys?: Set<string>;
}

/** What the caller's terminals are read with, so the helper's are read the same way. */
export interface HelperLookups {
  resolution: ResolutionStore | undefined;
  originatesFrom: OriginatesFrom | undefined;
  resolveCallee: ResolveCallee | undefined;
  /** Set when the function being read is itself a helper read for a caller. */
  within?: HelperCall;
}

/** The terminal walk over a helper's body, which the orchestrator passes in. */
export type ReadHelper = (
  helper: HelperFunction,
  patterns: TerminalPattern[],
  call: HelperCall,
) => FoundTerminal[];

/** A call in return position whose returned helper builds responses, with its spliced branches. */
export interface ReturnedHelperSite {
  /** The node visited in `func`'s descendant walk (ReturnStatement, or CallExpression for concise arrows). */
  visitNode: Node;
  /** Where the terminal goes in the caller: the ReturnStatement or concise ArrowFunction. */
  anchor: Node;
  /** The return statement or concise arrow body expression. */
  source: Node;
  /** The call to the helper. */
  call: CallExpression;
  /** Marker terminal placed at `anchor` for path enumeration, then replaced by `branches`. */
  ending: RawTerminal;
  /** The helper's branches translated into the caller's terms. */
  branches: RawBranch[];
  /** Unread returns from inside the helper whose paths survived. */
  unreadReturns: number;
}

/** How many helpers deep a return is followed. */
const MAX_HELPER_DEPTH = 4;

const RETURNED_SITE_KINDS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.ReturnStatement,
  SyntaxKind.CallExpression,
]);

/**
 * Find every returned call to a project response helper in `func`, read its
 * branches via `readHelperBranches`, and translate them into `func`'s terms.
 */
export function returnedHelperCalls(
  func: FunctionRoot,
  patterns: readonly TerminalPattern[],
  barriers: DescentBarriers,
  lookups: HelperLookups,
  readHelperBranches: (
    helper: HelperFunction,
    helperPatterns: TerminalPattern[],
    call: HelperCall,
  ) => ReturnedHelperRead,
): ReturnedHelperSite[] {
  const reading = lookups.within?.reading ?? [];
  if (reading.length >= MAX_HELPER_DEPTH) {
    return [];
  }
  const returnedReads =
    lookups.within?.returnedReads ?? new Map<string, ReturnedHelperRead>();
  const sites: ReturnedHelperSite[] = [];
  forEachDescendantOfKinds(func, RETURNED_SITE_KINDS, (node) => {
    if (isDescentStop(node, func, barriers)) {
      return true;
    }
    if (crossesNestedFunctionScope(node, func)) {
      return false;
    }
    const site = returnedCallAt(node, func);
    if (site === null) {
      return false;
    }
    const inHelper = patternsInHelper(patterns, site.call, func).filter(
      ({ match }) => !isOnParameter(match),
    );
    if (
      inHelper.length === 0 ||
      namesAParameter(site.call.getExpression()) ||
      matchedWhereWritten(site.call, func, patterns, lookups)
    ) {
      return false;
    }
    const helper = projectFunctionCalled(site.call, lookups.resolveCallee);
    if (helper === null) {
      return false;
    }
    const substitutions = bindArguments(
      site.call.getArguments() as Expression[],
      helper,
      lookups.within?.substitutions,
    );
    const callStackKey = returnedStackKey(helper, inHelper, substitutions);
    const returnedKeys = lookups.within?.returnedKeys ?? [];
    if (returnedKeys.includes(callStackKey)) {
      lookups.within?.cyclePrunedKeys?.add(callStackKey);
      return false;
    }
    const remainingDepth = MAX_HELPER_DEPTH - reading.length;
    const sharedKey = returnedReadKey(
      helper,
      inHelper,
      substitutions,
      remainingDepth,
    );
    const nextCallBase = {
      substitutions,
      reading: [...reading, func],
      returnedReads,
      returnedKeys: [...returnedKeys, callStackKey],
      returnedValue: true as const,
    };
    const runRead = (): ReturnedHelperRead => {
      const cyclePruned = new Set<string>();
      const innerRead = readHelperBranches(helper, inHelper, {
        ...nextCallBase,
        cyclePrunedKeys: cyclePruned,
      });
      return cyclePruned.size === 0
        ? innerRead
        : { ...innerRead, cyclePrunedKeys: [...cyclePruned] };
    };
    let read: ReturnedHelperRead | undefined;
    if (lookups.resolution !== undefined) {
      const cached = sharedByUnits(
        lookups.resolution,
        `returned|${sharedKey}`,
        runRead,
      );
      read = usableSharedReturnedRead(
        cached,
        returnedKeys,
        lookups.within?.cyclePrunedKeys,
      );
    }
    if (read === undefined) {
      const stackKey = JSON.stringify([sharedKey, returnedKeys]);
      read = returnedReads.get(stackKey);
      if (read === undefined) {
        read = runRead();
        returnedReads.set(stackKey, read);
      }
    }
    const buildsResponse = read.branches.some(
      (branch) =>
        (branch.terminal.kind === "response" ||
          branch.terminal.kind === "delegate") &&
        branch.terminal.unreadSend !== true,
    );
    if (!buildsResponse) {
      return false;
    }
    const passed = parametersPassedForReturned(helper, site.call, func);
    const takenAgain = namesTakenAgainIn(helper);
    const ownParams = new Set(
      [...passed.keys()].filter((param) => !takenAgain.has(param)),
    );
    const nonRequestParams = new Set(
      [...ownParams].filter((param) => {
        const ref = passed.get(param);
        return ref === undefined || rootOf(ref).type !== "input";
      }),
    );
    const callText = oneLineOf(site.call);
    const branches = read.branches.map((branch) => {
      const depsPerCond = branch.conditions.map((cond) =>
        paramsDependedOnByCondition(cond, helper, ownParams),
      );
      const doubt =
        branch.terminal.unreadSend === true
          ? undefined
          : (branch.terminal.statusDoubt ??
            helperBranchDoubt(
              branch.conditions,
              depsPerCond,
              nonRequestParams,
              callText,
            ));
      const translated = inCallerTerms(branch, passed, takenAgain);
      recordTranslatedOpaqueDeps(
        branch.conditions,
        translated.conditions,
        depsPerCond,
        passed,
      );
      return doubt === undefined
        ? translated
        : {
            ...translated,
            terminal: { ...translated.terminal, statusDoubt: doubt },
          };
    });
    const survivingUnread = branches.some(
      (b) =>
        b.terminal.unreadSend === true ||
        (b.terminal.kind === "return" && b.terminal.statusDoubt !== undefined),
    )
      ? Math.max(
          read.unreadReturns,
          branches.filter((b) => b.terminal.unreadSend === true).length,
        )
      : 0;
    sites.push({
      visitNode: node,
      anchor: site.anchor,
      source: site.source,
      call: site.call,
      ending: handOffEnding(lineRangeOf(site.source)),
      branches,
      unreadReturns: survivingUnread,
    });
    return false;
  });
  return sites;
}

function usableSharedReturnedRead(
  cached: ReturnedHelperRead,
  returnedKeys: readonly string[],
  parentCyclePruned: Set<string> | undefined,
): ReturnedHelperRead | undefined {
  const missingFromStack =
    cached.cyclePrunedKeys?.some((k) => !returnedKeys.includes(k)) ?? false;
  if (missingFromStack) {
    return undefined;
  }
  if (cached.cyclePrunedKeys !== undefined && parentCyclePruned !== undefined) {
    for (const key of cached.cyclePrunedKeys) {
      parentCyclePruned.add(key);
    }
  }
  return cached;
}

function returnedStackKey(
  helper: FunctionRoot,
  patterns: readonly TerminalPattern[],
  substitutions: Substitutions,
): string {
  return returnedReadKey(helper, patterns, substitutions, 0);
}

function returnedReadKey(
  helper: FunctionRoot,
  patterns: readonly TerminalPattern[],
  substitutions: Substitutions,
  remainingDepth: number,
): string {
  const subsChain: unknown[] = [];
  let current: Substitutions | undefined = substitutions;
  while (current !== undefined) {
    subsChain.push([
      placeOf(current.helper),
      [...current.byParameter].map(([name, value]) => [
        name,
        value.getText(),
        declarationsOfNamesIn(value).map(placeOf),
      ]),
    ]);
    current = current.outer;
  }
  return JSON.stringify([placeOf(helper), patterns, remainingDepth, subsChain]);
}

const placeOf = (node: Node): string =>
  `${node.getSourceFile().getFilePath()}:${node.getStart()}`;

function parametersPassedForReturned(
  helper: FunctionRoot,
  call: CallExpression,
  caller: FunctionRoot,
): Map<string, ValueRef> {
  const args = call.getArguments();
  const passed = new Map<string, ValueRef>();
  for (const [position, parameter] of helper.getParameters().entries()) {
    if (parameter.isRestParameter()) {
      break;
    }
    const arg = args[position];
    const nameNode = parameter.getNameNode();
    if (Node.isIdentifier(nameNode)) {
      const localName = nameNode.getText();
      passed.set(
        localName,
        arg !== undefined && Node.isExpression(arg)
          ? resolveSubject(arg, caller)
          : { type: "unresolved", sourceText: localName },
      );
      continue;
    }
    if (Node.isObjectBindingPattern(nameNode)) {
      const argExpr =
        arg !== undefined && Node.isExpression(arg) ? arg : undefined;
      const obj = argExpr === undefined ? null : peelSyntax(argExpr);
      const argObj =
        obj !== null &&
        Node.isObjectLiteralExpression(obj) &&
        writtenInObject(obj).spreads.length === 0
          ? obj
          : null;
      const fallbackRef =
        argExpr === undefined ? null : resolveSubject(argExpr, caller);
      for (const element of nameNode.getDescendantsOfKind(
        SyntaxKind.BindingElement,
      )) {
        if (element.getParent() !== nameNode) {
          continue;
        }
        const local = element.getNameNode();
        if (!Node.isIdentifier(local)) {
          continue;
        }
        const localName = local.getText();
        const key = propertyTakenBy(element);
        if (argObj !== null && key !== null) {
          const written = propertyOf(argObj, key, undefined);
          if (written !== null && Node.isExpression(written)) {
            passed.set(localName, resolveSubject(written, caller));
            continue;
          }
        }
        if (fallbackRef !== null) {
          const taken = takenOff(element, fallbackRef);
          if (taken !== null) {
            passed.set(localName, taken);
            continue;
          }
        }
        passed.set(localName, { type: "unresolved", sourceText: localName });
      }
    }
  }
  return passed;
}

/**
 * Opaque/unstructured parameter dependencies propagated when a nested helper's
 * condition gets cloned into its caller's terms by `inCallerTerms`.
 */
const opaqueParamDeps = new WeakMap<RawCondition, ReadonlySet<string>>();

function helperBranchDoubt(
  conditions: readonly RawCondition[],
  depsPerCond: readonly ReadonlySet<string>[],
  nonRequestParams: ReadonlySet<string>,
  callText: string,
): string | undefined {
  if (nonRequestParams.size === 0) {
    return undefined;
  }
  for (let i = 0; i < conditions.length; i++) {
    const cond = conditions[i];
    const deps = depsPerCond[i];
    if (cond === undefined || deps === undefined) {
      continue;
    }
    if (
      cond.testedByFramework === true ||
      cond.readAndLeftOut === true ||
      cond.source === "catchBlock"
    ) {
      continue;
    }
    for (const param of deps) {
      if (nonRequestParams.has(param)) {
        return `suss couldn't tell whether \`${printedCondition(cond)}\` holds at \`${callText}\``;
      }
    }
  }
  return undefined;
}

function printedCondition(cond: RawCondition): string {
  const text = cond.sourceText.replace(/\s+/g, " ").trim();
  const shown = text.length > 80 ? `${text.slice(0, 77)}...` : text;
  return cond.polarity === "negative" ? `!(${shown})` : shown;
}

function paramsDependedOnByCondition(
  cond: RawCondition,
  helper: FunctionRoot,
  ownParams: ReadonlySet<string>,
): ReadonlySet<string> {
  if (
    cond.testedByFramework === true ||
    cond.readAndLeftOut === true ||
    cond.source === "catchBlock"
  ) {
    return new Set();
  }
  const deps = new Set<string>();
  if (cond.structured !== null) {
    for (const ref of predicateRefs(cond.structured)) {
      const root = rootOf(ref);
      if (root.type === "input" && ownParams.has(root.inputRef)) {
        deps.add(root.inputRef);
      }
    }
    collectCallCalleeRoots(cond.structured, deps, ownParams);
  }
  if (cond.structured === null || hasOpaqueOrUnresolved(cond.structured)) {
    const inherited = opaqueParamDeps.get(cond);
    if (inherited !== undefined) {
      for (const name of inherited) {
        if (ownParams.has(name)) {
          deps.add(name);
        }
      }
    }
    const expr = conditionNodeOf(cond);
    if (expr !== null) {
      collectParamsViaSubject(expr, helper, ownParams, deps);
    }
  }
  return deps;
}

function collectCallCalleeRoots(
  pred: Predicate,
  deps: Set<string>,
  ownParams: ReadonlySet<string>,
): void {
  if (pred.type === "call") {
    const rootName = pred.callee.split(/[.[]/, 1)[0] ?? "";
    if (rootName.length > 0 && ownParams.has(rootName)) {
      deps.add(rootName);
    }
    return;
  }
  if (pred.type === "negation") {
    collectCallCalleeRoots(pred.operand, deps, ownParams);
    return;
  }
  if (pred.type === "compound") {
    for (const op of pred.operands) {
      collectCallCalleeRoots(op, deps, ownParams);
    }
  }
}

function hasOpaqueOrUnresolved(pred: Predicate): boolean {
  if (pred.type === "opaque") {
    return true;
  }
  if (pred.type === "negation") {
    return hasOpaqueOrUnresolved(pred.operand);
  }
  if (pred.type === "compound") {
    return pred.operands.some(hasOpaqueOrUnresolved);
  }
  return predicateRefs(pred).some((ref) => rootOf(ref).type === "unresolved");
}

function collectParamsViaSubject(
  node: Node,
  helper: FunctionRoot,
  ownParams: ReadonlySet<string>,
  deps: Set<string>,
): void {
  const identifiers = Node.isIdentifier(node)
    ? [node]
    : node.getDescendantsOfKind(SyntaxKind.Identifier);
  for (const id of identifiers) {
    const parent = id.getParent();
    if (
      parent !== undefined &&
      Node.isPropertyAccessExpression(parent) &&
      parent.getNameNode() === id
    ) {
      continue;
    }
    const root = rootOf(resolveSubject(id, helper));
    if (root.type === "input" && ownParams.has(root.inputRef)) {
      deps.add(root.inputRef);
    }
  }
}

function recordTranslatedOpaqueDeps(
  origConditions: readonly RawCondition[],
  translatedConditions: readonly RawCondition[],
  depsPerCond: readonly ReadonlySet<string>[],
  passed: ReadonlyMap<string, ValueRef>,
): void {
  for (let i = 0; i < origConditions.length; i++) {
    const orig = origConditions[i];
    const translated = translatedConditions[i];
    const deps = depsPerCond[i];
    if (orig === undefined || translated === undefined || deps === undefined) {
      continue;
    }
    if (
      deps.size === 0 ||
      (orig.structured !== null && !hasOpaqueOrUnresolved(orig.structured))
    ) {
      continue;
    }
    const callerParams = new Set<string>();
    for (const param of deps) {
      const ref = passed.get(param);
      if (ref !== undefined) {
        const root = rootOf(ref);
        if (root.type === "input") {
          callerParams.add(root.inputRef);
        }
      }
    }
    if (callerParams.size > 0) {
      opaqueParamDeps.set(translated, callerParams);
    }
  }
}

function rootOf(ref: ValueRef): ValueRef {
  return ref.type === "derived" ? rootOf(ref.from) : ref;
}

/**
 * The responses a return builds through a project function. Empty when
 * the return is not a call, when one of the caller's own patterns
 * matches the call, or when the function it calls builds no response.
 */
export function tryMatchReturnedHelper(
  node: Node,
  func: FunctionRoot,
  patterns: TerminalPattern[],
  lookups: HelperLookups,
  read: ReadHelper,
): FoundTerminal[] {
  const site = returnedCallAt(node, func);
  const reading = lookups.within?.reading ?? [];
  if (site === null || reading.length >= MAX_HELPER_DEPTH) {
    return [];
  }
  // A helper that sends through the caller's response object is read as
  // a hand-off wherever the call is written, returned or not.
  const inHelper = patternsInHelper(patterns, site.call, func).filter(
    ({ match }) => !isOnParameter(match),
  );
  // A function the caller was given runs whatever its own caller passed,
  // such as the handler a wrapper calls, which composition splices in.
  if (
    inHelper.length === 0 ||
    namesAParameter(site.call.getExpression()) ||
    matchedWhereWritten(site.call, func, patterns, lookups)
  ) {
    return [];
  }
  const helper = projectFunctionCalled(site.call, lookups.resolveCallee);
  if (helper === null) {
    return [];
  }
  const substitutions = bindArguments(
    site.call.getArguments() as Expression[],
    helper,
    lookups.within?.substitutions,
  );
  const callStackKey = returnedStackKey(helper, inHelper, substitutions);
  const returnedKeys = lookups.within?.returnedKeys ?? [];
  if (returnedKeys.includes(callStackKey)) {
    return [];
  }
  const location = {
    start: startLineOf(site.source),
    end: endLineOf(site.source),
  };
  return read(helper, inHelper, {
    substitutions,
    reading: [...reading, func],
    returnedKeys: [...returnedKeys, callStackKey],
  })
    .filter(
      (found) =>
        found.node === helper || branchCanRun(found.node, substitutions),
    )
    .map(({ terminal }) => ({
      node: site.anchor,
      source: site.source,
      terminal: { ...terminal, location },
    }));
}

interface ReturnedCall {
  call: CallExpression;
  /** Where the terminal goes: not on the call, which stays an effect of its own. */
  anchor: Node;
  /** The return the call is handed back from. */
  source: Node;
}

function returnedCallAt(node: Node, func: FunctionRoot): ReturnedCall | null {
  if (Node.isReturnStatement(node)) {
    const written = node.getExpression();
    const value = written === undefined ? undefined : peelValue(written);
    return value !== undefined && Node.isCallExpression(value)
      ? { call: value, anchor: node, source: node }
      : null;
  }
  // A concise arrow returns its body. Its terminal goes on the arrow, the
  // way a return's goes on the statement.
  const body = func.getBody();
  if (
    !Node.isArrowFunction(func) ||
    body === undefined ||
    Node.isBlock(body) ||
    !Node.isCallExpression(node) ||
    peelValue(body) !== node
  ) {
    return null;
  }
  return { call: node, anchor: func, source: body };
}

type InHelper = (
  pattern: TerminalPattern,
  call: CallExpression,
  func: FunctionRoot,
) => TerminalPattern[];

/** A pattern on the caller's response parameter, at each helper parameter the call passes it to. */
const onHelperParameter: InHelper = (pattern, call, func) => {
  const { match } = pattern;
  if (!isOnParameter(match)) {
    return [];
  }
  return movedToHelper(match, call, func).map((moved) => ({
    ...pattern,
    match: moved,
  }));
};

/**
 * How each kind of response pattern applies inside the helper. One on a
 * call by name applies as it is. One on the caller's response parameter
 * applies at each argument where the call passes that parameter, and not
 * at all when the call does not pass it.
 */
const IN_HELPER: Partial<Record<TerminalPattern["match"]["type"], InHelper>> = {
  functionCall: (pattern) => [pattern],
  parameterMethodCall: onHelperParameter,
  parameterArgumentCall: onHelperParameter,
};

/**
 * A pattern on one of the caller's parameters, moved to each parameter of
 * the helper that the call passes it to. None when the call doesn't pass it.
 */
export function movedToHelper<P extends AddressAt>(
  pattern: P,
  call: CallExpression,
  func: FunctionRoot,
): P[] {
  const { parameterProperty: _property, ...rest } = pattern;
  return addressesPassed(call, func, pattern).map((address) => ({
    ...rest,
    ...address,
  })) as P[];
}

export function patternsInHelper(
  patterns: readonly TerminalPattern[],
  call: CallExpression,
  func: FunctionRoot,
): TerminalPattern[] {
  return patterns.flatMap((pattern) =>
    pattern.kind === "response" || pattern.kind === "delegate"
      ? (IN_HELPER[pattern.match.type]?.(pattern, call, func) ?? [])
      : [],
  );
}

/** Whether one of the caller's own patterns already matches the call where it is written. */
function matchedWhereWritten(
  call: CallExpression,
  func: FunctionRoot,
  patterns: readonly TerminalPattern[],
  lookups: HelperLookups,
): boolean {
  return patterns.some(
    (pattern) =>
      (pattern.match.type === "functionCall" &&
        tryMatchFunctionCall(
          call,
          pattern,
          pattern.match,
          lookups.resolution,
          lookups.originatesFrom,
        ) !== null) ||
      (pattern.match.type === "parameterMethodCall" &&
        tryMatchParameterMethodCall(call, func, pattern, pattern.match).length >
          0),
  );
}
