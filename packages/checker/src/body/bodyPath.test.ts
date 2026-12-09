import { describe, expect, it } from "vitest";

import { bodyPathOf } from "./bodyPath.js";

import type { Derivation, ValueRef } from "@suss/behavioral-ir";

const FETCH = new Set(["json", "text", "body"]);
const AXIOS = new Set(["data"]);

const derive = (from: ValueRef, derivation: Derivation): ValueRef => ({
  type: "derived",
  from,
  derivation,
});
const read = (from: ValueRef, ...path: string[]): ValueRef =>
  path.reduce<ValueRef>(
    (ref, property) => derive(ref, { type: "propertyAccess", property }),
    from,
  );

const parsed: ValueRef = {
  type: "dependency",
  name: "res.json",
  accessChain: [],
};
const axiosCall: ValueRef = {
  type: "dependency",
  name: "axios.get",
  accessChain: [],
};

describe("bodyPathOf", () => {
  it("reads the path after a call whose last name is a body accessor", () => {
    expect(bodyPathOf(parsed, FETCH)).toEqual([]);
    expect(bodyPathOf(read(parsed, "item", "url"), FETCH)).toEqual([
      "item",
      "url",
    ]);
    expect(
      bodyPathOf(
        derive(derive(parsed, { type: "awaited" }), {
          type: "destructured",
          field: "name",
        }),
        FETCH,
      ),
    ).toEqual(["name"]);
    expect(
      bodyPathOf(
        { type: "dependency", name: "res.json", accessChain: ["kind"] },
        FETCH,
      ),
    ).toEqual(["kind"]);
  });

  it("reads the path after an accessor read straight off a call's result", () => {
    const awaited = derive(axiosCall, { type: "awaited" });
    expect(bodyPathOf(read(awaited, "data", "kind"), AXIOS)).toEqual(["kind"]);
    expect(bodyPathOf(read(awaited, "data"), AXIOS)).toEqual([]);
    expect(
      bodyPathOf(
        { type: "dependency", name: "axios.get", accessChain: ["data", "id"] },
        AXIOS,
      ),
    ).toEqual(["id"]);
  });

  it("leaves out a value a parameter brought in, even when it has an accessor's name", () => {
    expect(
      bodyPathOf(
        { type: "input", inputRef: "props", path: ["data", "kind"] },
        AXIOS,
      ),
    ).toBeNull();
    expect(
      bodyPathOf(
        read({ type: "input", inputRef: "props", path: [] }, "data", "kind"),
        AXIOS,
      ),
    ).toBeNull();
  });

  it("leaves out an accessor read anywhere but straight off the call", () => {
    const awaited = derive(axiosCall, { type: "awaited" });
    expect(bodyPathOf(read(awaited, "meta", "data", "kind"), AXIOS)).toBeNull();
  });

  it("returns null for a literal, another call, a method call or an index", () => {
    expect(bodyPathOf({ type: "literal", value: "x" }, FETCH)).toBeNull();
    expect(
      bodyPathOf(
        { type: "dependency", name: "session", accessChain: ["user"] },
        FETCH,
      ),
    ).toBeNull();
    expect(
      bodyPathOf(
        derive(parsed, { type: "methodCall", method: "toString", args: [] }),
        FETCH,
      ),
    ).toBeNull();
    expect(
      bodyPathOf(derive(parsed, { type: "indexAccess", index: 0 }), FETCH),
    ).toBeNull();
  });
});
