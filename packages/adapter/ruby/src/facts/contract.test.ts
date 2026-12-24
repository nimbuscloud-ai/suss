import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";
import { type CaseFiles, checkFactContract } from "@suss/resolution";

import { parseRuby } from "../parser.js";
import { collectFileConstants, emitConstantBindings } from "./constants.js";
import { emitValueFacts } from "./values.js";

/** Ruby's own spelling of each case the contract states. */
const SOURCES: Record<string, CaseFiles> = {
  "two functions, one parameter name": {
    "f.rb": [
      "def outer(loader)",
      "end",
      "",
      "def inner(loader)",
      "end",
      "",
    ].join("\n"),
  },
  "a name read inside a function": {
    "f.rb": ["def handler(order)", "  return order", "end", ""].join("\n"),
  },
  "a function calling its parameter": {
    "f.rb": ["def guard(fn)", "  fn.call(1)", "end", ""].join("\n"),
  },
  "a name bound to a call": { "f.rb": "registry = build()\n" },
  "a written-out sequence": { "f.rb": "items = [first, second]\n" },
  "a module exporting a name": { "f.rb": "def build\nend\n" },
  "a class declaring a method": {
    "f.rb": "class Loader\n  def load\n  end\nend\n",
  },
  "a class constructed with an argument": {
    "f.rb": [
      "class Loader",
      "  def initialize(source)",
      "    @source = source",
      "  end",
      "end",
      "",
      "loader = Loader.new(source)",
      "",
    ].join("\n"),
  },
  "a name declared as a fallback": {
    "f.rb": "client = cached || build()\n",
  },
  "a property written through a name": {
    "f.rb": "class ReportJob\nend\n\njob = ReportJob.new\njob.retries = 3\n",
  },
  "a class extending another": {
    "f.rb": "class User\n  def save\n  end\nend\n\nclass Admin < User\nend\n",
  },
  "a value another file declares": {
    "source.rb": "class Order\nend\n",
    "f.rb": "value = Order\n",
  },
  "a table of functions called by a key worked out at run time": {
    "f.rb": [
      "TABLE = { created: ->(payload) { payload }, deleted: ->(payload) { payload } }",
      "",
      "def dispatch(kind, payload)",
      "  TABLE[kind].call(payload)",
      "end",
      "",
    ].join("\n"),
  },
  "a function written into a table under a computed key": {
    "f.rb": [
      "REGISTRY = {}",
      "",
      "def register(name, handler)",
      "  REGISTRY[name] = handler",
      "end",
      "",
    ].join("\n"),
  },
  "a list written with a spread": {
    "f.rb": "first = 1\nrest = []\nitems = [first, *rest]\n",
  },
  "an object written with a spread": {
    "f.rb": "first = 1\nrest = {}\noptions = { a: first, **rest }\n",
  },
  "a template string with a hole": {
    "f.rb": 'user_id = lookup()\npath = "/users/#{user_id}/posts"\n',
  },
  "a callback given each element of a list": {
    "f.rb": "def names(users)\n  users.map { |user| user }\nend\n",
  },
  "a callback given the parts of each element of a list": {
    "f.rb": "def names(pairs)\n  pairs.map { |name, kind| name }\nend\n",
  },
  "a callback given each position in a list": {
    "f.rb":
      "def positions(users)\n  users.each_with_index { |user, at| at }\nend\n",
  },
  "a call made on what another call returns": {
    "f.rb": "QUERY = build().where(first)\n",
  },
  "a function comparing its two parameters": {
    "f.rb": "def same(left, right)\n  left == right\nend\n",
  },
  "arguments taken as a list and passed on": {
    "f.rb":
      "def pull(first, *rest)\n  send_all(first, *rest)\n  rest[1]\nend\n",
  },
  "keyword arguments taken as a dictionary and passed on": {
    "f.rb":
      "def pull(**options)\n  send_all(**options)\n  options[:url]\nend\n",
  },
};

/**
 * Construction is the case Ruby does not key yet: `initialize` gets the
 * parameters, so an argument passed to `Loader.new(...)` lands nowhere.
 */
const KNOWN_GAPS: Record<string, string> = {
  "a class constructed with an argument":
    "the parameters are keyed on initialize rather than on the class",
};

describe("the Ruby adapter satisfies the fact contract", () => {
  it("keys every fact the way the rules expect", async () => {
    const failures = await checkFactContract(
      SOURCES,
      async (files) => {
        const db = new Database();
        const constants = [];
        for (const [name, source] of Object.entries(files)) {
          const tree = await parseRuby(source);
          emitValueFacts(db, name, tree.rootNode);
          constants.push(collectFileConstants(name, tree.rootNode));
        }
        emitConstantBindings(db, constants);
        return db;
      },
      { known: KNOWN_GAPS },
    );
    expect(failures).toEqual([]);
  });
});
