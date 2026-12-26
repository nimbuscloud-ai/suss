import { describe, expect, it } from "vitest";

import { STRINGS_ONLY } from "./constantText.js";
import { testConstantText } from "./testLowering.js";
import {
  concat,
  constant,
  constantOf,
  defaultTakenOver,
  deferred,
  entryOf,
  force,
  hole,
  holePiece,
  type Item,
  isUndefined,
  type KeyKind,
  keepingMark,
  literalOf,
  literalsOf,
  mayBeReplaced,
  namesOpenTo,
  normalizePieces,
  openOnlyTo,
  overUnread,
  overUnreadFrom,
  piecesOf,
  record,
  replaceable,
  SET_CAP,
  scalarOf,
  sequence,
  setEntry,
  string,
  takenOverUnread,
  text,
  textPiece,
  truthOf,
  unbounded,
  writtenLiteralOf,
} from "./value.js";

describe("normalizePieces", () => {
  it("merges adjacent single literals", () => {
    expect(normalizePieces([textPiece(["/a"]), textPiece(["/b"])])).toEqual([
      textPiece(["/a/b"]),
    ]);
  });

  it("drops an empty literal", () => {
    expect(normalizePieces([textPiece([""]), holePiece("id")])).toEqual([
      holePiece("id"),
    ]);
  });

  it("keeps a set of literals as its own piece", () => {
    expect(
      normalizePieces([
        textPiece(["/a"]),
        textPiece(["x", "y"]),
        textPiece(["/b"]),
      ]),
    ).toEqual([textPiece(["/a"]), textPiece(["x", "y"]), textPiece(["/b"])]);
  });

  it("keeps a set as wide as the cap", () => {
    const options = Array.from({ length: SET_CAP }, (_, i) => `v${i}`);
    expect(normalizePieces([textPiece(options)])).toEqual([textPiece(options)]);
  });

  it("turns a set wider than the cap into a hole", () => {
    const options = Array.from({ length: SET_CAP + 1 }, (_, i) => `v${i}`);
    expect(normalizePieces([textPiece(options)])).toEqual([holePiece("value")]);
  });

  it("sorts and dedupes a set", () => {
    expect(textPiece(["b", "a", "b"])).toEqual({
      kind: "text",
      options: ["a", "b"],
    });
  });
});

describe("literalsOf", () => {
  it("spells every literal a string of sets can be", () => {
    const value = string([
      textPiece(["record."]),
      textPiece(["insert", "update"]),
      textPiece([".", ":"]),
      textPiece(["v1"]),
    ]);
    expect(literalsOf(value, 8)).toEqual([
      "record.insert.v1",
      "record.insert:v1",
      "record.update.v1",
      "record.update:v1",
    ]);
  });

  it("gives the one literal of a settled string", () => {
    expect(literalsOf(text("orders"), 8)).toEqual(["orders"]);
  });

  it("gives null for a string with a hole in it", () => {
    expect(
      literalsOf(string([textPiece(["a", "b"]), holePiece("id")]), 8),
    ).toBeNull();
  });

  it("gives null past the cap rather than multiplying further", () => {
    const value = string([textPiece(["a", "b", "c"]), textPiece(["x", "y"])]);
    expect(literalsOf(value, 6)).toHaveLength(6);
    expect(literalsOf(value, 5)).toBeNull();
  });

  it("gives null for anything that is not a string", () => {
    expect(literalsOf(constant(1), 8)).toBeNull();
  });
});

describe("concat and piecesOf", () => {
  it("writes a constant with the text it is handed", () => {
    expect(literalOf(concat([text("/v"), constant(2)], testConstantText))).toBe(
      "/v2",
    );
    expect(
      literalOf(concat([text("/v"), constant(null)], testConstantText)),
    ).toBe("/vnone");
  });

  it("leaves a hole for a constant without a text", () => {
    expect(concat([text("/v"), constant(2)], STRINGS_ONLY)).toEqual(
      string([textPiece(["/v"]), holePiece("value")]),
    );
  });

  it("keeps a hole named after the value", () => {
    expect(piecesOf(hole("id"))).toEqual([holePiece("id")]);
  });

  it("gives an unnamed hole for a constant, a sequence or a record", () => {
    expect(piecesOf(constant(1))).toEqual([holePiece("value")]);
    expect(piecesOf(sequence([text("a")]))).toEqual([holePiece("value")]);
    expect(piecesOf(record([["a", text("a")]]))).toEqual([holePiece("value")]);
    expect(piecesOf(unbounded(text("a")))).toEqual([holePiece("value")]);
  });

  it("writes a set of constants as a set of texts", () => {
    expect(
      concat([{ kind: "constant", options: [1, 2] }], testConstantText),
    ).toEqual(string([textPiece(["1", "2"])]));
  });
});

describe("overUnreadFrom", () => {
  const region = overUnread(text("us"), "REGION");

  it("marks a string or a constant computed from a default taken over an unread value, with that value's name", () => {
    const upper = overUnreadFrom(text("US"), [region]);
    const length = overUnreadFrom(constant(2), [region, text("x")]);

    expect(takenOverUnread(upper)).toBe(true);
    expect(defaultTakenOver(upper)).toBe("REGION");
    expect(takenOverUnread(length)).toBe(true);
  });

  it("drops the name when more than one source took a default", () => {
    const both = overUnreadFrom(text("us-eu"), [
      region,
      overUnread(text("eu"), "ZONE"),
    ]);

    expect(takenOverUnread(both)).toBe(true);
    expect(defaultTakenOver(both)).toBeUndefined();
  });

  it("leaves a list, a record and a hole unmarked", () => {
    for (const result of [
      sequence([region]),
      record([["r", region]]),
      hole("value"),
    ]) {
      expect(takenOverUnread(overUnreadFrom(result, [region]))).toBe(false);
    }
  });

  it("leaves a result alone when no source took a default", () => {
    expect(
      takenOverUnread(overUnreadFrom(text("US"), [text("us"), null])),
    ).toBe(false);
  });

  it("keeps the mark through concat, as before", () => {
    const url = concat([region, text("/teams")], STRINGS_ONLY);

    expect(literalOf(url)).toBe("us/teams");
    expect(defaultTakenOver(url)).toBe("REGION");
  });
});

describe("literalOf", () => {
  it("is the one literal a string is", () => {
    expect(literalOf(text("/a"))).toBe("/a");
    expect(literalOf(string([]))).toBe("");
  });

  it("is null for a set, a hole, or a non-string", () => {
    expect(literalOf(string([textPiece(["a", "b"])]))).toBeNull();
    expect(literalOf(string([holePiece("id")]))).toBeNull();
    expect(literalOf(constant(1))).toBeNull();
  });
});

describe("constantOf and truthOf", () => {
  it("reads a single constant", () => {
    expect(constantOf(constant(true))).toBe(true);
    expect(constantOf({ kind: "constant", options: [1, 2] })).toBeUndefined();
    expect(constantOf(text("a"))).toBeUndefined();
  });

  it("settles a literal condition", () => {
    expect(truthOf(constant(0))).toBe(false);
    expect(truthOf(text(""))).toBe(false);
    expect(truthOf(text("a"))).toBe(true);
    expect(truthOf(hole("flag"))).toBeNull();
    expect(truthOf({ kind: "constant", options: [true, false] })).toBeNull();
  });
});

describe("writtenLiteralOf", () => {
  it("reads a constant or a string the source writes out, and nothing else", () => {
    expect(writtenLiteralOf(constant(10))).toBe(10);
    expect(writtenLiteralOf(constant(null))).toBeNull();
    expect(writtenLiteralOf(text("get"))).toBe("get");
    expect(writtenLiteralOf(hole("method"))).toBeUndefined();
    expect(writtenLiteralOf(record([]))).toBeUndefined();
  });
});

describe("isUndefined", () => {
  it("is true only for a value that has to be undefined", () => {
    expect(isUndefined(constant(undefined))).toBe(true);
    expect(isUndefined(deferred(() => constant(undefined)))).toBe(true);
    expect(isUndefined({ kind: "constant", options: [undefined, 1] })).toBe(
      false,
    );
    for (const value of [constant(null), text(""), hole("limit"), record([])]) {
      expect(isUndefined(value)).toBe(false);
    }
  });
});

describe("scalarOf", () => {
  it("settles on one string, number or boolean", () => {
    expect([
      scalarOf(text("manual")),
      scalarOf(constant(0)),
      scalarOf(constant(false)),
    ]).toEqual(["manual", 0, false]);
  });

  it("gives null for a value with no single scalar", () => {
    expect([
      scalarOf(hole("redirect")),
      scalarOf(constant(null)),
      scalarOf({ kind: "constant", options: [0, 5] }),
    ]).toEqual([null, null, null]);
  });
});

describe("setEntry and entryOf", () => {
  const entry = (literal: string, keyKind?: KeyKind): Item => ({
    value: text(literal),
    presence: "one",
    keyKind,
  });

  it("finds an entry by its text, but not under another kind of key", () => {
    const fields = new Map([["1", entry("number", "constant")]]);
    expect(entryOf(fields, "1", "constant")).toBe(fields.get("1"));
    expect(entryOf(fields, "1", undefined)).toBe(fields.get("1"));
    expect(entryOf(fields, "1", "string")).toBeUndefined();
    expect(entryOf(fields, "2", "constant")).toBeUndefined();
  });

  it("writes over an entry of the same kind, or of one nobody knows", () => {
    const fields = new Map([["1", entry("a", "constant")]]);
    setEntry(fields, "1", entry("b", "constant"));
    expect(fields.get("1")).toEqual(entry("b", "constant"));
    setEntry(fields, "1", entry("c"));
    expect(fields.get("1")).toEqual(entry("c"));
  });

  it("leaves a hole for good once two kinds of key share the text", () => {
    const fields = new Map([["1", entry("a", "constant")]]);
    setEntry(fields, "1", entry("b", "string"));
    setEntry(fields, "1", entry("c", "constant"));
    expect(entryOf(fields, "1", "constant")?.value.kind).toBe("hole");
    expect(entryOf(fields, "1", "string")?.value.kind).toBe("hole");
  });
});

describe("deferred", () => {
  it("computes once", () => {
    let runs = 0;
    const value = deferred(() => {
      runs++;
      return text("a");
    });
    expect(force(value)).toEqual(text("a"));
    expect(force(value)).toEqual(text("a"));
    expect(runs).toBe(1);
  });

  it("gives a hole when it depends on itself", () => {
    const value: { current: ReturnType<typeof deferred> | null } = {
      current: null,
    };
    value.current = deferred(() => force(value.current ?? hole("x")), "self");
    expect(force(value.current)).toEqual(hole("self"));
  });

  it("forces a deferred result all the way", () => {
    const value = deferred(() => deferred(() => text("a")));
    expect(force(value)).toEqual(text("a"));
  });
});

describe("marks kept apart from a value", () => {
  it("leaves a default taken over an unread value as it is when asked to mark it as replaceable", () => {
    const fallback = overUnread(text("GET"), "METHOD");
    const marked = replaceable(fallback);
    expect(marked).toBe(fallback);
    expect(mayBeReplaced(marked)).toBe(false);
    expect(defaultTakenOver(marked)).toBe("METHOD");
  });

  it("marks a value as replaceable once", () => {
    const marked = replaceable(text("GET"));
    expect(replaceable(marked)).toBe(marked);
    expect(mayBeReplaced(marked)).toBe(true);
  });

  it("keeps the names an open record is limited to, and its mark, across copies", () => {
    const names = new Set(["headers"]);
    const limited = openOnlyTo(record([], true), names);
    expect(namesOpenTo(replaceable(limited))).toBe(names);
    const limitedAfter = openOnlyTo(replaceable(record([], true)), names);
    expect(mayBeReplaced(limitedAfter)).toBe(true);
    expect(namesOpenTo(limitedAfter)).toBe(names);
  });

  it("copies each mark onto a value rebuilt from another", () => {
    const rebuiltFallback = keepingMark(
      overUnread(text("GET"), "METHOD"),
      text("GET"),
    );
    expect(takenOverUnread(rebuiltFallback)).toBe(true);
    expect(defaultTakenOver(rebuiltFallback)).toBe("METHOD");
    expect(
      mayBeReplaced(keepingMark(replaceable(text("GET")), text("GET"))),
    ).toBe(true);
    expect(mayBeReplaced(keepingMark(text("GET"), text("GET")))).toBe(false);
  });
});
