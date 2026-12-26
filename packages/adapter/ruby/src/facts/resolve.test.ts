import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";
import { association, classBody } from "@suss/recognize";
import { addPackWords, askResolution } from "@suss/resolution";

import { bodyBlocksIn } from "../pack.js";
import { parseRuby } from "../parser.js";
import { RunFacts } from "../project.js";
import { collectFileConstants, emitConstantBindings } from "./constants.js";
import {
  constructionSites,
  RUBY_PROGRAM,
  RUBY_RULES,
  resolvedFunctions,
  resolveValues,
  writtenValueOf,
  writtenValueUnder,
} from "./resolve.js";
import { emitValueFacts } from "./values.js";

/** What the Rails pack says about a concern's own block. */
const CONCERN_BLOCKS = bodyBlocksIn([
  {
    name: "test",
    protocol: "http",
    discovery: [],
    bodyBlocks: [{ name: "included", moduleOnly: true }],
  },
]);

const ASSOCIATIONS = classBody({
  calls: {
    belongs_to: association({
      name: { at: 0 },
      target: { keyword: "class_name" },
    }),
    has_many: association({
      name: { at: 0 },
      target: { keyword: "class_name" },
      plural: true,
    }),
  },
});

async function factsFor(source: string) {
  const tree = await parseRuby(source);
  const db = new Database();
  emitValueFacts(db, "f.rb", tree.rootNode);
  return db;
}

describe("resolving a value across a Ruby file", () => {
  it("derives a call reached through a wrapper as written by the construction it returns", async () => {
    const db = await factsFor(
      [
        "class Client",
        "end",
        "",
        "def make_client",
        "  Client.new",
        "end",
        "",
        "make_client().send_request(1)",
      ].join("\n"),
    );

    const wrapperCall = db
      .facts("call")
      .find((row) => String(row[1]).endsWith("#make_client"));
    expect(wrapperCall, "the wrapper call was not recorded").toBeDefined();
    const newReads = new Set(
      db
        .facts("readsProperty")
        .filter((row) => String(row[2]) === "new")
        .map((row) => String(row[0])),
    );
    const construction = db
      .facts("call")
      .find((row) => newReads.has(String(row[1])));
    expect(construction, "the construction was not recorded").toBeDefined();

    resolveValues(db, [String(wrapperCall?.[0])]);
    const written = db
      .facts("wantedIsWrittenAs")
      .filter((row) => row[0] === wrapperCall?.[0])
      .map((row) => String(row[1]));
    expect(written).toContain(String(construction?.[0]));
    expect(written).not.toContain(String(db.facts("objectValue")[0]?.[0]));
  });

  it("settles a name bound to a wrapper call on the construction the wrapper returns", async () => {
    const db = await factsFor(
      [
        "def build_client",
        "  connect()",
        "end",
        "",
        "table = build_client()",
      ].join("\n"),
    );

    const construction = db
      .facts("call")
      .find((row) => String(row[1]).endsWith("#connect"));
    expect(construction, "the construction was not recorded").toBeDefined();

    const nameKey = "f.rb#table";
    resolveValues(db, [nameKey]);
    expect(writtenValueOf(db, nameKey)).toBe(String(construction?.[0]));
  });

  it("settles a call to a wrapper on the construction the wrapper returns", async () => {
    const db = await factsFor(
      [
        "def build_client",
        "  connect()",
        "end",
        "",
        "build_client().send_request(1)",
      ].join("\n"),
    );

    const wrapperCall = db
      .facts("call")
      .find((row) => String(row[1]).endsWith("#build_client"));
    expect(wrapperCall, "the wrapper call was not recorded").toBeDefined();
    const construction = db
      .facts("call")
      .find((row) => String(row[1]).endsWith("#connect"));
    expect(construction, "the construction was not recorded").toBeDefined();

    resolveValues(db, [String(wrapperCall?.[0])]);
    expect(writtenValueOf(db, String(wrapperCall?.[0]))).toBe(
      String(construction?.[0]),
    );
  });

  it("settles a method a subclass overrides on the subclass's own", async () => {
    const source = [
      "class Repository",
      "  def persist",
      '    "base"',
      "  end",
      "end",
      "",
      "class Accounts < Repository",
      "  def persist",
      '    "accounts"',
      "  end",
      "end",
      "",
      "accounts = Accounts.new",
      "accounts.persist",
    ].join("\n");
    const db = await factsFor(source);

    const read = String(
      db
        .facts("readsProperty")
        .find(
          (row) =>
            String(row[2]) === "persist" && !String(row[1]).endsWith("#self"),
        )?.[0],
    );
    const own = 'def persist\n    "accounts"\n  end';
    const start = source.indexOf(own);
    resolveValues(db, [read]);
    expect(resolvedFunctions(db, read)).toEqual([
      `f.rb:${start}-${start + own.length}`,
    ]);
  });

  it("settles a method a prepended module writes on the module's, which Ruby runs first", async () => {
    const source = [
      "module Auditing",
      "  def persist",
      '    "audited"',
      "  end",
      "end",
      "",
      "class Repository",
      "  def persist",
      '    "base"',
      "  end",
      "end",
      "",
      "class Accounts < Repository",
      "  prepend Auditing",
      "",
      "  def persist",
      '    "accounts"',
      "  end",
      "end",
      "",
      "accounts = Accounts.new",
      "accounts.persist",
    ].join("\n");
    const db = await factsFor(source);

    const read = String(
      db
        .facts("readsProperty")
        .find(
          (row) =>
            String(row[2]) === "persist" && !String(row[1]).endsWith("#self"),
        )?.[0],
    );
    const audited = 'def persist\n    "audited"\n  end';
    const start = source.indexOf(audited);
    resolveValues(db, [read]);
    expect(resolvedFunctions(db, read)).toEqual([
      `f.rb:${start}-${start + audited.length}`,
    ]);
  });

  it("keeps both methods for a receiver that can be the base or the subclass", async () => {
    const db = await factsFor(
      [
        "class Repository",
        "  def persist",
        '    "base"',
        "  end",
        "end",
        "",
        "class Accounts < Repository",
        "  def persist",
        '    "accounts"',
        "  end",
        "end",
        "",
        "def store(repository)",
        "  repository.persist",
        "end",
        "",
        "store(Accounts.new)",
        "store(Repository.new)",
      ].join("\n"),
    );

    const read = String(
      db
        .facts("readsProperty")
        .find(
          (row) =>
            String(row[2]) === "persist" && !String(row[1]).endsWith("#self"),
        )?.[0],
    );
    resolveValues(db, [read]);
    expect(resolvedFunctions(db, read)).toHaveLength(2);
  });

  it("asks about a key on its own", async () => {
    const db = await factsFor("value = 1\n");
    expect(writtenValueOf(db, "f.rb#value")).toBe("f.rb:8-9");
  });

  it("returns null for a name nothing writes", async () => {
    const db = await factsFor("value = 1\n");
    expect(writtenValueOf(db, "f.rb#other")).toBeNull();
  });

  it("settles a name written as a literal on that literal", async () => {
    const db = await factsFor("value = 1\n");
    const literal = db.facts("writtenValue")[0];
    expect(literal, "the literal was not recorded").toBeDefined();

    const nameKey = "f.rb#value";
    resolveValues(db, [nameKey]);
    expect(writtenValueOf(db, nameKey)).toBe(String(literal?.[0]));
  });

  it("settles a name written as nil and then as a construction behind a guard", async () => {
    const db = await factsFor(
      [
        "client = nil",
        "client = connect() if client.nil?",
        "client.send_request(1)",
      ].join("\n"),
    );

    const construction = db
      .facts("call")
      .find((row) => String(row[1]).endsWith("#connect"));
    expect(construction, "the construction was not recorded").toBeDefined();

    const nameKey = "f.rb#client";
    resolveValues(db, [nameKey]);
    expect(writtenValueOf(db, nameKey)).toBe(String(construction?.[0]));
  });

  it("settles a name written as a library builder's own call on that call", async () => {
    const db = await factsFor(
      ["conn = Faraday.new", 'conn.get("/items")', ""].join("\n"),
    );

    const construction = db
      .facts("readsProperty")
      .find((row) => String(row[2]) === "new")?.[0];
    expect(construction, "the construction was not recorded").toBeDefined();
    const built = db
      .facts("call")
      .find((row) => String(row[1]) === String(construction));

    expect(writtenValueOf(db, "f.rb#conn")).toBe(String(built?.[0]));
  });

  it("runs a bare name no local declares, so the value is what the method gives back", async () => {
    const db = await factsFor(
      [
        "def build_client",
        "  connect()",
        "end",
        "",
        "table = build_client",
      ].join("\n"),
    );

    const construction = db
      .facts("call")
      .find((row) => String(row[1]).endsWith("#connect"));
    expect(construction, "the construction was not recorded").toBeDefined();

    expect(writtenValueOf(db, "f.rb#table")).toBe(String(construction?.[0]));
  });

  it("keeps nil for a name written only as nil", async () => {
    const db = await factsFor("value = nil\n");
    const placeholder = db.facts("placeholderValue")[0];
    expect(placeholder, "the nil was not recorded").toBeDefined();

    const nameKey = "f.rb#value";
    resolveValues(db, [nameKey]);
    expect(writtenValueOf(db, nameKey)).toBe(String(placeholder?.[0]));
  });

  /** What the last `read` in the source is written as, as text. */
  async function lastReadIn(source: string, read: string) {
    const db = await factsFor(source);
    const start = source.lastIndexOf(read);
    const key = `f.rb:${start}-${start + read.length}`;
    resolveValues(db, [key]);
    const written = writtenValueOf(db, key);
    const place = written?.slice("f.rb:".length).split("-") ?? null;
    return place === null
      ? null
      : source.slice(Number(place[0]), Number(place[1]));
  }

  it("has no single value where a guard writes something it can't read", async () => {
    const source = [
      "def list(request)",
      '  path = "/orders"',
      "  path = request.path if request.path",
      "  get(path)",
      "end",
    ].join("\n");

    expect(await lastReadIn(source, "path")).toBeNull();
  });

  it("settles a name on the text a guard writes over nil", async () => {
    const source = [
      "def list(flag)",
      "  url = nil",
      '  url = "/orders" if flag',
      "  get(url)",
      "end",
    ].join("\n");

    expect(await lastReadIn(source, "url")).toBe('"/orders"');
  });

  it("settles a field on the text a method writes over nil or over nothing", async () => {
    const withFirst = (...first: string[]): string =>
      [
        "class Orders",
        ...first,
        "  def open",
        '    @url = "/orders"',
        "  end",
        "",
        "  def list",
        "    get(@url)",
        "  end",
        "end",
      ].join("\n");

    const startsAsNil = ["  def initialize", "    @url = nil", "  end", ""];
    expect(await lastReadIn(withFirst(...startsAsNil), "@url")).toBe(
      '"/orders"',
    );
    expect(await lastReadIn(withFirst("  attr_reader :url", ""), "@url")).toBe(
      '"/orders"',
    );
  });

  it("has no single value where a block writes an outer name with its own parameter", async () => {
    const source = [
      "def list",
      '  path = "/outer"',
      '  ["/a"].each { |one| path = one }',
      "  get(path)",
      "end",
    ].join("\n");

    expect(await lastReadIn(source, "path")).toBeNull();
  });

  it("has no single value for a field that a method gives its own argument", async () => {
    const source = [
      "class Orders",
      "  def initialize",
      '    @url = "/orders"',
      "  end",
      "",
      "  def configure(url)",
      "    @url = url",
      "  end",
      "",
      "  def list",
      "    get(@url)",
      "  end",
      "end",
    ].join("\n");

    expect(await lastReadIn(source, "@url")).toBeNull();
  });
});

/** A whole run's facts, so a constant read reaches the class it refers to. */
async function runFactsFor(source: string) {
  const tree = await parseRuby(source);
  const db = new Database();
  emitValueFacts(db, "f.rb", tree.rootNode, CONCERN_BLOCKS);
  emitConstantBindings(db, [collectFileConstants("f.rb", tree.rootNode)]);
  return db;
}

/** Rails' own two-class ancestry, with the library base above both. */
const MODEL_SOURCE = [
  "class ApplicationRecord < ActiveRecord::Base",
  "end",
  "",
  "class Account < ApplicationRecord",
  "end",
  "",
].join("\n");

function objectsBehind(db: Database, key: string): string[] {
  resolveValues(db, [key]);
  return db
    .facts("wantedObjectOf")
    .filter((row) => String(row[0]) === key)
    .map((row) => String(row[1]));
}

/** The key of the class a constant read is bound to. */
function classBehind(db: Database, constantKey: string): string {
  const bound = db.facts("binds").find((row) => String(row[0]) === constantKey);
  return String(bound?.[1]);
}

/** What an ActiveRecord pack says each of these finders gives back. */
function addFinders(db: Database, ...methods: string[]): void {
  addPackWords(db, {
    givesBackOne: methods.map((method) => ({
      base: "ActiveRecord::Base",
      method,
    })),
  });
}

describe("a finder Ruby writes with no arguments", () => {
  it("steps a bare read of one to the class its ancestry reaches the base from", async () => {
    const db = await runFactsFor(`${MODEL_SOURCE}account = Account.first\n`);
    addFinders(db, "first");

    expect(objectsBehind(db, "f.rb#account")).toEqual([
      classBehind(db, "f.rb#Account"),
    ]);
  });

  it("says nothing when the pack declares no method of that name", async () => {
    const db = await runFactsFor(`${MODEL_SOURCE}account = Account.sample\n`);
    addFinders(db, "first");

    expect(objectsBehind(db, "f.rb#account")).toEqual([]);
  });
});

describe("a finder that a condition decides about", () => {
  /** The class behind `account`, or nothing. */
  const modelsBehind = async (...lines: string[]): Promise<string[]> => {
    const db = await runFactsFor(
      [...MODEL_SOURCE.split("\n"), ...lines, ""].join("\n"),
    );
    addFinders(db, "first", "find_by", "where");
    const account = classBehind(db, "f.rb#Account");
    return objectsBehind(db, "f.rb#account").map((key) =>
      key === account ? "Account" : key,
    );
  };

  it.each([
    ["an if after it", "account = (Account.first if ready)"],
    ["an unless after it", "account = (Account.first unless ready)"],
    ["a ternary with nil", "account = ready ? Account.first : nil"],
    [
      "an if with two arms",
      "account = if ready then Account.first else Account.find_by(id: 1) end",
    ],
    [
      "a case",
      "account = case kind when :a then Account.first when :b then nil end",
    ],
    ["an and", "account = ready && Account.first"],
  ])("steps to the class through %s", async (_what, line) => {
    expect(await modelsBehind(line)).toEqual(["Account"]);
  });

  it("steps to the class through a method that ends in one", async () => {
    expect(
      await modelsBehind(
        "def pending",
        "  id = session[:id]",
        "  Account.find_by(id: id) if id",
        "end",
        "account = pending",
      ),
    ).toEqual(["Account"]);
  });

  it("steps to the class through a query that each write narrows", async () => {
    expect(
      await modelsBehind(
        "query = Account.where(open: true)",
        "query = if mine then query.where(owner: me) else query.where(shared: true) end",
        "query = query.where(late: true) if late",
        "account = query.first",
      ),
    ).toEqual(["Account"]);
  });
});

/** The call whose callee is this property read, which is the whole `a.b` expression. */
function callOf(db: Database, callee: string): string {
  return String(db.facts("call").find((row) => String(row[1]) === callee)?.[0]);
}

describe("a method Ruby runs by reading it off a constant", () => {
  /** The list written out in the source, which is the object holding an element at position 0. */
  const listOf = (db: Database): string =>
    String(
      db.facts("holdsProperty").find((row) => String(row[1]) === "0")?.[0],
    );

  /** The `Settings.filters` call, which is what the evaluator asks about. */
  const readOf = (db: Database): string =>
    callOf(
      db,
      String(
        db
          .facts("readsProperty")
          .find((row) => String(row[1]).endsWith("#Settings"))?.[0],
      ),
    );

  it("is worth what the method gives back", async () => {
    const db = await runFactsFor(
      [
        "class Settings",
        "  def self.filters",
        "    %i[latest unread]",
        "  end",
        "end",
        "",
        "chosen = Settings.filters",
        "",
      ].join("\n"),
    );

    expect(writtenValueOf(db, readOf(db))).toBe(listOf(db));
  });

  it("reads the memoised spelling, frozen or not", async () => {
    const db = await runFactsFor(
      [
        "class Settings",
        "  def self.periods",
        "    @@periods ||= %i[daily weekly].freeze",
        "  end",
        "end",
        "",
        "chosen = Settings.periods",
        "",
      ].join("\n"),
    );

    expect(writtenValueOf(db, readOf(db))).toBe(listOf(db));
  });
});

/** The same run, with a pack's word on what an association declaration looks like. */
async function modelFactsFor(source: string) {
  const facts = new RunFacts(new Database(), [
    {
      name: "test",
      protocol: "http",
      discovery: [],
      bodyBlocks: [{ name: "included", moduleOnly: true }],
      classBodies: [ASSOCIATIONS],
    },
  ]);
  facts.addFile("f.rb", (await parseRuby(source)).rootNode);
  facts.finish();
  addFinders(facts.db, "find", "where", "first");
  return facts.db;
}

/** Mastodon's shape: a concern declares the association, a controller reads it off a finder's result. */
const ASSOCIATION_SOURCE = [
  "class ApplicationRecord < ActiveRecord::Base",
  "end",
  "",
  "class Status < ApplicationRecord",
  "end",
  "",
  "module Account::Associations",
  "  extend ActiveSupport::Concern",
  "",
  "  included do",
  "    has_many :statuses",
  "  end",
  "end",
  "",
  "class Account < ApplicationRecord",
  "  include Account::Associations",
  "end",
  "",
  "class StatusesController",
  "  def show",
  "    @account = Account.find(1)",
  "    @status = @account.statuses.find(2)",
  "  end",
  "end",
  "",
].join("\n");

describe("a call on an association", () => {
  it("settles on the class the association reaches", async () => {
    const db = await modelFactsFor(ASSOCIATION_SOURCE);
    const status = classBehind(db, "f.rb#Status");
    const statuses = callOf(
      db,
      String(
        db
          .facts("readsProperty")
          .find((row) => String(row[2]) === "statuses")?.[0],
      ),
    );
    const find = callOf(
      db,
      String(
        db
          .facts("readsProperty")
          .find(
            (row) => String(row[1]) === statuses && String(row[2]) === "find",
          )?.[0],
      ),
    );

    expect(objectsBehind(db, statuses)).toEqual([status]);
    expect(objectsBehind(db, find)).toEqual([status]);
  });
});

/** The shape a Rails concern takes: a method declared inside `included do`, mixed into a model. */
const CONCERN_SOURCE = [
  "module Payable",
  "  extend ActiveSupport::Concern",
  "",
  "  included do",
  "    def pay",
  "      charge",
  "    end",
  "  end",
  "end",
  "",
  "class Account",
  "  include Payable",
  "end",
  "",
].join("\n");

describe("a method a concern declares", () => {
  it("is reached by a read off an instance of the class that includes the concern", async () => {
    const db = await runFactsFor(`${CONCERN_SOURCE}Account.new.pay\n`);
    const [pay] = db.facts("func").map((row) => String(row[0]));
    const read = String(
      db.facts("readsProperty").find((row) => String(row[2]) === "pay")?.[0],
    );

    resolveValues(db, [read]);
    expect(
      db
        .facts("wantedComesTo")
        .filter((row) => String(row[0]) === read)
        .map((row) => String(row[1])),
    ).toContain(pay);
  });

  it("is one of the names the including class's ancestry declares", async () => {
    const db = await runFactsFor(CONCERN_SOURCE);
    const account = classBehind(db, "f.rb#Account");

    askResolution(db, [account], "wantedAncestry", RUBY_PROGRAM);
    expect(
      db.lookup("wantedDeclaredName", 0, account).map((row) => String(row[1])),
    ).toContain("pay");
  });
});

/** The key the facts give the text in the source, found where it first starts. */
function keyOfText(source: string, text: string): string {
  const start = source.indexOf(text);
  return `f.rb:${start}-${start + text.length}`;
}

/**
 * The key of the method name in the call `call` spells, which is the key
 * the facts give that call's callee. `call` is the whole written call,
 * `Request.http_client`, found where it first starts.
 */
function calleeIn(source: string, call: string): string {
  const name = call.slice(call.lastIndexOf(".") + 1);
  const start = source.indexOf(call) + call.length - name.length;
  return `f.rb:${start}-${start + name.length}`;
}

/** The functions the callee keyed `callee` resolves to. */
function resolvedRead(db: Database, callee: string): string[] {
  resolveValues(db, [callee]);
  return resolvedFunctions(db, callee);
}

describe("a class method and an instance method of one name", () => {
  const REQUEST = [
    "class Request",
    '  def self.http_client = "class"',
    '  def http_client = "instance"',
  ];
  const CLASS_METHOD = 'def self.http_client = "class"';
  const INSTANCE_METHOD = 'def http_client = "instance"';

  it("finds the class method for a read off the class", async () => {
    const source = [...REQUEST, "end", "", "Request.http_client", ""].join(
      "\n",
    );
    const db = await runFactsFor(source);
    expect(resolvedRead(db, calleeIn(source, "Request.http_client"))).toEqual([
      keyOfText(source, CLASS_METHOD),
    ]);
  });

  it("finds the class method for a read through a local the class was written to", async () => {
    const source = [
      ...REQUEST,
      "end",
      "",
      "def fetch",
      "  klass = Request",
      "  klass.http_client",
      "end",
      "",
    ].join("\n");
    const db = await runFactsFor(source);
    expect(resolvedRead(db, calleeIn(source, "klass.http_client"))).toEqual([
      keyOfText(source, CLASS_METHOD),
    ]);
  });

  it("finds the instance method for a read through a local an instance was written to", async () => {
    const source = [
      ...REQUEST,
      "end",
      "",
      "def fetch",
      "  request = Request.new",
      "  request.http_client",
      "end",
      "",
    ].join("\n");
    const db = await runFactsFor(source);
    expect(resolvedRead(db, calleeIn(source, "request.http_client"))).toEqual([
      keyOfText(source, INSTANCE_METHOD),
    ]);
  });

  it.each(["run.call(Request.new)", "run.(Request.new)"])(
    "finds the instance method in a lambda in a local, called as %s",
    async (call) => {
      const source = [
        ...REQUEST,
        "end",
        "",
        "def fetch",
        "  run = ->(request) { request.http_client }",
        `  ${call}`,
        "end",
        "",
      ].join("\n");
      const db = await runFactsFor(source);
      expect(resolvedRead(db, calleeIn(source, "request.http_client"))).toEqual(
        [keyOfText(source, INSTANCE_METHOD)],
      );
    },
  );

  it("finds the instance method for a read off an instance", async () => {
    const source = [...REQUEST, "end", "", "Request.new.http_client", ""].join(
      "\n",
    );
    const db = await runFactsFor(source);
    expect(
      resolvedRead(db, calleeIn(source, "Request.new.http_client")),
    ).toEqual([keyOfText(source, INSTANCE_METHOD)]);
  });

  // A call written as a bare name is keyed on the file and the name, so
  // each of these two cases has only the one call.
  it("finds the class method for a call on `self` in a class method", async () => {
    const source = [
      ...REQUEST,
      "",
      "  def self.shared",
      "    http_client",
      "  end",
      "end",
      "",
    ].join("\n");
    const db = await runFactsFor(source);
    expect(resolvedRead(db, "f.rb#http_client")).toEqual([
      keyOfText(source, CLASS_METHOD),
    ]);
  });

  it("finds the instance method for a call on `self` in an instance method", async () => {
    const source = [
      ...REQUEST,
      "",
      "  def perform",
      "    http_client",
      "  end",
      "end",
      "",
    ].join("\n");
    const db = await runFactsFor(source);
    expect(resolvedRead(db, "f.rb#http_client")).toEqual([
      keyOfText(source, INSTANCE_METHOD),
    ]);
  });

  it("finds each one on a subclass that inherits both", async () => {
    const source = [
      "class Base",
      '  def self.build = "class"',
      '  def build = "instance"',
      "end",
      "",
      "class Report < Base",
      "end",
      "",
      "Report.build",
      "Report.new.build",
      "",
    ].join("\n");
    const db = await runFactsFor(source);
    expect(resolvedRead(db, calleeIn(source, "Report.build"))).toEqual([
      keyOfText(source, 'def self.build = "class"'),
    ]);
    expect(resolvedRead(db, calleeIn(source, "Report.new.build"))).toEqual([
      keyOfText(source, 'def build = "instance"'),
    ]);
  });

  it("gives an instance the methods an included module writes, and the class none of them", async () => {
    const source = [
      "module Building",
      '  def build = "module"',
      "end",
      "",
      "class Report",
      "  include Building",
      '  def self.build = "class"',
      "end",
      "",
      "Report.build",
      "Report.new.build",
      "",
    ].join("\n");
    const db = await runFactsFor(source);
    expect(resolvedRead(db, calleeIn(source, "Report.build"))).toEqual([
      keyOfText(source, 'def self.build = "class"'),
    ]);
    expect(resolvedRead(db, calleeIn(source, "Report.new.build"))).toEqual([
      keyOfText(source, 'def build = "module"'),
    ]);
  });

  it("finds a method `module_function` offers off the module and off an instance", async () => {
    const source = [
      "module Formats",
      "  module_function",
      "",
      '  def wrap = "wrapped"',
      "end",
      "",
      "class Report",
      "  include Formats",
      "end",
      "",
      "Formats.wrap",
      "Report.new.wrap",
      "",
    ].join("\n");
    const db = await runFactsFor(source);
    const wrap = keyOfText(source, 'def wrap = "wrapped"');
    expect(resolvedRead(db, calleeIn(source, "Formats.wrap"))).toEqual([wrap]);
    expect(resolvedRead(db, calleeIn(source, "Report.new.wrap"))).toEqual([
      wrap,
    ]);
  });
});

describe("a method a base class calls on self", () => {
  const OVERRIDE = "def per_page(size) = size";
  const SERVER = ["class Server < Base", `  ${OVERRIDE}`, "end"];

  /** What the parameter of the last `def per_page(size)` in the source, the subclass's, is written as. */
  async function sizeInServer(
    lines: string[],
    override = OVERRIDE,
  ): Promise<string | null> {
    const source = lines.join("\n");
    const db = await runFactsFor(source);
    const start = source.lastIndexOf(override);
    const method = `f.rb:${start}-${start + override.length}`;
    const [param] = db.lookup("paramOf", 0, method).map((row) => row[2]);
    const written = writtenValueOf(db, String(param));
    if (written === null) {
      return null;
    }
    const [from, to] = written.slice(written.lastIndexOf(":") + 1).split("-");
    return source.slice(Number(from), Number(to));
  }

  it("passes what a call on self sends to a subclass's override", async () => {
    expect(
      await sizeInServer([
        "class Base",
        "  def index = self.per_page(10)",
        `  ${OVERRIDE}`,
        "end",
        ...SERVER,
      ]),
    ).toBe("10");
  });

  it("passes it for a call written as a bare name", async () => {
    expect(
      await sizeInServer([
        "class Base",
        "  def index = per_page(10)",
        `  ${OVERRIDE}`,
        "end",
        ...SERVER,
      ]),
    ).toBe("10");
  });

  it("passes it to the override of a method that only raises NotImplementedError", async () => {
    expect(
      await sizeInServer([
        "class Base",
        "  def index = self.per_page(10)",
        "",
        "  def per_page(size)",
        "    raise NotImplementedError, 'each server says how'",
        "  end",
        "end",
        ...SERVER,
      ]),
    ).toBe("10");
  });

  it("passes it to a subclass's override for a call on self in a class method", async () => {
    const override = "def self.per_page(size) = size";
    expect(
      await sizeInServer(
        [
          "class Base",
          "  def self.build = self.per_page(10)",
          "  def self.per_page(size) = raise(NotImplementedError)",
          "end",
          "class Server < Base",
          `  ${override}`,
          "end",
        ],
        override,
      ),
    ).toBe("10");
  });

  it("passes nothing to an override from a call on super", async () => {
    expect(
      await sizeInServer([
        "class Root",
        `  ${OVERRIDE}`,
        "end",
        "class Base < Root",
        "  def per_page(size) = super(10)",
        "end",
        ...SERVER,
      ]),
    ).toBeNull();
  });

  it("reads a value off self as the class's own member, whatever a subclass overrides", async () => {
    const source = [
      "class Base",
      "  def index = self.per_page",
      '  def per_page = "base"',
      "end",
      "class Server < Base",
      '  def per_page = "server"',
      "end",
    ].join("\n");
    const db = await runFactsFor(source);
    expect(resolvedRead(db, calleeIn(source, "self.per_page"))).toEqual([
      keyOfText(source, 'def per_page = "base"'),
    ]);
  });
});

describe("a name a class defines dynamically", () => {
  it("is one of the names its ancestry declares", async () => {
    const db = await runFactsFor(CONCERN_SOURCE);
    const payable = classBehind(db, "f.rb#Payable");
    const account = classBehind(db, "f.rb#Account");
    db.add("declaresName", [payable, "suspended?"]);

    askResolution(db, [account], "wantedAncestry", RUBY_PROGRAM);
    expect(
      db.lookup("wantedDeclaredName", 0, account).map((row) => String(row[1])),
    ).toContain("suspended?");
  });

  it("comes from loops that Ruby's own rules never read, since only the define_method reader reads elementOf yet", () => {
    const read = new Set(
      RUBY_RULES.flatMap((one) => one.body.map((literal) => literal.relation)),
    );
    expect(
      [
        "writtenEntryAt",
        "partAt",
        "holeAt",
        "elementOf",
        "elementPartOf",
        "positionOf",
      ].filter((relation) => read.has(relation)),
    ).toEqual([]);
  });
});

describe("reading a value under one construction", () => {
  const RESOURCE = [
    "class Resource",
    "  def initialize(base)",
    "    @base = base",
    "  end",
    "",
    "  def list",
    "    @base",
    "  end",
    "end",
  ];

  /** The ivar read in `list`, keyed the way the facts key it. */
  function readInList(db: Database): string {
    const row = db
      .facts("readsProperty")
      .find((one) => String(one[2]) === "@base");
    if (row === undefined) {
      throw new Error("the ivar read was not emitted");
    }
    return String(row[0]);
  }

  function classKeyOf(db: Database): string {
    const row = db.facts("objectValue")[0];
    if (row === undefined) {
      throw new Error("the class was not emitted");
    }
    return String(row[0]);
  }

  it("gives each construction its own literal", async () => {
    const db = await factsFor(
      [
        ...RESOURCE,
        'USERS = Resource.new("/users")',
        'ORDERS = Resource.new("/orders")',
      ].join("\n"),
    );
    const read = readInList(db);

    const written = constructionSites(db, classKeyOf(db))
      .map((site) => writtenValueUnder(db, read, site))
      .map((answer) => (answer === null ? "nothing" : answer));
    expect(written).toHaveLength(2);
    expect(new Set(written).size).toBe(2);
    expect(written).not.toContain("nothing");
  });

  it("gives nothing for an ivar the constructor writes twice", async () => {
    const db = await factsFor(
      [
        "class Resource",
        "  def initialize(flag)",
        "    if flag",
        '      @base = "/users"',
        "    else",
        '      @base = "/orders"',
        "    end",
        "  end",
        "",
        "  def list",
        "    @base",
        "  end",
        "end",
        "USERS = Resource.new(true)",
      ].join("\n"),
    );
    const read = readInList(db);

    const sites = constructionSites(db, classKeyOf(db));
    expect(sites).toHaveLength(1);
    expect(writtenValueUnder(db, read, sites[0] as string)).toBe(null);
  });

  it("does not find a construction for a class nothing builds", async () => {
    const db = await factsFor(RESOURCE.join("\n"));

    expect(constructionSites(db, classKeyOf(db))).toEqual([]);
  });
});
