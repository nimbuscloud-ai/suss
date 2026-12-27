/**
 * The subscripts that run a class's own `[]`, asked from the method. The
 * search starts at the class and goes to every expression that may be it.
 * Asked from the subscript, the rules follow its receiver instead, so the
 * two have to agree about every subscript here.
 */

import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";
import { arrivalsAt } from "@suss/resolution";

import { rubyFactSource } from "../factSource.js";
import { parseRuby } from "../parser.js";
import { collectFileConstants, emitConstantBindings } from "./constants.js";
import { RUBY_PROGRAM } from "./resolve.js";
import { emitValueFacts, nodeId } from "./values.js";

import type { RbNode } from "../parser.js";

const FILE = "config.rb";

const CONFIG = [
  "class Config",
  "  def self.[](key)",
  "    key",
  "  end",
  "  def [](key)",
  "    key",
  "  end",
  "  def self.host",
  '    self["ON_SELF"]',
  "  end",
  "  def port",
  '    self.class["ON_ITS_CLASS"]',
  "  end",
  "end",
  "class Local < Config",
  "end",
  "module App",
  "  Settings = Config",
  "end",
];

const main = (...body: readonly string[]): string[] => [
  "class Main",
  "  def current",
  "    Config",
  "  end",
  "  def passed(from)",
  '    from["PASSED"]',
  "  end",
  "  def run",
  ...body.map((line) => `    ${line}`),
  "  end",
  "end",
];

/** Each subscript by its key, for the ones that run the method, from either side. */
async function subscriptsRunning(
  method: "def self.[]" | "def []",
  body: readonly string[],
) {
  const source = `${[...CONFIG, ...main(...body)].join("\n")}\n`;
  const { rootNode } = await parseRuby(source);
  const db = new Database();
  emitValueFacts(db, FILE, rootNode);
  emitConstantBindings(db, [collectFileConstants(FILE, rootNode)]);

  const keyByNode = new Map(
    rootNode
      .descendantsOfType(["method", "singleton_method", "element_reference"])
      .filter((node): node is RbNode => node !== null)
      .map((node) => [nodeId(FILE, node), node.text]),
  );
  const [fn = ""] =
    [...keyByNode].find(([, text]) => text.startsWith(`${method}(`)) ?? [];
  const written = (site: string): string =>
    /"(\w+)"\]$/.exec(keyByNode.get(site) ?? "")?.[1] ?? site;

  const { callers } = rubyFactSource(db);
  const found = callers?.callersOf([fn]).get(fn) ?? [];
  const sites = db.facts("subscript").map(([site]) => String(site));
  const arrivals = arrivalsAt(db, sites, RUBY_PROGRAM);
  return {
    fromMethod: found.map(({ call }) => written(call)).sort(),
    fromSubscript: sites
      .filter((site) => arrivals.get(site)?.functions.includes(fn))
      .map(written)
      .sort(),
    mayMissSome: callers?.mayHaveUnreadCallers(fn),
  };
}

const ON_THE_CLASS = [
  'Config["BY_NAME"]',
  '::Config["FROM_THE_TOP"]',
  'App::Settings["BY_ANOTHER_CONSTANT"]',
  'Local["ON_A_SUBCLASS"]',
  "config = Config",
  'config["IN_A_VARIABLE"]',
  "@config = Config",
  '@config["IN_A_FIELD"]',
  'current["GIVEN_BACK"]',
  "passed(Config)",
  '(ENV["CI"] ? Local : Config)["EITHER_ONE"]',
  "row = { HOST: 1 }",
  'row["IN_A_HASH"]',
  'Local.new["ON_AN_INSTANCE"]',
];

describe("a class's own subscript method", () => {
  it("is found at every subscript that the rules follow to the class", async () => {
    const { fromMethod, fromSubscript } = await subscriptsRunning(
      "def self.[]",
      ON_THE_CLASS,
    );

    expect(fromMethod).toEqual(fromSubscript);
    expect(fromMethod).toEqual(
      expect.arrayContaining(["BY_NAME", "IN_A_VARIABLE", "ON_A_SUBCLASS"]),
    );
    expect(fromMethod).not.toContain("IN_A_HASH");
    expect(fromMethod).not.toContain("ON_AN_INSTANCE");
  });

  it("may have more callers than the ones found, once the class is out of sight", async () => {
    const { fromMethod, mayMissSome } = await subscriptsRunning("def self.[]", [
      "Registry.add(Config)",
      'Registry.last["AFTER_A_LIBRARY"]',
      'Config["BY_NAME"]',
    ]);

    expect(fromMethod).toEqual(["BY_NAME", "ON_SELF"]);
    expect(mayMissSome).toBe(true);
  });
});

describe("the subscript method of an instance", () => {
  it("is found on an instance of a subclass too", async () => {
    const { fromMethod, fromSubscript, mayMissSome } = await subscriptsRunning(
      "def []",
      [
        'Config["ON_THE_CLASS"]',
        'Local.new["ON_AN_INSTANCE"]',
        'Config.new["ON_ITS_OWN"]',
      ],
    );

    expect(fromMethod).toEqual(["ON_AN_INSTANCE", "ON_ITS_OWN"]);
    expect(fromMethod).toEqual(fromSubscript);
    expect(mayMissSome).toBe(true);
  });
});
