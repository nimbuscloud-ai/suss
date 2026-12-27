import { describe, expect, it } from "vitest";

import { STRINGS_ONLY } from "./constantText.js";
import { type Row, readingMethods } from "./language.js";
import { join, joinAll } from "./lattice.js";
import {
  appended,
  booleanRow,
  caseRows,
  changedInPlaceRows,
  changedListRows,
  environmentRead,
  environmentRows,
  equals,
  extended,
  fallback,
  fallbackRow,
  isPresent,
  joined,
  joinedPath,
  negated,
  negatedBy,
  negationRow,
  operand,
  plus,
  type RecordContent,
  readableFallback,
  readingEndRows,
  readingKeyRows,
  recased,
  removingKeyRows,
  settingWhenMissingRows,
  spreadInPlaceRows,
  spreadOnto,
  startsWith,
  storingKeyRows,
  stripped,
  takesLeftWhenFalse,
  isPresent as takesLeftWhenPresent,
  takingEndRows,
} from "./operations.js";
import { requestUrlOf } from "./routePath.js";
import { testConstantText, testTruthiness } from "./testLowering.js";
import {
  concat,
  constant,
  constantOf,
  defaultTakenOver,
  float,
  hole,
  holePiece,
  type KeyKind,
  literalOf,
  mayBeReplaced,
  mayHaveUnread,
  namesOpenTo,
  openOnlyTo,
  overUnread,
  type Presence,
  record,
  sequence,
  settledConstantOf,
  settledLiteralOf,
  string,
  takenOverUnread,
  text,
  textPiece,
  unbounded,
  type Value,
} from "./value.js";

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
    const parts = sequence([text("a"), text("b")]);
    expect(literalOf(joined(parts, text("/"), STRINGS_ONLY))).toBe("a/b");
    expect(literalOf(joined(parts, undefined, STRINGS_ONLY))).toBe("a,b");
  });

  it("writes a constant element with the text it is handed, and leaves a hole for one without a text", () => {
    const parts = sequence([text("v"), constant(2), constant(null)]);
    expect(literalOf(joined(parts, text("/"), testConstantText))).toBe(
      "v/2/none",
    );
    expect(joined(parts, text("/"), STRINGS_ONLY)).toEqual(
      string([
        textPiece(["v/"]),
        holePiece("value"),
        textPiece(["/"]),
        holePiece("value"),
      ]),
    );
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
        STRINGS_ONLY,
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
        STRINGS_ONLY,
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
    expect(joined(unbounded(text("a")), text("/"), STRINGS_ONLY)).toEqual(
      string([holePiece("value", "any")]),
    );
    expect(joined(sequence([text("a")]), hole("sep"), STRINGS_ONLY)).toEqual(
      string([holePiece("value", "any")]),
    );
    expect(joined(hole("x"), text("/"), STRINGS_ONLY)).toEqual(hole("value"));
  });
});

describe("plus", () => {
  it("adds numbers and concatenates otherwise", () => {
    expect(plus(constant(1), constant(2), STRINGS_ONLY)).toEqual(constant(3));
    expect(literalOf(plus(text("/a"), text("/b"), STRINGS_ONLY))).toBe("/a/b");
    expect(literalOf(plus(text("/v"), constant(1), testConstantText))).toBe(
      "/v1",
    );
    expect(plus(constant(true), constant(null), testConstantText)).toEqual(
      hole("value"),
    );
  });

  it("leaves a hole for a constant in a language that adds only strings to a string", () => {
    expect(plus(text("/v"), constant(1), STRINGS_ONLY)).toEqual(
      string([textPiece(["/v"]), holePiece("value")]),
    );
  });

  it("gives a float when either side is one, and says when only one path has a float", () => {
    expect(plus(constant(1), float(2), STRINGS_ONLY)).toEqual(float(3));
    expect(
      plus(join(constant(1), float(1)), constant(2), STRINGS_ONLY),
    ).toEqual({ kind: "constant", options: [3], floats: "some" });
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

  it("settles a comparison with null or undefined", () => {
    const empty = record([]);
    expect(equals(constant(undefined), constant(undefined))).toEqual(
      constant(true),
    );
    expect(equals(constant(null), constant(undefined))).toEqual(
      constant(false),
    );
    expect(equals(text("a"), constant(undefined))).toEqual(constant(false));
    expect(equals(constant(undefined), empty)).toEqual(constant(false));
    expect(equals(empty, empty)).toEqual(hole("value"));
    expect(equals(hole("x"), constant(undefined))).toEqual(hole("value"));
  });

  it("negates a constant or the emptiness of a literal", () => {
    expect(negated(constant(true))).toEqual(constant(false));
    expect(negated(text(""))).toEqual(constant(true));
    expect(negated(text("a"))).toEqual(constant(false));
    expect(negated(hole("x"))).toEqual(hole("value"));
  });
});

describe("startsWith", () => {
  const thenAnId = (known: string): Value =>
    concat([text(known), hole("id")], STRINGS_ONLY);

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
    expect(startsWith(thenAnId("/o"), "/api")).toEqual(constant(false));
  });

  it("decides from a settled head long enough to answer, with an unknown tail", () => {
    expect(startsWith(thenAnId("/api/"), "/api")).toEqual(constant(true));
    expect(startsWith(thenAnId("/other/"), "/api")).toEqual(constant(false));
  });

  it("is unknown when the head is too short to decide and a hole could still complete it", () => {
    const afterHole = concat([hole("prefix"), text("api")], STRINGS_ONLY);
    expect(startsWith(afterHole, "/api")).toEqual(hole("value"));
    expect(startsWith(thenAnId("/a"), "/api")).toEqual(hole("value"));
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

  it("lets either side settle an operator over booleans", () => {
    const and = booleanRow("&&", testTruthiness, false);
    const or = booleanRow("||", testTruthiness, true);
    const [yes, no, unread] = [constant(true), constant(false), hole("x")];
    expect(applied(and, [unread, no])).toEqual(no);
    expect(applied(and, [no, unread])).toEqual(no);
    expect(applied(and, [unread, yes])).toEqual(hole("value"));
    expect(applied(and, [yes, yes])).toEqual(yes);
    expect(applied(or, [unread, yes])).toEqual(yes);
    expect(applied(or, [unread, no])).toEqual(hole("value"));
    expect(applied(or, [no, no])).toEqual(no);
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
    const url = concat(
      [environmentRead([text("BASE"), text("")]), text("/teams")],
      STRINGS_ONLY,
    );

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
    expect(settledLiteralOf(overAbsent)).toBe(404);
  });

  it("settles on no literal for a default taken over an unread value", () => {
    const written = readableFallback(hole("x"), text("id"), isPresent);
    expect(settledLiteralOf(written)).toBeUndefined();
    expect(settledLiteralOf(text("id"))).toBe("id");
    expect(settledLiteralOf(constant(null))).toBeNull();
    expect(settledLiteralOf(hole("x"))).toBeUndefined();
  });

  it("names the unread value a default was taken over, and keeps the name in a string built from one such default", () => {
    const overBase = readableFallback(hole("BASE_PATH"), text(""), isPresent);
    expect(defaultTakenOver(overBase)).toBe("BASE_PATH");
    expect(defaultTakenOver(concat([text("/"), overBase], STRINGS_ONLY))).toBe(
      "BASE_PATH",
    );
    expect(defaultTakenOver(environmentRead([hole("key"), text("")]))).toBe(
      "value",
    );

    const overOther = readableFallback(hole("OTHER"), text("/x"), isPresent);
    const both = concat([overBase, overOther], STRINGS_ONLY);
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
    expect(joinedPath([text("/a"), constant(null)])).toEqual(
      string([textPiece(["/a/"]), holePiece("value")]),
    );
  });

  it("strips a literal on the side asked for", () => {
    expect(literalOf(stripped(text("  /x ")))).toBe("/x");
    expect(literalOf(stripped(text("  /x "), "start"))).toBe("/x ");
    expect(literalOf(stripped(text("  /x "), "end"))).toBe("  /x");
    expect(stripped(hole("p"))).toEqual(hole("value"));
  });
});

describe("rows that change a record in place", () => {
  const options = record([["method", text("POST")]]) as RecordContent;

  /** The record with `method` on every run and `timeout` on some. */
  const partly: RecordContent = {
    kind: "record",
    fields: new Map([
      ["method", { value: text("POST"), presence: "one" }],
      ["timeout", { value: constant(3), presence: "optional" }],
    ]),
    open: false,
  };

  /** The record `row` leaves behind when called on `options`, or on `receiver` when given. */
  function written(
    [row]: Row[],
    args: Value[],
    extra: {
      named?: Map<string, Value>;
      complete?: boolean;
      receiver?: Value;
    } = {},
  ): RecordContent {
    if (row?.kind !== "method") {
      throw new Error("expected a method row");
    }
    const output = row.apply({
      receiver: options,
      args,
      ...extra,
      contentOf: (value) => value,
    });
    return output.receiver as RecordContent;
  }

  function methodOf(content: RecordContent): Value | undefined {
    return content.fields.get("method")?.value;
  }

  it("writes only the keys a read spread has", () => {
    const after = spreadOnto(options, record([["timeout", constant(3)]]));
    expect(methodOf(after)).toEqual(text("POST"));
    expect(takenOverUnread(methodOf(after) ?? hole("value"))).toBe(false);
    expect(after.open).toBe(false);
  });

  it("leaves a hole where a spread has the same text under another kind of key", () => {
    const under = (
      keyKind: KeyKind,
      presence: Presence = "one",
    ): RecordContent => ({
      kind: "record",
      fields: new Map([["1", { value: text(keyKind), presence, keyKind }]]),
      open: false,
    });
    const at = (spread: RecordContent) =>
      spreadOnto(under("constant"), spread).fields.get("1")?.value;
    expect(at(under("constant"))).toEqual(text("constant"));
    expect(at(under("string"))?.kind).toBe("hole");
    expect(at(under("string", "optional"))?.kind).toBe("hole");
  });

  it("keeps every field before an unread spread, as one it may replace", () => {
    const after = spreadOnto(options, hole("value"));
    expect(methodOf(after)).toEqual(text("POST"));
    expect(mayBeReplaced(methodOf(after) ?? hole("value"))).toBe(true);
    expect(after.open).toBe(true);
  });

  it("keeps a field outright when the unread spread can't set it", () => {
    const after = spreadOnto(options, hole("value"), () => new Set(["body"]));
    expect(mayBeReplaced(methodOf(after) ?? hole("value"))).toBe(false);
    expect(mayHaveUnread(after, "method")).toBe(false);
    expect(mayHaveUnread(after, "body")).toBe(true);
  });

  it("spreads each argument and then the keywords", () => {
    const spreading = spreadInPlaceRows(["update"]);
    expect(
      methodOf(written(spreading, [record([["timeout", constant(3)]])])),
    ).toEqual(text("POST"));
    expect(
      methodOf(
        written(spreading, [record([["method", text("PUT")]])], {
          named: new Map([["method", text("GET")]]),
        }),
      ),
    ).toEqual(text("GET"));
  });

  it("reads a call that may pass more than it shows as one more unread spread", () => {
    const after = written(spreadInPlaceRows(["update"]), [], {
      complete: false,
    });
    expect(mayBeReplaced(methodOf(after) ?? hole("value"))).toBe(true);
  });

  it("sets a key only when the record lacks it", () => {
    const setting = settingWhenMissingRows(["setdefault"]);
    expect(methodOf(written(setting, [text("method"), text("GET")]))).toEqual(
      text("POST"),
    );
    expect(
      written(setting, [text("timeout"), constant(3)]).fields.get("timeout")
        ?.value,
    ).toEqual(constant(3));
  });

  it("takes out only the key it names, and unsettles every field when the key isn't read", () => {
    const removing = removingKeyRows(["pop"]);
    expect(methodOf(written(removing, [text("timeout")]))).toEqual(
      text("POST"),
    );
    expect(methodOf(written(removing, [text("method")]))).toBeUndefined();
    expect(
      takenOverUnread(
        methodOf(written(removing, [hole("key")])) ?? hole("value"),
      ),
    ).toBe(true);
  });

  /** What the one row for a method gives, called on a value. */
  function called(
    rows: readonly Row[],
    receiver: Value,
    args: readonly Value[] = [],
    complete = true,
  ) {
    const row = rows.find(
      (one) => one.kind === "method" && one.on === receiver.kind,
    );
    return row?.kind === "method"
      ? row.apply({
          receiver,
          args,
          complete,
          contentOf: (value) => value,
        })
      : null;
  }

  it("gives what is under a key, or the argument after it when the key is missing", () => {
    const headers = record([["method", text("POST")]]);
    for (const rows of [readingKeyRows(["get"]), removingKeyRows(["pop"])]) {
      const under = (args: readonly Value[], complete = true) =>
        called(rows, headers, args, complete)?.result;
      expect(under([text("method"), text("GET")])).toEqual(text("POST"));
      expect(under([text("timeout"), constant(3)])).toEqual(constant(3));
      expect(under([text("timeout")])).toEqual(constant(null));
      expect(under([text("timeout")], false)).toEqual(hole("timeout"));
      expect(under([hole("key")])).toEqual(hole("value"));
    }
  });

  it("says nothing sure about a key that a record may lack", () => {
    const open: Value = { kind: "record", fields: new Map(), open: true };
    const optional: Value = {
      kind: "record",
      fields: new Map([
        ["method", { value: text("POST"), presence: "optional" }],
      ]),
      open: false,
    };
    const reading = readingKeyRows(["get"]);
    expect(called(reading, open, [text("method")])?.result).toEqual(
      hole("method"),
    );
    expect(
      called(reading, optional, [text("method"), text("GET")])?.result,
    ).toEqual(join(text("POST"), text("GET")));
  });

  it("reads an end of a list, and leaves the list as it was", () => {
    const reading = readingEndRows({ first: "first", last: "last" });
    const list = sequence([text("a"), text("b")]);
    const [first, last] = [reading.slice(0, 2), reading.slice(2)];
    expect(called(first, list)).toEqual({ result: text("a") });
    expect(called(last, list)).toEqual({ result: text("b") });
    expect(called(first, unbounded(text("c")))).toEqual({ result: text("c") });
    expect(called(first, list, [constant(2)])).toEqual({
      result: hole("value"),
    });
    expect(called(first, sequence([]))).toEqual({ result: hole("value") });
  });

  it("takes an end off a list", () => {
    const list = sequence([text("a"), text("b")]);
    const shift = takingEndRows({ shift: "first" });
    expect(called(shift, list)).toEqual({
      result: text("a"),
      receiver: sequence([text("b")]),
    });
    expect(called(takingEndRows({ pop: "last" }), list)).toEqual({
      result: text("b"),
      receiver: sequence([text("a")]),
    });
    expect(called(shift, list, [constant(1)])?.receiver).toEqual(
      unbounded(joinAll([text("a"), text("b"), hole("value")])),
    );
    const optional: Value = {
      kind: "sequence",
      items: [{ value: text("a"), presence: "optional" }],
    };
    expect(called(shift, optional)?.receiver?.kind).toBe("unbounded");
  });

  it("keeps only what a list may have after a change it doesn't follow", () => {
    const changing = changedListRows(["reverse"]);
    expect(called(changing, unbounded(text("a")))?.receiver).toEqual(
      unbounded(joinAll([text("a"), hole("value")])),
    );
    expect(readingMethods(changing).has("reverse")).toBe(false);
  });

  it("sets the one key a store names", () => {
    const storing = storingKeyRows(["store"]);
    expect(methodOf(written(storing, [text("method"), text("GET")]))).toEqual(
      text("GET"),
    );
    expect(methodOf(written(storing, [text("timeout"), constant(3)]))).toEqual(
      text("POST"),
    );
    expect(
      mayBeReplaced(
        methodOf(written(storing, [hole("key"), constant(3)])) ?? hole("value"),
      ),
    ).toBe(true);
  });

  it("unsettles every field after a change it doesn't follow", () => {
    const after = written(changedInPlaceRows(["clear"]), []);
    expect(takenOverUnread(methodOf(after) ?? hole("value"))).toBe(true);
    expect(after.open).toBe(true);
  });

  it("reads a spread of a record taken over an unread value as one that may set anything", () => {
    const after = spreadOnto(
      options,
      overUnread(record([["method", text("PUT")]])),
    );
    expect(methodOf(after)).toEqual(text("PUT"));
    expect(takenOverUnread(methodOf(after) ?? hole("value"))).toBe(true);
    expect(after.open).toBe(true);
  });

  it("adds the names a typed spread may set to those an open record is limited to", () => {
    const body = () => new Set(["body"]);
    const limited = openOnlyTo(
      record([["method", text("POST")]], true),
      new Set(["headers"]),
    ) as RecordContent;
    expect(namesOpenTo(spreadOnto(limited, hole("value"), body))).toEqual(
      new Set(["headers", "body"]),
    );
    const open = record([["method", text("POST")]], true) as RecordContent;
    expect(namesOpenTo(spreadOnto(open, hole("value"), body))).toBeUndefined();
  });

  it("keeps a field every run has when a key it can't read is set only when missing", () => {
    const after = written(settingWhenMissingRows(["setdefault"]), [hole("k")], {
      receiver: partly,
    });
    expect(methodOf(after)).toEqual(text("POST"));
    expect(takenOverUnread(methodOf(after) ?? hole("value"))).toBe(false);
    expect(
      takenOverUnread(after.fields.get("timeout")?.value ?? hole("value")),
    ).toBe(true);
    expect(after.open).toBe(true);
  });

  it("sets a key some runs lack to either value, and a missing value to None", () => {
    const setting = settingWhenMissingRows(["setdefault"]);
    expect(
      written(setting, [text("timeout"), constant(5)], {
        receiver: partly,
      }).fields.get("timeout"),
    ).toEqual({ value: join(constant(3), constant(5)), presence: "one" });
    expect(
      written(setting, [text("timeout")]).fields.get("timeout")?.value,
    ).toEqual(constant(null));
  });

  it("counts a method as a read only when no row for it writes", () => {
    const readingUpdate: Row = {
      kind: "method",
      method: "update",
      on: "string",
      apply: () => ({ result: hole("value") }),
    };
    const reading = readingMethods([
      ...caseRows("lower", "upper"),
      readingUpdate,
      ...spreadInPlaceRows(["update"]),
    ]);
    expect(reading.has("lower")).toBe(true);
    expect(reading.has("update")).toBe(false);
  });

  it("stores None for a key given no value, and leaves anything but a record unread", () => {
    expect(
      methodOf(written(storingKeyRows(["store"]), [text("method")])),
    ).toEqual(constant(null));
    const [row] = storingKeyRows(["store"]);
    if (row?.kind !== "method") {
      throw new Error("expected a method row");
    }
    expect(
      row.apply({
        receiver: hole("options"),
        args: [text("method"), text("GET")],
        contentOf: (value) => value,
      }).receiver,
    ).toEqual(hole("value"));
  });
});
