/**
 * A stream piped into a response object, which sends the response:
 *
 *   await pipeline(createReadStream(path), res);
 *   createReadStream(path).pipe(res);
 *
 * Node defines both calls, and a framework whose handler gets Node's
 * own response object, as Express and Next's pages router do, reads
 * them at the parameter it gets that object in. The response is the
 * status written before the call, or 200, and its body is the stream,
 * which suss doesn't read.
 */

import type { ParameterAddress, TerminalPattern } from "@suss/extractor";

/** Node's stream module, which `node:stream/promises` and `stream/promises` are part of. */
const STREAM = ["node:stream", "stream"];

export function responsePipes(response: ParameterAddress): TerminalPattern[] {
  const extraction = { defaultStatusCode: 200, sendsWrittenStatus: true };
  return [
    {
      // pipeline(source, res) and stream.pipeline(source, res)
      kind: "response",
      match: {
        type: "parameterArgumentCall",
        ...response,
        callee: { functionName: "pipeline", requiresImport: STREAM },
      },
      extraction,
    },
    {
      // source.pipe(res)
      kind: "response",
      match: {
        type: "parameterArgumentCall",
        ...response,
        callee: { methodName: "pipe" },
      },
      extraction,
    },
  ];
}
