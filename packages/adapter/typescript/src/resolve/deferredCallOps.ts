/**
 * The ops for a call that state the call's facts only when a chain asks
 * something its source text cannot settle.
 *
 * A schema chain runs at every call the access walk visits, and looks
 * the call's name up before anything else. Building the ops over the
 * facts states the call's facts, which for a call at module scope
 * nothing else would, and every fact stated is one more the store
 * reads for every later question. So `method()`, `calleeText()`, the
 * callee's own import and the calls in the callee are read off the
 * nodes here, and the ops over the facts are built on the first other
 * question.
 */

import { Node, SyntaxKind } from "ts-morph";

import { toFunctionRoot } from "../discovery/shared.js";
import { nodeId } from "../facts/extract.js";
import { fileMentions } from "../fileMentions.js";
import { peelValue } from "../walk/unwrap.js";
import { functionTargetOf } from "./functionBehind.js";
import { opsOverFacts } from "./opsOverFacts.js";

import type { CallOps } from "@suss/extractor";
import type { CallExpression, Expression } from "ts-morph";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";
import type { CallReading } from "./callOps.js";

/**
 * The ops for one call, its facts stated on the first question that
 * needs them. `overFacts` builds the ops over the facts, by default with
 * a fact source of their own.
 */
export function deferredCallOps(
  call: CallExpression,
  reading: CallReading,
  overFacts: () => CallOps = () => opsOverFacts(call, reading),
): CallOps {
  const callee = peelValue(call.getExpression());
  const method = Node.isPropertyAccessExpression(callee)
    ? callee.getName()
    : null;
  let text: string | null = null;
  let facts: CallOps | null = null;
  const stated = (): CallOps => {
    facts ??= overFacts();
    return facts;
  };
  let inCallee: readonly CallOps[] | null = null;
  return {
    method: () => method,
    calleeText: () => {
      text ??= callee.getText();
      return text;
    },
    calleeImport: (modules) =>
      importedUnder(callee, modules, reading.resolution),
    callsInCallee: () => {
      inCallee ??= callsInCalleeOf(call, reading);
      return inCallee;
    },
    site: () => nodeId(call),
    file: () => call.getSourceFile().getFilePath(),
    mentions: (word) => fileMentions(call.getSourceFile(), word),
    propertyWrites: (path) => stated().propertyWrites?.(path) ?? [],
    receiverIsFrom: (origin) => stated().receiverIsFrom(origin),
    receiverSettledFrom: (origin) => stated().receiverSettledFrom?.(origin),
    receiverGlobal: (paths) => stated().receiverGlobal?.(paths),
    isFrom: (origin) => stated().isFrom(origin),
    calleeSettledFrom: (origin) => stated().calleeSettledFrom?.(origin),
    constructionSites: () => stated().constructionSites?.() ?? [],
    forks: () => stated().forks?.() ?? null,
    takingArms: (arms) => stated().takingArms?.(arms) ?? stated(),
    argumentCount: () => stated().argumentCount(),
    nameAt: (index, unsettled) => stated().nameAt(index, unsettled),
    receiver: () => stated().receiver(),
    receiverValue: () => stated().receiverValue?.() ?? null,
    chainedOn: () => stated().chainedOn?.() ?? null,
    passedTo: () => stated().passedTo?.() ?? null,
    enclosingBody: () => stated().enclosingBody?.() ?? null,
    member: () => stated().member?.() ?? null,
    argument: (index) => stated().argument(index),
    callee: () => stated().callee(),
    namedCallee: () => stated().namedCallee?.() ?? false,
    calleeImportedAs: (modules) => stated().calleeImportedAs?.(modules) ?? null,
    parameterReadsAt: (index) => stated().parameterReadsAt?.(index) ?? null,
    propertyAt: (index, property, unsettled) =>
      stated().propertyAt(index, property, unsettled),
    valueAt: (index) => stated().valueAt(index),
    anchorCall: (origin) => stated().anchorCall?.(origin) ?? null,
    classAt: (index) => stated().classAt?.(index) ?? null,
  };
}

/** The one export of the modules the file's own import binds the callee to, or null. */
function importedUnder(
  callee: Node,
  modules: readonly string[],
  store: ResolutionStore | undefined,
): string | null {
  const names = new Set(store?.importedUnder(callee, modules) ?? []);
  const [one] = names;
  return names.size === 1 && one !== undefined ? one : null;
}

/**
 * The project function a callee runs. The checker finds most of them, and
 * the store is only asked about the rest, such as `requireEnv` in `const
 * requireEnv = makeReader(process.env)`, which runs what the call returned.
 */
function functionRunBy(
  callee: Expression,
  resolution: ResolutionStore | undefined,
): FunctionRoot | null {
  const name = Node.isPropertyAccessExpression(callee)
    ? callee.getNameNode()
    : callee;
  if (!Node.isIdentifier(name)) {
    return null;
  }

  const declared = functionTargetOf(name)?.func;
  if (declared !== undefined) {
    return declared;
  }

  const called = resolution?.resolveCalledFunction(callee) ?? null;
  return called === null ? null : toFunctionRoot(called);
}

/**
 * The calls each callee writes, so a helper that twenty handlers call is
 * walked once. Only the nodes are kept. The ops remember what a chain
 * asked them and not which files that read, so each caller has its own.
 */
const callsWrittenIn = new WeakMap<Node, readonly CallExpression[]>();

/** The calls written in the project function the call reaches, nested functions included, in source order. */
function callsInCalleeOf(
  call: CallExpression,
  reading: CallReading,
): readonly CallOps[] {
  const callee = functionRunBy(call.getExpression(), reading.resolution);
  if (callee === null) {
    return [];
  }
  const calls =
    callsWrittenIn.get(callee) ??
    callee.getDescendantsOfKind(SyntaxKind.CallExpression);
  callsWrittenIn.set(callee, calls);
  return calls.map((one) => deferredCallOps(one, reading));
}
