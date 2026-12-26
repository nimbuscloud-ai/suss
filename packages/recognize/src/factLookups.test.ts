import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";
import { constant, holePiece, string, text, textPiece } from "@suss/values";

import {
  anchorCallKeysOf,
  argumentKeyAt,
  calleeKeyOf,
  codecCalled,
  codedBy,
  isTypedAs,
  isTypedFrom,
  literalParts,
  nameOriginsOf,
  onlyMemberRead,
  receiverKeyOf,
  settledArg,
  typeKeysOf,
  valuesComingTo,
  withBindings,
} from "./adapterOps.js";

import type { Typed } from "@suss/extractor";
import type { Codec } from "./adapterOps.js";

type Rows = readonly (readonly [string, ...string[]])[];

function database(rows: Rows): Database {
  const db = new Database();
  for (const [relation, ...row] of rows) {
    db.add(relation, row);
  }
  return db;
}

describe("the lookups an adapter builds its fact source from", () => {
  const db = database([
    ["call", "send()", "client.send"],
    ["readsProperty", "client.send", "client", "send"],
    ["callArg", "send()", "0", "body"],
    ["callArg", "send()", "1", "options"],
    ["call", "bare()", "bare"],
    ["call", "either()", "first"],
    ["call", "either()", "second"],
    ["readsProperty", "a.x", "a", "x"],
    ["readsProperty", "a.x", "b", "x"],
  ]);

  it("give a call's callee, receiver and arguments", () => {
    expect(calleeKeyOf(db, "send()")).toBe("client.send");
    expect(receiverKeyOf(db, "send()")).toBe("client");
    expect(argumentKeyAt(db, "send()", 1)).toBe("options");
  });

  it("give null for a key that is no call or two, a call with no receiver, and an argument not passed", () => {
    expect(calleeKeyOf(db, "client")).toBeNull();
    expect(calleeKeyOf(db, "either()")).toBeNull();
    expect(receiverKeyOf(db, "bare()")).toBeNull();
    expect(receiverKeyOf(db, "client")).toBeNull();
    expect(argumentKeyAt(db, "send()", 2)).toBeNull();
  });

  it("give a member read only when one is stated", () => {
    expect(onlyMemberRead(db, "client.send")).toEqual({
      object: "client",
      member: "send",
    });
    expect(onlyMemberRead(db, "a.x")).toBeNull();
    expect(onlyMemberRead(db, "client")).toBeNull();
  });
});

describe("where a value came from and what it is declared as", () => {
  const db = database([
    ["importsModule", "main", "acme"],
    ["imports", "Client", "acme", "Client"],
    ["binds", "name", "Client"],
    ["instanceOf", "client", "name"],
    ["binds", "held", "made()"],
    ["call", "made()", "make"],
    ["func", "handler"],
    ["binds", "alias", "handler"],
  ]);
  const typed = (importedFrom: string[], named?: string[]): Typed => ({
    origin: "typed",
    importedFrom,
    ...(named === undefined ? {} : { named }),
  });

  it("follow a name to the module that exports it", () => {
    expect(nameOriginsOf(db, "name")).toEqual([
      { module: "acme", name: "Client" },
    ]);
  });

  it("match a declared type by its module, and by its name when the origin lists any", () => {
    expect(typeKeysOf(db, "client")).toContain("name");
    expect(isTypedAs(db, "client", typed(["acme"]))).toBe(true);
    expect(isTypedAs(db, "client", typed(["acme"], ["Client"]))).toBe(true);
    expect(isTypedAs(db, "client", typed(["acme"], ["Server"]))).toBe(false);
    expect(isTypedAs(db, "client", typed(["other"]))).toBe(false);
    expect(isTypedFrom(db, "client", "acme")).toBe(true);
    expect(isTypedFrom(db, "client", "other")).toBe(false);
  });

  it("take a parameter's own type over what its callers pass, typed or not", () => {
    const passing = database([
      ["func", "ping"],
      ["paramOf", "ping", "0", "client"],
      ["instanceOf", "client", "Client"],
      ["binds", "use", "client"],
      ["call", "ping(pooled)", "ping"],
      ["callArg", "ping(pooled)", "0", "pooled"],
      ["call", "ping(lazy)", "ping"],
      ["callArg", "ping(lazy)", "0", "lazy"],
      ["instanceOf", "lazy", "Lazy"],
    ]);

    expect(typeKeysOf(passing, "use")).toEqual(["Client"]);
    expect(typeKeysOf(passing, "client")).toEqual(["Client"]);
    expect(typeKeysOf(passing, "pooled")).toEqual([]);

    passing.add("instanceOf", ["pooled", "Pool"]);
    expect(typeKeysOf(passing, "use")).toEqual(["Client"]);
  });

  it("give the call a name was made by and the function it comes to", () => {
    expect(anchorCallKeysOf(db, "held")).toEqual(["made()"]);
    expect(valuesComingTo(db, "alias")).toEqual(["handler"]);
  });
});

describe("the codec table", () => {
  const TABLE: readonly Codec[] = [
    { module: "json", name: "encode", argument: 0, codec: "json" },
    { module: "json", name: "decode", argument: 0, codec: "json", fills: 1 },
  ];
  const db = database([
    ["importsModule", "main", "json"],
    ["imports", "encode", "json", "encode"],
    ["imports", "decode", "json", "decode"],
    ["imports", "other", "json", "other"],
    ["call", "encode()", "encode"],
    ["callArg", "encode()", "0", "value"],
    ["call", "decode()", "decode"],
    ["callArg", "decode()", "0", "bytes"],
    ["callArg", "decode()", "1", "into"],
    ["call", "other()", "other"],
    ["callArg", "other()", "0", "value"],
    ["call", "empty()", "encode"],
  ]);

  it("gives the argument a listed function codes, and the one a decoder fills", () => {
    expect(codecCalled(db, "encode()", TABLE)).toEqual({
      codec: "json",
      value: "value",
      fills: null,
    });
    expect(codecCalled(db, "decode()", TABLE)).toEqual({
      codec: "json",
      value: "bytes",
      fills: "into",
    });
    expect(codedBy(codecCalled(db, "encode()", TABLE))).toEqual({
      codec: "json",
      value: "value",
    });
  });

  it("gives null for a function not listed, a call that passes nothing, and a key that is no call", () => {
    expect(codecCalled(db, "other()", TABLE)).toBeNull();
    expect(codecCalled(db, "empty()", TABLE)).toBeNull();
    expect(codecCalled(db, "value", TABLE)).toBeNull();
    expect(codedBy(null)).toBeNull();
  });
});

describe("reading a settled value", () => {
  const PATH = string([
    textPiece(["/orders/"]),
    holePiece("id"),
    textPiece(["/items"]),
  ]);

  it("gives a string, a number and a boolean as an argument, and null for anything else", () => {
    expect(settledArg(text("a"))).toEqual({ kind: "string", value: "a" });
    expect(settledArg(constant(2))).toEqual({
      kind: "number",
      value: 2,
    });
    expect(settledArg(constant(true))).toEqual({
      kind: "boolean",
      value: true,
    });
    expect(settledArg(PATH)).toBeNull();
  });

  it("fills a hole that is bound, and leaves the others", () => {
    const bound = new Map([["id", "7"]]);

    expect(settledArg(withBindings(PATH, bound))).toEqual({
      kind: "string",
      value: "/orders/7/items",
    });
    expect(withBindings(PATH, new Map())).toBe(PATH);
    expect(withBindings(PATH, new Map([["other", "7"]]))).toEqual(PATH);
    const two = constant(2);
    expect(withBindings(two, bound)).toBe(two);
  });

  it("splits a string at each part that is not settled", () => {
    expect(literalParts(PATH)).toEqual(["/orders/", "/items"]);
    expect(literalParts(text("whole"))).toEqual(["whole"]);
    expect(literalParts(constant(2))).toBeNull();
  });
});
