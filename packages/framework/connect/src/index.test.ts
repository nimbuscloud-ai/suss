import { describe, expect, it } from "vitest";

import { connectFramework, declares } from "./index.js";

describe("connectFramework", () => {
  it("is the connect pack on the connect wire, with no patterns", () => {
    const pack = connectFramework();
    expect(pack).toMatchObject({
      name: "connect",
      protocol: "connect",
      discovery: [],
      terminals: [],
      invocationRecognizers: [],
    });
    expect(pack.requestRecognizers).toBeUndefined();
  });

  it("declares no dependency, so init suggests it to no project", () => {
    expect(declares).toEqual({
      kind: "framework",
      package: "@suss/framework-connect",
      dependencies: [],
      sides: [
        { semantics: "rpc", role: "provider" },
        { semantics: "rpc", role: "consumer" },
      ],
      reads: expect.stringContaining("Connect-ES"),
    });
  });
});
