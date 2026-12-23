import { describe, expect, it } from "vitest";

import { parsePython } from "../parser.js";
import { invocationEffects } from "./effects.js";

import type { PyNode } from "../parser.js";

async function effectsFor(lines: string[]) {
  const tree = await parsePython(lines.join("\n"));
  const fn = tree.rootNode.namedChildren[0] as PyNode;
  return invocationEffects(fn);
}

/** The callee of each invocation, with the conditions gating it. */
function shape(effects: Awaited<ReturnType<typeof effectsFor>>) {
  return effects.map((effect) =>
    effect.type === "invocation"
      ? [
          effect.callee,
          (effect.preconditions ?? []).map(
            (condition) =>
              `${condition.polarity === "negative" ? "!" : ""}${condition.sourceText}`,
          ),
        ]
      : [effect.type, []],
  );
}

describe("python invocation effects", () => {
  it("records a call the body always makes, with nothing gating it", async () => {
    const effects = await effectsFor(["def get(self):", "    log(event)"]);
    expect(shape(effects)).toEqual([["log", []]]);
  });

  it("records the test that has to pass for a gated call to run", async () => {
    const effects = await effectsFor([
      "def get(self):",
      "    if missing:",
      "        audit(event)",
    ]);
    expect(shape(effects)).toEqual([["audit", ["missing"]]]);
  });

  it("negates the test for a call on the other arm", async () => {
    const effects = await effectsFor([
      "def get(self):",
      "    if missing:",
      "        audit(event)",
      "    else:",
      "        publish(event)",
    ]);
    expect(shape(effects)).toEqual([
      ["audit", ["missing"]],
      ["publish", ["!missing"]],
    ]);
  });

  it("keeps only what every path to a call agrees on", async () => {
    const effects = await effectsFor([
      "def get(self):",
      "    if a:",
      "        send(one)",
      "    if b:",
      "        send(two)",
    ]);
    expect(shape(effects)).toEqual([
      ["send", ["a"]],
      ["send", ["b"]],
    ]);
  });

  it("writes a literal argument out and keeps a name as a name", async () => {
    const effects = await effectsFor([
      "def get(self):",
      '    publish("orders", count, 3)',
    ]);
    const [effect] = effects;
    expect(effect?.type === "invocation" && effect.args).toEqual([
      { kind: "string", value: "orders" },
      { kind: "identifier", name: "count" },
      { kind: "number", value: 3 },
    ]);
  });

  it("keeps an argument as written when it's a default over a value suss couldn't read", async () => {
    const effects = await effectsFor([
      "def get(self, kind):",
      '    name = kind or "id"',
      '    publish(name, kind or "id", f"by-{name}", size=kind or 10)',
    ]);
    const [effect] = effects;
    expect(effect?.type === "invocation" && effect.args).toEqual([
      { kind: "identifier", name: "name" },
      { kind: "identifier", name: 'kind or "id"' },
      { kind: "identifier", name: 'f"by-{name}"' },
      {
        kind: "keywords",
        fields: { size: { kind: "identifier", name: "kind or 10" } },
      },
    ]);
  });

  it("reads a nested call as an argument of its own", async () => {
    const effects = await effectsFor([
      "def get(self):",
      "    publish(build(x))",
    ]);
    const outer = effects.find(
      (effect) => effect.type === "invocation" && effect.callee === "publish",
    );
    expect(outer?.type === "invocation" && outer.args[0]).toEqual({
      kind: "call",
      callee: "build",
      args: [{ kind: "identifier", name: "x" }],
    });
  });

  it("leaves a nested function's calls to that function", async () => {
    const effects = await effectsFor([
      "def get(self):",
      "    def helper():",
      "        inner()",
      "    outer()",
    ]);
    expect(shape(effects).map((row) => row[0])).toEqual(["outer"]);
  });

  it("claims nothing for a body that calls nothing", async () => {
    const effects = await effectsFor(["def get(self):", "    pass"]);
    expect(effects).toEqual([]);
  });
  it("writes a float and a boolean argument out too", async () => {
    const effects = await effectsFor([
      "def get(self):",
      "    publish(1.5, True, False)",
    ]);
    const [effect] = effects;
    expect(effect?.type === "invocation" && effect.args).toEqual([
      { kind: "number", value: 1.5 },
      { kind: "boolean", value: true },
      { kind: "boolean", value: false },
    ]);
  });

  it("records a written None apart from an argument it could not read", async () => {
    const effects = await effectsFor([
      "def send(self, sections, count):",
      "    create_email_body(sections, None, count + 1)",
    ]);
    const [effect] = effects;
    expect(effect?.type === "invocation" && effect.args).toEqual([
      { kind: "identifier", name: "sections" },
      { kind: "null" },
      { kind: "identifier", name: "count + 1" },
    ]);
  });

  it("records a constructor called with empty strings as the strings it passed", async () => {
    const effects = await effectsFor([
      "def build(self):",
      '    Mailer("", "", None)',
    ]);
    const [effect] = effects;
    expect(effect?.type === "invocation" && effect.args).toEqual([
      { kind: "string", value: "" },
      { kind: "string", value: "" },
      { kind: "null" },
    ]);
  });

  it("does not call a module-level None null once another function sets it", async () => {
    const tree = await parsePython(
      [
        "_client = None",
        "",
        "def connect():",
        "    global _client",
        "    _client = object()",
        "",
        "def send(self):",
        "    publish(_client)",
      ].join("\n"),
    );
    const fn = tree.rootNode.namedChildren.filter(
      (child) => child?.type === "function_definition",
    )[1] as PyNode;
    const [effect] = invocationEffects(fn);
    expect(effect?.type === "invocation" && effect.args).toEqual([
      { kind: "identifier", name: "_client" },
    ]);
  });

  it("writes out an argument written as a module-level constant", async () => {
    const tree = await parsePython(
      ['QUEUE = "orders"', "", "def get(self):", "    publish(QUEUE)"].join(
        "\n",
      ),
    );
    const fn = tree.rootNode.namedChildren.find(
      (child) => child?.type === "function_definition",
    ) as PyNode;
    const [effect] = invocationEffects(fn);
    expect(effect?.type === "invocation" && effect.args).toEqual([
      { kind: "string", value: "orders" },
    ]);
  });

  it("folds an f-string argument into the one string it comes down to", async () => {
    const tree = await parsePython(
      [
        'ENV = "prod"',
        "",
        "def get(self):",
        '    publish(f"orders-{ENV}")',
      ].join("\n"),
    );
    const fn = tree.rootNode.namedChildren.find(
      (child) => child?.type === "function_definition",
    ) as PyNode;
    const [effect] = invocationEffects(fn);
    expect(effect?.type === "invocation" && effect.args).toEqual([
      { kind: "string", value: "orders-prod" },
    ]);
  });

  it("records keyword arguments by name, after the positional ones", async () => {
    const effects = await effectsFor([
      "def get(self):",
      "    publish(",
      "        payload,",
      "        # retried by the worker:",
      "        retries=3,",
      '        queue="orders",',
      "    )",
    ]);
    const [effect] = effects;
    expect(effect?.type === "invocation" && effect.args).toEqual([
      { kind: "identifier", name: "payload" },
      {
        kind: "keywords",
        fields: {
          retries: { kind: "number", value: 3 },
          queue: { kind: "string", value: "orders" },
        },
      },
    ]);
  });

  it("claims nothing for a body it cannot read", async () => {
    const tree = await parsePython("x = 1\n");
    const statement = tree.rootNode.namedChildren[0] as PyNode;
    expect(invocationEffects(statement)).toEqual([]);
  });

  it("records each receiver in a method chain as a call of its own", async () => {
    const effects = await effectsFor([
      "def get(self):",
      "    return Orders.query().filter_by(id=1).first()",
    ]);
    expect(effects.map((effect) => effect.callee)).toEqual([
      "Orders.query",
      "Orders.query().filter_by",
      "Orders.query().filter_by(id=1).first",
    ]);
  });

  it("puts a call in argument position before the call it feeds", async () => {
    const effects = await effectsFor([
      "def get(self):",
      "    return helper(build(x))",
    ]);
    expect(effects.map((effect) => effect.callee)).toEqual(["build", "helper"]);
  });

  it("keeps a lambda's calls with the unit that wrote it", async () => {
    const effects = await effectsFor([
      "def get(self):",
      "    return sorted(rows, key=lambda row: weigh(row))",
    ]);
    expect(effects.map((effect) => effect.callee)).toEqual(["weigh", "sorted"]);
  });
});
