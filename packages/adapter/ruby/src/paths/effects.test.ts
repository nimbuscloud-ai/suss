import { describe, expect, it } from "vitest";

import { parseRuby } from "../parser.js";
import {
  EVERY_ARGLESS_CALL,
  invocationEffects,
  invocationSitesIn,
  methodBody,
} from "./effects.js";

import type { RbNode } from "../parser.js";

async function effectsFor(lines: string[], inherited?: ReadonlySet<string>) {
  const tree = await parseRuby(lines.join("\n"));
  return invocationEffects(tree.rootNode.namedChildren[0] as RbNode, inherited);
}

/** The same body, read the way a discovered unit is, before the walk takes the property reads back. */
async function effectsWithArglessCalls(lines: string[]) {
  const tree = await parseRuby(lines.join("\n"));
  return invocationEffects(
    tree.rootNode.namedChildren[0] as RbNode,
    undefined,
    EVERY_ARGLESS_CALL,
  );
}

/** The callee of each invocation, with the conditions gating it. */
function shape(effects: Awaited<ReturnType<typeof effectsFor>>) {
  return effects.map((effect) => [
    effect.callee,
    (effect.preconditions ?? []).map(
      (condition) =>
        `${condition.polarity === "negative" ? "!" : ""}${condition.sourceText}`,
    ),
  ]);
}

describe("ruby invocation effects", () => {
  it("records a call the body always makes", async () => {
    const effects = await effectsFor([
      "def total(event)",
      "  log(event)",
      "end",
    ]);
    expect(shape(effects)).toEqual([["log", []]]);
  });

  it("records the test that has to pass for a gated call to run", async () => {
    const effects = await effectsFor([
      "def total(discounted, event)",
      "  if discounted",
      "    audit(event)",
      "  end",
      "end",
    ]);
    expect(shape(effects)).toEqual([["audit", ["discounted"]]]);
  });

  it("negates the test for a call after an early return", async () => {
    const effects = await effectsFor([
      "def total(discounted, event)",
      "  if discounted",
      "    audit(event)",
      "    return 1",
      "  end",
      "  publish(event)",
      "end",
    ]);
    expect(shape(effects)).toEqual([
      ["audit", ["discounted"]],
      ["publish", ["!discounted"]],
    ]);
  });

  it("gates the calls in a method's rescue, and not the ones its ensure runs", async () => {
    const effects = await effectsFor([
      "def total(discounted, event)",
      "  return 1 if discounted",
      "  publish(event)",
      "rescue Lost",
      "  report(event)",
      "rescue Taken",
      "  release(event)",
      "ensure",
      "  audit(event)",
      "end",
    ]);
    expect(shape(effects)).toEqual([
      ["publish", ["!discounted"]],
      ["report", ["catch"]],
      ["release", ["catch"]],
      ["audit", []],
    ]);
  });

  it("writes the receiver into the callee, the way it is written", async () => {
    const effects = await effectsFor([
      "def total(metrics, name)",
      "  metrics.increment(name)",
      "end",
    ]);
    expect(shape(effects).map((row) => row[0])).toEqual(["metrics.increment"]);
  });

  it("leaves a property read out, since it does no work", async () => {
    const effects = await effectsFor(["def total", "  object.total", "end"]);
    expect(effects).toEqual([]);
  });

  it("records a call written with no arguments", async () => {
    const effects = await effectsWithArglessCalls([
      "def total(record)",
      "  record.save",
      "end",
    ]);
    expect(shape(effects)).toEqual([["record.save", []]]);
  });

  it("gates both calls written in one statement on that arm's test", async () => {
    const effects = await effectsWithArglessCalls([
      "def total(flag, scope)",
      "  if flag",
      "    Filter.new(scope).results",
      "  end",
      "end",
    ]);
    expect(shape(effects)).toEqual([
      ["Filter.new(scope).results", ["flag"]],
      ["Filter.new", ["flag"]],
    ]);
  });

  it("keeps the call a no-argument call is written on, since both of them run", async () => {
    const lines = ["def total(query)", "  Filter.new(query).results", "end"];
    expect(shape(await effectsFor(lines)).map((row) => row[0])).toEqual([
      "Filter.new",
    ]);
    expect(
      shape(await effectsWithArglessCalls(lines)).map((row) => row[0]),
    ).toEqual(["Filter.new(query).results", "Filter.new"]);
  });

  it("leaves a raise out, since it leaves the method rather than doing work", async () => {
    const effects = await effectsFor([
      "def total",
      "  raise ArgumentError",
      "end",
    ]);
    expect(effects).toEqual([]);
  });

  it("writes a literal argument out and keeps a name as a name", async () => {
    const effects = await effectsFor([
      "def total",
      "  publish('orders', count, 3, :symbol, true)",
      "end",
    ]);
    expect(effects[0]?.args).toEqual([
      { kind: "string", value: "orders" },
      { kind: "identifier", name: "count" },
      { kind: "number", value: 3 },
      { kind: "string", value: "symbol" },
      { kind: "boolean", value: true },
    ]);
  });

  it("keeps an argument as written when it's a default over a value suss couldn't read", async () => {
    const effects = await effectsFor([
      "def total(kind)",
      "  name = kind || 'id'",
      "  publish(name, kind || 'id', \"by-#{name}\")",
      "end",
    ]);
    expect(effects[0]?.args).toEqual([
      { kind: "identifier", name: "name" },
      { kind: "identifier", name: "kind || 'id'" },
      { kind: "identifier", name: '"by-#{name}"' },
    ]);
  });

  it("writes out an argument written as a constant, and one an interpolation folds", async () => {
    const tree = await parseRuby(
      [
        "QUEUE = 'orders'",
        "ENVIRONMENT = 'prod'",
        "",
        "def total",
        '  publish(QUEUE, "#{ENVIRONMENT}-jobs")',
        "end",
      ].join("\n"),
    );
    const method = tree.rootNode.namedChildren.find(
      (child) => child?.type === "method",
    ) as RbNode;
    expect(invocationEffects(method)[0]?.args).toEqual([
      { kind: "string", value: "orders" },
      { kind: "string", value: "prod-jobs" },
    ]);
  });

  it("records keyword arguments by name, after the positional ones", async () => {
    const effects = await effectsFor([
      "def total",
      "  publish(payload, queue: 'orders', :retries => 3)",
      "end",
    ]);
    expect(effects[0]?.args).toEqual([
      { kind: "identifier", name: "payload" },
      {
        kind: "keywords",
        fields: {
          queue: { kind: "string", value: "orders" },
          retries: { kind: "number", value: 3 },
        },
      },
    ]);
  });

  it("leaves a comment out of the arguments, and keeps a computed key under its text", async () => {
    const effects = await effectsFor([
      "def bump(key)",
      "  update!(",
      "    count: 1,",
      "    # the key the caller picked:",
      "    key => 2",
      "  )",
      "end",
    ]);
    expect(effects[0]?.args).toEqual([
      {
        kind: "keywords",
        fields: {
          count: { kind: "number", value: 1 },
          key: { kind: "number", value: 2 },
        },
      },
    ]);
  });

  it("reads a keyword written with no value as the local or the call it spells", async () => {
    const effects = await effectsFor([
      "def total",
      "  items = load",
      "  publish(items:, queue:)",
      "end",
    ]);
    expect(shape(effects).map((row) => row[0])).toEqual([
      "load",
      "publish",
      "queue",
    ]);
    expect(effects[1]?.args).toEqual([
      {
        kind: "keywords",
        fields: {
          items: { kind: "identifier", name: "items" },
          queue: { kind: "identifier", name: "queue" },
        },
      },
    ]);
  });

  it("keeps a call written inside a block, because it runs in this method", async () => {
    const effects = await effectsFor([
      "def total",
      "  items.each do |item|",
      "    publish(item)",
      "  end",
      "end",
    ]);
    expect(shape(effects).map((row) => row[0])).toContain("publish");
  });

  it("leaves a nested method's calls to that method", async () => {
    const effects = await effectsFor(["def total", "  outer()", "end"]);
    expect(shape(effects).map((row) => row[0])).toEqual(["outer"]);
  });

  it("claims nothing for a body that calls nothing", async () => {
    const effects = await effectsFor(["def total", "  1", "end"]);
    expect(effects).toEqual([]);
  });

  it("records a written nil apart from an argument it could not read", async () => {
    const effects = await effectsFor([
      "def send_body(sections, count)",
      "  create_email_body(sections, nil, count + 1)",
      "end",
    ]);
    expect(effects[0]?.args).toEqual([
      { kind: "identifier", name: "sections" },
      { kind: "null" },
      { kind: "identifier", name: "count + 1" },
    ]);
  });

  it("does not call an environment read with a nil fallback a nil", async () => {
    const effects = await effectsFor([
      "def configure",
      '  merge!(:alias_url, ENV["ALIAS_HOST"] || ENV.fetch("CLOUDFRONT_HOST", nil))',
      "end",
    ]);
    const merge = effects.find((effect) => effect.callee === "merge!");
    expect(merge?.args[1]).not.toEqual({ kind: "null" });
  });

  it("records a constructor called with empty strings as the strings it passed", async () => {
    const effects = await effectsFor([
      "def build",
      '  Mailer.new("", "", nil)',
      "end",
    ]);
    expect(effects[0]?.args).toEqual([
      { kind: "string", value: "" },
      { kind: "string", value: "" },
      { kind: "null" },
    ]);
  });

  it("writes a float and a false out too", async () => {
    const effects = await effectsFor([
      "def total",
      "  publish(1.5, false)",
      "end",
    ]);
    expect(effects[0]?.args).toEqual([
      { kind: "number", value: 1.5 },
      { kind: "boolean", value: false },
    ]);
  });

  it("reads a nested call as an argument of its own", async () => {
    const effects = await effectsFor([
      "def total",
      "  publish(build(x))",
      "end",
    ]);
    const outer = effects.find((effect) => effect.callee === "publish");
    expect(outer?.args[0]).toEqual({
      kind: "call",
      callee: "build",
      args: [{ kind: "identifier", name: "x" }],
    });
  });

  it("claims nothing for a node with no body", async () => {
    const tree = await parseRuby("x = 1\n");
    expect(invocationEffects(tree.rootNode.namedChildren[0] as RbNode)).toEqual(
      [],
    );
  });

  it("keeps a call gated by a case arm", async () => {
    const effects = await effectsFor([
      "def total(kind, one)",
      "  case kind",
      "  when 1",
      "    publish(one)",
      "  end",
      "end",
    ]);
    expect(shape(effects).map((row) => row[0])).toEqual(["publish"]);
  });
  it("keeps only what every path to a call agrees on", async () => {
    const effects = await effectsFor([
      "def total(a, b, one, two)",
      "  if a",
      "    send(one)",
      "  end",
      "  if b",
      "    send(two)",
      "  end",
      "end",
    ]);
    expect(shape(effects)).toEqual([
      ["send", ["a"]],
      ["send", ["b"]],
    ]);
  });

  it("counts a method chain once, as the outermost call", async () => {
    const effects = await effectsFor([
      "def total(x)",
      "  Order.where(id: 1).limit(10).update(name: x)",
      "end",
    ]);
    expect(effects.map((effect) => effect.callee)).toEqual([
      "Order.where(id: 1).limit(10).update",
    ]);
  });

  it("records a bare name the method never binds as the call it is", async () => {
    const effects = await effectsFor([
      "def index",
      "  render json: visible_items",
      "end",
    ]);
    expect(shape(effects).map((row) => row[0])).toEqual([
      "render",
      "visible_items",
    ]);
  });

  it("records a bare name written as a statement of its own", async () => {
    const effects = await effectsFor(["def index", "  refresh_cache", "end"]);
    expect(shape(effects).map((row) => row[0])).toEqual(["refresh_cache"]);
  });

  it("gates a bare call the same way it gates any other", async () => {
    const effects = await effectsFor([
      "def index",
      "  if stale?",
      "    refresh_cache",
      "  end",
      "end",
    ]);
    expect(shape(effects)).toEqual([
      ["stale?", []],
      ["refresh_cache", ["stale?"]],
    ]);
  });

  it("reads a name the method assigns as a local variable, not a call", async () => {
    const effects = await effectsFor([
      "def index",
      "  items = load",
      "  render json: items",
      "end",
    ]);
    expect(shape(effects).map((row) => row[0])).toEqual(["load", "render"]);
  });

  it("reads a name assigned below the read as a local variable too", async () => {
    const effects = await effectsFor([
      "def index",
      "  render json: items",
      "  items = []",
      "end",
    ]);
    expect(shape(effects).map((row) => row[0])).toEqual(["render"]);
  });

  it("reads a block parameter and a rescue variable as local variables", async () => {
    const effects = await effectsFor([
      "def index",
      "  begin",
      "    rows.each { |row| publish(row) }",
      "  rescue StandardError => err",
      "    report(err)",
      "  end",
      "end",
    ]);
    expect(shape(effects).map((row) => row[0])).toEqual(["publish", "report"]);
  });

  it("reads a for loop's variable as a local variable", async () => {
    const effects = await effectsFor([
      "def index",
      "  for row in rows",
      "    publish(row)",
      "  end",
      "end",
    ]);
    expect(shape(effects).map((row) => row[0])).toEqual(["rows", "publish"]);
  });

  it("reads a parameter with a default, a splat and a block as local variables", async () => {
    const effects = await effectsFor([
      "def index(page = 1, *rest, **opts, &blk)",
      "  page",
      "  rest",
      "  opts",
      "  blk",
      "end",
    ]);
    expect(effects).toEqual([]);
  });

  it("reads every name a destructuring binds as a local variable", async () => {
    const effects = await effectsFor([
      "def index",
      "  first, second = pair",
      "  rows.each { |(key, value)| publish(key, value, first, second) }",
      "end",
    ]);
    expect(shape(effects).map((row) => row[0])).toEqual(["pair", "publish"]);
  });

  it("leaves a name out where it is being spelled rather than read", async () => {
    const effects = await effectsFor([
      "def index",
      "  def helper",
      "  end",
      "  alias fetch load",
      "  undef stale",
      "  refresh_cache",
      "end",
    ]);
    expect(shape(effects).map((row) => row[0])).toEqual(["refresh_cache"]);
  });

  it("leaves a bare raise out, the same as a raise with an argument", async () => {
    const effects = await effectsFor(["def index", "  raise", "end"]);
    expect(effects).toEqual([]);
  });

  it("leaves out a call to a method a pack said the library defines", async () => {
    const effects = await effectsFor(
      ["def index", "  list_items(params[:id])", "end"],
      new Set(["params"]),
    );
    expect(shape(effects).map((row) => row[0])).toEqual(["list_items"]);
  });

  it("leaves out a declared method written with arguments of its own", async () => {
    const effects = await effectsFor(
      ["def index", "  render json: list_items", "end"],
      new Set(["render"]),
    );
    expect(shape(effects).map((row) => row[0])).toEqual(["list_items"]);
  });

  it("records a declared name written against a receiver", async () => {
    const effects = await effectsFor(
      ["def index", "  ReportPage.render(json: 1)", "end"],
      new Set(["render"]),
    );
    expect(shape(effects).map((row) => row[0])).toEqual(["ReportPage.render"]);
  });

  it("records a bare name no pack declared", async () => {
    const effects = await effectsFor(
      ["def index", "  visible_items", "end"],
      new Set(["params"]),
    );
    expect(shape(effects).map((row) => row[0])).toEqual(["visible_items"]);
  });

  it("guards each call in a format arm by that arm and the false earlier arms", async () => {
    const tree = await parseRuby(
      [
        "def show",
        "  respond_to do |format|",
        "    format.html { prepare_page }",
        "    format.json { serialize_record }",
        "    format.any { report_unsupported }",
        "  end",
        "end",
      ].join("\n"),
    );
    const read = methodBody(tree.rootNode.namedChildren[0] as RbNode, {
      formatSwitch: { name: "respond_to", matchesEvery: ["any", "all"] },
    });
    const sites =
      read === null ? [] : invocationSitesIn(read, new Set(["respond_to"]));
    expect(shape(sites.map((site) => site.effect))).toEqual([
      ["prepare_page", ["format.html"]],
      ["serialize_record", ["!format.html", "format.json"]],
      ["report_unsupported", ["!format.html", "!format.json"]],
    ]);
  });
});
