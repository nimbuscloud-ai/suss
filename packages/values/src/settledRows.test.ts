import { describe, expect, it } from "vitest";

import {
  numbersOf,
  onCall,
  onList,
  onRecord,
  onText,
  recordField,
  recordText,
  returnedForEach,
  textAt,
  textsOf,
  withText,
} from "./settledRows.js";
import {
  constant,
  hole,
  literalOf,
  record,
  sequence,
  text,
  type Value,
} from "./value.js";

import type { CallInput, Row } from "./language.js";

const unread = hole("value");

function resultOf(row: Row, input: Partial<CallInput>): Value | "receiver" {
  if (row.kind === "operator") {
    throw new Error("an operator isn't called");
  }
  return row.apply({
    receiver: null,
    args: [],
    contentOf: (value) => value,
    ...input,
  }).result;
}

describe("reading a settled value", () => {
  it("gives every text, or null when one isn't known", () => {
    expect(textsOf([text("a"), text("b")])).toEqual(["a", "b"]);
    expect(textsOf([text("a"), unread])).toBeNull();
    expect(textAt([text("a")], 0)).toBe("a");
    expect(textAt([text("a")], 1)).toBeNull();
  });

  it("gives every number, or null when one is something else", () => {
    expect(numbersOf([constant(0), constant(-3)])).toEqual([0, -3]);
    expect(numbersOf([constant(0), text("1")])).toBeNull();
  });

  it("gives a field of a record, and nothing for another value", () => {
    const file = record([["name", text("orders")]]);
    expect(recordText(file, "name")).toBe("orders");
    expect(recordText(file, "missing")).toBeNull();
    expect(recordField(text("orders"), "name")).toBeUndefined();
    expect(recordField(undefined, "name")).toBeUndefined();
  });
});

describe("rows on settled values", () => {
  it("runs a method on a text that is known", () => {
    const upper = onText("upper", (receiver) => text(receiver.toUpperCase()));
    expect(resultOf(upper, { receiver: text("a") })).toEqual(text("A"));
    expect(resultOf(upper, { receiver: unread })).toEqual(unread);
    expect(resultOf(upper, {})).toEqual(unread);
  });

  it("compares a text with another one", () => {
    const ends = withText("ends", (receiver, other) =>
      receiver.endsWith(other),
    );
    const after = withText("after", (receiver, other) => receiver + other);
    const input = { receiver: text("a.ts"), args: [text(".ts")] };
    expect(resultOf(ends, input)).toEqual(constant(true));
    expect(resultOf(after, input)).toEqual(text("a.ts.ts"));
    expect(resultOf(ends, { receiver: text("a.ts"), args: [unread] })).toEqual(
      unread,
    );
  });

  it("runs a method on a list whose items are known to be there", () => {
    const first = onList("first", (items) => items[0] ?? null);
    expect(resultOf(first, { receiver: sequence([text("a")]) })).toEqual(
      text("a"),
    );
    expect(resultOf(first, { receiver: sequence([]) })).toEqual(unread);
    expect(resultOf(first, { receiver: text("a") })).toEqual(unread);
  });

  it("runs a method on a record", () => {
    const name = onRecord("name", (file) => recordField(file, "name") ?? null);
    const file = record([["name", text("orders")]]);
    expect(resultOf(name, { receiver: file })).toEqual(text("orders"));
    expect(resultOf(name, {})).toEqual(unread);
  });

  it("gives a function the content of each argument", () => {
    const joined = onCall("path", "join", (args) => {
      const texts = textsOf(args);
      return texts === null ? null : text(texts.join("/"));
    });
    expect(
      resultOf(joined, {
        args: [unread, text("b")],
        contentOf: (value) => (value === unread ? text("a") : value),
      }),
    ).toEqual(text("a/b"));
    expect(resultOf(joined, { args: [unread] })).toEqual(unread);
  });
});

describe("returnedForEach", () => {
  const items = [text("a"), text("b")];

  it("runs the function a call is given on each item and its position", () => {
    const results = returnedForEach(items, {
      receiver: null,
      args: [],
      contentOf: (value) => value,
      returnedBy: (_position, [item, at]) =>
        text(`${literalOf(item ?? unread)}${JSON.stringify(at)}`),
    });
    expect(results?.map(literalOf)).toEqual([
      `a${JSON.stringify(constant(0))}`,
      `b${JSON.stringify(constant(1))}`,
    ]);
  });

  it("gives null when the function can't be run", () => {
    const input = { receiver: null, args: [], contentOf: (one: Value) => one };
    expect(returnedForEach(items, input)).toBeNull();
    expect(
      returnedForEach(items, { ...input, returnedBy: () => null }),
    ).toBeNull();
  });
});
