import { describe, expect, it } from "vitest";

import { join, joinAll, joinRange, sameValue, widen } from "./lattice.js";
import {
  constant,
  float,
  hole,
  holePiece,
  type Item,
  type KeyKind,
  mayBeReplaced,
  mayChangeWhenAsked,
  namesOpenTo,
  openOnlyTo,
  piecesOf,
  record,
  replaceable,
  sequence,
  string,
  text,
  textPiece,
  unaskedHole,
  unbounded,
  type Value,
} from "./value.js";

function optional(value: Value): Item {
  return { value, presence: "optional" };
}

describe("join", () => {
  it("keeps the shared prefix and suffix of two strings", () => {
    expect(join(text("/api/a/x"), text("/api/b/x"))).toEqual(
      string([textPiece(["/api/a/x", "/api/b/x"])]),
    );
    expect(
      join(
        string([textPiece(["/a/"]), holePiece("id"), textPiece(["/x"])]),
        string([textPiece(["/a/"]), holePiece("id"), textPiece(["/y"])]),
      ),
    ).toEqual(
      string([textPiece(["/a/"]), holePiece("id"), textPiece(["/x", "/y"])]),
    );
  });

  it("makes a hole optional when only one side has it", () => {
    expect(
      join(
        string([textPiece(["/a/"]), holePiece("id")]),
        string([textPiece(["/a/"])]),
      ),
    ).toEqual(string([textPiece(["/a/"]), holePiece("id", "optional")]));
  });

  it("makes a literal optional when only one side has it", () => {
    expect(
      join(
        string([holePiece("base"), textPiece(["/x"])]),
        string([holePiece("base")]),
      ),
    ).toEqual(string([holePiece("base"), textPiece(["", "/x"])]));
  });

  it("joins the ranges of two holes in the same place", () => {
    expect(
      join(
        string([textPiece(["/"]), holePiece("a", "one")]),
        string([textPiece(["/"]), holePiece("b", "many")]),
      ),
    ).toEqual(string([textPiece(["/"]), holePiece("a", "many")]));
  });

  it("gives up on a middle that differs by more than one piece", () => {
    expect(
      join(
        string([holePiece("base"), holePiece("a"), textPiece(["/x"])]),
        string([holePiece("base"), textPiece(["b"]), holePiece("c")]),
      ),
    ).toEqual(hole("value"));
  });

  it("keeps a difference inside one segment as a hole over that segment", () => {
    const versioned = string([
      textPiece(["v"]),
      holePiece("major"),
      textPiece(["."]),
      holePiece("minor"),
    ]);
    expect(join(text("latest"), versioned)).toEqual(
      string([holePiece("value")]),
    );
    expect(join(versioned, text("latest"))).toEqual(
      string([holePiece("value")]),
    );
  });

  it("gives up on a difference that can span segments", () => {
    expect(
      join(string([textPiece(["/v"]), holePiece("major")]), text("/latest/v1")),
    ).toEqual(hole("value"));
    expect(
      join(
        string([textPiece(["/"]), holePiece("rest", "many")]),
        text("/latest"),
      ),
    ).toEqual(hole("value"));
  });

  it("makes an optional query string a hole that may be empty", () => {
    expect(
      join(
        string([holePiece("base"), textPiece(["/a?"]), holePiece("query")]),
        string([holePiece("base"), textPiece(["/a"])]),
      ),
    ).toEqual(hole("value"));
    expect(
      join(string([textPiece(["?"]), holePiece("query")]), text("")),
    ).toEqual(string([holePiece("value", "optional")]));
  });

  it("unions constants up to a cap", () => {
    expect(join(constant(1), constant(2))).toEqual({
      kind: "constant",
      options: [1, 2],
    });
    const many = joinAll(Array.from({ length: 9 }, (_, i) => constant(i)));
    expect(many).toEqual(hole("value"));
  });

  it("remembers whether the numbers it unions are floats on every path or on some", () => {
    const floats = (value: Value) =>
      value.kind === "constant" ? value.floats : "not a constant";
    expect(floats(join(float(1), float(2)))).toBe("all");
    expect(floats(join(float(1), constant(1)))).toBe("some");
    expect(floats(join(constant(1), float(2)))).toBe("some");
    expect(floats(join(float(1), constant(null)))).toBe("all");
    expect(floats(join(constant(null), float(1)))).toBe("all");
    expect(floats(join(constant(1), constant(2)))).toBeUndefined();
  });

  it("lines sequences up by position and marks extras optional", () => {
    expect(
      join(sequence([text("a"), text("b")]), sequence([text("a")])),
    ).toEqual({
      kind: "sequence",
      items: [{ value: text("a"), presence: "one" }, optional(text("b"))],
    });
  });

  it("joins a sequence with an unbounded one into an unbounded one", () => {
    expect(join(sequence([text("a")]), unbounded(text("b")))).toEqual(
      unbounded(string([textPiece(["a", "b"])])),
    );
  });

  it("unions record fields and marks the ones only one side has optional", () => {
    const joined = join(
      record([
        ["a", text("1")],
        ["b", text("2")],
      ]),
      record([["a", text("1")]], true),
    );
    expect(joined).toEqual({
      kind: "record",
      fields: new Map([
        ["a", { value: text("1"), presence: "one" }],
        ["b", optional(text("2"))],
      ]),
      open: true,
    });
  });

  it("lets a hole win and gives a hole for different kinds", () => {
    expect(join(hole("x"), text("a"))).toEqual(hole("x"));
    expect(join(text("a"), hole("x"))).toEqual(hole("x"));
    expect(join(text("a"), constant(1))).toEqual(hole("value"));
    expect(joinAll([])).toEqual(hole("value"));
  });

  it("keeps the mark of a value something later may replace, unless the join gives a hole", () => {
    expect(mayBeReplaced(join(text("GET"), replaceable(text("GET"))))).toBe(
      true,
    );
    expect(mayBeReplaced(join(replaceable(text("GET")), text("POST")))).toBe(
      true,
    );
    expect(mayBeReplaced(join(replaceable(text("GET")), constant(1)))).toBe(
      false,
    );
  });

  it("forgets which names the unread parts of two unlike records were limited to", () => {
    const limited = openOnlyTo(
      record([["method", text("GET")]], true),
      new Set(["headers"]),
    );
    expect(
      namesOpenTo(join(limited, record([["method", text("POST")]], true))),
    ).toBeUndefined();
  });

  /** A hole for a read left unasked, which has an answer or doesn't. */
  function unasked(hasAnswer: boolean): Value {
    return unaskedHole("base", () => hasAnswer);
  }

  it.each<[string, (base: Value) => Value]>([
    ["a hole", (base) => base],
    ["a string", (base) => string([...piecesOf(base), textPiece(["/a"])])],
    ["a sequence", (base) => sequence([base])],
    ["a record", (base) => record([["url", base]])],
    [
      "a record in a record",
      (base) => record([["to", record([["url", base]])]]),
    ],
  ])("asks about both reads that left the same value, in %s", (_, around) => {
    const made = (hasAnswer: boolean): Value => around(unasked(hasAnswer));
    for (const meet of [join, widen]) {
      expect(meet(made(false), made(false))).toEqual(around(hole("base")));
      expect(mayChangeWhenAsked(meet(made(false), made(false)))).toBe(false);
      expect(mayChangeWhenAsked(meet(made(false), made(true)))).toBe(true);
      expect(mayChangeWhenAsked(meet(made(true), made(false)))).toBe(true);
      expect(mayChangeWhenAsked(meet(made(false), around(hole("base"))))).toBe(
        true,
      );
    }
  });

  it("asks about the element two lists of any length have", () => {
    const either = join(unbounded(unasked(false)), unbounded(unasked(true)));
    expect(either).toEqual(unbounded(hole("base")));
    expect(
      either.kind === "unbounded" && mayChangeWhenAsked(either.element),
    ).toBe(true);
  });

  it("forgets the question when only one side is a hole, since the other side may run", () => {
    expect(mayChangeWhenAsked(join(unasked(false), text("/a")))).toBe(true);
    expect(mayChangeWhenAsked(join(text("/a"), unasked(false)))).toBe(true);
  });

  it("gives back the same value when neither side has a question", () => {
    const kept = record([["url", hole("base")]]);
    expect(join(kept, record([["url", hole("base")]]))).toBe(kept);
  });
});

describe("joinRange", () => {
  it("takes the wider range, and any for many with optional", () => {
    expect(joinRange("one", "optional")).toBe("optional");
    expect(joinRange("many", "one")).toBe("many");
    expect(joinRange("many", "optional")).toBe("any");
    expect(joinRange("any", "one")).toBe("any");
    expect(joinRange("one", "one")).toBe("one");
  });
});

describe("widen", () => {
  it("keeps what the loop did not change", () => {
    expect(widen(text("a"), text("a"))).toEqual(text("a"));
  });

  it("turns a grown sequence into an unbounded one", () => {
    expect(
      widen(sequence([text("a")]), sequence([text("a"), text("b")])),
    ).toEqual(unbounded(string([textPiece(["a", "b"])])));
  });

  it("opens a record the loop wrote to", () => {
    const widened = widen(
      record([["a", text("1")]]),
      record([
        ["a", text("1")],
        ["b", text("2")],
      ]),
    );
    expect(widened.kind === "record" && widened.open).toBe(true);
  });

  it("keeps the characters a string keeps across iterations", () => {
    expect(widen(text("/a"), text("/a/b"))).toEqual(
      string([textPiece(["/a"]), holePiece("value", "any")]),
    );
    expect(
      widen(
        string([textPiece(["/"]), holePiece("id")]),
        string([textPiece(["/"]), holePiece("id"), textPiece(["/x"])]),
      ),
    ).toEqual(
      string([textPiece(["/"]), holePiece("id"), holePiece("value", "any")]),
    );
  });

  it("gives a hole for values of different kinds", () => {
    expect(widen(text("a"), constant(1))).toEqual(hole("value"));
  });
});

describe("sameValue", () => {
  it("compares structurally", () => {
    expect(sameValue(text("a"), text("a"))).toBe(true);
    expect(sameValue(text("a"), text("b"))).toBe(false);
    expect(sameValue(sequence([text("a")]), sequence([text("a")]))).toBe(true);
    expect(sameValue(sequence([text("a")]), sequence([]))).toBe(false);
    expect(
      sameValue(record([["a", text("1")]]), record([["a", text("1")]])),
    ).toBe(true);
    expect(
      sameValue(record([["a", text("1")]]), record([["b", text("1")]])),
    ).toBe(false);
    expect(sameValue(unbounded(text("a")), unbounded(text("a")))).toBe(true);
    expect(sameValue(hole("a"), hole("a"))).toBe(true);
    expect(sameValue(hole("a"), hole("b"))).toBe(false);
    expect(sameValue({ kind: "ref", id: 1 }, { kind: "ref", id: 1 })).toBe(
      true,
    );
    expect(sameValue(constant(1), constant(2))).toBe(false);
    expect(sameValue(constant(1), float(1))).toBe(false);
  });

  it("tells two records apart by what kind of key a text is", () => {
    const either = join(under("constant"), under("string"));
    expect(sameValue(under("constant"), under("constant"))).toBe(true);
    expect(sameValue(under("constant"), under("string"))).toBe(false);
    expect(kindsIn(either)).toEqual([undefined]);
  });

  it("keeps what kind of key an entry has through a join", () => {
    expect(kindsIn(join(under("string"), under("string", "b")))).toEqual([
      "string",
    ]);
    expect(kindsIn(join(under("string"), record([])))).toEqual(["string"]);
  });
});

function under(keyKind: KeyKind, literal = "a"): Value {
  const item: Item = { value: text(literal), presence: "one", keyKind };
  return { kind: "record", fields: new Map([["1", item]]), open: false };
}

function kindsIn(value: Value): Item["keyKind"][] {
  return value.kind === "record"
    ? [...value.fields.values()].map((item) => item.keyKind)
    : [];
}
