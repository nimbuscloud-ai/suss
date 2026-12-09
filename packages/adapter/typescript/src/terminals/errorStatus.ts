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

import { type Identifier, Node } from "ts-morph";

import { settledConstantOf } from "@suss/values";

import { writesToVariable } from "../facts/assignments.js";
import { symbolBehind } from "../resolve/functionBehind.js";
import { evaluatedValue } from "../values/evaluator.js";
import { peelSyntax } from "../walk/unwrap.js";

import type { HandedError } from "@suss/behavioral-ir";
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
  errorName: string,
  resolution: ResolutionStore | undefined,
): StatusFromError | null {
  return chainOf(value, errorName, resolution, 0);
}

function chainOf(
  value: Node,
  errorName: string,
  resolution: ResolutionStore | undefined,
  hops: number,
): StatusFromError | null {
  const node = peelSyntax(value);
  const field = fieldOfError(node, errorName);
  if (field !== null) {
    return { statusFrom: [field] };
  }
  if (Node.isIdentifier(node)) {
    const written = hops < MAX_HOPS ? onlyValueOf(node) : null;
    return written === null
      ? null
      : chainOf(written, errorName, resolution, hops + 1);
  }
  if (!Node.isBinaryExpression(node) || !isOrElse(node)) {
    return null;
  }
  const first = chainOf(node.getLeft(), errorName, resolution, hops);
  if (first === null || first.fallbackStatus !== undefined) {
    return null;
  }
  const rest = chainOf(node.getRight(), errorName, resolution, hops);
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

/** `err.status` or `err?.status`, read off the error itself. */
function fieldOfError(node: Node, errorName: string): string | null {
  if (!Node.isPropertyAccessExpression(node)) {
    return null;
  }
  const target = peelSyntax(node.getExpression());
  return Node.isIdentifier(target) && target.getText() === errorName
    ? node.getName()
    : null;
}

/** `a || b` and `a ?? b`. */
function isOrElse(node: Node): boolean {
  if (!Node.isBinaryExpression(node)) {
    return false;
  }
  const operator = node.getOperatorToken().getText();
  return operator === "||" || operator === "??";
}

/** What a name was given, when it is written once and never again. */
function onlyValueOf(name: Identifier): Node | null {
  const symbol = symbolBehind(name);
  const written = symbol === undefined ? undefined : writesToVariable(symbol);
  if (written === undefined) {
    return null;
  }
  const [only] = written.values;
  return written.inOrder && written.values.length === 1 && only !== undefined
    ? only
    : null;
}
