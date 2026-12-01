import { describe, expect, it } from "vitest";

import { join } from "./lattice.js";
import {
  appended,
  caseRows,
  environmentRead,
  environmentRows,
  equals,
  extended,
  fallback,
  fallbackRow,
  formatArguments,
  isPresent,
  joined,
  joinedPath,
  negated,
  negatedBy,
  negationRow,
  operand,
  percentFormatted,
  plus,
  readableFallback,
  recased,
  startsWith,
  stripped,
  takesLeftWhenFalse,
  isPresent as takesLeftWhenPresent,
} from "./operations.js";
import { requestUrlOf } from "./routePath.js";
import { testTruthiness } from "./testLowering.js";
import {
  concat,
  constant,
  constantOf,
  defaultTakenOver,
  hole,
  holePiece,
  literalOf,
  record,
  sequence,
  settledConstantOf,
  string,
  takenOverUnread,
  text,
  textPiece,
  unbounded,
  type Value,
} from "./value.js";

import type { Row } from "./language.js";

describe("appended and extended", () => {
  it("adds to a known sequence", () => {
    expect(appended(sequence([text("a")]), [text("b")])).toEqual(
      sequence([text("a"), text("b")]),
    );
    expect(extended(sequence([text("a")]), sequence([text("b")]))).toEqual(
      sequence([text("a"), text("b")]),
    );
  });

  it("joins into an unbounded sequence", () => {
    expect(appended(unbounded(text("a")), [text("b")])).toEqual(
      unbounded(string([textPiece(["a", "b"])])),
    );
    expect(extended(sequence([text("a")]), unbounded(text("b")))).toEqual(
      unbounded(string([textPiece(["a", "b"])])),
    );
    expect(extended(unbounded(text("a")), hole("x"))).toEqual(
      unbounded(hole("value")),
    );
  });

  it("gives an unbounded sequence of holes for something unknown", () => {
    expect(appended(hole("x"), [text("b")])).toEqual(unbounded(hole("value")));
    expect(extended(hole("x"), hole("y"))).toEqual(unbounded(hole("value")));
  });
});

describe("joined", () => {
  it("joins literals with the separator", () => {
    expect(literalOf(joined(sequence([text("a"), text("b")]), text("/")))).toBe(
      "a/b",
    );
    expect(literalOf(joined(sequence([text("a"), text("b")]), undefined))).toBe(
      "a,b",
    );
  });

  it("renders a constant element as its text", () => {
    expect(
      literalOf(joined(sequence([text("v"), constant(2)]), text(""))),
    ).toBe("v2");
  });

  it("keeps a hole and the pieces of a string element", () => {
    expect(
      joined(
        sequence([
          text("a"),
          hole("id"),
          string([holePiece("x"), textPiece(["y"])]),
        ]),
        text("/"),
      ),
    ).toEqual(
      string([
        textPiece(["a/"]),
        holePiece("id"),
        textPiece(["/"]),
        holePiece("x"),
        textPiece(["y"]),
      ]),
    );
  });

  it("makes an optional element a piece that may be absent", () => {
    expect(
      joined(
        {
          kind: "sequence",
          items: [
            { value: text("a"), presence: "one" },
            { value: text("b"), presence: "optional" },
            { value: hole("id"), presence: "optional" },
          ],
        },
        text("/"),
      ),
    ).toEqual(
      string([
        textPiece(["a"]),
        textPiece(["", "/b"]),
        holePiece("id", "optional"),
      ]),
    );
  });

  it("gives up on an unbounded sequence or an unknown separator", () => {
    expect(joined(unbounded(text("a")), text("/"))).toEqual(
      string([holePiece("value", "any")]),
    );
    expect(joined(sequence([text("a")]), hole("sep"))).toEqual(
      string([holePiece("value", "any")]),
    );
    expect(joined(hole("x"), text("/"))).toEqual(hole("value"));
  });
});

describe("plus", () => {
  it("adds numbers and concatenates otherwise", () => {
    expect(plus(constant(1), constant(2))).toEqual(constant(3));
    expect(literalOf(plus(text("/a"), text("/b")))).toBe("/a/b");
    expect(literalOf(plus(text("/v"), constant(1)))).toBe("/v1");
    expect(plus(constant(true), constant(null))).toEqual(hole("value"));
  });
});

describe("equals and negated", () => {
  it("settles a comparison of two literals or constants", () => {
    expect(equals(text("a"), text("a"))).toEqual(constant(true));
    expect(equals(text("a"), text("b"))).toEqual(constant(false));
    expect(equals(constant(1), constant(1))).toEqual(constant(true));
    expect(equals(text("1"), constant(1))).toEqual(constant(false));
    expect(equals(text("a"), hole("x"))).toEqual(hole("value"));
  });

  it("negates a constant or the emptiness of a literal", () => {
    expect(negated(constant(true))).toEqual(constant(false));
    expect(negated(text(""))).toEqual(constant(true));
    expect(negated(text("a"))).toEqual(constant(false));
    expect(negated(hole("x"))).toEqual(hole("value"));
  });
});

describe("startsWith", () => {
  it("settles yes when the whole value is known and matches", () => {
    expect(startsWith(text("/api/items"), "/api")).toEqual(constant(true));
  });

  it("settles no when the whole value is known and does not match", () => {
    expect(startsWith(text("/other"), "/api")).toEqual(constant(false));
  });

  it("settles no when the whole value is known and shorter than the literal", () => {
    expect(startsWith(text("/a"), "/api")).toEqual(constant(false));
  });

  it("settles no when a short settled head already mismatches, tail or not", () => {
    expect(startsWith(concat([text("/o"), hole("id")]), "/api")).toEqual(
      constant(false),
    );
  });

  it("decides from a settled head long enough to answer, with an unknown tail", () => {
    expect(startsWith(concat([text("/api/"), hole("id")]), "/api")).toEqual(
      constant(true),
    );
    expect(startsWith(concat([text("/other/"), hole("id")]), "/api")).toEqual(
      constant(false),
    );
  });

  it("is unknown when the head is too short to decide and a hole could still complete it", () => {
    expect(startsWith(concat([hole("prefix"), text("api")]), "/api")).toEqual(
      hole("value"),
    );
    expect(startsWith(concat([text("/a"), hole("id")]), "/api")).toEqual(
      hole("value"),
    );
  });

  it("is unknown for a value that never settles to a string", () => {
    expect(startsWith(constant(1), "/api")).toEqual(hole("value"));
  });
});

describe("fallback and isPresent", () => {
  it("takes the left side when it is certainly present", () => {
    expect(fallback(text("a"), text("b"), takesLeftWhenPresent)).toEqual(
      text("a"),
    );
  });

  it("takes the right side when the left is certainly absent", () => {
    expect(fallback(constant(null), text("b"), takesLeftWhenPresent)).toEqual(
      text("b"),
    );
  });

  it("joins both when the left is open", () => {
    expect(fallback(hole("x"), text("b"), takesLeftWhenPresent)).toEqual(
      hole("x"),
    );
    expect(
      fallback(
        { kind: "constant", options: [null, 1] },
        constant(2),
        isPresent,
      ),
    ).toEqual({ kind: "constant", options: [null, 1, 2] });
  });

  it("knows a string, sequence or record is present", () => {
    expect(isPresent(text("a"))).toBe(true);
    expect(isPresent(sequence([]))).toBe(true);
    expect(isPresent(record([]))).toBe(true);
    expect(isPresent(unbounded(hole("x")))).toBe(true);
    expect(isPresent(constant(undefined))).toBe(false);
    expect(isPresent(hole("x"))).toBeNull();
  });

  it("cannot tell when a constant is sometimes null", () => {
    expect(isPresent({ kind: "constant", options: [1, null] })).toBeNull();
    expect(isPresent({ kind: "constant", options: [1, 2] })).toBe(true);
  });
});

describe("the rows for a language's logic operators", () => {
  const same = (value: Value): Value => value;
  const applied = (row: Row, operands: Value[]): Value => {
    if (row.kind !== "operator") {
      throw new Error("expected an operator row");
    }
    return row.apply(operands, same);
  };

  it("negates by the language's rule", () => {
    expect(applied(negationRow("!", testTruthiness), [record([])])).toEqual(
      constant(false),
    );
    expect(negatedBy(testTruthiness, hole("x"))).toEqual(hole("value"));
  });

  it("takes the side of `&&` and `||` the rule settles", () => {
    const and = fallbackRow("&&", takesLeftWhenFalse(testTruthiness));
    const or = fallbackRow("||", testTruthiness);
    expect(applied(and, [constant(0), text("b")])).toEqual(constant(0));
    expect(applied(and, [constant(1), text("b")])).toEqual(text("b"));
    expect(applied(or, [constant(0), text("b")])).toEqual(text("b"));
    expect(applied(and, [hole("x"), text("b")])).toEqual(hole("x"));
  });
});

describe("recased", () => {
  const lower = (value: string): string => value.toLowerCase();

  it("changes every member of a set", () => {
    expect(
      recased(
        string([textPiece(["INSERT", "UPDATE"]), holePiece("id")]),
        lower,
      ),
    ).toEqual(string([textPiece(["insert", "update"]), holePiece("id")]));
  });

  it("keeps a hole with its name", () => {
    expect(recased(hole("kind"), lower)).toEqual(hole("kind"));
  });

  it("gives a hole for anything that is not a string", () => {
    expect(recased(constant(1), lower)).toEqual(hole("value"));
  });
});

describe("caseRows", () => {
  it("lowers and raises a string under the names a language gives them", () => {
    const [lower, upper] = caseRows("down", "up");
    const input = (receiver: Value) => ({
      receiver,
      args: [],
      contentOf: (value: Value) => value,
    });
    expect(lower?.kind === "method" && lower.method).toBe("down");
    expect(
      lower?.kind === "method" && lower.apply(input(text("Placed"))),
    ).toEqual({ result: text("placed") });
    expect(
      upper?.kind === "method" && upper.apply(input(text("Placed"))),
    ).toEqual({ result: text("PLACED") });
  });
});

describe("environmentRead", () => {
  it("takes the default when one is written, marked as taken over a value that did not read", () => {
    const read = environmentRead([text("PREFIX"), text("/api")]);

    expect(literalOf(read)).toBe("/api");
    expect(takenOverUnread(read)).toBe(true);
  });

  it("keeps the mark in a string built from the default, and in its URL", () => {
    const url = concat([
      environmentRead([text("BASE"), text("")]),
      text("/teams"),
    ]);

    expect(literalOf(url)).toBe("/teams");
    expect(takenOverUnread(url)).toBe(true);
    expect(requestUrlOf(url)).toEqual({
      path: "/teams",
      host: undefined,
      tookDefault: true,
      unreadName: "BASE",
    });
    expect(requestUrlOf(environmentRead([text("BASE"), text("")]))).toEqual({
      path: undefined,
      host: undefined,
      tookDefault: true,
      unreadName: "BASE",
      empty: true,
    });
    expect(requestUrlOf(text("/teams"))).toEqual({
      path: "/teams",
      host: undefined,
    });
  });

  it("leaves a hole named after the variable otherwise", () => {
    expect(environmentRead([text("PREFIX")])).toEqual(hole("PREFIX"));
    expect(environmentRead([hole("name")])).toEqual(hole("value"));
    expect(environmentRead([])).toEqual(hole("value"));
  });
});

describe("environmentRows", () => {
  const rows = environmentRows({
    paths: ["ENV"],
    getters: {
      fetch: { key: { at: 0 }, fallback: [{ block: true }, { at: 1 }] },
    },
    functions: { "os.getenv": { key: { at: 1 }, fallback: { at: 0 } } },
  });
  const call = (row: (typeof rows)[number] | undefined, args: Value[]) =>
    row?.kind === "callee"
      ? row.apply({ receiver: null, args, contentOf: (value) => value })
      : null;

  it("makes a row for each function, off its module, and for each getter off each path", () => {
    expect(
      rows.map((row) => (row.kind === "callee" ? row.origin : null)),
    ).toEqual([
      { module: "os", name: "getenv" },
      { module: "ENV", name: "fetch" },
    ]);
  });

  it("reads the key and the fallback at the getter's own positions, and no block", () => {
    const [getenv, fetch] = rows;
    expect(call(getenv, [text("/api"), text("PREFIX")])).toEqual({
      result: text("/api"),
    });
    expect(call(fetch, [text("PREFIX"), text("/api")])).toEqual({
      result: text("/api"),
    });
    expect(call(fetch, [text("PREFIX")])).toEqual({ result: hole("PREFIX") });
    expect(call(fetch, [])).toEqual({ result: hole("value") });
  });
});

describe("row helpers", () => {
  it("stands in a hole for an operand a row was handed nothing for", () => {
    expect(operand(undefined)).toEqual(hole("value"));
    expect(operand(null)).toEqual(hole("value"));
    expect(operand(text("a"))).toEqual(text("a"));
  });

  it("reads a fallback as the side that is not a hole", () => {
    expect(readableFallback(hole("x"), text("/v1"), isPresent)).toEqual(
      text("/v1"),
    );
    expect(readableFallback(text("/v1"), hole("x"), isPresent)).toEqual(
      text("/v1"),
    );
  });

  it("falls back as usual when neither side is a hole", () => {
    expect(readableFallback(constant(null), text("b"), isPresent)).toEqual(
      text("b"),
    );
  });

  it("marks a default taken over an unread value, and only that one", () => {
    const overHole = readableFallback(hole("x"), constant(500), isPresent);
    expect(constantOf(overHole)).toBe(500);
    expect(takenOverUnread(overHole)).toBe(true);
    expect(settledConstantOf(overHole)).toBeUndefined();

    const overAbsent = readableFallback(
      constant(null),
      constant(404),
      isPresent,
    );
    expect(takenOverUnread(overAbsent)).toBe(false);
    expect(settledConstantOf(overAbsent)).toBe(404);
  });

  it("names the unread value a default was taken over, and keeps the name in a string built from one such default", () => {
    const overBase = readableFallback(hole("BASE_PATH"), text(""), isPresent);
    expect(defaultTakenOver(overBase)).toBe("BASE_PATH");
    expect(defaultTakenOver(concat([text("/"), overBase]))).toBe("BASE_PATH");
    expect(defaultTakenOver(environmentRead([hole("key"), text("")]))).toBe(
      "value",
    );

    const overOther = readableFallback(hole("OTHER"), text("/x"), isPresent);
    const both = concat([overBase, overOther]);
    expect(takenOverUnread(both)).toBe(true);
    expect(defaultTakenOver(both)).toBeUndefined();
    expect(defaultTakenOver(text(""))).toBeUndefined();
  });

  it("keeps the mark where a branch with the default meets one without it", () => {
    const overHole = readableFallback(hole("x"), constant(500), isPresent);
    expect(takenOverUnread(join(constant(500), overHole))).toBe(true);
    expect(takenOverUnread(join(overHole, constant(500)))).toBe(true);
    expect(takenOverUnread(join(constant(500), constant(500)))).toBe(false);
  });

  it("folds a path join of literals and joins anything else with a slash", () => {
    expect(literalOf(joinedPath([text("/a/"), text("b"), text("../c")]))).toBe(
      "/a/c",
    );
    expect(joinedPath([text("/a"), hole("x")])).toEqual(
      string([textPiece(["/a/"]), holePiece("x")]),
    );
  });

  it("fills percent placeholders in order and leaves the rest as holes", () => {
    expect(
      literalOf(percentFormatted(text("/%s/%d"), [text("a"), constant(2)])),
    ).toBe("/a/2");
    expect(percentFormatted(text("/%s/x"), [])).toEqual(
      string([textPiece(["/"]), holePiece("value"), textPiece(["/x"])]),
    );
    expect(percentFormatted(hole("t"), [text("a")])).toEqual(hole("value"));
  });

  it("takes format arguments off a tuple or as the one operand", () => {
    expect(formatArguments(sequence([text("a"), text("b")]))).toEqual([
      text("a"),
      text("b"),
    ]);
    expect(formatArguments(text("a"))).toEqual([text("a")]);
  });

  it("strips a literal on the side asked for", () => {
    expect(literalOf(stripped(text("  /x ")))).toBe("/x");
    expect(literalOf(stripped(text("  /x "), "start"))).toBe("/x ");
    expect(literalOf(stripped(text("  /x "), "end"))).toBe("  /x");
    expect(stripped(hole("p"))).toEqual(hole("value"));
  });
});
