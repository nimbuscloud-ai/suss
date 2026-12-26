import { describe, expect, it } from "vitest";

import {
  asText,
  filled,
  formatArguments,
  formatPieces,
  percentFormatted,
  percentLetters,
  percentPieces,
  quoted,
  writtenIn,
} from "./formatString.js";
import { join } from "./lattice.js";
import { testConstantText } from "./testLowering.js";
import {
  concat,
  constant,
  environmentHole,
  float,
  hole,
  holePiece,
  isFromEnvironment,
  literalOf,
  literalsOf,
  overUnread,
  piecesOf,
  record,
  sequence,
  string,
  takenOverUnread,
  text,
  textPiece,
  type Value,
} from "./value.js";

const letters = percentLetters(testConstantText);

/** The string a template gives, with `{name}` for each hole. */
function shown(value: Value): string {
  return value.kind === "string"
    ? value.pieces
        .map((piece) =>
          piece.kind === "text" ? piece.options.join("|") : `{${piece.name}}`,
        )
        .join("")
    : value.kind;
}

const percent = (template: string, operand: Value): string =>
  shown(percentFormatted(text(template), formatArguments(operand), letters));

describe("percentPieces", () => {
  it("counts the placeholders that take the next argument, and keeps the name in the others", () => {
    expect(percentPieces("/%s/%(id)05d-%<key>s/%{id}/%%/%.1f")).toEqual([
      { text: "/" },
      { takes: 0, spec: "s" },
      { text: "/" },
      { takes: "id", spec: "05d" },
      { text: "-" },
      { takes: "key", spec: "s" },
      { text: "/" },
      { takes: "id", spec: "s" },
      { text: "/" },
      { text: "%" },
      { text: "/" },
      { takes: 1, spec: ".1f" },
      { text: "" },
    ]);
  });

  it.each(["/%[1]s", "/%*d", "/%1$s", "100%"])(
    "doesn't read %j",
    (template) => {
      expect(percentPieces(template)).toBeNull();
    },
  );
});

describe("formatPieces", () => {
  it("numbers each placeholder read with null after the ones before it", () => {
    const pieces = formatPieces(
      "<>-<3>-<>",
      /<(?<takes>\d*)>/g,
      ({ takes }) => ({
        takes: takes === "" ? null : Number(takes),
        spec: "",
      }),
    );
    expect(
      pieces?.flatMap((piece) => ("takes" in piece ? piece.takes : [])),
    ).toEqual([0, 3, 1]);
  });

  it("gives null when a placeholder isn't read", () => {
    expect(formatPieces("<>", /<>/g, () => null)).toBeNull();
  });
});

describe("percentFormatted", () => {
  it.each([
    ["/%s/%d", sequence([text("a"), constant(2)]), "/a/2"],
    ["/%s", text("a"), "/a"],
    ["/%s", constant(null), "/none"],
    ["/%s", float(1), "/1.0"],
    ["/%d", float(1.5), "/1"],
    ["/%02d", constant(5), "/05"],
    ["/%(id)s/%(id)s", record([["id", text("a")]]), "/a/a"],
    ["/%s%%", text("a"), "/a%"],
  ])("writes %j with an argument it knows", (template, operand, written) => {
    expect(percent(template, operand)).toBe(written);
  });

  it.each([
    ["/%s/%s", text("a"), "/a/{value}"],
    ["/%.1f", float(1.25), "/{value}"],
    ["/%5d", constant(5), "/{value}"],
    ["/%x", hole("id"), "/{id}"],
    ["/%d", constant(null), "/{value}"],
    ["/%(id)s", record([["key", text("a")]]), "/{id}"],
    ["/%(id)s", text("a"), "/{id}"],
    ["/%(id).1f", record([["id", float(1.25)]]), "/{id}"],
    ["/%(id)s", record([["id", hole("order")]]), "/{id}"],
  ])(
    "leaves a hole in %j for what it can't write",
    (template, operand, written) => {
      expect(percent(template, operand)).toBe(written);
    },
  );

  it("gives a hole for a template it doesn't know, and for one with a placeholder it can't read", () => {
    const args = formatArguments(text("a"));
    expect(percentFormatted(hole("t"), args, letters)).toEqual(hole("value"));
    expect(percentFormatted(text("/%*d"), args, letters)).toEqual(
      hole("value"),
    );
  });
});

describe("formatArguments", () => {
  it("takes the items of a tuple, or the one operand", () => {
    const pair = sequence([text("a"), text("b")]);
    expect(formatArguments(pair).positional).toEqual([text("a"), text("b")]);
    expect(formatArguments(text("a")).positional).toEqual([text("a")]);
  });
});

describe("filled", () => {
  it("knows a hole under a name came from the environment", () => {
    const written = filled(
      [{ takes: "base", spec: "s" }, { text: "/orders" }],
      {
        positional: [],
        named: record([["base", environmentHole("API_URL")]]),
      },
      letters,
    );
    expect(shown(written)).toBe("{base}/orders");
    expect(piecesOf(written).map(isFromEnvironment)).toEqual([true, false]);
  });

  it("leaves a name nobody passed as a hole", () => {
    const pieces = [{ takes: "id", spec: "s" }];
    expect(shown(filled(pieces, { positional: [] }, letters))).toBe("{id}");
  });
});

describe("writtenIn", () => {
  it("writes each number a value can be with its zeros", () => {
    const either = join(constant(5), constant(12));
    expect(
      literalsOf(writtenIn("03d", either, letters) ?? hole("x"), 4),
    ).toEqual(["005", "012"]);
  });

  it.each([
    ["a letter the language has no text for", "f", constant(5)],
    ["zeros before a string", "05d", text("a")],
    ["zeros before a letter that pads with spaces", "05s", constant(5)],
    ["zeros before a float", "05d", float(1.5)],
    ["two letters", "rs", text("a")],
    ["a list", "s", sequence([text("a")])],
  ])("says nothing for %s", (_what, spec, value) => {
    expect(writtenIn(spec, value, letters)).toBeNull();
  });

  it("keeps a value nobody knows, and the mark of a default taken over one", () => {
    const id = hole("id");
    expect(writtenIn(".1f", id, letters)).toBe(id);
    const page = writtenIn("02d", overUnread(constant(5), "page"), letters);
    expect(page !== null && takenOverUnread(page)).toBe(true);
  });
});

describe("asText", () => {
  it("writes strings and constants, and nothing the language has no text for", () => {
    const partly = concat([text("a/"), hole("id")], testConstantText);
    expect(asText(partly, testConstantText)).toEqual(
      string([textPiece(["a/"]), holePiece("id")]),
    );
    expect(
      literalOf(asText(constant(true), testConstantText) ?? hole("x")),
    ).toBe("true");
    expect(asText(record([]), testConstantText)).toBeNull();
    expect(asText(join(constant(1), float(1)), testConstantText)).toBeNull();
  });
});

describe("quoted", () => {
  it("puts quotes around a string and none around a constant", () => {
    const written = (value: Value): string | null => {
      const inQuotes = quoted(value, "'", testConstantText);
      return inQuotes === null ? null : literalOf(inQuotes);
    };
    expect(written(text("a b"))).toBe("'a b'");
    expect(written(constant(5))).toBe("5");
  });

  it.each(["it's", 'a "b"', "a\\b", "a\nb", "é"])(
    "leaves %j, which a language may escape",
    (value) => {
      expect(quoted(text(value), "'", testConstantText)).toBeNull();
    },
  );

  it("leaves a string with a hole in it", () => {
    const partly = concat([text("a"), hole("id")], testConstantText);
    expect(quoted(partly, "'", testConstantText)).toBeNull();
  });
});
