/**
 * argumentCall.ts: a call that passes the response object to a library
 * function, which sends through it.
 *
 *   await pipeline(createReadStream(path), res);
 *   createReadStream(path).pipe(res);
 *
 * The pack says which function or method takes the response this way.
 * The response is the status written on the path before the call, or the
 * pack's default. Its body is a stream suss didn't read, so the body is
 * unknown rather than empty. A callee in the project is read as a helper
 * the handler hands its response object to, so this matches only a
 * callee suss can't follow.
 */

import { type CallExpression, Node } from "ts-morph";

import { endLineOf, startLineOf } from "../lines.js";
import { peelValue } from "../walk/unwrap.js";
import {
  type ExtractionContext,
  extractStatusCode,
  sendsWrittenStatus,
} from "./extract.js";
import { projectFunctionCalled } from "./helperResolution.js";
import { calleeSubject, importedFromAny } from "./returns.js";
import { isAddressed, returnPositionOf } from "./shared.js";

import type {
  RawTerminal,
  TerminalMatch,
  TerminalPattern,
} from "@suss/extractor";
import type { FunctionRoot } from "../conditions.js";
import type { OriginatesFrom } from "../resolve/invocationEffects.js";
import type { HelperLookups } from "./returnedHelper.js";
import type { FoundTerminal } from "./shared.js";

type ArgumentCallMatch = Extract<
  TerminalMatch,
  { type: "parameterArgumentCall" }
>;

/** A body that is some value suss didn't read, which a checker makes no claim about. */
const UNREAD_BODY: RawTerminal["body"] = {
  typeText: null,
  shape: { type: "unknown" },
};

export function tryMatchParameterArgumentCall(
  node: Node,
  func: FunctionRoot,
  pattern: TerminalPattern,
  match: ArgumentCallMatch,
  lookups: HelperLookups,
): FoundTerminal | null {
  if (
    !Node.isCallExpression(node) ||
    !node
      .getArguments()
      .some((argument) => isAddressed(peelValue(argument), func, match)) ||
    !callsDeclared(node, match.callee, lookups.originatesFrom) ||
    projectFunctionCalled(node, lookups.resolveCallee) !== null
  ) {
    return null;
  }
  const ctx: ExtractionContext = {
    extraction: pattern.extraction,
    ...(lookups.resolution === undefined
      ? {}
      : { resolution: lookups.resolution }),
  };
  const source = returnPositionOf(node);
  return {
    node,
    ...(source === null ? {} : { source }),
    ...(sendsWrittenStatus(ctx) ? { sendsWrittenStatus: true as const } : {}),
    terminal: {
      kind: pattern.kind,
      statusCode: extractStatusCode(ctx),
      body: UNREAD_BODY,
      exceptionType: null,
      message: null,
      component: null,
      delegateTarget: null,
      emitEvent: null,
      renderTree: null,
      location: { start: startLineOf(node), end: endLineOf(node) },
    },
  };
}

/** Whether `call` is to the function or method the pattern declares. */
function callsDeclared(
  call: CallExpression,
  callee: ArgumentCallMatch["callee"],
  originatesFrom: OriginatesFrom | undefined,
): boolean {
  const written = call.getExpression();
  if ("methodName" in callee) {
    return (
      Node.isPropertyAccessExpression(written) &&
      written.getName() === callee.methodName
    );
  }
  const subject = calleeSubject(written);
  return (
    calledName(written) === callee.functionName &&
    subject !== null &&
    importedFromAny(subject, callee.requiresImport, originatesFrom)
  );
}

/** The name a call is written with: `pipeline` in both `pipeline(...)` and `stream.pipeline(...)`. */
function calledName(written: Node): string | null {
  if (Node.isIdentifier(written)) {
    return written.getText();
  }
  return Node.isPropertyAccessExpression(written) ? written.getName() : null;
}
