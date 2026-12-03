import { describe, expect, it } from "vitest";

import {
  fieldReadingOf,
  fieldValueOf,
  readField,
  readTexts,
  textsWithFallback,
} from "./fieldReading.js";
import { join } from "./lattice.js";
import {
  constant,
  deferred,
  hole,
  holePiece,
  overUnread,
  record,
  sequence,
  string,
  text,
  textPiece,
} from "./value.js";

const UNREAD = { kind: "unread" };
const ABSENT = { kind: "read", texts: [], orAbsent: true };

const sends = (...texts: string[]) => ({
  kind: "read",
  texts,
  orAbsent: false,
});

describe("fieldReadingOf", () => {
  it("reads the named field, or the value itself as text with no name", () => {
    const options = record([["method", text("DELETE")]]);
    expect(fieldReadingOf(options, "method")).toEqual(sends("DELETE"));
    expect(fieldReadingOf(options, "body")).toEqual(ABSENT);
    expect(fieldReadingOf(text("PUT"), null)).toEqual(sends("PUT"));
  });
});

describe("readField", () => {
  it("reads a field every run sets", () => {
    const options = record([["method", text("POST")]]);
    expect(readField(options, "method")).toEqual(sends("POST"));
  });

  it("reads a field every run sets in an object with more to it", () => {
    const options = record([["method", text("POST")]], true);
    expect(readField(options, "method")).toEqual(sends("POST"));
  });

  it("gives every text a field can be", () => {
    const options = record([["method", string([textPiece(["PUT", "PATCH"])])]]);
    expect(readField(options, "method")).toEqual(sends("PATCH", "PUT"));
  });

  it("says a field is left out when the whole object was read without it", () => {
    expect(readField(record([["body", hole("x")]]), "method")).toEqual(ABSENT);
    expect(readField(record([]), "method")).toEqual(ABSENT);
  });

  it("doesn't know about a field an unread part of the object may set", () => {
    expect(readField(record([], true), "method")).toEqual(UNREAD);
  });

  it("reads a field one branch sets as that text or left out", () => {
    const options = join(record([["method", text("POST")]]), record([]));
    expect(readField(options, "method")).toEqual({
      ...sends("POST"),
      orAbsent: true,
    });
  });

  it("doesn't know about a field one branch sets in an object with more to it", () => {
    const options = join(record([["method", text("POST")]], true), record([]));
    expect(readField(options, "method")).toEqual(UNREAD);
  });

  it.each([
    ["nothing suss read", hole("method")],
    ["a number", constant(1)],
    ["null", constant(null)],
    ["a text or undefined", join(text("POST"), constant(undefined))],
    ["a default taken over an unread value", overUnread(text("POST"))],
    ["a list", sequence([text("POST")])],
    [
      "a text with an unread part",
      string([textPiece(["PO"]), holePiece("rest")]),
    ],
  ])("doesn't know about a field set to %s", (_what, value) => {
    const options = record([["method", value]]);
    expect(readField(options, "method")).toEqual(UNREAD);
  });

  it("reads a field set to undefined as left out", () => {
    const options = record([["method", constant(undefined)]], true);
    expect(readField(options, "method")).toEqual(ABSENT);
  });

  it("reads no object as a field left out", () => {
    expect(readField(constant(undefined), "method")).toEqual(ABSENT);
  });

  it.each([
    ["an unread value", hole("options")],
    [
      "a default taken over one",
      overUnread(record([["method", text("POST")]])),
    ],
    ["a text", text("POST")],
    ["null", constant(null)],
    ["a list", sequence([])],
    [
      "an object or undefined",
      join(record([["method", text("POST")]]), constant(undefined)),
    ],
  ])("doesn't know about a field of %s", (_what, object) => {
    expect(readField(object, "method")).toEqual(UNREAD);
  });

  it("computes what nothing has asked for yet", () => {
    const options = deferred(() =>
      record([["method", deferred(() => text("POST"))]]),
    );
    expect(readField(options, "method")).toEqual(sends("POST"));
  });
});

describe("fieldValueOf", () => {
  it("hands back a field every run sets, whatever kind of value it is", () => {
    const entry = record([["method", constant(0)]]);
    expect(fieldValueOf(entry, "method")).toEqual({
      kind: "set",
      value: constant(0),
      orAbsent: false,
    });
  });

  it("says a field one branch sets may be left out", () => {
    const entry = join(record([["method", constant(0)]]), record([]));
    expect(fieldValueOf(entry, "method")).toMatchObject({
      kind: "set",
      orAbsent: true,
    });
  });

  it("tells a field the whole object left out from one an unread part may set", () => {
    expect(fieldValueOf(record([]), "method")).toEqual({ kind: "absent" });
    expect(fieldValueOf(record([], true), "method")).toEqual({
      kind: "unread",
    });
  });

  it("doesn't know a field written before a spread suss couldn't read", () => {
    const entry = record([["method", overUnread(constant(0))]]);
    expect(fieldValueOf(entry, "method")).toEqual({ kind: "unread" });
  });
});

describe("textsWithFallback", () => {
  const maybe = (...texts: string[]) => ({
    kind: "read" as const,
    texts,
    orAbsent: true,
  });

  it("puts the fallback in for a field that may be left out", () => {
    expect(textsWithFallback(maybe("POST"), "GET")).toEqual(["POST", "GET"]);
    expect(textsWithFallback(maybe(), "GET")).toEqual(["GET"]);
  });

  it("gives no texts for a field no run sets where there is no fallback", () => {
    expect(textsWithFallback(maybe(), undefined)).toEqual([]);
  });

  it("doesn't know a field that may be left out where there is no fallback", () => {
    expect(textsWithFallback(maybe("POST"), undefined)).toBeNull();
  });

  it("leaves a field every run sets as it is, and an unread one unknown", () => {
    const always = {
      kind: "read" as const,
      texts: ["PUT", "PATCH"],
      orAbsent: false,
    };
    expect(textsWithFallback(always, "GET")).toEqual(["PUT", "PATCH"]);
    expect(textsWithFallback({ kind: "unread" }, "GET")).toBeNull();
  });
});

describe("readTexts", () => {
  it("reads a value passed on its own", () => {
    expect(readTexts(text("POST"))).toEqual(sends("POST"));
    expect(readTexts(constant(undefined))).toEqual(ABSENT);
    expect(readTexts(hole("method"))).toEqual(UNREAD);
    expect(readTexts(overUnread(text("POST")))).toEqual(UNREAD);
  });

  it("doesn't know a value that can be more texts than suss keeps apart", () => {
    const letters = [..."abcde"];
    const value = string([
      textPiece(letters),
      textPiece(["-"]),
      textPiece(letters),
    ]);
    expect(readTexts(value)).toEqual(UNREAD);
  });
});
