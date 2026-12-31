import { describe, expect, it } from "vitest";

import {
  nodeContentTypeWrites,
  nodeResponseTerminals,
  nodeStatusWrites,
} from "./nodeResponse.js";

describe("Node's own response object", () => {
  it("sends through end and the two pipes, at the address it is given", () => {
    const raw = { parameterPosition: 1, parameterProperty: "raw" };
    expect(nodeResponseTerminals(raw).map(({ match }) => match)).toEqual([
      {
        type: "parameterMethodCall",
        ...raw,
        methodChain: ["end"],
      },
      {
        type: "parameterArgumentCall",
        ...raw,
        callee: {
          functionName: "pipeline",
          requiresImport: ["node:stream", "stream"],
        },
      },
      {
        type: "parameterArgumentCall",
        ...raw,
        callee: { methodName: "pipe" },
      },
    ]);
  });

  it("passes over the framework's own methods that return the response", () => {
    const [end] = nodeResponseTerminals(
      { parameterPosition: 1 },
      { passThroughMethods: ["set"] },
    );
    expect(end?.match).toMatchObject({ passThroughMethods: ["set"] });
  });

  it("sets the status through writeHead and statusCode", () => {
    expect(nodeStatusWrites({ parameterPosition: 1 })).toEqual([
      {
        type: "parameterMethodCall",
        parameterPosition: 1,
        method: "writeHead",
        statusArgument: 0,
      },
      {
        type: "parameterPropertyWrite",
        parameterPosition: 1,
        property: "statusCode",
      },
    ]);
  });

  it("sets Content-Type through setHeader and writeHead, with optional pass-through methods", () => {
    const writes = nodeContentTypeWrites({ parameterPosition: 1 });
    expect(writes.map((w) => w.method)).toEqual([
      "setHeader",
      "writeHead",
      "writeHead",
    ]);
    const withPassThrough = nodeContentTypeWrites(
      { parameterPosition: 1 },
      { passThroughMethods: ["set"] },
    );
    expect(withPassThrough[0]).toMatchObject({ passThroughMethods: ["set"] });
  });
});
