/**
 * Whether a call the value engine can't follow only reads what it is
 * given, so the engine keeps what each argument contains after it. The
 * language's `Object.freeze` does. So does a call that one of the run's
 * request packs declares as leaving its arguments alone, which is asked
 * of the pack's own recognizer, matched the way discovery matches it.
 */

import { Node } from "ts-morph";

import { leftAloneBy } from "@suss/recognize";

import { globalNameOf } from "../facts/extract.js";
import { LANGUAGE_CALLS_LEAVING_ARGUMENTS_ALONE } from "../facts/languageWords.js";
import { deferredCallOps } from "../resolve/deferredCallOps.js";
import { peelValue } from "../walk/unwrap.js";

import type { ResolutionStore } from "../facts/store.js";

const answered = new WeakMap<ResolutionStore, Map<Node, boolean>>();

export function leavesArgumentsAlone(
  call: Node,
  store: ResolutionStore | undefined,
): boolean {
  if (!Node.isCallExpression(call)) {
    return false;
  }
  const callee = peelValue(call.getExpression());
  const global = globalNameOf(callee);
  if (global !== null && LANGUAGE_CALLS_LEAVING_ARGUMENTS_ALONE.has(global)) {
    return true;
  }
  if (store === undefined || store.argumentsLeftAloneBy.length === 0) {
    return false;
  }
  let known = answered.get(store);
  if (known === undefined) {
    known = new Map();
    answered.set(store, known);
  }
  const before = known.get(call);
  if (before !== undefined) {
    return before;
  }
  const method = Node.isPropertyAccessExpression(callee)
    ? callee.getName()
    : null;
  const answer = leftAloneBy(store.argumentsLeftAloneBy, call, method, () =>
    deferredCallOps(call, {
      resolution: store,
      originatesFrom: (value, module) => store.originatesFrom(value, module),
    }),
  );
  known.set(call, answer);
  return answer;
}
