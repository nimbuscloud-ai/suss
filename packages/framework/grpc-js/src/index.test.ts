import { describe, expect, it } from "vitest";

import { declares, grpcJsFramework } from "./index.js";

describe("grpcJsFramework", () => {
  it("is the grpc-js pack on the grpc wire, with no patterns", () => {
    const pack = grpcJsFramework();
    expect(pack).toMatchObject({
      name: "grpc-js",
      protocol: "grpc",
      discovery: [],
      terminals: [],
      invocationRecognizers: [],
    });
    expect(pack.requestRecognizers).toBeUndefined();
  });

  it("declares no dependency, so init suggests it to no project", () => {
    expect(declares).toEqual({
      kind: "framework",
      package: "@suss/framework-grpc-js",
      dependencies: [],
      sides: [
        { semantics: "rpc", role: "provider" },
        { semantics: "rpc", role: "consumer" },
      ],
      reads: expect.stringContaining("@grpc/grpc-js"),
    });
  });
});
