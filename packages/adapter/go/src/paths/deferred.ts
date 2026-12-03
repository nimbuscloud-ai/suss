/**
 * The calls a Go function defers. A deferred call runs as the function
 * leaves, on every path that ran its `defer` statement, last deferred
 * first, and it does not branch the path: the lowering reads `defer` as
 * an ordinary statement and leaves the deferred literal's body out. A
 * reader that places effects puts a deferred call's effects after the
 * path's own, through `inRunOrder`.
 *
 * A deferred function that calls `recover()` can stop a panic, and the
 * path the function then leaves by is not one the lowering can see. So
 * a function with one is recorded as recovering, and its panics are not
 * followed past that.
 */

import { readName } from "../facts/names.js";
import { laterCallOf, ownNodesOfType, runsWithLaterCall } from "./syntax.js";

import type { GoFileNames } from "../facts/names.js";
import type { GoNode } from "../parser.js";

export interface DeferredCall {
  /** The `defer` statement. */
  readonly statement: GoNode;
  /** The call it defers. */
  readonly call: GoNode;
  /** The function literal the call runs, or null for a function declared elsewhere. */
  readonly literal: GoNode | null;
  /** Its place among the function's `defer` statements in source order, from 0. */
  readonly order: number;
}

/** A function a deferred call can run, with what its file can see. */
export interface CalledFunction {
  readonly fn: GoNode;
  readonly names: GoFileNames;
}

const DEFERS = new Set(["defer_statement"]);
const CALLS = new Set(["call_expression"]);

/** Every call `fn`'s own body defers, in source order. */
export function deferredCallsOf(fn: GoNode): DeferredCall[] {
  const body = fn.childForFieldName("body");
  if (body === null) {
    return [];
  }
  return ownNodesOfType(body, DEFERS).flatMap((statement, order) => {
    const { call, literal } = laterCallOf(statement);
    return call === null ? [] : [{ statement, call, literal, order }];
  });
}

/** The deferred call a node runs in, or null when it runs on the path. */
export function deferredCallAt(
  node: GoNode,
  deferred: readonly DeferredCall[],
): DeferredCall | null {
  return deferred.find((one) => runsWithLaterCall(node, one)) ?? null;
}

/** Whether a function's own body calls the built-in `recover`, which only stops a panic from a deferred function. */
export function callsRecover(fn: GoNode, names: GoFileNames): boolean {
  const body = fn.childForFieldName("body");
  return (
    body !== null &&
    ownNodesOfType(body, CALLS).some((call) => {
      const callee = call.childForFieldName("function");
      return (
        callee?.type === "identifier" &&
        callee.text === "recover" &&
        readName(names, callee).kind === "universe"
      );
    })
  );
}

/**
 * The first deferred call whose function calls `recover()`: a literal
 * written in place, or a function declared elsewhere that `functionsOf`
 * follows the call to. Without `functionsOf`, only literals are read.
 */
export function recoveringDeferOf(
  deferred: readonly DeferredCall[],
  names: GoFileNames,
  functionsOf?: (call: GoNode) => readonly CalledFunction[],
): DeferredCall | null {
  return (
    deferred.find((one) =>
      one.literal === null
        ? (functionsOf?.(one.call) ?? []).some((called) =>
            callsRecover(called.fn, called.names),
          )
        : callsRecover(one.literal, names),
    ) ?? null
  );
}

/**
 * The effects of one path in the order they run: the path's own first,
 * then each deferred call's, last deferred first. A path that ends the
 * process runs none of the deferred calls, since `os.Exit` and
 * `log.Fatal` do not return to run them.
 */
export function inRunOrder<E>(
  effects: readonly E[],
  deferredOf: (effect: E) => DeferredCall | null,
  endsProcess: boolean,
): E[] {
  const own = effects.filter((effect) => deferredOf(effect) === null);
  if (endsProcess) {
    return own;
  }
  const deferred = effects
    .map((effect) => ({ effect, order: deferredOf(effect)?.order }))
    .filter(
      (one): one is { effect: E; order: number } => one.order !== undefined,
    )
    .sort((a, b) => b.order - a.order)
    .map((one) => one.effect);
  return [...own, ...deferred];
}
