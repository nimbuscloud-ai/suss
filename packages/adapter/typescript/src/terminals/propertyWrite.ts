/**
 * A response sent by assigning to a property of the response object, as
 * Koa's `ctx.body = order` does. The value assigned is the body when the
 * pattern reads `{ from: "assigned" }`, and the status is the one written
 * earlier on the path, which the pattern's `statusFrom` says how to find.
 */

import { endLineOf, startLineOf } from "../lines.js";
import {
  type ExtractionContext,
  extractBody,
  extractStatusCode,
  writtenStatusSent,
} from "./extract.js";
import { valueAssigned } from "./statusWrites.js";

import type { TerminalMatch, TerminalPattern } from "@suss/extractor";
import type { Node } from "ts-morph";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";
import type { Substitutions } from "../helperArguments.js";
import type { FoundTerminal } from "./shared.js";

type PropertyWriteMatch = Extract<
  TerminalMatch,
  { type: "parameterPropertyWrite" }
>;

export function tryMatchParameterPropertyWrite(
  node: Node,
  func: FunctionRoot,
  pattern: TerminalPattern,
  match: PropertyWriteMatch,
  resolution?: ResolutionStore,
  substitutions?: Substitutions,
): FoundTerminal | null {
  const assigned = valueAssigned(node, match, func);
  if (assigned === null) {
    return null;
  }
  const ctx: ExtractionContext = {
    extraction: pattern.extraction,
    assigned,
    ...(resolution === undefined ? {} : { resolution }),
    ...(substitutions === undefined ? {} : { substitutions }),
  };
  return {
    node,
    ...writtenStatusSent(pattern, ctx),
    terminal: {
      kind: pattern.kind,
      statusCode: extractStatusCode(ctx),
      body: extractBody(ctx),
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
