import { describe, expect, it } from "vitest";

import { EVERY_PACK_SIDE, packSides } from "./packSides.js";

import type { PackDeclaration } from "./packDeclaration.js";

const CLIENT: PackDeclaration = {
  kind: "client",
  package: "@acme/suss-client",
  dependencies: [],
  reads: "Calls made with Acme's client.",
};

describe("packSides", () => {
  it("takes the sides a pack states", () => {
    const sides = [
      { semantics: "storage", role: "consumer", system: "redis" },
    ] as const;
    expect(packSides({ ...CLIENT, sides })).toEqual(sides);
  });

  it("takes an empty list a pack states as its answer", () => {
    expect(packSides({ ...CLIENT, sides: [] })).toEqual([]);
  });

  it("takes the sides of its kind for a pack that doesn't state any", () => {
    expect(packSides(CLIENT)).toEqual([
      { semantics: "rest", role: "consumer" },
      { semantics: "graphql-operation", role: "consumer" },
      { semantics: "rpc", role: "consumer" },
    ]);
  });
});

describe("EVERY_PACK_SIDE", () => {
  it("has both ends of a request, a remote call, a bus and a deployed unit", () => {
    for (const semantics of ["rest", "rpc", "message-bus", "unit-invocation"]) {
      const roles = EVERY_PACK_SIDE.filter(
        (side) => side.semantics === semantics,
      ).map((side) => side.role);
      expect(roles.sort()).toEqual(["consumer", "provider"]);
    }
  });
});
