import { describe, expect, it } from "vitest";

import { formatPieces } from "./format.js";

describe("formatPieces", () => {
  it("reads text and each kind of hole", () => {
    expect(formatPieces("/parcels/{}/legs/{1}?by={courier}")).toEqual([
      { text: "/parcels/" },
      { hole: { kind: "next" }, spec: "" },
      { text: "/legs/" },
      { hole: { kind: "index", index: 1 }, spec: "" },
      { text: "?by=" },
      { hole: { kind: "name", name: "courier", at: 25 }, spec: "" },
    ]);
  });

  it("keeps the text after the last hole, and reads a string without holes as text", () => {
    expect(formatPieces("{}/legs")).toEqual([
      { hole: { kind: "next" }, spec: "" },
      { text: "/legs" },
    ]);
    expect(formatPieces("depot")).toEqual([{ text: "depot" }]);
  });

  it("writes a doubled brace as one brace", () => {
    expect(formatPieces("{{id}}={}")).toEqual([
      { text: "{id}=" },
      { hole: { kind: "next" }, spec: "" },
    ]);
  });

  it("keeps the format spec after the colon", () => {
    expect(formatPieces("{:>8}|{weight:.2}")).toEqual([
      { hole: { kind: "next" }, spec: ">8" },
      { text: "|" },
      { hole: { kind: "name", name: "weight", at: 7 }, spec: ".2" },
    ]);
  });

  it.each([
    ["a width read from an argument", "{:1$}"],
    ["a precision read from the next argument", "{:.*}"],
    ["a lone closing brace", "parcel}"],
    ["a brace left open", "parcel {"],
    ["a hole that is no name or position", "{a-b}"],
  ])("gives null for %s", (_what, format) => {
    expect(formatPieces(format)).toBeNull();
  });
});
