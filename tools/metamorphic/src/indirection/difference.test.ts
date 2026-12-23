import { describe, expect, it } from "vitest";

import { changeBetween } from "./difference.js";

const read = (table: unknown) => ({ class: "storage-access", table });

const missingId = (subject: unknown) => [
  { type: "truthinessCheck", subject, negated: true },
];

const query = (from: unknown) => ({
  type: "derived",
  from,
  derivation: { type: "propertyAccess", property: "id" },
});

const REQUEST = { type: "input", inputRef: "req", path: [] };

describe("changeBetween", () => {
  it("finds nothing between two runs that say the same", () => {
    expect(changeBetween([read("orders")], [read("orders")])).toBe("none");
  });

  it("says less when a call is gone, or its table isn't known", () => {
    expect(changeBetween([read("orders")], [])).toBe("says less");
    expect(changeBetween([read("orders")], [read(null)])).toBe("says less");
  });

  it("says another when the table is a different one", () => {
    expect(changeBetween([read("orders")], [read("held")])).toBe(
      "says another",
    );
  });

  // This is what a factory with two callers gives when their arguments are mixed.
  it("says another when a call has a second table beside its own", () => {
    expect(
      changeBetween([read("orders")], [read("orders"), read("users")]),
    ).toBe("says another");
  });

  it("says less when a condition is about a value that isn't known", () => {
    const helper = { type: "dependency", name: "same", accessChain: [] };
    expect(
      changeBetween([missingId(query(REQUEST))], [missingId(query(helper))]),
    ).toBe("says less");
  });

  it("takes two conditions kept as source text as the same", () => {
    const text = (sourceText: string) => [{ type: "opaque", sourceText }];
    expect(changeBetween([text("not id")], [text("not other.id")])).toBe(
      "none",
    );
  });

  it("finds nothing wrong with a run that says more about the same call", () => {
    expect(changeBetween([read(null)], [read("orders")])).toBe("none");
  });
});
