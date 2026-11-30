import { describe, expect, it } from "vitest";

import { declares, grpcRubyFramework } from "./index.js";

describe("grpcRubyFramework", () => {
  it("is the grpc-ruby pack on the grpc wire, with no patterns", () => {
    expect(grpcRubyFramework()).toEqual({
      name: "grpc-ruby",
      protocol: "grpc",
      discovery: [],
    });
  });

  it("declares no dependency, so init suggests it to no project", () => {
    expect(declares).toEqual({
      kind: "framework",
      package: "@suss/framework-grpc-ruby",
      dependencies: [],
      reads: expect.stringContaining("grpc gem"),
    });
  });
});
