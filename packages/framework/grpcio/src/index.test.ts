import { describe, expect, it } from "vitest";

import { declares, grpcioFramework } from "./index.js";

describe("grpcioFramework", () => {
  it("is the grpcio pack on the grpc wire, with no patterns", () => {
    expect(grpcioFramework()).toEqual({
      name: "grpcio",
      protocol: "grpc",
      discovery: [],
    });
  });

  it("declares no dependency, so init suggests it to no project", () => {
    expect(declares).toEqual({
      kind: "framework",
      package: "@suss/framework-grpcio",
      dependencies: [],
      reads: expect.stringContaining("grpcio"),
    });
  });
});
