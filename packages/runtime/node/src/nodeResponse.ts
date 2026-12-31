/**
 * What a handler sends through Node's own response object:
 *
 *   res.statusCode = 404;
 *   res.writeHead(201, headers);
 *   res.end(body);
 *   createReadStream(path).pipe(res);
 *
 * Express and Next's pages router hand a handler this object, and
 * Fastify has it as `reply.raw`. Each pack applies these patterns at the
 * address where its handler gets the object, beside its own.
 */

import { responsePipes } from "./responsePipes.js";

import type {
  ContentTypeWritePattern,
  ParameterAddress,
  StatusWritePattern,
  TerminalPattern,
} from "@suss/extractor";

export interface NodeResponseOptions {
  /** The framework's own methods that return the response unchanged, as Express's `res.set(headers)` does. */
  passThroughMethods?: string[];
}

export function nodeResponseTerminals(
  response: ParameterAddress,
  options: NodeResponseOptions = {},
): TerminalPattern[] {
  return [
    {
      // res.end(body): the status set before it, or 200
      kind: "response",
      match: {
        type: "parameterMethodCall",
        ...response,
        methodChain: ["end"],
        ...(options.passThroughMethods === undefined
          ? {}
          : { passThroughMethods: options.passThroughMethods }),
      },
      extraction: {
        body: { from: "argument", position: 0 },
        defaultStatusCode: 200,
        sendsWrittenStatus: true,
      },
    },
    ...responsePipes(response),
  ];
}

/** The statements that set the status `res.end()` and a pipe send. */
export function nodeStatusWrites(
  response: ParameterAddress,
): StatusWritePattern[] {
  return [
    {
      type: "parameterMethodCall",
      ...response,
      method: "writeHead",
      statusArgument: 0,
    },
    { type: "parameterPropertyWrite", ...response, property: "statusCode" },
  ];
}

/** The calls on Node's response that set `Content-Type`. */
export function nodeContentTypeWrites(
  response: ParameterAddress,
  options: NodeResponseOptions = {},
): ContentTypeWritePattern[] {
  const passThrough =
    options.passThroughMethods === undefined
      ? {}
      : { passThroughMethods: options.passThroughMethods };
  return [
    {
      type: "parameterMethodCall",
      ...response,
      method: "setHeader",
      nameArgument: 0,
      valueArgument: 1,
      ...passThrough,
    },
    {
      type: "parameterMethodCall",
      ...response,
      method: "writeHead",
      headersArgument: 1,
      ...passThrough,
    },
    {
      type: "parameterMethodCall",
      ...response,
      method: "writeHead",
      headersArgument: 2,
      ...passThrough,
    },
  ];
}
