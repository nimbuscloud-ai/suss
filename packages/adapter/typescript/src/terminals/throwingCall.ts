/**
 * Matches a library call that throws instead of returning, such as
 * Next.js's `notFound()`. The call itself is the terminal, and the path
 * engine ends a path there as it does at a `throw` statement.
 */

import { type Expression, Node, type SourceFile } from "ts-morph";

import { importedRootsOf, namedImportsOf } from "../discovery/importScan.js";
import { endLineOf, startLineOf } from "../lines.js";
import { raisedBuiltin } from "../resolve/exceptionClasses.js";
import { peelValue } from "../walk/unwrap.js";
import { extractStatusCode } from "./extract.js";

import type { RawTerminal, TerminalPattern } from "@suss/extractor";
import type { ResolutionStore } from "../facts/store.js";
import type { OriginatesFrom } from "../resolve/invocationEffects.js";
import type { FoundTerminal } from "./shared.js";

type ThrowingCall = Extract<TerminalPattern["match"], { type: "throwingCall" }>;

/** How a file writes calls to each library function that throws. */
export type CallsToThrower = (callee: Node, match: ThrowingCall) => boolean;

/**
 * A test for whether a callee in this file is a function that throws,
 * imported by name, under another name, or through the whole module. A
 * name the file imports from a project file that re-exports it counts
 * when it is the library's own.
 */
export function callsToThrowerIn(
  file: SourceFile,
  originatesFrom: OriginatesFrom | undefined,
): CallsToThrower {
  const spellings = new Map<ThrowingCall, ReadonlySet<string>>();
  const spellingsOf = (match: ThrowingCall): ReadonlySet<string> => {
    const known = spellings.get(match) ?? spellingsIn(file, match);
    spellings.set(match, known);
    return known;
  };
  return (callee, match) => {
    const wholeModule =
      Node.isPropertyAccessExpression(callee) &&
      Node.isIdentifier(callee.getExpression());
    if (!wholeModule && !Node.isIdentifier(callee)) {
      return false;
    }
    const written = callee.getText();
    return (
      spellingsOf(match).has(written) ||
      (written === match.functionName &&
        originatesFrom !== undefined &&
        match.importedFrom.some((module) => originatesFrom(callee, module)))
    );
  };
}

function spellingsIn(file: SourceFile, match: ThrowingCall): Set<string> {
  const from = { subpaths: true };
  const named = namedImportsOf(file, match.importedFrom, from)
    .filter(({ canonical }) => canonical === match.functionName)
    .map(({ local }) => local);
  const throughModule = [
    ...importedRootsOf(file, match.importedFrom, from),
  ].map((root) => `${root}.${match.functionName}`);
  return new Set([...named, ...throughModule]);
}

export function tryMatchThrowingCall(
  node: Node,
  pattern: TerminalPattern,
  match: ThrowingCall,
  callsThrower: CallsToThrower,
  resolution?: ResolutionStore,
): FoundTerminal | null {
  if (
    !Node.isCallExpression(node) ||
    !callsThrower(node.getExpression(), match)
  ) {
    return null;
  }
  const status = extractStatusCode({
    extraction: pattern.extraction,
    throwCallArgs: node.getArguments() as Expression[],
    ...(resolution === undefined ? {} : { resolution }),
  });
  const terminal: RawTerminal = {
    kind: "throw",
    statusCode: status?.type === "dynamic" ? status : null,
    body: null,
    exceptionType: match.functionName,
    message: null,
    ...(status?.type === "literal" ? { statusWhenUncaught: status.value } : {}),
    ...(match.otherStatusDoubt === undefined
      ? {}
      : { statusDoubt: match.otherStatusDoubt }),
    component: null,
    delegateTarget: null,
    emitEvent: null,
    renderTree: null,
    location: { start: startLineOf(node), end: endLineOf(node) },
  };
  return {
    node,
    terminal,
    ...(match.errorClass === undefined
      ? {}
      : { raised: raisedBuiltin(match.errorClass) }),
  };
}

/** Whether a terminal is a call that throws, rather than a `throw` statement. */
export function isThrowingCall({
  node,
  terminal,
}: Pick<FoundTerminal, "node" | "terminal">): boolean {
  return terminal.kind === "throw" && Node.isCallExpression(node);
}

/**
 * The terminals without a return whose value is one of these calls, as in
 * `return notFound()`. The call throws, so nothing is returned.
 */
export function withoutReturnedThrows(found: FoundTerminal[]): FoundTerminal[] {
  const throwing = new Set(
    found.filter(isThrowingCall).map(({ node }) => node),
  );
  if (throwing.size === 0) {
    return found;
  }
  return found.filter(({ node }) => {
    const value = valueReturnedAt(node);
    return value === undefined || !throwing.has(peelValue(value));
  });
}

function valueReturnedAt(node: Node): Node | undefined {
  if (Node.isReturnStatement(node)) {
    return node.getExpression();
  }
  return Node.isArrowFunction(node) ? node.getBody() : undefined;
}
