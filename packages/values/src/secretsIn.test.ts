import { describe, expect, it } from "vitest";

import { Evaluator } from "./engine.js";
import {
  array,
  call,
  cond,
  declare,
  element,
  expr,
  fn,
  lit,
  member,
  module,
  name,
  record,
  ret,
  type TestNode,
  template,
  testLowering,
} from "./testLowering.js";
import { shapeOfValue } from "./typeShape.js";
import {
  deferred,
  force,
  keepingMark,
  literalsOf,
  overUnread,
  readAsSecret,
  SET_CAP,
  secretsIn,
  sequence,
  settledRefOf,
  text,
  type Value,
} from "./value.js";

const SECRET = "Example-Value-1";
const OTHER = "Example-Value-2";

function evaluated(target: TestNode, ...before: TestNode[]): Value {
  module([...before, expr(target)]);
  return force(new Evaluator(testLowering).evaluate(target, {}));
}

/** Each text an expression can be, with the secrets the evaluator says are in it. */
function read(target: TestNode, ...before: TestNode[]) {
  const value = evaluated(target, ...before);
  return { texts: literalsOf(value, SET_CAP), secrets: secretsIn(value) };
}

const hidden = (text: string, secret = text) => ({
  texts: [text],
  secrets: [secret],
});

const readable = (text: string) => ({ texts: [text], secrets: [] });

describe("secretsIn", () => {
  it("has a text that was read under the name of a secret", () => {
    const token = declare({ API_TOKEN: lit(SECRET), QUEUE: lit(SECRET) });
    expect(read(name("API_TOKEN"), token)).toEqual(hidden(SECRET));
    expect(read(name("QUEUE"), token)).toEqual(readable(SECRET));
  });

  it("leaves out a text that isn't hidden beside its name", () => {
    const names = declare({
      API_KEY_HEADER: lit("x-api-key"),
      TOKEN_TYPE: lit("bearer"),
    });
    expect(read(name("API_KEY_HEADER"), names)).toEqual(readable("x-api-key"));
    expect(read(name("TOKEN_TYPE"), names)).toEqual(readable("bearer"));
  });

  it.each(["", "  "])("leaves out %j, which every text has in it", (blank) => {
    const token = declare({ API_TOKEN: lit(blank) });
    expect(read(name("API_TOKEN"), token)).toEqual(readable(blank));
    expect(read(template("v1:", name("API_TOKEN")), token)).toEqual(
      readable(`v1:${blank}`),
    );
  });

  it("knows a field and a key by their names", () => {
    const settings = declare({
      settings: record({ password: lit(SECRET), region: lit("us") }),
    });
    expect(read(member(name("settings"), "password"), settings)).toEqual(
      hidden(SECRET),
    );
    expect(read(element(name("settings"), lit("password")), settings)).toEqual(
      hidden(SECRET),
    );
    expect(read(member(name("settings"), "region"), settings)).toEqual(
      readable("us"),
    );
  });

  it("gives an item the name of its list", () => {
    const tokens = declare({
      API_TOKENS: array(lit(SECRET), lit(OTHER)),
      queues: array(lit(SECRET)),
    });
    expect(read(element(name("API_TOKENS"), lit(1)), tokens)).toEqual(
      hidden(OTHER),
    );
    expect(read(element(name("queues"), lit(0)), tokens)).toEqual(
      readable(SECRET),
    );
  });

  it("stays with a text through another name, a template and a method", () => {
    const token = declare({
      API_TOKEN: lit(SECRET),
      sent: name("API_TOKEN"),
      header: template(" v1:", name("API_TOKEN"), " "),
    });
    expect(read(name("sent"), token)).toEqual(hidden(SECRET));
    expect(read(call(name("header"), "trim", []), token)).toEqual(
      hidden(`v1:${SECRET}`, SECRET),
    );
  });

  it("stays with what a function returns and what it's passed", () => {
    const current = fn([], [ret(name("API_TOKEN"))]);
    const same = fn(["value"], [ret(name("value"))]);
    const issue = fn([], [ret(lit(SECRET))]);
    const readCall = (target: TestNode) =>
      read(target, declare({ API_TOKEN: lit(SECRET) }), current, same, issue);

    expect(readCall(call(null, "current", [], { calls: current }))).toEqual(
      hidden(SECRET),
    );
    expect(
      readCall(call(null, "same", [name("API_TOKEN")], { calls: same })),
    ).toEqual(hidden(SECRET));
    expect(readCall(call(null, "issueToken", [], { calls: issue }))).toEqual(
      hidden(SECRET),
    );
    for (const harmless of ["greeting", "checkToken"]) {
      expect(readCall(call(null, harmless, [], { calls: issue }))).toEqual(
        readable(SECRET),
      );
    }
  });

  it("stays with the one of two texts that has it", () => {
    const token = declare({ API_TOKEN: lit(SECRET) });
    const either = cond(name("unread"), name("API_TOKEN"), lit("guest"));
    const { texts, secrets } = read(either, token);
    expect(new Set(texts)).toEqual(new Set([SECRET, "guest"]));
    expect(secrets).toEqual([SECRET]);

    expect(shapeOfValue(evaluated(either, token))).toEqual({
      type: "union",
      variants: expect.arrayContaining([
        { type: "literal", value: SECRET, secrets: [SECRET] },
        { type: "literal", value: "guest" },
      ]),
    });
  });

  it("goes along when somebody writes the literal, unless it's a default", () => {
    const token = readAsSecret(text(SECRET), "API_TOKEN");
    const literal = { type: "literal", value: SECRET, secrets: [SECRET] };
    expect(settledRefOf(token)).toEqual(literal);
    expect(settledRefOf(overUnread(token))).toBeNull();
    expect(settledRefOf(sequence([token]))).toBeNull();
  });

  it("stays with a default that was taken over an unread value", () => {
    const token = readAsSecret(text(SECRET), "API_TOKEN");
    expect(secretsIn(overUnread(token))).toEqual([SECRET]);

    const list = readAsSecret({ kind: "ref", id: 1 }, "API_TOKENS");
    const items = sequence([deferred(() => text(SECRET))]);
    const known = keepingMark(overUnread(list), items);
    const first = known.kind === "sequence" ? known.items[0]?.value : undefined;
    expect(first && secretsIn(first)).toEqual([SECRET]);
  });
});
