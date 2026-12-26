import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { declarationKeysOf } from "./nameDeclaration.js";

describe("declarationKeysOf", () => {
  it("puts the declaration of a rewritten name before the value it has", () => {
    const db = new Database();
    db.add("binds", ["read once", "declaration"]);
    db.add("binds", ["read of two", "value there"]);
    db.add("readsName", ["read of two", "declaration"]);

    expect(declarationKeysOf(db, "read once")).toEqual(["declaration"]);
    expect(declarationKeysOf(db, "read of two")).toEqual([
      "declaration",
      "value there",
    ]);
    expect(declarationKeysOf(db, "elsewhere")).toEqual([]);
  });
});
