/**
 * Middleware that a function of the project's hands its own request to,
 * the way passport's guide writes a guard:
 *
 *   const requireLogin = (req, res, next) =>
 *     passport.authenticate("jwt", { session: false })(req, res, next);
 *
 * suss reads the function, and nothing in it sends a 401. The package's
 * middleware may, so a route gets it beside the function. One of the
 * project's functions is left out, since suss follows a call to it.
 */

import { type CallExpression, Node, type Statement } from "ts-morph";

import { peelValue } from "../walk/unwrap.js";
import { functionValueOf } from "./resolveValue.js";
import { namesAParameter } from "./shared.js";
import { referenceFor, type WrapperRole } from "./wrapperReference.js";

import type { WrapperReference } from "@suss/behavioral-ir";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";
import type { LibraryListing } from "./libraryWrapperReading.js";

/** The function that hands the request on, and how a route refers to what gets it. */
export interface HandsOn {
  func: FunctionRoot;
  /** The parameter it goes on through. The one before it is what a response is sent with. */
  continuationParam: number | undefined;
  /** What a reason calls the function. */
  name: string;
  role: WrapperRole;
}

export interface HandedOn {
  /** The middleware, as the code writes it. */
  written: Node;
  reference: WrapperReference;
}

/** Each middleware the function hands its request to, but not a library's that never responds. */
export function handedOnBy(
  { func, continuationParam, name, role }: HandsOn,
  library: LibraryListing,
  resolution: ResolutionStore | undefined,
): HandedOn[] {
  if (resolution === undefined) {
    return [];
  }
  return callsHandingOn(func, continuationParam, resolution).flatMap((call) => {
    const written = call.getExpression();
    const reference = referenceFor(written, role, library, resolution);
    if (reference === null) {
      return [];
    }
    const doubt = alwaysRuns(call, func)
      ? {}
      : {
          mayNotRun: `suss couldn't tell when ${name} hands the request to it`,
        };
    return [{ written, reference: { ...reference, ...doubt } }];
  });
}

/** The calls that get both the continuation and the parameter before it, and whose function suss has none for. */
function callsHandingOn(
  func: FunctionRoot,
  continuationParam: number | undefined,
  resolution: ResolutionStore,
): CallExpression[] {
  const parameters = func.getParameters();
  const [response, next] =
    continuationParam === undefined || continuationParam === 0
      ? []
      : parameters.slice(continuationParam - 1, continuationParam + 1);
  if (response === undefined || next === undefined) {
    return [];
  }

  const withResponse = new Set(
    resolution.callsPassing(response).map(({ call }) => call),
  );
  return resolution.callsPassing(next).flatMap(({ call }) => {
    if (!withResponse.has(call) || !Node.isCallExpression(call)) {
      return [];
    }
    const callee = call.getExpression();
    return namesAParameter(callee) ||
      functionValueOf(callee, resolution) !== null
      ? []
      : [call];
  });
}

/** Whether the function always gets to this call: it's all the function does, or nothing written before it can end it first. */
function alwaysRuns(call: CallExpression, func: FunctionRoot): boolean {
  const body = func.getBody();
  if (!Node.isBlock(body)) {
    return body !== undefined && peelValue(body) === call;
  }
  const statements = body.getStatements();
  const at = statements.findIndex((one) => isOnly(call, one));
  return (
    at !== -1 &&
    statements
      .slice(0, at)
      .every(
        (one) =>
          Node.isVariableStatement(one) || Node.isExpressionStatement(one),
      )
  );
}

function isOnly(call: CallExpression, statement: Statement): boolean {
  const written =
    Node.isExpressionStatement(statement) || Node.isReturnStatement(statement)
      ? statement.getExpression()
      : undefined;
  return written !== undefined && peelValue(written) === call;
}
