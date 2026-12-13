import { describe, expect, it } from "vitest";

import { responsePipes } from "./responsePipes.js";

describe("a stream piped into a response object", () => {
  it("reads pipeline from Node's stream module and pipe on any stream, at the parameter it is given", () => {
    expect(
      responsePipes({ parameterPosition: 1 }).map(({ match }) => match),
    ).toEqual([
      {
        type: "parameterArgumentCall",
        parameterPosition: 1,
        callee: {
          functionName: "pipeline",
          requiresImport: ["node:stream", "stream"],
        },
      },
      {
        type: "parameterArgumentCall",
        parameterPosition: 1,
        callee: { methodName: "pipe" },
      },
    ]);
  });

  it("takes the parameter by its role as well", () => {
    expect(
      responsePipes({ parameterRole: "response" }).map(
        ({ match }) => "parameterRole" in match && match.parameterRole,
      ),
    ).toEqual(["response", "response"]);
  });

  it("sends the status written before the call, or 200", () => {
    expect(
      responsePipes({ parameterPosition: 1 }).map(
        ({ extraction }) => extraction,
      ),
    ).toEqual([
      { defaultStatusCode: 200, sendsWrittenStatus: true },
      { defaultStatusCode: 200, sendsWrittenStatus: true },
    ]);
  });
});
