import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { bodyBlocksIn } from "../pack.js";
import { parseRuby } from "../parser.js";
import { RUBY_PROGRAM, resolveValues, settledFunction } from "./resolve.js";
import { emitValueFacts, keepEveryName } from "./values.js";

import type { BodyBlocks } from "../ast.js";

/** What a pack that knows ActiveSupport declares, which is what every block test here runs with. */
const CONCERN_BLOCKS = bodyBlocksIn([
  {
    name: "test",
    protocol: "http",
    discovery: [],
    bodyBlocks: [
      { name: "included", moduleOnly: true },
      { name: "class_methods", moduleOnly: true, definesClassMethods: true },
      { name: "concerning", moduleBody: true },
      { name: "with_options" },
    ],
  },
]);

async function factsFor(
  source: string,
  bodyBlocks: BodyBlocks = CONCERN_BLOCKS,
) {
  const tree = await parseRuby(source);
  const db = new Database();
  emitValueFacts(db, "f.rb", tree.rootNode, bodyBlocks);
  return db;
}

/** The tuples of one relation, with the file prefix dropped so a test reads. */
function rows(db: Database, relation: string): string[][] {
  return db
    .facts(relation)
    .map((row) => row.map((value) => String(value).replace("f.rb", "")));
}

/** The tuples of one relation about one key. */
function rowsOf(
  db: Database,
  relation: string,
  key: string | undefined,
): string[][] {
  return rows(db, relation).filter((row) => row[0] === key);
}

/** The stores a rule puts on an object, leaving out the unplaced ones. */
function placedStores(db: Database): string[][] {
  return rows(db, "storesProperty").filter((row) => row[3] !== "unplaced");
}

/** The key the facts give a node, worked out from where its text starts in the source. */
function keyOf(source: string, text: string): string {
  const start = source.indexOf(text);
  return `:${start}-${start + text.length}`;
}

/** The source a node key points at, once `rows` has dropped the file prefix. */
function textAt(source: string, key: string): string {
  const [start, end] = key.slice(1).split("-").map(Number);
  return source.slice(start, end);
}

/** The same, for the last of several nodes written the same way. */
function lastKeyOf(source: string, text: string): string {
  const start = source.lastIndexOf(text);
  return `:${start}-${start + text.length}`;
}

describe("ruby value facts", () => {
  it("states the value a plain = assigns to an entry, and reads no entry there", async () => {
    const source = 'ENV["W"] = "1"\ntotals[:a] ||= 2\n';
    const db = await factsFor(source);
    expect(
      rows(db, "assigns").map(([site, value]) => [
        textAt(source, site ?? ""),
        textAt(source, value ?? ""),
      ]),
    ).toEqual([['ENV["W"]', '"1"']]);
    expect(rows(db, "readsEntry")).toEqual([]);
  });

  it("says a def is a function and binds its name to it", async () => {
    const db = await factsFor("def handler\nend\n");
    expect(db.size("func")).toBe(1);
    expect(rows(db, "binds")[0]?.[0]).toBe("#handler");
  });

  it("gives each parameter its position, keyed under the method that declares it", async () => {
    const db = await factsFor("def handler(a, b)\nend\n");
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "paramOf").map((row) => [row[1], row[2]])).toEqual([
      ["0", `${funcKey}#a`],
      ["1", `${funcKey}#b`],
    ]);
  });

  it("records what an explicit return gives back", async () => {
    const source = "def handler\n  return other\nend\n";
    const db = await factsFor(source);
    expect(rows(db, "returnsValue").map((row) => row[1])).toContain(
      keyOf(source, "other"),
    );
  });

  it("records the last expression as the return, which Ruby does implicitly", async () => {
    const source = "def handler\n  compute\nend\n";
    const db = await factsFor(source);
    expect(rows(db, "returnsValue").map((row) => row[1])).toContain(
      keyOf(source, "compute"),
    );
  });

  it.each([
    ["the text of a heredoc", "  run(<<~SQL)\n    SELECT 1\n  SQL\n"],
    ["a comment", "  run(<<~SQL)\n    SELECT 1\n  SQL\n  # done\n"],
    [
      "both, in an arm of a conditional",
      "  if ready\n    run(<<~SQL)\n      SELECT 1\n    SQL\n    # done\n  end\n",
    ],
    [
      "the text of a heredoc, in a `begin`",
      "  begin\n    run(<<~SQL)\n      SELECT 1\n    SQL\n  rescue\n    nil\n  end\n",
    ],
  ])(
    "takes the last expression as the return with %s after it",
    async (_, body) => {
      const source = `def handler\n${body}end\n`;
      const db = await factsFor(source);
      const givenBack = [
        ...rows(db, "returnsValue"),
        ...rows(db, "conditionalBranch"),
      ].map((row) => row[1]);
      expect(givenBack).toContain(keyOf(source, "run(<<~SQL)"));
    },
  );

  it("says a lambda is a function, with its parameters and what it returns", async () => {
    const source = "GET = ->(key) { ENV.fetch(key) }\n";
    const db = await factsFor(source);
    const lambda = keyOf(source, "->(key) { ENV.fetch(key) }");
    expect(rows(db, "func").map((row) => row[0])).toEqual([lambda]);
    expect(rows(db, "paramOf")).toEqual([[lambda, "0", `${lambda}#key`]]);
    expect(rows(db, "paramNamed")).toEqual([[lambda, "key", `${lambda}#key`]]);
    expect(rows(db, "returnsValue")).toEqual([
      [lambda, keyOf(source, "ENV.fetch(key)")],
    ]);
  });

  it("says a lambda a method returns is what that method gives back", async () => {
    const source = "def make_reader\n  ->(key) { key }\nend\n";
    const db = await factsFor(source);
    expect(rows(db, "returnsValue").map((row) => row[1])).toContain(
      keyOf(source, "->(key) { key }"),
    );
  });

  it.each([
    { block: "{ |row| later = -> { row } }", around: ["", ""] },
    { block: "do |row|\n  later = -> { row }\nend", around: ["", ""] },
    { block: "{ |row| -> { -> { row } } }", around: ["", ""] },
    { block: "{ |row| -> { row } }", around: ["def load(rows)\n", "\nend"] },
    { block: "{ |row| -> { row } }", around: ["run = ->(rows) { ", " }"] },
  ])(
    "reads the parameter of the block a lambda is written in, for $block in '$around'",
    async ({ block, around }) => {
      const source = `${around[0]}rows.each ${block}${around[1]}\n`;
      const db = await factsFor(source);
      expect(rows(db, "returnsValue")).toContainEqual([
        keyOf(source, "-> { row }"),
        `${keyOf(source, block)}#row`,
      ]);
    },
  );

  it("runs the receiver for a call written as call or as bare parens", async () => {
    const source = 'GET.call("A")\nGET.("B")\n';
    const db = await factsFor(source);
    expect(rows(db, "call").filter((row) => row[1] === "#GET")).toHaveLength(2);
    expect(
      rows(db, "callArg").map((row) => textAt(source, row[2] ?? "")),
    ).toEqual(['"A"', '"B"']);
  });

  it("keeps an array's elements under their positions", async () => {
    const source = "items = [first, second]\n";
    const db = await factsFor(source);
    expect(db.size("objectValue")).toBe(1);
    expect(rows(db, "holdsProperty").map((row) => [row[1], row[2]])).toEqual([
      ["0", keyOf(source, "first")],
      ["1", keyOf(source, "second")],
    ]);
  });

  it("keeps a hash's values under their keys, symbol or string", async () => {
    const source = "config = { host: host_name, 'port' => port_value }\n";
    const db = await factsFor(source);
    expect(rows(db, "holdsProperty").map((row) => [row[1], row[2]])).toEqual([
      ["host", keyOf(source, "host_name")],
      ["port", keyOf(source, "port_value")],
    ]);
  });

  it("records a call, its callee and its positional arguments", async () => {
    const source = "build(first, second)\n";
    const db = await factsFor(source);
    expect(rows(db, "call")[0]?.[1]).toBe("#build");
    expect(rows(db, "callArg").map((row) => [row[1], row[2]])).toEqual([
      ["0", keyOf(source, "first")],
      ["1", keyOf(source, "second")],
    ]);
  });

  it("says which list and which hash a call spreads, and gives no position after the list", async () => {
    const source =
      "def run(first, items, options, last)\n  build(first, *items, last, **options)\nend\n";
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "callArg").map((row) => row.slice(1))).toEqual([
      ["0", `${funcKey}#first`],
      ["1", keyOf(source, "*items")],
    ]);
    expect(rows(db, "callSpreadAt").map((row) => row.slice(1))).toEqual([
      ["1", `${funcKey}#items`],
    ]);
    expect(rows(db, "callSpreadNamed").map((row) => row.slice(1))).toEqual([
      [`${funcKey}#options`],
    ]);
  });

  it("gives a parameter that takes a keyword no position", async () => {
    const db = await factsFor(
      "def run(first, last = 1, key:, **options, &block)\nend\n",
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "paramOf").map((row) => row.slice(1))).toEqual([
      ["0", `${funcKey}#first`],
      ["1", `${funcKey}#last`],
      ["2", `${funcKey}#block`],
    ]);
  });

  it("states what an unnamed ... passes on, by position and by name", async () => {
    const db = await factsFor("def run(...)\n  build(...)\nend\n");
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "callArg")[0]?.slice(1)).toEqual(["0", `${funcKey}#*[0]`]);
    expect(rows(db, "callSpreadNamed")[0]?.[1]).toBe(`${funcKey}#**`);
    expect(rows(db, "paramRestNamed")).toEqual([[funcKey, `${funcKey}#**`]]);
  });

  it("records a keyword argument under its name", async () => {
    const source = "build(prefix: value)\n";
    const db = await factsFor(source);
    expect(db.size("callArg")).toBe(0);
    expect(rows(db, "callKeywordArg").map((row) => [row[1], row[2]])).toEqual([
      ["prefix", keyOf(source, "value")],
    ]);
  });

  it("passes the local, method or constant a keyword written with no value spells, as Ruby 3.1 does", async () => {
    const source =
      "def run\n  locale = pick\n  post.update!(locale:, actor:, Limit:)\nend\n";
    const db = await factsFor(source);
    const run = keyOf(source, source.trimEnd());
    const actor = keyOf(source, "actor");
    expect(rows(db, "callKeywordArg").map((row) => [row[1], row[2]])).toEqual([
      ["locale", keyOf(source, "pick")],
      ["actor", actor],
      ["Limit", "#Limit"],
    ]);
    expect(rows(db, "call")).toContainEqual([actor, "#actor"]);
    expect(rows(db, "makesCall")).toContainEqual([run, actor]);
  });

  it("holds a hash field written with no value as the name it spells", async () => {
    const source = "id = 7\nrender json: { id:, name: label }\n";
    const db = await factsFor(source);
    const hash = keyOf(source, "{ id:, name: label }");
    expect(rows(db, "holdsProperty").filter((row) => row[0] === hash)).toEqual([
      [hash, "id", "#id"],
      [hash, "name", keyOf(source, "label")],
    ]);
  });

  it("reads a receiver call as a call whose callee reads the receiver, with arguments or without", async () => {
    const read = "value = config.host\n";
    const withArgs = "value = config.fetch(key)\n";
    expect(rows(await factsFor(read), "readsProperty")).toEqual([
      [keyOf(read, "host"), keyOf(read, "config"), "host"],
    ]);
    expect(rows(await factsFor(read), "call")).toEqual([
      [keyOf(read, "config.host"), keyOf(read, "host")],
      [keyOf(read, "config"), "#config"],
    ]);
    expect(rows(await factsFor(withArgs), "readsProperty")).toEqual([
      [keyOf(withArgs, "fetch"), keyOf(withArgs, "config"), "fetch"],
    ]);
  });

  it("writes down a value for a receiver call with no arguments", async () => {
    const source = "conn = Faraday.new\n";
    const db = await factsFor(source);
    expect(rows(db, "binds")).toEqual([
      ["#conn", keyOf(source, "Faraday.new")],
    ]);
    expect(rows(db, "writtenValue")).toContainEqual([
      keyOf(source, "Faraday.new"),
    ]);
  });

  it("binds a name an or-assignment is the only write to", async () => {
    const source = "def build\n  conn ||= Faraday.new\nend\n";
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "binds")).toContainEqual([
      `${funcKey}#conn`,
      keyOf(source, "Faraday.new"),
    ]);
  });

  it("ends an or-assignment written after a nil on the construction", async () => {
    const source = "def build\n  conn = nil\n  conn ||= Faraday.new\nend\n";
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "endsHolding")).toEqual([
      [`${funcKey}#conn`, keyOf(source, "Faraday.new")],
    ]);
  });

  it("states both sides of `a || b` and `a or b` as the branches their value picks between", async () => {
    const source =
      "def build(injected)\n  client = injected || Faraday.new\n  other = (injected or Faraday.new)\nend\n";
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];
    const pick = keyOf(source, "injected || Faraday.new");
    expect(rows(db, "fallbackBranch")).toContainEqual([
      pick,
      `${funcKey}#injected`,
    ]);
    expect(rows(db, "fallbackBranch")).toContainEqual([
      pick,
      keyOf(source, "Faraday.new"),
    ]);
    expect(rows(db, "writtenValue")).not.toContainEqual([pick]);
    expect(
      rows(db, "fallbackBranch").map((row) => textAt(source, row[0] ?? "")),
    ).toContain("injected or Faraday.new");
  });

  it("leaves a side that raises out of the branches, since it hands back no value", async () => {
    const source = [
      "def load(id)",
      "  account = find(id) || raise(NotFound)",
      "  other = (find(id) or fail 'missing')",
      "  third = find(id) || raise",
      "  fourth = find(id) || Kernel.raise(NotFound)",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const branches = rows(db, "fallbackBranch").map((row) =>
      textAt(source, row[1] ?? ""),
    );
    expect(branches).toEqual(["find(id)", "find(id)", "find(id)", "find(id)"]);
    expect(rows(db, "fallbackBranch")).toHaveLength(4);
  });

  it("keeps a method named raise on some other receiver as a branch", async () => {
    const source = "value = cached || alarm.raise(level)\n";
    const db = await factsFor(source);
    expect(
      rows(db, "fallbackBranch").map((row) => textAt(source, row[1] ?? "")),
    ).toEqual(["cached", "alarm.raise(level)"]);
  });

  it("keeps `a && b` a written value, since it is no fallback", async () => {
    const source = "ready = loaded && checked\n";
    const db = await factsFor(source);
    expect(db.size("fallbackBranch")).toBe(0);
    expect(rows(db, "writtenValue")).toContainEqual([
      keyOf(source, "loaded && checked"),
    ]);
  });

  describe("a setter called through a local", () => {
    it("is keyed on the local, with the property the setter writes", async () => {
      const source = "job = ReportJob.new\njob.on_failure = handler\n";
      const db = await factsFor(source);
      expect(rows(db, "storesProperty")).toEqual([
        ["#job", "on_failure", keyOf(source, "handler"), "name"],
      ]);
    });

    it("is keyed on the value that a method's own local has", async () => {
      const source =
        "def run\n  job = ReportJob.new\n  job.retries = limit\nend\n";
      const db = await factsFor(source);
      expect(rows(db, "storesProperty").map((row) => row[0])).toEqual([
        keyOf(source, "ReportJob.new"),
      ]);
    });

    it("is left out for `self`, a parameter and a block's parameter", async () => {
      const source = [
        "class ReportJob",
        "  def reset(other)",
        "    self.retries = 0",
        "    other.retries = 0",
        "    jobs.each { |job| job.retries = 0 }",
        "  end",
        "end",
        "",
      ].join("\n");
      const db = await factsFor(source);
      expect(placedStores(db)).toEqual([]);
      expect(rows(db, "storesProperty").map((row) => row[3])).toEqual([
        "unplaced",
        "unplaced",
        "unplaced",
      ]);
    });

    it("is left out when the body reads the property before the setter runs", async () => {
      const source =
        "job = ReportJob.new\nputs job.retries\njob.retries = limit\n";
      const db = await factsFor(source);
      expect(placedStores(db)).toEqual([]);
    });

    it("is left out when a later write states no value of its own", async () => {
      const source =
        "job = ReportJob.new\njob.retries = limit\njob.retries += 1\n";
      const db = await factsFor(source);
      expect(placedStores(db)).toEqual([]);
    });
  });

  it("keeps a memoised instance variable under the method that writes it", async () => {
    const source =
      "class C\n  def conn\n    @conn ||= Faraday.new\n  end\nend\n";
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "storesProperty")).toContainEqual([
      funcKey,
      "@conn",
      keyOf(source, "Faraday.new"),
      "receiver",
    ]);
  });

  it("reads a bare name no local declares as a call of a method on self", async () => {
    const source = "value = helper\n";
    const db = await factsFor(source);
    expect(rows(db, "call")).toEqual([[keyOf(source, "helper"), "#helper"]]);
    expect(rows(db, "writtenValue")).toContainEqual([keyOf(source, "helper")]);
  });

  it("leaves a bare name a local declares as a read of that local", async () => {
    const source = "helper = 1\nvalue = helper\n";
    const db = await factsFor(source);
    expect(db.size("call")).toBe(0);
    expect(rows(db, "binds")).toContainEqual(["#value", "#helper"]);
  });

  it("counts the name a rescue binds as a local written with the rescue, not as a call", async () => {
    const source = [
      "def act",
      "  risky",
      "rescue => error",
      "  log(error)",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];
    const rescueKey = `${source.indexOf("rescue")}-${source.indexOf("\nend")}`;
    expect(rows(db, "binds")).toContainEqual([
      `${funcKey}#error`,
      `:${rescueKey}`,
    ]);
    expect(rows(db, "writtenValue")).toContainEqual([`:${rescueKey}`]);
    expect(rows(db, "callArg").map((row) => row[2])).toEqual([
      `${funcKey}#error`,
    ]);
  });

  it("says nothing about a rescue that binds no name", async () => {
    const source = [
      "def act",
      "  risky",
      "rescue",
      "  fallback",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    expect(rows(db, "writesUnstated")).toEqual([]);
    expect(rows(db, "call").map((row) => row[1])).toEqual([
      "#risky",
      "#fallback",
    ]);
  });

  describe("a local that one assignment gives its value", () => {
    const source = [
      "def handler",
      "  user = find_user",
      "  kept = user",
      "  klass = User",
      "  show(user, kept, klass)",
      "  -> { user }",
      "end",
      "",
    ].join("\n");
    const callKey = keyOf(source, "find_user");

    it("has the key of that value wherever it's read, and no fact of its own", async () => {
      const db = await factsFor(source);
      expect(rows(db, "callArg")[0]?.[2]).toBe(callKey);
      expect(rows(db, "returnsValue").map((row) => row[1])).toContain(callKey);
      expect(rows(db, "binds").map(([name]) => name)).not.toContainEqual(
        expect.stringMatching(/#user$/),
      );
    });

    it("keeps its own key when it's another name for a local or a class", async () => {
      const db = await factsFor(source);
      const [funcKey] = rows(db, "func")[0] ?? [];
      expect(rows(db, "callArg").map((row) => row[2])).toEqual([
        callKey,
        `${funcKey}#kept`,
        `${funcKey}#klass`,
      ]);
      expect(rows(db, "binds")).toContainEqual([`${funcKey}#kept`, callKey]);
    });

    it("keeps its own key in a tree that a reader asked every name of", async () => {
      const tree = await parseRuby(source);
      keepEveryName(tree);
      const db = new Database();
      emitValueFacts(db, "f.rb", tree.rootNode, CONCERN_BLOCKS);
      const [funcKey] = rows(db, "func")[0] ?? [];
      expect(rows(db, "binds")).toContainEqual([`${funcKey}#user`, callKey]);
      expect(rows(db, "callArg")[0]?.[2]).toBe(`${funcKey}#user`);
    });

    it("keeps its own key when a lambda in the method writes it too", async () => {
      const twice = "def run\n  a = one\n  -> { a = two }\n  show(a)\nend\n";
      const db = await factsFor(twice);
      expect(rows(db, "callArg")[0]?.[2]).not.toBe(keyOf(twice, "one"));
    });

    it.each([
      ["the other branch", "if ready\n  a = two\nend"],
      ["a rescue", "begin\n  require 'oj'\n  a = two\nrescue LoadError\nend"],
      ["the error of a rescue", "begin\n  two\nrescue => a\nend"],
      ["a loop", "for a in two\nend"],
      ["an assignment to several names", "a, b = two"],
      ["the rest of a list", "b, *a = two"],
      ["a list in a list", "b, (a, c) = two"],
      ["an operator", "a += two"],
      ["the value of a condition", "show if (a = two)"],
      ["a block", "two.each { |b| a = b }"],
      ["a capture in a pattern", "case two\nin { name: a }\nend"],
      ["a key in a pattern", "case two\nin { a: }\nend"],
      ["a pattern after an arrow", "two => { a: }"],
      ["a pattern with a type", "case two\nin String => a\nend"],
      ["the rest of a pattern", "case two\nin [b, *a]\nend"],
      ["the rest of a hash pattern", "case two\nin { b:, **a }\nend"],
      ["a pattern that finds an element", "case two\nin [*, a, *]\nend"],
      ["a named group", "/(?<a>\\d+)/ =~ two"],
    ])(
      "keeps its own key when %s gives it a value too",
      async (_how, second) => {
        const source = `def run\n  a = one\n${second}\n  show(a)\nend\n`;
        const db = await factsFor(source);
        const shown = rows(db, "callArg").filter(
          ([call]) => textAt(source, call ?? "") === "show(a)",
        );
        expect(shown).toHaveLength(1);
        expect(shown[0]?.[2]).not.toBe(keyOf(source, "one"));
      },
    );
  });

  it("binds a name to what an assignment writes", async () => {
    const source = "alias_name = original\n";
    const db = await factsFor(source);
    expect(rows(db, "binds")).toEqual([
      ["#alias_name", keyOf(source, "original")],
    ]);
  });

  it("binds a constant the same way", async () => {
    const source = "Registry = builder\n";
    const db = await factsFor(source);
    expect(rows(db, "binds")).toEqual([
      ["#Registry", keyOf(source, "builder")],
    ]);
  });

  it("gives a nested method its own returns rather than the outer one's", async () => {
    const source = [
      "class Outer",
      "  def inner",
      "    deep",
      "  end",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    expect(rows(db, "returnsValue").map((row) => row[1])).toContain(
      keyOf(source, "deep"),
    );
  });

  it("records the callees a method's body calls, the bare ones included", async () => {
    const source = "def handler\n  log(event)\nend\n";
    const db = await factsFor(source);
    expect(rows(db, "bodyCalls").map((row) => row[1])).toEqual([
      "#log",
      "#event",
    ]);
  });

  it("records both callees of a call that runs its receiver", async () => {
    const source = "def guard(fn)\n  fn.call(1)\nend\n";
    const db = await factsFor(source);
    const callees = rows(db, "call").map((row) => row[1]);
    expect(rows(db, "bodyCalls").map((row) => row[1])).toEqual(callees);
    expect(callees).toContain(
      `${keyOf(source, "def guard(fn)\n  fn.call(1)\nend")}#fn`,
    );
  });

  it("reads the expressions a class body runs, which Ruby runs like any other code", async () => {
    const source = [
      "class Subject",
      "  Settings.filters.each do |filter|",
      "    define_method(filter) { 1 }",
      "  end",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const reads = rows(db, "readsProperty").map((row) => row.slice(1));
    expect(reads).toContainEqual(["#Settings", ".filters"]);
    expect(reads).toContainEqual([keyOf(source, "Settings.filters"), "each"]);
  });

  it("gives back what an assignment on the last line wrote", async () => {
    const source = ["def filters", "  @filters ||= build", "end", ""].join(
      "\n",
    );
    const db = await factsFor(source);
    expect(rows(db, "returnsValue").map((row) => row[1])).toContain(
      keyOf(source, "build"),
    );
  });

  it("leaves the return unread when the last line combines with what is there", async () => {
    const db = await factsFor(
      ["def total", "  @total += one", "end", ""].join("\n"),
    );
    expect(rows(db, "returnsValue").map((row) => row[1])).not.toContain("#one");
  });
  it("reads a plain symbol key on a hash", async () => {
    const source = "config = { :host => host_name }\n";
    const db = await factsFor(source);
    expect(rows(db, "holdsProperty").map((row) => [row[1], row[2]])).toEqual([
      ["host", keyOf(source, "host_name")],
    ]);
  });

  it("skips a hash key that is not written as a symbol or a string", async () => {
    const db = await factsFor("table = { key_name => value }\n");
    expect(db.size("holdsProperty")).toBe(0);
    expect(db.size("objectValue")).toBe(1);
  });

  it("skips a keyword argument whose key is not written plainly", async () => {
    const db = await factsFor("build(key_name => value)\n");
    expect(db.size("callKeywordArg")).toBe(0);
  });

  it("records a method declared inside another as nested", async () => {
    const db = await factsFor(
      ["def outer", "  def inner", "    deep", "  end", "end", ""].join("\n"),
    );
    expect(db.size("containsFn")).toBe(1);
  });

  describe("a block written with a call", () => {
    const SOURCE = [
      "def load",
      "  jobs.later { notify(user) }",
      "  items.each do |item|",
      "    save(item)",
      "    item.tags.map { |tag| tag.touch }",
      "  end",
      "end",
      "",
    ].join("\n");
    const EACH_BLOCK =
      "do |item|\n    save(item)\n    item.tags.map { |tag| tag.touch }\n  end";
    const METHOD = keyOf(SOURCE, SOURCE.trimEnd());
    const LATER = keyOf(SOURCE, "{ notify(user) }");
    const EACH = keyOf(SOURCE, EACH_BLOCK);
    const MAP = keyOf(SOURCE, "{ |tag| tag.touch }");

    it("is a function that runs inline in the method it is written in", async () => {
      const db = await factsFor(SOURCE);
      const blocks = [LATER, EACH, MAP];
      expect(rows(db, "func").map((row) => row[0])).toEqual([
        METHOD,
        ...blocks,
      ]);
      expect(rows(db, "inlineFn").map((row) => row[0])).toEqual(blocks);
      expect(rows(db, "containsFn")).toEqual(
        blocks.map((block) => [METHOD, block]),
      );
    });

    it("says which call it is written with", async () => {
      const db = await factsFor(SOURCE);
      expect(rows(db, "callBlock")).toEqual([
        [keyOf(SOURCE, "jobs.later { notify(user) }"), LATER],
        [keyOf(SOURCE, `items.each ${EACH_BLOCK}`), EACH],
        [keyOf(SOURCE, "item.tags.map { |tag| tag.touch }"), MAP],
      ]);
    });

    it("makes the calls written in it, the blocks inside it included, and leaves them on the method too", async () => {
      const db = await factsFor(SOURCE);
      const madeBy = (fn: string): string[] =>
        rows(db, "makesCall")
          .filter((row) => row[0] === fn)
          .map((row) => textAt(SOURCE, row[1] ?? ""));
      expect(madeBy(LATER)).toEqual(["notify(user)"]);
      expect(madeBy(EACH)).toEqual([
        "save(item)",
        "item.tags.map { |tag| tag.touch }",
        "item.tags",
        "tag.touch",
      ]);
      expect(madeBy(MAP)).toEqual(["tag.touch"]);
      expect(madeBy(METHOD)).toEqual(
        expect.arrayContaining(["notify(user)", "save(item)", "tag.touch"]),
      );
    });

    it("is a function outside every method, with nothing containing it", async () => {
      const source = "task :sync do\n  Sync.run\nend\n";
      const db = await factsFor(source);
      const block = keyOf(source, "do\n  Sync.run\nend");
      expect(rows(db, "func").map((row) => row[0])).toEqual([block]);
      expect(rows(db, "makesCall")).toEqual([
        [block, keyOf(source, "Sync.run")],
      ]);
      expect(db.size("containsFn")).toBe(0);
    });
  });

  it("says a lambda written as an argument runs inline, and one assigned to a name does not", async () => {
    const source = [
      "def load",
      "  handler = ->(x) { x }",
      "  jobs.later(-> { notify })",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    expect(rows(db, "inlineFn")).toEqual([[keyOf(source, "-> { notify }")]]);
    expect(rows(db, "containsFn").map((row) => row[1])).toEqual([
      keyOf(source, "->(x) { x }"),
      keyOf(source, "-> { notify }"),
    ]);
  });

  it("binds nothing when an assignment writes to something other than a name", async () => {
    const db = await factsFor("config[key] = value\n");
    expect(db.size("binds")).toBe(0);
  });

  it("says a literal is written out in the source", async () => {
    const db = await factsFor('name = "orders"\n');
    expect(db.size("writtenValue")).toBe(1);
  });

  it("claims no implicit return for a method whose body ends in a return", async () => {
    const db = await factsFor("def handler\n  return other\nend\n");
    expect(db.size("returnsValue")).toBe(1);
  });
  it("skips a hash entry that is not a pair", async () => {
    const db = await factsFor("merged = { **defaults }\n");
    expect(db.size("objectValue")).toBe(1);
    expect(db.size("holdsProperty")).toBe(0);
  });
  it("makes a class an object containing its methods", async () => {
    const db = await factsFor("class Loader\n  def load\n  end\nend\n");
    const [cls] = rows(db, "objectValue");
    const [method] = rows(db, "func");
    expect(rows(db, "holdsProperty")).toEqual([
      [cls?.[0], "load", method?.[0]],
    ]);
  });

  it("makes a module an object containing its singleton methods", async () => {
    const db = await factsFor("module Helpers\n  def self.fetch\n  end\nend\n");
    const [mod] = rows(db, "objectValue");
    const [method] = rows(db, "func");
    expect(rows(db, "holdsProperty")).toEqual([
      [mod?.[0], ".fetch", method?.[0]],
    ]);
  });

  it("gives a nested module its own object, held by its enclosing one under its name", async () => {
    const db = await factsFor(
      "module A\n  module B\n    def self.fetch\n    end\n  end\nend\n",
    );
    const objects = rows(db, "objectValue").map((row) => row[0]);
    expect(objects).toHaveLength(2);
    const [method] = rows(db, "func");
    expect(rows(db, "holdsProperty")).toEqual([
      [objects[1], ".fetch", method?.[0]],
      [objects[0], "B", objects[1]],
    ]);
  });

  it("records a module_function method for a read off the module and off an instance", async () => {
    const db = await factsFor(
      "module Helpers\n  module_function\n\n  def fetch\n  end\nend\n",
    );
    const [mod] = rows(db, "objectValue");
    const [method] = rows(db, "func");
    expect(rows(db, "holdsProperty")).toEqual([
      [mod?.[0], "fetch", method?.[0]],
      [mod?.[0], ".fetch", method?.[0]],
    ]);
  });

  it("records every method `extend self` offers on the module under both names", async () => {
    const db = await factsFor(
      "module Helpers\n  extend self\n\n  def fetch\n  end\nend\n",
    );
    const [mod] = rows(db, "objectValue");
    const [method] = rows(db, "func");
    expect(rows(db, "holdsProperty")).toEqual([
      [mod?.[0], "fetch", method?.[0]],
      [mod?.[0], ".fetch", method?.[0]],
    ]);
  });

  it("keeps two classes' methods of one name apart", async () => {
    const db = await factsFor(
      "class First\n  def load\n  end\nend\n\nclass Second\n  def load\n  end\nend\n",
    );
    expect(rows(db, "binds").map((row) => row[0])).toEqual([
      "#First",
      "#Second",
    ]);
  });

  it("keeps a class constant under its name", async () => {
    const source = "class Loader\n  REGISTRY = built\nend\n";
    const db = await factsFor(source);
    expect(rows(db, "holdsProperty")[0]?.slice(1)).toEqual([
      "REGISTRY",
      keyOf(source, "built"),
    ]);
  });

  it("reads a call with a receiver off the receiver rather than off the file", async () => {
    const source = "loader.load(key)\n";
    const db = await factsFor(source);
    const [callee] = rows(db, "call").map((row) => row[1]);
    expect(rows(db, "readsProperty")).toEqual([
      [callee, keyOf(source, "loader"), "load"],
    ]);
  });

  it("reads a name written with no receiver off the method's own receiver", async () => {
    const source = "class Loader\n  def load\n    conn.get\n  end\nend\n";
    const db = await factsFor(source);
    const cls = rows(db, "objectValue")[0]?.[0];
    const receiver = `${keyOf(source, "def load\n    conn.get\n  end")}#self`;
    expect(rows(db, "readsProperty")).toContainEqual([
      "#conn",
      receiver,
      "conn",
    ]);
    expect(rows(db, "instanceOf")).toContainEqual([receiver, cls]);
  });

  it("takes a method's memoised connection as what the method comes back with", async () => {
    const source = [
      "class Loader",
      "  def conn",
      "    @conn ||= Faraday.new(url: BASE)",
      "  end",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const cls = rows(db, "objectValue")[0]?.[0];
    const built = keyOf(source, "Faraday.new(url: BASE)");
    const conn = keyOf(
      source,
      "def conn\n    @conn ||= Faraday.new(url: BASE)\n  end",
    );
    expect(rows(db, "returnsValue")).toEqual([[conn, built]]);
    expect(rows(db, "holdsProperty")).toContainEqual([cls, "conn", conn]);
    expect(rows(db, "storesProperty")).toContainEqual([
      conn,
      "@conn",
      built,
      "receiver",
    ]);
  });

  it("says which class a class is written as extending", async () => {
    const db = await factsFor("class Order < ApplicationRecord\nend\n");
    const [cls] = rows(db, "objectValue");
    expect(rows(db, "extendsNamed")).toEqual([[cls?.[0], "ApplicationRecord"]]);
    expect(rows(db, "extends")).toEqual([[cls?.[0], "#ApplicationRecord"]]);
  });

  it("says nothing about a class written with no superclass", async () => {
    const db = await factsFor("class Order\nend\n");
    expect(db.size("extendsNamed")).toBe(0);
  });

  it("puts a module the class includes in the extends ancestry", async () => {
    const db = await factsFor("class Order\n  include Payable\nend\n");
    const [cls] = rows(db, "objectValue");
    expect(rows(db, "extends")).toEqual([[cls?.[0], "#Payable"]]);
  });

  it("records a module the class prepends apart from one it includes", async () => {
    const db = await factsFor("class Order\n  prepend Auditing\nend\n");
    const [cls] = rows(db, "objectValue");
    expect(rows(db, "prepends")).toEqual([[cls?.[0], "#Auditing"]]);
    expect(db.size("extends")).toBe(0);
  });

  it("leaves a mixin out of extendsNamed, which is for a library base alone", async () => {
    const db = await factsFor(
      "class Order < ApplicationRecord\n  include Payable\nend\n",
    );
    expect(rows(db, "extendsNamed").map((row) => row[1])).toEqual([
      "ApplicationRecord",
    ]);
  });

  it("reads a scope resolution mixin under the whole name it is written as", async () => {
    const source = "class Account\n  include Account::Associations\nend\n";
    const db = await factsFor(source);
    const [cls] = rows(db, "objectValue");
    expect(rows(db, "extends")).toEqual([
      [cls?.[0], keyOf(source, "Account::Associations")],
    ]);
  });

  it("orders include A, B in front of B, with the superclass last", async () => {
    const db = await factsFor(
      [
        "class Order < ApplicationRecord",
        "  prepend Auditing",
        "  include A, B",
        "  include C",
        "end",
        "",
      ].join("\n"),
    );
    expect(rows(db, "extends").map((row) => row[1])).toEqual([
      "#C",
      "#A",
      "#B",
      "#ApplicationRecord",
    ]);
    expect(rows(db, "prepends").map((row) => row[1])).toEqual(["#Auditing"]);
  });

  it("reads a method an included do block declares as the module's own", async () => {
    const db = await factsFor(
      [
        "module Payable",
        "  included do",
        "    def pay",
        "      charge",
        "    end",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const [mod] = rows(db, "objectValue");
    const [func] = rows(db, "func");
    expect(rows(db, "holdsProperty")).toEqual([[mod?.[0], "pay", func?.[0]]]);
  });

  it("reads a method a with_options block declares as the class's own", async () => {
    const db = await factsFor(
      [
        "class Order",
        "  with_options dependent: :destroy do",
        "    def pay",
        "      charge",
        "    end",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const [cls] = rows(db, "objectValue");
    const [func] = rows(db, "func");
    expect(rows(db, "holdsProperty")).toEqual([[cls?.[0], "pay", func?.[0]]]);
  });

  it("reads through a with_options block nested in an included do block", async () => {
    const db = await factsFor(
      [
        "module Account::Associations",
        "  included do",
        "    with_options dependent: :destroy do",
        "      def statuses",
        "        relation",
        "      end",
        "    end",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const [mod] = rows(db, "objectValue");
    const [func] = rows(db, "func");
    expect(rows(db, "holdsProperty")).toEqual([
      [mod?.[0], "statuses", func?.[0]],
    ]);
  });

  it("leaves an included do block in a class alone, since nothing includes a class", async () => {
    const db = await factsFor(
      "class Order\n  included do\n    def pay\n    end\n  end\nend\n",
    );
    expect(db.size("holdsProperty")).toBe(0);
  });

  it("reads a method an included do block declares as the class's own when the block is inside concerning, which makes a concern", async () => {
    const db = await factsFor(
      [
        "class Order",
        "  concerning :Billing do",
        "    included do",
        "      def pay",
        "        charge",
        "      end",
        "    end",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const [cls] = rows(db, "objectValue");
    const [func] = rows(db, "func");
    expect(rows(db, "holdsProperty")).toEqual([[cls?.[0], "pay", func?.[0]]]);
  });

  it("says which expression a dynamic definition takes its name from, and what the loop around it gives each variable", async () => {
    const block = "do |key, at|\n    define_method(key) { at }\n  end";
    const source = [
      "class Subject",
      `  KEYS.each_with_index ${block}`,
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const [cls] = rows(db, "objectValue");

    const at = source.indexOf("define_method(") + "define_method(".length;
    expect(rows(db, "definesMethodFrom")).toEqual([
      [cls?.[0], `:${at}-${at + "key".length}`],
    ]);
    const blockKey = keyOf(source, block);
    expect(rows(db, "elementOf")).toEqual([[`${blockKey}#key`, "#KEYS"]]);
    expect(rows(db, "positionOf")).toEqual([
      [`${blockKey}#at`, `${blockKey}#key`],
    ]);
  });

  it("gives the variable of a map block one element of a literal array", async () => {
    const source = "%i[width height].map { |key| key }\n";
    const db = await factsFor(source);
    const blockKey = keyOf(source, "{ |key| key }");
    expect(rows(db, "elementOf")).toEqual([
      [`${blockKey}#key`, keyOf(source, "%i[width height]")],
    ]);
    // The block's return reads the variable on the key elementOf gives it.
    expect(rows(db, "returnsValue")).toEqual([[blockKey, `${blockKey}#key`]]);
    expect(db.size("positionOf")).toBe(0);
  });

  it("builds every element of a map or collect from the block it is written with or handed", async () => {
    const block = "{ |row| { name: row } }";
    const handed = "method(:to_row)";
    const source = [
      `ROWS.map ${block}`,
      `ROWS.collect(&${handed})`,
      "ROWS.each { |row| row }",
      "map { |row| row }",
      "ROWS.map",
      "",
    ].join("\n");
    const db = await factsFor(source);
    expect(
      rows(db, "eachElement").map(([built, from]) => [
        textAt(source, built ?? ""),
        textAt(source, from ?? ""),
      ]),
    ).toEqual([
      [`ROWS.map ${block}`, block],
      [`ROWS.collect(&${handed})`, handed],
    ]);
  });

  it("puts a value under an interpolated key as computed, rather than under the string's text", async () => {
    const db = await factsFor(
      'row = { "#{key}_x" => value, "plain" => other }\n',
    );
    expect(rows(db, "holdsProperty").map((row) => row[1])).toEqual(["plain"]);
    expect(db.size("holdsUnderKey")).toBe(1);
  });

  it("states the expression that computes a key at the position of its entry", async () => {
    const source = 'ROW = { **BASE, KEY => x, e: x, "#{KEY}_x" => 1 }\n';
    const db = await factsFor(source);
    const object = keyOf(source, '{ **BASE, KEY => x, e: x, "#{KEY}_x" => 1 }');
    expect(rows(db, "computedKeyAt")).toEqual([
      [object, "1", "#KEY"],
      [object, "3", keyOf(source, '"#{KEY}_x"')],
    ]);
  });

  it("says nothing about the variables of a loop block that takes no variable", async () => {
    const db = await factsFor(
      [
        "class Subject",
        "  KEYS.each do",
        "    define_method(:width) { 1 }",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    expect(db.size("definesMethodFrom")).toBe(1);
    expect(db.size("elementOf")).toBe(0);
    expect(db.size("elementPartOf")).toBe(0);
  });

  it("gives each variable of a block that takes the element apart its part, up to a splat", async () => {
    const pair = "{ |name, value| name }";
    const destructured = "{ |(name, value)| name }";
    const counted = "{ |(name, value), at| at }";
    const splat = "{ |first, *rest, last| first }";
    const source = [
      `PAIRS.each ${pair}`,
      `PAIRS.map ${destructured}`,
      `PAIRS.each_with_index ${counted}`,
      `PAIRS.each ${splat}`,
      "",
    ].join("\n");
    const db = await factsFor(source);
    const parts = (block: string, names: string[]): string[][] =>
      names.map((name, position) => [
        `${keyOf(source, block)}#${name}`,
        "#PAIRS",
        String(position),
      ]);
    expect(rows(db, "elementPartOf")).toEqual([
      ...parts(pair, ["name", "value"]),
      ...parts(destructured, ["name", "value"]),
      ...parts(counted, ["name", "value"]),
      ...parts(splat, ["first"]),
    ]);
    expect(rows(db, "positionOf")).toEqual([
      [`${keyOf(source, counted)}#at`, `${keyOf(source, counted)}#name`],
    ]);
    expect(db.size("elementOf")).toBe(0);
  });

  it("states each entry of an array and a hash in order, with a spread as the collection it unpacks", async () => {
    const source = [
      "first = 1",
      "rest = []",
      "items = [first, *rest]",
      "options = { a: first, # the rest go after",
      "  **rest }",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const array = keyOf(source, "[first, *rest]");
    const hash = keyOf(source, "{ a: first, # the rest go after\n  **rest }");
    expect(rows(db, "writtenEntryAt")).toEqual([
      [array, "0", "#first", "value"],
      [array, "1", "#rest", "spread"],
      [hash, "0", "#first", "value"],
      [hash, "1", "#rest", "spread"],
    ]);
  });

  it("states the text and the holes of an interpolated string and symbol in order", async () => {
    const source = [
      "id = 1",
      'path = "/users/#{id}/posts"',
      'setter = :"#{id}="',
      'plain = "/users"',
      "",
    ].join("\n");
    const db = await factsFor(source);
    const path = keyOf(source, '"/users/#{id}/posts"');
    const setter = keyOf(source, ':"#{id}="');
    expect(rows(db, "partAt")).toEqual([
      [path, "0", "/users/"],
      [path, "2", "/posts"],
      [setter, "1", "="],
    ]);
    expect(rows(db, "holeAt")).toEqual([
      [path, "1", "#id"],
      [setter, "0", "#id"],
    ]);
  });

  it("states each string written next to another as a hole of the whole", async () => {
    const source = 'id = 1\npath = "/users/" "#{id}"\n';
    const db = await factsFor(source);
    const joined = keyOf(source, '"/users/" "#{id}"');
    const second = keyOf(source, '"#{id}"');
    expect(rows(db, "holeAt")).toEqual([
      [joined, "0", keyOf(source, '"/users/"')],
      [joined, "1", second],
      [second, "0", "#id"],
    ]);
    expect(db.size("partAt")).toBe(0);
  });

  it("leaves every block alone when no pack declares one", async () => {
    const db = await factsFor(
      "module Payable\n  included do\n    def pay\n    end\n  end\nend\n",
      new Map(),
    );
    expect(db.size("holdsProperty")).toBe(0);
  });

  it("keys a local under the method that writes it, so two methods keep two names", async () => {
    const db = await factsFor(
      [
        "class C",
        "  def one",
        "    query ||= A.new",
        "  end",
        "",
        "  def two",
        "    query ||= B.new",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    const [first, second] = rows(db, "func").map((row) => row[0]);
    expect(
      rows(db, "binds")
        .map((row) => row[0])
        .filter((key) => key?.endsWith("#query")),
    ).toEqual([`${first}#query`, `${second}#query`]);
  });

  it("keeps a method's local out of what the file exports", async () => {
    const db = await factsFor("def act\n  query = build\nend\n");
    expect(rows(db, "exportsAs").map((row) => row[1])).toEqual(["act"]);
  });

  it("settles a name written as nil and then built under an if on the thing it builds", async () => {
    const source = [
      "def act",
      "  x = nil",
      "  x = Foo.new if flag",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "endsHolding")).toEqual([
      [`${funcKey}#x`, keyOf(source, "Foo.new")],
    ]);
  });

  it("settles two writes that are both statements of the body on the last one", async () => {
    const source = [
      "def act",
      "  q = Entity.all",
      "  q = Other.all",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "endsHolding")).toEqual([
      [`${funcKey}#q`, keyOf(source, "Other.all")],
    ]);
  });

  it("settles a name narrowed by a call on itself on the write the call started from", async () => {
    const source = [
      "def act",
      "  q = Entity.all",
      "  q = q.where(a: 1)",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "endsHolding")).toEqual([
      [`${funcKey}#q`, keyOf(source, "Entity.all")],
    ]);
  });

  it("counts a narrowing write through an attribute reader, which Ruby writes as a call too", async () => {
    const source = [
      "def act",
      "  q = Entity.all",
      "  q = q.list",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "endsHolding")).toEqual([
      [`${funcKey}#q`, keyOf(source, "Entity.all")],
    ]);
  });

  it("settles nothing when the second of two writes is under an if", async () => {
    const db = await factsFor(
      [
        "def act",
        "  q = Entity.all",
        "  q = Other.all if flag",
        "end",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(db.size("endsHolding")).toBe(0);
    expect(rows(db, "binds").map((row) => row[0])).not.toContain(
      `${funcKey}#q`,
    );
  });

  it("names each write to a name the writes leave undecided", async () => {
    const source = [
      "def act",
      "  q = Entity.all",
      "  q = Other.all if flag",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "mayHold")).toEqual([
      [`${funcKey}#q`, keyOf(source, "Entity.all")],
      [`${funcKey}#q`, keyOf(source, "Other.all")],
    ]);
  });

  it("says every write to such a name states a value", async () => {
    const db = await factsFor(
      [
        "def act",
        "  q = Entity.all",
        "  q = Other.all if flag",
        "end",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "writesAllStated")).toEqual([[`${funcKey}#q`]]);
  });

  it("says nothing about reading all of them when one write states no value", async () => {
    const db = await factsFor(
      [
        "def act",
        "  for q in rows",
        "    q = Other.all if flag",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    expect(db.size("mayHold")).toBeGreaterThan(0);
    expect(db.size("writesAllStated")).toBe(0);
  });

  it("says a read of a parameter a branch writes again has either value", async () => {
    const source = [
      "def act(thing)",
      "  thing = Entity.all if flag",
      "  thing",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];
    const [[, join] = []] = rowsOf(db, "binds", lastKeyOf(source, "thing"));
    expect(rowsOf(db, "mayHold", join).map((row) => row[1])).toEqual([
      `${funcKey}#thing`,
      keyOf(source, "Entity.all"),
    ]);
    expect(rowsOf(db, "writesAllStated", join)).toHaveLength(1);
    // Callers pass the parameter's own key a value, so no write goes on it.
    expect(rowsOf(db, "mayHold", `${funcKey}#thing`)).toEqual([]);
  });

  it("leaves a narrowing write out of the values a name may hold", async () => {
    const source = [
      "def act",
      "  q = Entity.all",
      "  q = Other.all if flag",
      "  q = q.where(a: 1) if flag",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const act = keyOf(source, source.trimEnd());
    expect(rowsOf(db, "mayHold", `${act}#q`).map((row) => row[1])).toEqual([
      keyOf(source, "Entity.all"),
      keyOf(source, "Other.all"),
    ]);
  });

  it("says a for-loop target is written with no value of its own", async () => {
    const db = await factsFor("for row in rows\n  row\nend\n");
    expect(rows(db, "writesUnstated")).toEqual([["#row"]]);
  });

  it("says a block parameter is written with no value of its own", async () => {
    const source = "def act\n  rows.each { |row| row }\nend\n";
    const db = await factsFor(source);
    const block = source.indexOf("{ |row| row }");
    expect(rows(db, "writesUnstated")).toEqual([
      [`:${block}-${block + "{ |row| row }".length}#row`],
    ]);
  });

  it("leaves a method parameter out, because paramNamed already says what it is", async () => {
    const db = await factsFor("def act(scope)\n  scope\nend\n");
    expect(db.size("writesUnstated")).toBe(0);
    expect(db.size("mayHold")).toBe(0);
  });

  it("settles nothing when a statement reads the name before the last write", async () => {
    const db = await factsFor(
      ["q = Entity.all", "log(q)", "q = Other.all", ""].join("\n"),
    );
    expect(db.size("endsHolding")).toBe(0);
    const shorthand = await factsFor(
      ["q = Entity.all", "log(q:)", "q = Other.all", ""].join("\n"),
    );
    expect(shorthand.size("endsHolding")).toBe(0);
  });

  it("reads a value through the parentheses it is written in", async () => {
    const source = "q = (Entity.all)\n";
    const db = await factsFor(source);
    expect(rows(db, "binds")).toContainEqual([
      "#q",
      keyOf(source, "Entity.all"),
    ]);
  });

  it("binds `self` to the method's receiver, which is one of the class", async () => {
    const source = "class Entity\n  def filter\n    self\n  end\nend\n";
    const db = await factsFor(source);
    const classKey = rows(db, "objectValue")[0]?.[0];
    const receiver = `${keyOf(source, "def filter\n    self\n  end")}#self`;
    expect(rows(db, "binds")).toContainEqual([keyOf(source, "self"), receiver]);
    expect(rows(db, "instanceOf")).toContainEqual([receiver, classKey]);
  });

  it("keeps the class as the receiver inside a `def self.` method", async () => {
    const source = "class Entity\n  def self.filter\n    self\n  end\nend\n";
    const db = await factsFor(source);
    const classKey = rows(db, "objectValue")[0]?.[0];
    const filter = keyOf(source, "def self.filter\n    self\n  end");
    const receiver = `${filter}#self`;
    expect(rows(db, "binds")).toContainEqual([
      lastKeyOf(source, "self"),
      receiver,
    ]);
    expect(rows(db, "binds")).toContainEqual([receiver, classKey]);
    expect(rows(db, "selfReceiver")).toEqual([[filter, receiver, "class"]]);
    expect(rows(db, "instanceOf")).toEqual([]);
  });

  it("gives a def inside `class << self` its facts, with the class as its receiver", async () => {
    const source = [
      "class Entity",
      "  class << self",
      "    def filter",
      "      @cache ||= self",
      "    end",
      "  end",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const classKey = rows(db, "objectValue")[0]?.[0];
    const filter = keyOf(source, "def filter\n      @cache ||= self\n    end");
    const self = lastKeyOf(source, "self");
    expect(rows(db, "func")).toEqual([[filter]]);
    expect(rows(db, "holdsProperty")).toContainEqual([
      classKey,
      ".filter",
      filter,
    ]);
    expect(rows(db, "binds")).toContainEqual([self, `${filter}#self`]);
    expect(rows(db, "binds")).toContainEqual([`${filter}#self`, classKey]);
    expect(rows(db, "storesProperty")).toContainEqual([
      filter,
      "@cache",
      self,
      "receiver",
    ]);
    expect(rows(db, "instanceOf")).toEqual([]);
  });

  it.each(["private", "protected", "public", "module_function"])(
    "gives a def passed to `%s` its facts and records it on the module",
    async (modifier) => {
      const source = `module Loader\n  ${modifier} def load\n    1\n  end\nend\n`;
      const db = await factsFor(source);
      const moduleKey = rows(db, "objectValue")[0]?.[0];
      const load = keyOf(source, "def load\n    1\n  end");
      expect(rows(db, "func")).toEqual([[load]]);
      expect(rows(db, "holdsProperty")).toContainEqual([
        moduleKey,
        "load",
        load,
      ]);
      expect(rows(db, "returnsValue")).toEqual([[load, keyOf(source, "1")]]);
    },
  );

  it("gives a class method passed to `private_class_method` the class as its receiver", async () => {
    const source =
      "class Entity\n  private_class_method def self.build\n    self\n  end\nend\n";
    const db = await factsFor(source);
    const classKey = rows(db, "objectValue")[0]?.[0];
    const build = keyOf(source, "def self.build\n    self\n  end");
    expect(rows(db, "holdsProperty")).toContainEqual([
      classKey,
      ".build",
      build,
    ]);
    expect(rows(db, "binds")).toContainEqual([
      lastKeyOf(source, "self"),
      `${build}#self`,
    ]);
    expect(rows(db, "binds")).toContainEqual([`${build}#self`, classKey]);
    expect(rows(db, "instanceOf")).toEqual([]);
  });

  it("records a class method and an instance method of one name under two names", async () => {
    const source = [
      "class Request",
      '  def self.http_client = "class"',
      '  def http_client = "instance"',
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const classKey = rows(db, "objectValue")[0]?.[0];
    expect(rows(db, "holdsProperty")).toEqual([
      [
        classKey,
        ".http_client",
        keyOf(source, 'def self.http_client = "class"'),
      ],
      [classKey, "http_client", keyOf(source, 'def http_client = "instance"')],
    ]);
  });

  it("spells a call by whether it runs on the class or on an instance", async () => {
    const source = [
      "class Request",
      "  def self.shared",
      "    fetch",
      "  end",
      "",
      "  def perform",
      "    store",
      "  end",
      "",
      "  validate do",
      "    check",
      "  end",
      "end",
      "",
      "Request.shared",
      "Request.new.perform",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const spelledAs = (name: string): string[] =>
      rows(db, "readsProperty")
        .map((row) => row[2] ?? "")
        .filter((spelled) => spelled.replace(/^\./, "") === name);
    expect(spelledAs("fetch")).toEqual([".fetch"]);
    expect(spelledAs("store")).toEqual(["store"]);
    expect(spelledAs("check")).toEqual(["check", ".check"]);
    expect(spelledAs("shared")).toEqual([".shared"]);
    expect(spelledAs("perform")).toEqual(["perform"]);
    expect(spelledAs("new")).toEqual(["new"]);
  });

  it("reads an instance variable as a property of the method's receiver", async () => {
    const source = "class C\n  def go\n    @thing\n  end\nend\n";
    const db = await factsFor(source);
    const classKey = rows(db, "objectValue")[0]?.[0];
    const receiver = `${keyOf(source, "def go\n    @thing\n  end")}#self`;
    expect(rows(db, "readsProperty")).toContainEqual([
      keyOf(source, "@thing"),
      receiver,
      "@thing",
    ]);
    expect(rows(db, "instanceOf")).toContainEqual([receiver, classKey]);
  });

  it("says which method wrote an instance variable, and what it wrote", async () => {
    const source = "class C\n  def set\n    @thing = Entity.all\n  end\nend\n";
    const db = await factsFor(source);
    const funcKey = rows(db, "func")[0]?.[0];
    expect(rows(db, "storesProperty")).toEqual([
      [funcKey, "@thing", keyOf(source, "Entity.all"), "receiver"],
    ]);
  });

  it("says which method runs when one of the class is made", async () => {
    const source =
      "class C\n  def initialize\n    @thing = Entity.all\n  end\nend\n";
    const db = await factsFor(source);
    const classKey = rows(db, "objectValue")[0]?.[0];
    const funcKey = rows(db, "func")[0]?.[0];
    expect(rows(db, "initializes")).toEqual([[classKey, funcKey]]);
  });

  it("settles two writes in one body on the last of them", async () => {
    const source = [
      "class C",
      "  def set",
      "    @thing = First.all",
      "    @thing = Second.all",
      "  end",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    expect(placedStores(db).map((row) => row[2])).toEqual([
      keyOf(source, "Second.all"),
    ]);
  });

  it("does not read the name an assignment writes to as a property", async () => {
    const source = "class C\n  def set\n    @thing = Entity.all\n  end\nend\n";
    const db = await factsFor(source);
    expect(rows(db, "readsProperty").map((row) => row[2])).not.toContain(
      "@thing",
    );
  });

  it("names both values when two methods write an instance variable differently", async () => {
    const source = [
      "class C",
      "  def one",
      "    @thing = First.all",
      "  end",
      "  def two",
      "    @thing = Second.all",
      "  end",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    expect(
      rows(db, "storesProperty")
        .filter((row) => row[1] === "@thing")
        .map((row) => row[2]),
    ).toEqual([keyOf(source, "First.all"), keyOf(source, "Second.all")]);
  });

  it("leaves out a write that narrows an instance variable with a call on itself", async () => {
    const source = [
      "class C",
      "  def one",
      "    @thing = First.all",
      "  end",
      "  def two",
      "    @thing = @thing.where(a: 1)",
      "  end",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    expect(
      placedStores(db)
        .filter((row) => row[1] === "@thing")
        .map((row) => row[2]),
    ).toEqual([keyOf(source, "First.all")]);
  });

  it("says nothing about what `@count += 1` writes, since that value is written nowhere", async () => {
    const source = "class C\n  def go\n    @count += 1\n  end\nend\n";
    const db = await factsFor(source);
    expect(
      rows(db, "storesProperty").filter((row) => row[1] === "@count"),
    ).toEqual([]);
  });

  it("writes what `@thing ||= build` puts there, which runs as a whole value", async () => {
    const source = "class C\n  def go\n    @thing ||= Entity.all\n  end\nend\n";
    const db = await factsFor(source);
    expect(
      rows(db, "storesProperty")
        .filter((row) => row[1] === "@thing")
        .map((row) => row[2]),
    ).toEqual([keyOf(source, "Entity.all")]);
  });

  it("states both writes when a branch decides which one ran", async () => {
    const source = [
      "class C",
      "  def set",
      "    if flag",
      "      @thing = First.all",
      "    else",
      "      @thing = Second.all",
      "    end",
      "  end",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    expect(rows(db, "storesProperty").map((row) => row[2])).toEqual([
      keyOf(source, "First.all"),
      keyOf(source, "Second.all"),
    ]);
  });

  it("puts a write a class body runs itself on the class", async () => {
    const source = [
      "class C",
      "  if flag",
      "    @thing = Entity.all",
      "  end",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const classKey = rows(db, "objectValue")[0]?.[0];
    expect(rows(db, "holdsProperty")).toEqual([
      [classKey, "@thing", keyOf(source, "Entity.all")],
    ]);
    expect(db.size("storesProperty")).toBe(0);
  });

  it("says nothing about an instance variable written outside any class", async () => {
    const db = await factsFor("@thing = Entity.all\n@thing\n");
    expect(placedStores(db)).toEqual([]);
    expect(db.size("holdsProperty")).toBe(0);
    expect(rows(db, "readsProperty").map((row) => row[2])).not.toContain(
      "@thing",
    );
  });

  it("settles nothing for a parameter the body writes again", async () => {
    const db = await factsFor("def act(scope)\n  scope = Entity.all\nend\n");
    expect(db.size("endsHolding")).toBe(0);
    expect(rows(db, "binds").map((row) => row[0])).toEqual(["#act"]);
  });

  it("keys a block parameter under the block rather than the file", async () => {
    const source = "rows.each do |row|\n  found = row\nend\n";
    const db = await factsFor(source);
    const block = keyOf(source, "do |row|\n  found = row\nend");
    expect(rows(db, "binds")).toContainEqual(["#found", `${block}#row`]);
  });

  it("reads the whole right side of an ||= as the value it writes", async () => {
    const source = "x ||= Foo.new\n";
    const db = await factsFor(source);
    expect(rows(db, "binds")).toEqual([["#x", keyOf(source, "Foo.new")]]);
  });

  it("settles nothing for a name only a += writes again", async () => {
    const db = await factsFor("count = 0\ncount += 1\n");
    expect(db.size("endsHolding")).toBe(0);
    expect(rowsOf(db, "binds", "#count")).toEqual([]);
  });

  it("binds nothing for a name a multiple assignment writes", async () => {
    const db = await factsFor("a, b = pair\n");
    expect(db.size("binds")).toBe(0);
  });

  it("records nothing for an operator assignment whose left side is not a plain name", async () => {
    const db = await factsFor("obj.count += 1\n");
    expect(db.size("binds")).toBe(0);
    expect(db.size("endsHolding")).toBe(0);
  });

  it("writes a for loop's variable with no value, and keeps it usable after the loop", async () => {
    const source = [
      "def act",
      "  for i in list",
      "  end",
      "  return i",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "returnsValue")).toContainEqual([funcKey, `${funcKey}#i`]);
    expect(rows(db, "binds").map((row) => row[0])).not.toContain(
      `${funcKey}#i`,
    );
  });

  it("does not resolve a block parameter's name to the block when read outside the block, in the method body", async () => {
    const source = [
      "def act",
      "  list.each do |item|",
      "  end",
      "  return item",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    expect(rows(db, "returnsValue").map((row) => row[1])).toContain(
      lastKeyOf(source, "item"),
    );
  });

  it("does not resolve a block parameter's name to the block when read outside any block, at the top of a file", async () => {
    const source = ["list.each do |item|", "end", "other = item", ""].join(
      "\n",
    );
    const db = await factsFor(source);
    expect(rows(db, "binds")).toContainEqual([
      "#other",
      lastKeyOf(source, "item"),
    ]);
  });

  it("does not mistake a method call for a read of a same-named local", async () => {
    const source = [
      "def act",
      "  where = Foo.new",
      "  query.where(x)",
      "  where = Bar.new",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "endsHolding")).toEqual([
      [`${funcKey}#where`, keyOf(source, "Bar.new")],
    ]);
  });

  it("says which calls are outside every method body", async () => {
    const source = [
      "class Api",
      "  def items",
      "    make",
      "  end",
      "  def refresh",
      "    warm { nested }",
      "  end",
      "  def self.build",
      "    built",
      "  end",
      "end",
      "",
      "def plain",
      "  plain_call",
      "end",
      "",
      "started = top",
      "",
    ].join("\n");
    const db = await factsFor(source);

    expect(
      rows(db, "callOutsideMethod")
        .map((row) => textAt(source, row[0] as string))
        .sort(),
    ).toEqual(["built", "plain_call", "top"]);
  });

  it("states a call written as a statement of a class body, which runs as the class loads", async () => {
    const source = [
      "module Billing",
      "  class Engine < ::Rails::Engine",
      "    isolate_namespace Billing",
      "    has_many :items, dependent: :destroy",
      "    private",
      "  end",
      "  module Ledger",
      "    included do",
      "      before_action :check",
      "    end",
      "  end",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const callees = new Map(
      rows(db, "call").map((row) => [textAt(source, row[0] as string), row[1]]),
    );
    expect(callees.get("isolate_namespace Billing")).toBe("#isolate_namespace");
    expect(callees.get("private")).toBe("#private");
    expect(callees.get("before_action :check")).toBe("#before_action");
    expect(
      callees.get("included do\n      before_action :check\n    end"),
    ).toBe("#included");
    expect(
      rows(db, "callArg")
        .filter((row) =>
          textAt(source, row[0] as string).startsWith("has_many"),
        )
        .map((row) => [row[1], textAt(source, row[2] as string)]),
    ).toEqual([["0", ":items"]]);
    expect(
      rows(db, "callKeywordArg")
        .filter((row) =>
          textAt(source, row[0] as string).startsWith("has_many"),
        )
        .map((row) => [row[1], textAt(source, row[2] as string)]),
    ).toEqual([["dependent", ":destroy"]]);
    expect(
      rows(db, "callOutsideMethod")
        .map((row) => textAt(source, row[0] as string))
        .sort(),
    ).toEqual([
      "before_action :check",
      "has_many :items, dependent: :destroy",
      "included do\n      before_action :check\n    end",
      "isolate_namespace Billing",
      "private",
    ]);
  });

  it("states the reads of an assignment a class body runs, whatever it assigns to", async () => {
    const source = [
      "class Application",
      '  config.force_ssl = ENV["FORCE_SSL"]',
      '  local = ENV["LOCAL"]',
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    expect(
      rows(db, "readsEntry").map((row) => [
        textAt(source, row[0] as string),
        row[2],
      ]),
    ).toEqual([
      ['ENV["FORCE_SSL"]', "FORCE_SSL"],
      ['ENV["LOCAL"]', "LOCAL"],
    ]);
    expect(
      rows(db, "call").map((row) => textAt(source, row[0] as string)),
    ).toContain("config.force_ssl");
  });

  it("states what an assignment of a class body gives, as it does for one in a method", async () => {
    const source = [
      "class Worker",
      "  config.url = primary_url",
      "  LIMITS[:url] = backup_url",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    expect(
      rows(db, "storesProperty").map((row) => [row[1], row[2], row[3]]),
    ).toEqual([["url", keyOf(source, "primary_url"), "unplaced"]]);
    expect(rows(db, "holdsUnderKey").map((row) => row[1])).toEqual([
      keyOf(source, "backup_url"),
    ]);
  });

  it("states what a method's parameter defaults read, and leaves their calls off the method's own", async () => {
    const source = [
      "class Client",
      '  def initialize(token: ENV["TOKEN"], host = ENV.fetch("HOST", "h"))',
      "  end",
      "",
      "  def connect(url = ENV[key], at: Time.now)",
      "    open(url)",
      "  end",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const texts = (relation: string) =>
      rows(db, relation).map((row) => textAt(source, row[0] as string));
    expect(
      rows(db, "readsEntry").map((row) => [
        textAt(source, row[0] as string),
        row[2],
      ]),
    ).toEqual([['ENV["TOKEN"]', "TOKEN"]]);
    expect(texts("readsKeyed")).toEqual(["ENV[key]"]);
    expect(texts("call")).toEqual(
      expect.arrayContaining(['ENV.fetch("HOST", "h")', "Time.now"]),
    );
    expect(
      rows(db, "makesCall").map((row) => textAt(source, row[1] as string)),
    ).toEqual(["open(url)"]);
  });

  it("states a method a class body defines under a condition as one of the class's", async () => {
    const source = [
      "class SessionController",
      "  if !production?",
      "    def become",
      '      ENV["ALLOW"]',
      "    end",
      "  end",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const method = keyOf(source, 'def become\n      ENV["ALLOW"]\n    end');
    expect(rows(db, "func")).toContainEqual([method]);
    expect(
      rows(db, "holdsProperty").filter((row) => row[1] === "become"),
    ).toEqual([[keyOf(source, source.trimEnd()), "become", method]]);
    expect(
      rows(db, "readsEntry").map((row) => textAt(source, row[0] as string)),
    ).toEqual(['ENV["ALLOW"]']);
  });

  it("states the body of a method a block no pack declares defines, and leaves it off the class", async () => {
    const source = [
      "module Throttled",
      "  included do",
      "    def throttle_key",
      '      ENV["THROTTLE_PREFIX"]',
      "    end",
      "  end",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source, new Map());
    const method = keyOf(
      source,
      'def throttle_key\n      ENV["THROTTLE_PREFIX"]\n    end',
    );
    expect(rows(db, "func")).toContainEqual([method]);
    expect(db.size("holdsProperty")).toBe(0);
    expect(
      rows(db, "readsEntry").map((row) => textAt(source, row[0] as string)),
    ).toEqual(['ENV["THROTTLE_PREFIX"]']);
  });

  it("states what a body-block call is passed, and only which calls its block writes", async () => {
    const source = [
      "class Admin",
      "  with_options if: :admin? do",
      "    before_action :check",
      "  end",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const options = keyOf(
      source,
      "with_options if: :admin? do\n    before_action :check\n  end",
    );
    expect(rows(db, "callKeywordArg")).toContainEqual([
      options,
      "if",
      keyOf(source, ":admin?"),
    ]);
    expect(rows(db, "writtenValue")).toContainEqual([keyOf(source, ":admin?")]);
    const block = keyOf(source, "do\n    before_action :check\n  end");
    expect(rows(db, "callBlock")).toEqual([[options, block]]);
    expect(rows(db, "bodyCallAt")).toContainEqual([
      block,
      "0",
      keyOf(source, "before_action :check"),
    ]);
    expect(rows(db, "func")).not.toContainEqual([block]);
  });

  it("says which calls run their block in place: a declared body block, a loop and class_eval, and not a callback or a module-only block in a class", async () => {
    const source = [
      "module Auditing",
      "  included do",
      "    %i[a].each { |name| track name }",
      "    class_eval do",
      "      audit(:all)",
      "    end",
      "    after_commit do",
      "      notify(:all)",
      "    end",
      "  end",
      "  with_options if: :admin? do",
      "    log(:all)",
      "  end",
      "end",
      "",
      "class Order",
      "  included do",
      "    track(:all)",
      "  end",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    expect(
      rows(db, "runsBlockInPlace").map(
        ([call = ""]) => textAt(source, call).split(/[\s{]/)[0],
      ),
    ).toEqual(["included", "with_options", "%i[a].each", "class_eval"]);
  });

  it("states the container and the key of a read the source works out", async () => {
    const source = [
      "def read(settings, name)",
      "  settings[name]",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];

    expect(
      rows(db, "readsKeyed").map((row) => [
        textAt(source, row[0] as string),
        row[1],
        row[2],
      ]),
    ).toEqual([["settings[name]", `${funcKey}#settings`, `${funcKey}#name`]]);
  });

  it("states the same for a fetch, which is the other spelling", async () => {
    const source = [
      "def read(settings, name)",
      "  settings.fetch(name)",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];

    expect(
      rows(db, "readsKeyed").map((row) => [
        textAt(source, row[0] as string),
        row[1],
        row[2],
      ]),
    ).toEqual([
      ["settings.fetch(name)", `${funcKey}#settings`, `${funcKey}#name`],
    ]);
  });

  it("lets a subscript or a fetch take only a written entry, and a send any method", async () => {
    const source = [
      "def read(settings, name)",
      "  [settings[name], settings.fetch(name), settings.send(name)]",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const sites = (relation: string): string[] =>
      rows(db, relation).map((row) => textAt(source, row[0] as string));

    expect(sites("choosesWrittenEntry")).toEqual([
      "settings[name]",
      "settings.fetch(name)",
    ]);
    expect(sites("choosesEntry")).toEqual(["settings.send(name)"]);
  });

  it("states nothing for a key the source writes out", async () => {
    const db = await factsFor(
      'def read(settings)\n  [settings["name"], settings[0]]\nend\n',
    );
    expect(rows(db, "readsKeyed")).toEqual([]);
  });

  it("states nothing for an element the source writes to", async () => {
    const db = await factsFor(
      "def write(settings, name)\n  settings[name] = 1\nend\n",
    );
    expect(rows(db, "readsKeyed")).toEqual([]);
  });

  it("compares the two sides of a comparison, inside a block too, and not an append", async () => {
    const source =
      "def expensive(items)\n  DB[:items].where { price > 100 }\n  items << 1\nend\n";
    const db = await factsFor(source);
    const compared = rows(db, "compares");

    expect(compared).toHaveLength(1);
    expect(compared[0]?.[0]).toBe(keyOf(source, "price > 100"));
    expect(textAt(source, compared[0]?.[1] ?? "")).toBe("price");
    expect(compared[0]?.[2]).toBe(keyOf(source, "100"));
  });

  it("states an append as a call of << read off its left side, its right side the one argument, in no body's list", async () => {
    const source = 'def report(out)\n  out << "done"\nend\n';
    const db = await factsFor(source);
    const call = keyOf(source, 'out << "done"');
    const callees = rows(db, "call")
      .filter((row) => row[0] === call)
      .map((row) => row[1] ?? "");

    expect(callees.map((callee) => textAt(source, callee))).toEqual(["<<"]);
    expect(
      rows(db, "readsProperty")
        .filter((row) => row[0] === callees[0])
        .map((row) => row[2]),
    ).toEqual(["<<"]);
    expect(
      rows(db, "callArg")
        .filter((row) => row[0] === call)
        .map((row) => [row[1], textAt(source, row[2] ?? "")]),
    ).toEqual([["0", '"done"']]);
    expect(rows(db, "makesCall").map((row) => row[1])).not.toContain(call);
  });
});

describe("the calls a body writes as statements, and the pairs a call passes", () => {
  /** Each body's calls in order, as the first word of each call's text. */
  function placed(db: Database, source: string): Record<string, string[]> {
    const byOwner: Record<string, string[]> = {};
    const sorted = [...rows(db, "bodyCallAt")].sort(
      (a, b) => Number(a[1]) - Number(b[1]),
    );
    for (const [owner = "", , call = ""] of sorted) {
      const word = textAt(source, call).split(/[\s(]/)[0] ?? "";
      byOwner[owner] = [...(byOwner[owner] ?? []), word];
    }
    return byOwner;
  }

  it("places a block's calls in order through a conditional, and not a nested block's", async () => {
    const source =
      "draw do\n" +
      '  get "a"\n' +
      "  if dev?\n" +
      '    post "b"\n' +
      "  else\n" +
      '    put "c"\n' +
      "  end\n" +
      "  scope do\n" +
      '    delete "d"\n' +
      "  end\n" +
      "end\n";
    const db = await factsFor(source);
    expect(placed(db, source)).toEqual({
      "": ["draw"],
      [keyOf(source, source.slice(5, -1))]: ["get", "post", "put", "scope"],
      [keyOf(source, 'do\n    delete "d"\n  end')]: ["delete"],
    });
  });

  it("places a method's calls and a class body's calls", async () => {
    const source =
      "module Billing\n" +
      "  class Engine < ::Rails::Engine\n" +
      "    isolate_namespace Billing\n" +
      '    engine_name "billing"\n' +
      "    def setup\n" +
      "      helper :y\n" +
      "    end\n" +
      "  end\n" +
      "end\n";
    const db = await factsFor(source);
    const engine = keyOf(source, source.slice(17, -5));
    const setup = keyOf(source, "def setup\n      helper :y\n    end");
    expect(placed(db, source)).toEqual({
      [engine]: ["isolate_namespace", "engine_name"],
      [setup]: ["helper"],
    });
  });

  it("says which of a body's calls are written inside another statement: a modifier, an if, a begin and its ensure", async () => {
    const source = [
      "def run",
      "  prepare(:all)",
      '  skip "not yet" unless ready?',
      "  if slow?",
      '    skip "slow"',
      "    note(:slow)",
      "  end",
      "  begin",
      '    skip "flaky"',
      "  ensure",
      "    clean(:all)",
      "  end",
      "  finish(:all)",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const method = keyOf(source, source.trimEnd());
    expect(placed(db, source)).toEqual({
      [method]: ["prepare", "skip", "skip", "note", "skip", "clean", "finish"],
    });
    expect(
      rows(db, "nestedBodyCall").map(([call = ""]) => textAt(source, call)),
    ).toEqual([
      'skip "not yet"',
      'skip "slow"',
      "note(:slow)",
      'skip "flaky"',
      "clean(:all)",
    ]);
  });

  it("places a bare name Ruby runs as a method, and not a parameter, a local or a block variable read as a statement", async () => {
    const source = [
      "class Report",
      "  private",
      "  def run(items)",
      "    result = []",
      "    skip",
      "    pending if slow?",
      "    items",
      "    items.each do |item|",
      "      item",
      "      notify",
      "    end",
      "    result",
      "  end",
      "end",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const method = source.slice(
      source.indexOf("def run"),
      source.lastIndexOf("  end") + "  end".length,
    );
    const block = "do |item|\n      item\n      notify\n    end";
    expect(placed(db, source)).toEqual({
      [keyOf(source, source.trimEnd())]: ["private"],
      [keyOf(source, method)]: ["skip", "pending", "items.each"],
      [keyOf(source, block)]: ["notify"],
    });
    expect(
      rows(db, "nestedBodyCall").map(([call = ""]) => textAt(source, call)),
    ).toEqual(["pending"]);
    const called = new Set(rows(db, "call").map(([call]) => call));
    for (const bare of ["skip", "pending", "notify", "private"]) {
      expect(called).toContain(keyOf(source, bare));
    }
  });

  it("states a pair whose key is a string, a constant or a local, and keeps a string key as a keyword too", async () => {
    const source =
      'get "status" => "health#show", :constraints => {}\n' +
      'mount Sidekiq::Web => "/sidekiq"\n' +
      '%w[a].each { |name| get name => "letters#show" }\n';
    const db = await factsFor(source);
    const block = keyOf(source, '{ |name| get name => "letters#show" }');
    const pairs = rows(db, "callPairArg").map(([, key = "", value = ""]) => [
      key.includes("#") ? key : textAt(source, key),
      textAt(source, value),
    ]);
    expect(pairs).toEqual([
      ['"status"', '"health#show"'],
      ["Sidekiq::Web", '"/sidekiq"'],
      [`${block}#name`, '"letters#show"'],
    ]);
    expect(rows(db, "callKeywordArg").map((row) => row[1])).toEqual([
      "status",
      "constraints",
    ]);
  });

  it("states a pair's facts, which no rule of a Ruby run reads", () => {
    const read = new Set(
      RUBY_PROGRAM.rules.flatMap((rule) =>
        rule.body.map((literal) => literal.relation),
      ),
    );
    expect(read.has("callPairArg")).toBe(false);
  });
});

describe("a name that a match or a nested parameter writes", () => {
  it.each([
    { write: "row => { id: }" },
    { write: "row in [id, *]" },
    { write: "/(?<id>\\d+)/ =~ row" },
    { write: "case row\n  in { id: Integer => id } then 1\n  end" },
  ])("is a local with an unknown value, for $write", async ({ write }) => {
    const source = `def load(row)\n  ${write}\n  id\nend\n`;
    const db = await factsFor(source);
    const load = rows(db, "func")[0]?.[0];
    expect(rows(db, "returnsValue")).toEqual([[load, `${load}#id`]]);
    expect(rows(db, "writesUnstated")).toEqual([[`${load}#id`]]);
  });

  it("belongs to the block that takes its element apart", async () => {
    const source = "name = 1\nrows.each { |(name, kind), at| kind }\n";
    const db = await factsFor(source);
    const block = keyOf(source, "{ |(name, kind), at| kind }");
    expect(rows(db, "binds")).toContainEqual(["#name", keyOf(source, "1")]);
    expect(rows(db, "writesUnstated")).toEqual([
      [`${block}#name`],
      [`${block}#kind`],
      [`${block}#at`],
    ]);
  });
});

describe("a name an arrow lambda writes", () => {
  /** The writes to `found` in the scope around the lambda, and in the lambda itself. */
  async function writesToFound(lines: readonly string[]) {
    const source = `${lines.join("\n")}\n`;
    const db = await factsFor(source);
    const writes = ["binds", "endsHolding", "mayHold"]
      .flatMap((relation) => rows(db, relation))
      .filter(([key]) => key?.endsWith("#found"));
    const valuesWhere = (inLambda: boolean): string[] =>
      writes
        .filter(
          ([key]) =>
            /^:\d+/.test(key ?? "") &&
            textAt(source, key?.split("#")[0] ?? "").startsWith("->") ===
              inLambda,
        )
        .map(([, value]) => value ?? "");
    const atTop = writes
      .filter(([key]) => key === "#found")
      .map(([, value]) => value ?? "");
    const text = (value: string): string =>
      value.includes("#") ? value.replace(/^.*#/, "") : textAt(source, value);
    return {
      outside: [...atTop, ...valuesWhere(false)].map(text),
      inside: valuesWhere(true).map(text),
    };
  }

  it.each([
    { source: ["found = 1", "run = ->(row) { found = row }"] },
    { source: ["found = 1", "run = ->(row) { ->() { found = row } }"] },
    {
      source: ["def load", "  found = 1", "  ->(row) { found = row }", "end"],
    },
    {
      source: ["found = 1", "run = ->(row) { row.each { found = row } }"],
    },
  ])(
    "belongs to the scope around it when it was there before, in $source",
    async ({ source }) => {
      expect(await writesToFound(source)).toEqual({
        outside: ["1", "row"],
        inside: [],
      });
    },
  );

  it("belongs to the scope around it when a block in the lambda has a parameter of that name", async () => {
    const source =
      "found = 1\n->(row) { found = row; row.each { |found| found = nil } }\n";
    const written = rows(await factsFor(source), "mayHold")
      .filter(([key]) => key === "#found")
      .map(([, value]) => value?.replace(/^.*#/, ""));
    expect(written).toEqual([keyOf(source, "1"), "row"]);
  });

  it.each([
    { source: ["->(row) { found = row }"], outside: [] },
    { source: ["->(row) { found = row }", "found = 1"], outside: ["1"] },
    {
      source: ["rows.each { found = 1 }", "->(row) { found = row }"],
      outside: ["1"],
    },
    {
      source: [
        "found = 1",
        "class Loader",
        "  RUN = ->(row) { found = row }",
        "end",
      ],
      outside: ["1"],
    },
  ])(
    "belongs to the lambda when it starts there, in $source",
    async ({ source, outside }) => {
      expect(await writesToFound(source)).toEqual({
        outside,
        inside: ["row"],
      });
    },
  );
});

describe("an endless method", () => {
  it("states the library call its body is, as the body's one statement and its return", async () => {
    const source = 'class A\n  def fetch = Faraday.get("/a")\nend\n';
    const db = await factsFor(source);
    const fetch = keyOf(source, 'def fetch = Faraday.get("/a")');
    const call = keyOf(source, 'Faraday.get("/a")');
    expect(rows(db, "call").map((row) => row[0])).toContain(call);
    expect(rows(db, "callArg")).toContainEqual([
      call,
      "0",
      keyOf(source, '"/a"'),
    ]);
    expect(rows(db, "bodyCallAt")).toEqual([[fetch, "0", call]]);
    expect(rows(db, "returnsValue")).toContainEqual([fetch, call]);
  });

  it("states a call of the project's own method, which the rules settle on that method", async () => {
    const source =
      "class A\n  def total = add(2, 3)\n  def add(x, y) = x + y\nend\n";
    const db = await factsFor(source);
    const call = keyOf(source, "add(2, 3)");
    const [callee] = db
      .lookup("call", 0, `f.rb${call}`)
      .map((row) => String(row[1]));
    expect(callee).toBeDefined();
    resolveValues(db, [callee as string]);
    expect(settledFunction(db, callee as string)).toBe(
      `f.rb${keyOf(source, "def add(x, y) = x + y")}`,
    );
  });

  it("states the arguments its call passes, its parameters among them", async () => {
    const source = "def total(a, b) = Calculator.add(a, b, scale: 2)\n";
    const db = await factsFor(source);
    const total = keyOf(source, source.trimEnd());
    const call = keyOf(source, "Calculator.add(a, b, scale: 2)");
    expect(rows(db, "callArg").filter((row) => row[0] === call)).toEqual([
      [call, "0", `${total}#a`],
      [call, "1", `${total}#b`],
    ]);
    const scale = source.indexOf("2)");
    expect(rows(db, "callKeywordArg")).toContainEqual([
      call,
      "scale",
      `:${scale}-${scale + 1}`,
    ]);
  });
});
