/**
 * A status an error handler takes from the error the framework handed it.
 *
 *   app.use((err, req, res, next) => {
 *     res.status(err.status || err.statusCode || 500).json({ message: err.message });
 *   });
 *
 * The status is whatever the thrown error set, so it is not one number
 * here. The handler's path records the fields it tries, in order, and the
 * number it sends when none is set. Composition puts each throw through
 * the path and sends the status that throw set. The declared type of the
 * parameter is no help, since a handler typed `HttpError` is handed every
 * subclass, each with a status of its own.
 */

import { Node } from "ts-morph";

import { settledConstantOf } from "@suss/values";

import { onlyValueOfVariable } from "../facts/assignments.js";
import { symbolBehind } from "../resolve/functionBehind.js";
import { evaluatedValue } from "../values/evaluator.js";
import { peelSyntax } from "../walk/unwrap.js";
import { parameterPositionOf } from "./shared.js";

import type { HandedError } from "@suss/behavioral-ir";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";

export type StatusFromError = Pick<
  HandedError,
  "statusFrom" | "fallbackStatus"
>;

/** How many variables a status is followed through before the handler sends it. */
const MAX_HOPS = 4;

/**
 * The fields of the error a status is read from, and the number sent when
 * none of them is set, or null when the status is anything else.
 */
export function statusFromError(
  value: Node,
  error: ErrorParameter,
  resolution: ResolutionStore | undefined,
): StatusFromError | null {
  return chainOf(value, error, resolution, 0);
}

/** The handler, and which of its parameters the framework hands the error in. */
export interface ErrorParameter {
  func: FunctionRoot;
  position: number;
}

function chainOf(
  value: Node,
  error: ErrorParameter,
  resolution: ResolutionStore | undefined,
  hops: number,
): StatusFromError | null {
  const node = peelSyntax(value);
  const field = fieldOfError(node, error);
  if (field !== null) {
    return { statusFrom: [field] };
  }

  if (Node.isIdentifier(node)) {
    const symbol = hops < MAX_HOPS ? symbolBehind(node) : undefined;
    const written =
      symbol === undefined ? undefined : onlyValueOfVariable(symbol);
    return written === undefined
      ? null
      : chainOf(written, error, resolution, hops + 1);
  }

  if (!Node.isBinaryExpression(node) || !isOrElse(node)) {
    return null;
  }
  const first = chainOf(node.getLeft(), error, resolution, hops);
  if (first === null || first.fallbackStatus !== undefined) {
    return null;
  }
  const rest = chainOf(node.getRight(), error, resolution, hops);
  if (rest !== null) {
    return {
      statusFrom: [...(first.statusFrom ?? []), ...(rest.statusFrom ?? [])],
      ...(rest.fallbackStatus === undefined
        ? {}
        : { fallbackStatus: rest.fallbackStatus }),
    };
  }
  const fallback = settledConstantOf(
    evaluatedValue(node.getRight(), resolution),
  );
  return typeof fallback === "number" && Number.isInteger(fallback)
    ? { ...first, fallbackStatus: fallback }
    : null;
}

/** `err.status` or `err?.status`, read off the handler's own error parameter, so a nested callback's `err` doesn't count. */
function fieldOfError(node: Node, error: ErrorParameter): string | null {
  if (!Node.isPropertyAccessExpression(node)) {
    return null;
  }
  const target = peelSyntax(node.getExpression());
  return parameterPositionOf(target, error.func) === error.position
    ? node.getName()
    : null;
}

function isOrElse(node: Node): boolean {
  if (!Node.isBinaryExpression(node)) {
    return false;
  }
  const operator = node.getOperatorToken().getText();
  return operator === "||" || operator === "??";
}
