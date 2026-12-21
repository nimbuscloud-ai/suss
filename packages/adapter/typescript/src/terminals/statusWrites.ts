/**
 * A status set on the response before it is sent.
 *
 *   res.status(404);
 *   res.json({ missing: true });
 *
 * The pack's `statusWrites` say which statements set it. Each one found
 * here is a mark for the path engine. A terminal that sends the status
 * already set gets the last one set on its path, and the pack's default
 * only on a path that set none. The README says how a choice and a value
 * the evaluator can't settle come out.
 */

import { Node, SyntaxKind } from "ts-morph";

import { dispatchByType } from "@suss/behavioral-ir";

import { isDescentStop, withDescentStops } from "../walk/descent.js";
import { forEachDescendantOfKinds } from "../walk/rawDescent.js";
import { statusWrittenAs, substituted } from "./extract.js";
import { unwrapMethodChain } from "./returns.js";
import { isAddressed } from "./shared.js";
import { conditionPicking, statusChoicesOf } from "./statusBranches.js";

import type {
  EarlierStatusWrite,
  RawCondition,
  RawTerminal,
  StatusWritePattern,
} from "@suss/extractor";
import type { CallExpression, Expression } from "ts-morph";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";
import type { Substitutions } from "../helperArguments.js";
import type { DescentBarriers } from "../walk/descent.js";
import type { ErrorParameter } from "./errorStatus.js";
import type { AddressAt } from "./shared.js";

/** One status a write sets, under the test that picks it when it is one arm of a choice. */
export interface WrittenStatus {
  statusCode: RawTerminal["statusCode"];
  whenAlso?: RawCondition;
}

/** Where a status is set, and what it is set to. */
export interface StatusWriteSite {
  node: Node;
  statuses: WrittenStatus[];
  /** The write passes more than the status, so the call stays an effect for the rest. */
  passesMore: boolean;
}

/** What the statuses are read with: in an error handler, the parameter it takes the error in. */
export interface StatusWriteReading {
  barriers: DescentBarriers;
  resolution: ResolutionStore | undefined;
  errorParameter: ErrorParameter | null;
  /** In a function read for one call, what that call passed for its parameters. */
  substitutions?: Substitutions;
}

const WRITE_KINDS = withDescentStops(
  SyntaxKind.CallExpression,
  SyntaxKind.BinaryExpression,
);

/**
 * Every place in the body that sets the status, in source order. A write
 * inside a callback counts as the handler's, the same as a response
 * written there on the handler's own response object.
 */
export function findStatusWrites(
  func: FunctionRoot,
  patterns: readonly StatusWritePattern[],
  reading: StatusWriteReading,
): StatusWriteSite[] {
  if (patterns.length === 0) {
    return [];
  }
  const found: StatusWriteSite[] = [];
  forEachDescendantOfKinds(func, WRITE_KINDS, (node) => {
    if (isDescentStop(node, func, reading.barriers)) {
      return true;
    }
    for (const pattern of patterns) {
      const value = valueWritten(node, pattern, func);
      if (value !== null) {
        found.push({
          node,
          statuses: statusesOf(value, func, reading),
          passesMore: passesMoreThanStatus(node),
        });
        break;
      }
    }
    return false;
  });
  return found;
}

/** The status write a terminal's `statusFrom` says comes before it, on the parameter with its role. */
export function earlierStatusWrite(
  earlier: EarlierStatusWrite,
): StatusWritePattern {
  if (earlier.method !== undefined) {
    return {
      type: "parameterMethodCall",
      method: earlier.method,
      statusArgument: earlier.at,
      parameterRole: earlier.on,
    };
  }
  return {
    type: "parameterPropertyWrite",
    property: earlier.property,
    parameterRole: earlier.on,
  };
}

/** The value a node writes as the status under this pattern, or null when it writes none. */
function valueWritten(
  node: Node,
  pattern: StatusWritePattern,
  func: FunctionRoot,
): Expression | null {
  return dispatchByType<StatusWritePattern, Expression | null>(
    {
      parameterMethodCall: (call) => statusArgumentOf(node, call, func),
      parameterPropertyWrite: (write) => valueAssigned(node, write, func),
    },
    pattern,
  );
}

/**
 * Whether a write passes something besides the status: the headers in
 * `res.writeHead(200, headers)`, or in `res.set(headers).status(200)`.
 */
function passesMoreThanStatus(node: Node): boolean {
  if (!Node.isCallExpression(node)) {
    return false;
  }
  const callee = node.getExpression();
  return (
    node.getArguments().length > 1 ||
    (Node.isPropertyAccessExpression(callee) &&
      Node.isCallExpression(callee.getExpression()))
  );
}

/** `res.status(404)`: the argument the pattern points to, on a call to that method of the response. */
function statusArgumentOf(
  node: Node,
  pattern: Extract<StatusWritePattern, { type: "parameterMethodCall" }>,
  func: FunctionRoot,
): Expression | null {
  if (
    !Node.isCallExpression(node) ||
    !callsResponseMethod(node, pattern, func, pattern.passThroughMethods)
  ) {
    return null;
  }
  const argument = node.getArguments()[pattern.statusArgument];
  return argument === undefined ? null : (argument as Expression);
}

/** Whether `call` is to the method `pattern` gives, on the response at its address. */
export function callsResponseMethod(
  call: CallExpression,
  pattern: { method: string } & AddressAt,
  func: FunctionRoot,
  passThroughMethods: string[] = [],
): boolean {
  const { parameterPosition, parameterProperty } = pattern;
  if (parameterPosition === undefined) {
    return false;
  }
  return (
    unwrapMethodChain(
      call,
      {
        type: "parameterMethodCall",
        parameterPosition,
        ...(parameterProperty === undefined ? {} : { parameterProperty }),
        methodChain: [pattern.method],
        passThroughMethods,
      },
      func,
    ) !== null
  );
}

/** `res.statusCode = 404`: the value written, when the property is the pattern's and it belongs to the response. */
export function valueAssigned(
  node: Node,
  pattern: { property: string } & AddressAt,
  func: FunctionRoot,
): Expression | null {
  if (
    !Node.isBinaryExpression(node) ||
    node.getOperatorToken().getKind() !== SyntaxKind.EqualsToken
  ) {
    return null;
  }
  const target = node.getLeft();
  return Node.isPropertyAccessExpression(target) &&
    target.getName() === pattern.property &&
    isAddressed(target.getExpression(), func, pattern)
    ? node.getRight()
    : null;
}

function statusesOf(
  value: Expression,
  func: FunctionRoot,
  reading: StatusWriteReading,
): WrittenStatus[] {
  const choices = statusChoicesOf(value, reading.resolution);
  if (choices !== null) {
    return choices.map((choice) => ({
      statusCode: { type: "literal", value: choice.status },
      whenAlso: conditionPicking(choice, func),
    }));
  }
  return [
    {
      // `res.status(code)` in a helper sends what this call passed as `code`.
      statusCode: statusWrittenAs(substituted(value, reading), {
        ...(reading.resolution === undefined
          ? {}
          : { resolution: reading.resolution }),
        ...(reading.errorParameter === null
          ? {}
          : { errorParameter: reading.errorParameter }),
      }),
    },
  ];
}
