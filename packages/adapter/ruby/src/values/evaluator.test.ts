import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";
import {
  environmentPartsOf,
  hole,
  literalOf,
  literalsOf,
  pathOf,
  sequence,
  unbounded,
} from "@suss/values";

import { bodyStatements, children, field } from "../ast.js";
import { rescueTakes } from "../caughtBy.js";
import {
  collectFileConstants,
  emitConstantBindings,
} from "../facts/constants.js";
import { emitValueFacts } from "../facts/values.js";
import { emitRequireFacts } from "../facts.js";
import { parseRuby } from "../parser.js";
import { settledConditionOf } from "../paths/settledConditions.js";
import { findRubyFiles } from "../project.js";
import {
  bindEvaluator,
  constructionSitesOf,
  evaluatedValue,
  forgetEvaluations,
  methodDefinitionsIn,
  parameterDefaults,
  possibleValueNodes,
  stringValueOf,
  writtenNodesOf,
} from "./evaluator.js";
import { rubyTruthiness } from "./truthiness.js";

import type { Value } from "@suss/values";
import type { RbNode } from "../parser.js";
import type { EvaluatedFile } from "./evaluator.js";

function nodeWithText(node: RbNode, text: string): RbNode | null {
  if (node.text === text) {
    return node;
  }
  for (const child of children(node)) {
    const found = nodeWithText(child, text);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/** The right side of the top-level `subject = ...` line. */
function subjectNodeIn(root: RbNode): RbNode {
  for (const statement of bodyStatements(root)) {
    if (
      statement.type === "assignment" &&
      field(statement, "left")?.text === "subject"
    ) {
      const right = field(statement, "right");
      if (right !== null) {
        return right;
      }
    }
  }
  throw new Error("no subject assignment");
}

/** The subject of a single file, followed through the engine's own scope walk. */
async function subjectOf(source: string): Promise<Value> {
  const tree = await parseRuby(source);
  return evaluatedValue(subjectNodeIn(tree.rootNode));
}

async function literal(source: string): Promise<string | null> {
  return literalOf(await subjectOf(source));
}

function literalsIn(value: Value): string[] {
  return [...(literalsOf(value, 9) ?? [])].sort();
}

/** Where a `rescue` or an `ensure` can be written, by what goes around the lines. */
const BODIES_WITH_CLAUSES: [string, (lines: string[]) => string[]][] = [
  [
    "a begin's",
    (lines) => ["  begin", ...lines.map((line) => `  ${line}`), "  end"],
  ],
  ["a method's own", (lines) => lines],
];

async function route(source: string): Promise<string | undefined> {
  return pathOf(await subjectOf(source));
}

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A project on disk with its facts built, the way the adapter builds them. */
async function projectValues(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "values-"));
  tempDirs.push(dir);
  for (const [name, source] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, source);
  }
  const db = new Database();
  const parsed: EvaluatedFile[] = [];
  const definitions = new Map<string, RbNode>();
  const constants = [];
  for (const file of findRubyFiles(dir)) {
    const tree = await parseRuby(fs.readFileSync(file, "utf8"));
    emitValueFacts(db, file, tree.rootNode);
    constants.push(collectFileConstants(file, tree.rootNode));
    for (const [key, method] of methodDefinitionsIn(file, tree.rootNode)) {
      definitions.set(key, method);
    }
    parsed.push({ file, root: tree.rootNode });
  }
  emitConstantBindings(db, constants);
  const known = new Set(parsed.map(({ file }) => file));
  for (const { file, root } of parsed) {
    emitRequireFacts(db, file, root, known);
  }
  bindEvaluator(db, { files: parsed, definitions }, [], (raise, classes) =>
    rescueTakes(raise, classes, db),
  );
  const subject = (name: string): Value => {
    const entry = parsed.find((candidate) => candidate.file.endsWith(name));
    if (entry === undefined) {
      throw new Error(`no file ${name}`);
    }
    return evaluatedValue(subjectNodeIn(entry.root), db);
  };
  return { db, subject, parsed };
}

/** The condition of the last `if` or `unless` in `def check`, and what it comes to on every run. */
async function settledCheck(files: Record<string, string>) {
  const { db, parsed } = await projectValues(files);
  const check = parsed
    .flatMap(({ root }) => root.descendantsOfType("method"))
    .find((method) => field(method, "name")?.text === "check");
  const condition = check
    ?.descendantsOfType(["if", "unless"])
    .map((test) => field(test, "condition"))
    .filter((read) => read !== null)
    .at(-1);
  if (condition === undefined || condition === null) {
    throw new Error("check has no if");
  }
  return settledConditionOf(condition, db);
}

const orders = (helper: string, guard = "!order") => ({
  "app/orders.rb": `
class Orders
  def check(id)
    order = load_order(id)
    if ${guard}
      nil
    end
  end

  private

${helper}
end
`,
});

describe("a condition read with the sound evaluator", () => {
  it("reads a hash a helper always returns as true", async () => {
    expect(
      await settledCheck(
        orders(`
  def load_order(id)
    row = Order.find_by(id: id)
    row ? { id: row.id } : {}
  end`),
      ),
    ).toMatchObject({ truth: false, every: "truthy" });
  });

  it("counts zero and an empty string as true", async () => {
    expect(
      await settledCheck(
        orders(
          `
  def load_order(id)
    0
  end`,
          "order",
        ),
      ),
    ).toMatchObject({ truth: true, every: "truthy" });
    expect(
      await settledCheck(
        orders(
          `
  def load_order(id)
    ""
  end`,
          "order",
        ),
      ),
    ).toMatchObject({ truth: true, every: "truthy" });
  });

  const unsettled = async (files: Record<string, string>) =>
    expect(await settledCheck(files)).toBeNull();

  it("leaves a helper that may return false or nil alone", async () => {
    await unsettled(
      orders(`
  def load_order(id)
    row = Order.find_by(id: id)
    row ? { id: row.id } : false
  end`),
    );
  });

  it.each([
    ["a case with no else", 'case id\n    when "a" then {}\n    end'],
    [
      "a when that returns before the case with no else ends",
      'case id\n    when "a"\n      return {}\n    end',
    ],
    [
      "a when with no body",
      'case id\n    when "a"\n    else\n      {}\n    end',
    ],
    [
      "a case with no else before a nil",
      'case id\n    when "a"\n      return {}\n    end\n    nil',
    ],
    [
      "a when a break leaves",
      'loop do\n      case id\n      when "a"\n        break if id\n        return {}\n      else\n        return {}\n      end\n    end\n    nil',
    ],
    [
      "a when a break leaves in a while",
      'while id\n      case id\n      when "a"\n        break if id\n        return {}\n      else\n        return {}\n      end\n    end\n    nil',
    ],
    [
      "a pattern case with no else",
      "case id\n    in { id: 1 }\n      {}\n    in { id: 2 }\n      nil\n    end",
    ],
    [
      "a pattern case that returns",
      "case id\n    in { id: 1 }\n      return nil\n    else\n      1\n    end\n    {}",
    ],
    [
      "a case assigned to a local",
      'row = case id\n    when "a" then {}\n    end\n    row',
    ],
  ])("leaves a helper with %s alone", async (_, body) => {
    await unsettled(
      orders(`
  def load_order(id)
    ${body}
  end`),
    );
  });

  it("leaves a method another class can override alone", async () => {
    await unsettled({
      ...orders(`
  def load_order(id)
    {}
  end`),
      "app/archived_orders.rb": `
class ArchivedOrders < Orders
  def load_order(id)
    nil
  end
end
`,
    });
  });

  it("leaves a method that returns from a block alone", async () => {
    await unsettled(
      orders(`
  def load_order(id)
    [nil].each { |row| return row }
    {}
  end`),
    );
  });

  it("leaves a method that ends on an assignment or a rescue alone", async () => {
    await unsettled(
      orders(`
  def load_order(id)
    found = {}
  end`),
    );
    await unsettled(
      orders(`
  def load_order(id)
    begin
      {}
    rescue StandardError
      nil
    end
  end`),
    );
  });

  it("leaves a local a block writes alone", async () => {
    await unsettled({
      "app/orders.rb": `
class Orders
  def check(ids)
    order = {}
    ids.each { |id| order = nil }
    if !order
      nil
    end
  end
end
`,
    });
  });

  it("leaves an instance variable alone", async () => {
    await unsettled({
      "app/orders.rb": `
class Orders
  def check
    @order = {}
    if !@order
      nil
    end
  end
end
`,
    });
  });

  it("leaves a call on another receiver alone", async () => {
    await unsettled(
      orders(`
  def load_order(id)
    Order.new
  end`),
    );
  });

  it("reads a call on self, a return inside an if, a default and a parenthesized test", async () => {
    expect(
      await settledCheck({
        "app/orders.rb": `
class Orders
  def check(id)
    order = self.load_order(id)
    if (!order)
      nil
    end
  end

  def load_order(id, fallback = nil)
    if id
      return { id: id }
    end
    { id: fallback }
  end
end
`,
      }),
    ).toMatchObject({ truth: false, every: "truthy" });
  });

  it("leaves a helper that returns two values or takes a block alone", async () => {
    await unsettled(
      orders(`
  def load_order(id)
    return {}, nil
  end`),
    );
    await unsettled({
      "app/orders.rb": `
class Orders
  def check(id, &blk)
    order = load_order(id, &blk)
    if !order
      nil
    end
  end

  def load_order(id, &blk)
    {}
  end
end
`,
    });
  });

  it("leaves a local every other way of binding it writes alone", async () => {
    const bound = [
      "order, other = {}, 1",
      "for order in [nil]\n    end",
      "case id\n    in [order]\n      nil\n    end",
      "case id\n    in {order:}\n      nil\n    end",
    ];
    for (const binding of bound) {
      await unsettled({
        "app/orders.rb": `
class Orders
  def check(id)
    ${binding}
    while id
      next
    end
    def helper; end
    if !order
      nil
    end
  end
end
`,
      });
    }
  });
});

describe("a local Ruby binds twice", () => {
  const unsettled = async (files: Record<string, string>) =>
    expect(await settledCheck(files)).toBeNull();

  it("leaves a local a for loop rebinds alone", async () => {
    expect(
      await settledCheck({
        "app/orders.rb": `
class Orders
  def check(rows)
    order = {}
    for order in rows
    end
    if !order
      nil
    end
  end
end
`,
      }),
    ).toBeNull();
  });

  it.each([
    "use(flag)",
    "flag && use(rows)",
    "kept = 1 if flag",
    'use("#{flag}")',
  ])("reads a local that %s does not write", async (written) => {
    expect(
      await settledCheck({
        "app/orders.rb": `
class Orders
  def check(flag, rows)
    found = {}
    ${written}
    unless found
      nil
    end
  end
end
`,
      }),
    ).toMatchObject({ truth: true, every: "truthy" });
  });

  describe.each([
    ["the right of an &&", "flag && (PLACE = VALUE)"],
    ["the left of an &&", "(PLACE = VALUE) && flag"],
    ["the right of an ||", "flag || (PLACE = VALUE)"],
    ["the right of an and", "flag and PLACE = VALUE"],
    ["the right of an or", "flag or PLACE = VALUE"],
    ["a statement with an if after it", "PLACE = VALUE if flag"],
    ["a statement with an unless after it", "PLACE = VALUE unless flag"],
    ["a statement with a while after it", "PLACE = VALUE while flag"],
    ["a statement with an until after it", "PLACE = VALUE until flag"],
    [
      "a statement with a rescue after it",
      "PLACE = rows.fetch(0) rescue VALUE",
    ],
    [
      "what a rescue after a statement gives",
      "rows.pop rescue (PLACE = VALUE)",
    ],
    ["an arm of a ternary", "flag ? (PLACE = VALUE) : 0"],
    ["the test of a ternary", "(PLACE = VALUE) ? 1 : 0"],
    ["a not", "!(PLACE = VALUE)"],
    ["a not in words", "not (PLACE = VALUE)"],
    ["a comparison", "(PLACE = VALUE) == rows"],
    ["an argument", "use((PLACE = VALUE))"],
    ["an argument with no parentheses", "use PLACE = VALUE"],
    ["a keyword argument", "use(a: (PLACE = VALUE))"],
    ["a spread argument", "use(*[(PLACE = VALUE)])"],
    ["a spread keyword argument", "use(**{ a: (PLACE = VALUE) })"],
    ["a block's argument", "use(&(PLACE = VALUE))"],
    ["a block", "rows.each { PLACE = VALUE }"],
    ["a do block", "rows.each do\n      PLACE = VALUE\n    end"],
    ["a block that runs once", "tap { PLACE = VALUE }"],
    ["a lambda", "-> { PLACE = VALUE }.call"],
    ["a proc", "proc { PLACE = VALUE }.call"],
    ["a string", '"#{PLACE = VALUE}"'],
    ["a symbol", ':"a#{PLACE = VALUE}"'],
    ["a regular expression", "/#{PLACE = VALUE}/"],
    ["a command", "`#{PLACE = VALUE}`"],
    ["a heredoc", "use(<<~TEXT)\n      #{PLACE = VALUE}\n    TEXT"],
    ["an array", "[(PLACE = VALUE)]"],
    ["a hash", "{ a: (PLACE = VALUE) }.to_a"],
    ["a hash's key", "use({ (PLACE = VALUE) => 1 })"],
    ["an index", "rows[(PLACE = VALUE)]"],
    ["a range", "use((PLACE = VALUE)..)"],
    ["a second assignment", "kept = PLACE = VALUE"],
    ["an index's assignment", "rows[0] = PLACE = VALUE"],
    ["an assignment of two", "kept, PLACE = 1, VALUE"],
    ["an assignment of a rest", "kept, *PLACE = rows"],
    ["an assignment's nested names", "kept, (PLACE, other) = rows"],
    ["an ||=", "flag && (PLACE ||= VALUE)"],
    ["an &&=", "flag && (PLACE &&= VALUE)"],
    ["an augmented assignment's value", "kept += (PLACE = VALUE)"],
    ["an if's head", "if (PLACE = VALUE)\n      use(rows)\n    end"],
    [
      "an elsif's head",
      "if flag\n      1\n    elsif (PLACE = VALUE)\n      2\n    end",
    ],
    ["an if's body", "if flag\n      PLACE = VALUE\n    end"],
    ["an unless's body", "unless flag\n      PLACE = VALUE\n    end"],
    ["a while's head", "while (PLACE = VALUE)\n      break\n    end"],
    ["a while's body", "while flag\n      PLACE = VALUE\n    end"],
    ["an until's head", "until (PLACE = VALUE)\n      break\n    end"],
    ["a begin with a while", "begin\n      PLACE = VALUE\n    end while flag"],
    ["a for's variable", "for PLACE in rows\n    end"],
    ["what a for goes over", "for row in [(PLACE = VALUE)]\n    end"],
    ["a case's head", "case (PLACE = VALUE)\n    when 1 then 2\n    end"],
    ["a when", "case flag\n    when (PLACE = VALUE) then 2\n    end"],
    ["a when's body", "case flag\n    when 1 then PLACE = VALUE\n    end"],
    [
      "an else",
      "case flag\n    when 1 then 2\n    else PLACE = VALUE\n    end",
    ],
    ["a guard", "case flag\n    in Integer if (PLACE = VALUE) then 2\n    end"],
    ["a return", "return (PLACE = VALUE) if flag"],
    ["a next", "rows.each { next (PLACE = VALUE) }"],
    ["a raise", "raise (PLACE = VALUE) if flag"],
    ["a yield", "yield (PLACE = VALUE)"],
    [
      "a rescue",
      "begin\n      use(rows)\n    rescue\n      PLACE = VALUE\n    end",
    ],
    [
      "a begin that rescues",
      "begin\n      PLACE = VALUE\n    rescue\n      0\n    end",
    ],
    ["a rescue's name", "begin\n      use(rows)\n    rescue => PLACE\n    end"],
    [
      "a rescue's class",
      "begin\n      use(rows)\n    rescue (PLACE = VALUE)\n      0\n    end",
    ],
    [
      "an else of a begin",
      "begin\n      use(rows)\n    rescue\n      0\n    else\n      PLACE = VALUE\n    end",
    ],
    [
      "a begin with a retry",
      "begin\n      use(rows)\n      PLACE = VALUE\n    rescue\n      retry\n    end",
    ],
    ["a defined?", "defined?(PLACE = VALUE)"],
    ["a safe call's argument", "rows&.push((PLACE = VALUE))"],
    ["a receiver", "(PLACE = VALUE).to_s"],
    ["a super's argument", "super((PLACE = VALUE))"],
  ])("written in %s", (_, write) => {
    const body = (place: string, value: string) =>
      write.replaceAll("PLACE", place).replaceAll("VALUE", value);

    const local = (start: string, value: string) => ({
      "app/orders.rb": `
class Orders
  def check(flag, rows)
    kept = 0
    ${start}
    ${body("found", value)}
    unless found
      nil
    end
  end
end
`,
    });

    it("is Ruby", async () => {
      const { parsed } = await projectValues(local("found = {}", "nil"));
      expect(parsed.map(({ root }) => root.hasError)).toEqual([false]);
    });

    it.each([
      ["starts as {}", "found = {}", "nil"],
      ["starts as nil", "found = nil", "{}"],
      ["has no other write", "rows.pop", "{}"],
      ["is also written by a parameter", "rows.each { |found| found }", "{}"],
    ])("leaves a local that %s alone", async (_, start, value) => {
      await unsettled(local(start, value));
    });

    it("leaves a local a helper gives back alone", async () => {
      await unsettled({
        "app/orders.rb": `
class Orders
  def check(flag, rows)
    order = load_order(flag, rows)
    unless order
      nil
    end
  end

  def load_order(flag, rows)
    kept = 0
    found = {}
    ${body("found", "nil")}
    found
  end
end
`,
      });
    });

    it("leaves a hash's entry alone", async () => {
      await unsettled({
        "app/orders.rb": `
class Orders
  def check(flag, rows)
    kept = 0
    box = { found: {} }
    ${body("box[:found]", "nil")}
    unless box[:found]
      nil
    end
  end
end
`,
      });
    });

    it("leaves an instance variable alone", async () => {
      await unsettled({
        "app/orders.rb": `
class Orders
  def check(flag, rows)
    kept = 0
    @found = {}
    ${body("@found", "nil")}
    unless @found
      nil
    end
  end
end
`,
      });
    });
  });

  it("leaves a method that ends on an append alone", async () => {
    await unsettled(
      orders(`
  def load_order(id)
    found = []
    found << id
  end`),
    );
  });

  it("gives back the whole list from a method that ends on a multiple assignment", async () => {
    const check = await settledCheck(
      orders(`
  def load_order(id)
    first, rest = nil, id
  end`),
    );
    expect(check).toMatchObject({
      every: "truthy",
      values: { type: "array" },
    });
  });

  it("leaves a call alone when Ruby binds its arguments another way", async () => {
    await unsettled({
      "app/orders.rb": `
class Orders
  def check(id)
    order = load_order(id: id)
    if order
      nil
    end
  end

  def load_order(found = nil)
    found
  end
end
`,
    });
    await unsettled({
      "app/orders.rb": `
class Orders
  def check(id)
    order = load_order(1)
    if order
      nil
    end
  end

  def load_order(found = nil, id)
    found
  end
end
`,
    });
    await unsettled({
      "app/orders.rb": `
class Orders
  def check(id)
    order = load_order(nil)
    if order
      nil
    end
  end

  def load_order(*ids)
    ids
  end
end
`,
    });
  });

  it("leaves a method whose ensure returns alone", async () => {
    expect(
      await settledCheck(
        orders(`
  def load_order(id)
    begin
      { id: id }
    ensure
      return nil
    end
  end`),
      ),
    ).toBeNull();
  });

  it("reads past a lambda's own return", async () => {
    expect(
      await settledCheck(
        orders(`
  def load_order(id)
    skip = -> { return nil }
    { id: id }
  end`),
      ),
    ).toMatchObject({ truth: false, every: "truthy" });
  });
});

describe("Ruby's rule for what counts as true", () => {
  it("counts every list and hash as true and cannot tell for a reference", () => {
    expect(rubyTruthiness(sequence([]))).toBe(true);
    expect(rubyTruthiness(unbounded(hole("x")))).toBe(true);
    expect(rubyTruthiness({ kind: "ref", id: 0 })).toBeNull();
    expect(rubyTruthiness(hole("x"))).toBeNull();
  });
});

describe("literals and names", () => {
  it("reads a string literal", async () => {
    expect(await literal('subject = "/v1"')).toBe("/v1");
    expect(await literal("subject = '/v1'")).toBe("/v1");
  });

  it("follows a constant and a local", async () => {
    expect(await literal('PREFIX = "/api"\nsubject = PREFIX')).toBe("/api");
    expect(await literal('prefix = "/api"\nsubject = prefix')).toBe("/api");
  });

  it("concatenates strings with +", async () => {
    expect(await literal('BASE = "/api"\nsubject = BASE + "/v1" + "/x"')).toBe(
      "/api/v1/x",
    );
  });

  it("reads an interpolation over a known name", async () => {
    expect(await literal('v = "v2"\nsubject = "/api/#{v}/x"')).toBe(
      "/api/v2/x",
    );
  });

  it("reads a symbol written with quotes, interpolated or not", async () => {
    expect(await literal('subject = :"width"')).toBe("width");
    expect(await literal('key = "width"\nsubject = :"#{key}="')).toBe("width=");
  });

  it("leaves a hole in an interpolation over an unknown name", async () => {
    expect(await route('subject = "/api/#{version}/x"')).toBe(
      "/api/{version}/x",
    );
  });

  it("reads adjacent string literals as one", async () => {
    expect(await literal('subject = "/api" "/v1"')).toBe("/api/v1");
  });

  it("reads a symbol as its name", async () => {
    expect(await literal("subject = :users")).toBe("users");
  });

  it("takes the last write to a name", async () => {
    expect(await literal('p = "/a"\np = "/b"\nsubject = p')).toBe("/b");
  });

  it("appends with += and <<", async () => {
    expect(await literal('p = "/a"\np += "/b"\nsubject = p')).toBe("/a/b");
    expect(await literal('p = "/a"\np << "/b"\nsubject = p')).toBe("/a/b");
    expect(await literal('p = "/a"\np <<= "/b"\nsubject = p')).toBe("/a/b");
  });

  it("reads a frozen and a duplicated string", async () => {
    expect(await literal('P = "/a".freeze\nsubject = P.dup')).toBe("/a");
  });

  it("reads a number, a boolean and nil", async () => {
    expect(await subjectOf("subject = 3")).toEqual({
      kind: "constant",
      options: [3],
    });
    expect(await subjectOf("subject = true")).toEqual({
      kind: "constant",
      options: [true],
    });
    expect(await subjectOf("subject = nil")).toEqual({
      kind: "constant",
      options: [null],
    });
  });
});

describe("formatting", () => {
  it("fills a percent placeholder", async () => {
    expect(await literal('v = "v3"\nsubject = "/api/%s/x" % v')).toBe(
      "/api/v3/x",
    );
  });

  it("fills percent placeholders from an array", async () => {
    expect(await literal('subject = "/%s/%s" % ["a", "b"]')).toBe("/a/b");
  });

  it("fills format and sprintf placeholders", async () => {
    expect(await literal('subject = format("/%s/x", "a")')).toBe("/a/x");
    expect(await literal('subject = sprintf("/%s/%s", "a", "b")')).toBe("/a/b");
  });

  it.each([
    ['format("/%02d", page)', "/05"],
    ['format("/%s%%", kind)', "/a%"],
    ['format("/%<id>s/%<page>02d", id: kind, page: page)', "/a/05"],
    ['format("/%<id>s", { id: kind })', "/a"],
    ['"/%{id}/%{page}" % { id: kind, page: page }', "/a/5"],
  ])("writes %s as Ruby does", async (format, written) => {
    expect(await literal(`page = 5\nkind = "a"\nsubject = ${format}`)).toBe(
      written,
    );
  });

  it.each([
    ['"/%.1f/%s" % [1.25, kind]', "/{value}/a"],
    ['format("/%5d", page)', "/{value}"],
    ['"/%p" % [kind]', "/{value}"],
    ['format("/%<id>s", **known)', "/{id}"],
    ['format("/%<ratio>.1f", ratio: 1.25)', "/{ratio}"],
    ['format("/%<id>05d", id: order_id)', "/{id}"],
  ])("leaves a hole in %s for what it can't write", async (format, written) => {
    expect(await route(`page = 5\nkind = "a"\nsubject = ${format}`)).toBe(
      written,
    );
  });

  it("joins an array of strings", async () => {
    expect(await literal('subject = ["", "api", "v1"].join("/")')).toBe(
      "/api/v1",
    );
  });

  it("sees a push, an append and a << before the join", async () => {
    expect(
      await literal(
        'parts = ["", "api"]\nparts.push("v1")\nparts << "x"\nparts.append("y")\nsubject = parts.join("/")',
      ),
    ).toBe("/api/v1/x/y");
  });

  it("sees a concat and a splat before the join", async () => {
    expect(
      await literal(
        'more = ["v1", "x"]\nparts = ["", "api", *more]\nparts.concat(["y"])\nsubject = parts.join("/")',
      ),
    ).toBe("/api/v1/x/y");
  });

  it("reads a %w array", async () => {
    expect(await literal('subject = %w[api v1].join("/")')).toBe("api/v1");
  });

  it("strips whitespace off a literal", async () => {
    expect(await literal('subject = "  /a ".strip')).toBe("/a");
    expect(await literal('subject = "/a\\n".chomp')).toBe("/a");
    expect(await literal('subject = " /a".lstrip')).toBe("/a");
    expect(await literal('subject = "/a ".rstrip')).toBe("/a");
  });

  it("changes the case of every string a branch leaves", async () => {
    const value = await subjectOf(
      'kind = flag ? "INSERT" : "UPDATE"\nsubject = "record." + kind.downcase',
    );
    expect(literalsOf(value, 16)).toEqual(["record.insert", "record.update"]);
    expect(await literal('subject = "placed".upcase')).toBe("PLACED");
  });

  it("leaves a strip with an argument, or of an unknown string, as a hole", async () => {
    expect(await literal('subject = "/a/".strip("/")')).toBeNull();
    expect(await literal("subject = unknown.strip")).toBeNull();
  });

  it("leaves a percent over an unknown template as a hole", async () => {
    expect(await literal('subject = unknown % "a"')).toBeNull();
  });

  it("converts through to_s and String()", async () => {
    expect(await literal("subject = 3.to_s")).toBe("3");
    expect(await literal("subject = String(3)")).toBe("3");
  });

  it.each([
    ["nil", ""],
    ["true", "true"],
    ["1", "1"],
    ["1.0", "1.0"],
    ["1.0 + 1", "2.0"],
  ])("writes %s into a string as Ruby does", async (source, written) => {
    const set = `v = ${source}\n`;
    expect(await literal(`${set}subject = "/#{v}"`)).toBe(`/${written}`);
    expect(await literal(`${set}subject = "/" + v.to_s`)).toBe(`/${written}`);
    expect(await literal(`${set}subject = "/" + String(v)`)).toBe(
      `/${written}`,
    );
    expect(await literal(`${set}subject = format("/%s", v)`)).toBe(
      `/${written}`,
    );
    expect(await literal(`${set}subject = ["", v].join("/")`)).toBe(
      `/${written}`,
    );
  });

  it("leaves a hole where Ruby refuses a value that isn't a string", async () => {
    expect(await literal('subject = "/" + nil')).toBeNull();
    expect(await literal('p = "/"\np << nil\nsubject = p')).toBeNull();
  });

  it("joins an array without a separator into one word", async () => {
    expect(await literal('subject = ["/a", "b"].join')).toBe("/ab");
  });

  it("concatenates onto a string", async () => {
    expect(await literal('subject = "/a".concat("/b")')).toBe("/a/b");
  });
});

describe("branches and choices", () => {
  it("takes the arm a settled condition picks", async () => {
    expect(
      await literal(
        'flag = true\nif flag\n  p = "/on"\nelse\n  p = "/off"\nend\nsubject = p',
      ),
    ).toBe("/on");
    expect(
      await literal(
        'flag = true\nunless flag\n  p = "/on"\nelse\n  p = "/off"\nend\nsubject = p',
      ),
    ).toBe("/off");
  });

  it("joins both arms when the condition is unknown", async () => {
    expect(
      await route('if flag\n  p = "/on"\nelse\n  p = "/off"\nend\nsubject = p'),
    ).toBe("(/off|/on)");
  });

  it("keeps a segment one arm builds around holes to one segment", async () => {
    expect(
      await route(
        'prefix = flag ? "latest" : "v#{major}.#{minor}"\nsubject = "#{base}/#{prefix}/archive.tar.gz"',
      ),
    ).toBe("{base}/{value}/archive.tar.gz");
  });

  it("reads an optional query string as a hole that may be empty", async () => {
    expect(
      await route('subject = "#{base}/events#{params ? "?#{params}" : ""}"'),
    ).toBe("{base}/events{value?}");
  });

  it("leaves out a value only an arm that raises keeps", async () => {
    expect(
      await route(
        [
          'base = ""',
          "case kind",
          "when :shipping",
          '  base = "/shipping/v3"',
          "when :returns",
          '  base = "/returns/v2"',
          "else",
          '  raise ArgumentError, "unsupported"',
          "end",
          'subject = base + "/orders"',
        ].join("\n"),
      ),
    ).toBe("(/returns/v2|/shipping/v3)/orders");
  });

  it("gives a method only the values of the paths that do not raise", async () => {
    expect(
      await literal(
        'def pick(flag)\n  return "/on" if flag\n  raise "off"\nend\nsubject = pick(x)',
      ),
    ).toBe("/on");
  });

  it("keeps running after a raise a rescue in the same method catches", async () => {
    expect(
      await literal(
        [
          "def pick",
          "  begin",
          '    raise "retry"',
          "  rescue StandardError",
          "    nil",
          "  end",
          '  "/after"',
          "end",
          "subject = pick()",
        ].join("\n"),
      ),
    ).toBe("/after");
  });

  describe.each(BODIES_WITH_CLAUSES)("%s ensure", (_, around) => {
    it.each([
      ["returns", ['return "a"'], ['return "b"'], ["b"]],
      ["ends on a value", ['"a"'], ['"b"'], ["a"]],
      ["returns on some paths", ['"a"'], ['return "b" if flag'], ["a", "b"]],
      ["returns after a raise", ['raise "off"'], ['return "b"'], ["b"]],
      [
        "returns a name the body sets",
        ['code = "c"', "return code"],
        ["return code"],
        ["c"],
      ],
      ["sets a name the body gave", ["code"], ['code = "b"'], ["a"]],
    ])(
      "gives what the method does when it %s",
      async (_label, steps, cleanup, given) => {
        const indented = (lines: string[]) =>
          lines.map((line) => `    ${line}`);
        const value = await subjectOf(
          [
            "def pick(flag)",
            '  code = "a"',
            ...around([...indented(steps), "  ensure", ...indented(cleanup)]),
            "end",
            "subject = pick(x)",
          ].join("\n"),
        );
        expect(literalsOf(value, 9)).toEqual(given);
      },
    );
  });

  describe.each(BODIES_WITH_CLAUSES)("%s rescue", (_, around) => {
    it.each([
      ["a call", ["load(1)", '"a"'], ["rescue KeyError", '  "b"'], ["a", "b"]],
      [
        "a call without arguments",
        ["load", '"a"'],
        ["rescue", '  "b"'],
        ["a", "b"],
      ],
      ["nothing that may fail", ['"a"'], ["rescue", '  "b"'], ["a"]],
      [
        "a call, with an else",
        ["load(1)"],
        ["rescue KeyError => e", '  return "b"', "else", '  "a"'],
        ["a", "b"],
      ],
      [
        "a call, and gives each clause's value",
        ["load(1)", '"a"'],
        ["rescue KeyError", '  "b"', "rescue IOError, TypeError", '  "c"'],
        ["a", "b", "c"],
      ],
      [
        "the raise of its class",
        ['raise KeyError, "off"'],
        [
          "rescue TypeError",
          '  "a"',
          "rescue IndexError",
          '  "b"',
          "rescue",
          '  "c"',
        ],
        ["b"],
      ],
      [
        "no raise of another class",
        ["raise KeyError if flag", '"a"'],
        ["rescue TypeError", '  "b"'],
        ["a"],
      ],
      [
        "no raise that isn't a StandardError",
        ["raise NotImplementedError if flag", '"a"'],
        ["rescue", '  "b"'],
        ["a"],
      ],
      [
        "a call, and raises again",
        ["load(1)", '"a"'],
        ["rescue KeyError", "  raise"],
        ["a"],
      ],
      [
        "a call, and retries before it gives up",
        ["load(1)", '"a"'],
        ["rescue KeyError", "  if flag", "    retry", "  end", '  "b"'],
        ["a", "b"],
      ],
    ])("runs after %s", async (_label, steps, clauses, given) => {
      const { subject } = await projectValues({
        "app.rb": [
          "def pick(flag)",
          ...around([...steps.map((line) => `    ${line}`), ...clauses]),
          "end",
          "subject = pick(x)",
        ].join("\n"),
      });
      expect(literalsIn(subject("app.rb"))).toEqual(given);
    });
  });

  it.each([
    ["a rescue", ["load(1)", '"a"', "rescue KeyError", '"b"'], ["a", "b"]],
    ["an ensure", ['return "a"', "ensure", 'return "b"'], ["b"]],
    ["an early return", ['return "a" if flag', '"b"'], ["a", "b"]],
  ])(
    "reads a method with %s that's called by its bare name",
    async (_form, lines, given) => {
      const value = await subjectOf(
        ["def pick", ...lines, "end", "subject = pick"].join("\n"),
      );
      expect(literalsIn(value)).toEqual(given);
    },
  );

  it.each([
    ['def pick = "a"', "pick"],
    ['def pick = "a"', "pick()"],
    ["def pick(code) = code", 'pick("a")'],
  ])("reads `%s`, called as `%s`", async (method, call) => {
    const value = await subjectOf(`${method}\nsubject = ${call}`);
    expect(literalsIn(value)).toEqual(["a"]);
  });

  describe.each(["pick", "pick()"])(
    "what a method keeps, read by `%s`",
    (call) => {
      const kept = async (...lines: string[]) => {
        const { parsed, db } = await projectValues({
          "order.rb": `
class Order
  def show
    subject = ${call}
    subject
  end

  def other
    "a"
  end

  def codes
    @kept ||= { ok: "a" }
  end

  def pick
    ${lines.join("\n    ")}
  end
end
`,
        });
        const [order] = parsed;
        const line = order && nodeWithText(order.root, `subject = ${call}`);
        const read = line ? field(line, "right") : null;
        return read === null ? null : literalsIn(evaluatedValue(read, db));
      };

      it("is what its last line assigns when nothing is there", async () => {
        expect(await kept('@code ||= "a"')).toEqual(["a"]);
        expect(await kept("@code ||= other")).toEqual(["a"]);
        expect(await kept("return @code if @code", '@code = "a"')).toEqual([
          "a",
        ]);
      });

      it("has every entry of a hash its last line assigns", async () => {
        expect(await kept('@codes ||= { ok: "a" }', "@codes[:ok]")).toEqual([
          "a",
        ]);
        expect(await kept("codes[:ok]")).toEqual(["a"]);
      });
    },
  );

  it.each([
    ["a name", ['code = "a"'], ["a"]],
    ["an instance variable", ['@code = "a"'], ["a"]],
    ["an attribute", ['self.code = "a"'], ["a"]],
    ["a name after +=", ['code = "a"', 'code += "b"'], ["ab"]],
    ["a string after <<", ['code = "a"', 'code << "b"'], ["ab"]],
    [
      "one arm of an if",
      ["if flag", '  @code = "a"', "else", '  "b"', "end"],
      ["a", "b"],
    ],
  ])("gives what the last line assigns to %s", async (_form, lines, given) => {
    const value = await subjectOf(
      ["def pick", ...lines, "end", "subject = pick()"].join("\n"),
    );
    expect(literalsIn(value)).toEqual(given);
  });

  it.each([
    ["@code ||= read(1)", "a value read once"],
    ["first, second = read(1)", "several names"],
    ["read(1) { |row| row }", "a call with a block"],
    ["rows.first << read(1)", "what a << gives"],
    ["def other; end", "a method it defines"],
    ["# A subclass defines this", "a method with nothing in it"],
  ])("doesn't know what `%s` gives (%s)", async (line) => {
    for (const call of ["pick", "pick()"]) {
      const value = await subjectOf(
        ["def pick", `  ${line}`, "end", `subject = "/#{${call}}"`].join("\n"),
      );
      expect(pathOf(value)).not.toContain("undefined");
      expect(literalOf(value)).toBeNull();
    }
  });

  it("reads a name in a method's own ensure as each return left it", async () => {
    const tree = await parseRuby(
      [
        "def pick(flag)",
        '  code = "a"',
        "  if flag",
        '    code = "b"',
        "    return code",
        "  end",
        '  code = "c"',
        "ensure",
        "  subject = code",
        "end",
      ].join("\n"),
    );
    const inEnsure = nodeWithText(tree.rootNode, "subject = code");
    const read = inEnsure === null ? null : field(inEnsure, "right");
    expect(read && literalsOf(evaluatedValue(read), 9)).toEqual(["b", "c"]);
  });

  it("follows an elsif chain", async () => {
    expect(
      await literal(
        'n = 2\nif n == 1\n  p = "/one"\nelsif n == 2\n  p = "/two"\nelse\n  p = "/other"\nend\nsubject = p',
      ),
    ).toBe("/two");
  });

  it("reads a modifier form", async () => {
    expect(
      await literal(
        'p = "/a"\np = "/b" if false\np = "/c" unless false\nsubject = p',
      ),
    ).toBe("/c");
  });

  it("joins the arms of a case", async () => {
    expect(
      await route(
        'case mode\nwhen :a\n  p = "/a"\nwhen :b\n  p = "/b"\nelse\n  p = "/c"\nend\nsubject = p',
      ),
    ).toBe("(/a|/b|/c)");
  });

  it("reads a ternary", async () => {
    expect(await literal('subject = false ? "/a" : "/b"')).toBe("/b");
  });

  it("reads || as the other side when one side is unknown", async () => {
    expect(await literal('subject = unknown || "/d"')).toBe("/d");
    expect(await literal('subject = nil || "/d"')).toBe("/d");
    expect(await literal('p = nil\np ||= "/d"\nsubject = p')).toBe("/d");
  });

  it("reads && as the right side when the left is truthy", async () => {
    expect(await literal('subject = "/a" && "/b"')).toBe("/b");
    expect(await literal('subject = ("/a" and "/b")')).toBe("/b");
  });

  it("decides ==, !=, ! and not over settled values", async () => {
    expect(await literal('subject = ("a" == "a") ? "/y" : "/n"')).toBe("/y");
    expect(await literal('subject = ("a" != "a") ? "/y" : "/n"')).toBe("/n");
    expect(await literal('subject = !true ? "/y" : "/n"')).toBe("/n");
    expect(await literal('subject = (not true) ? "/y" : "/n"')).toBe("/n");
  });

  it("gives up on a loop body it cannot bound", async () => {
    expect(
      await literal('p = "/a"\nwhile more\n  p += "/x"\nend\nsubject = p'),
    ).toBeNull();
  });

  it("reads an environment default", async () => {
    expect(await literal('subject = ENV.fetch("PREFIX", "/api")')).toBe("/api");
  });

  it("names an environment read with no default after the variable", async () => {
    expect(await route('subject = ENV["PREFIX"] + "/x"')).toBe("{PREFIX}/x");
    expect(await route('subject = ENV.fetch("PREFIX") + "/x"')).toBe(
      "{PREFIX}/x",
    );
  });

  it.each([
    ["", "ENV['AREA']"],
    ["", "ENV.fetch('AREA')"],
    ["", "ENV[key]"],
    ["area = ENV['AREA']\n", "area"],
    ["AREA = ENV.fetch('AREA')\n", "AREA"],
  ])(
    "knows a part of a path as an environment variable: %s%s",
    async (before, read) => {
      const value = await subjectOf(
        `${before}subject = "/api/#{${read}}/orders"`,
      );
      expect(environmentPartsOf(value)).toHaveLength(1);
    },
  );

  it("knows nothing of the kind for a value from anywhere else", async () => {
    const value = await subjectOf('subject = "/api/#{area}/#{SETTINGS[:x]}"');
    expect(environmentPartsOf(value)).toEqual([]);
  });

  it("joins path segments through File.join", async () => {
    expect(await literal('subject = File.join("/api", "v1", "x")')).toBe(
      "/api/v1/x",
    );
    expect(await route('subject = File.join("/api", version)')).toBe(
      "/api/{version}",
    );
  });

  it("reads a URI as the string it was parsed from", async () => {
    expect(await literal('subject = URI("https://example.com/api/v1")')).toBe(
      "https://example.com/api/v1",
    );
    expect(await route('subject = URI.parse("/orders/#{id}")')).toBe(
      "/orders/{id}",
    );
  });

  it("runs a begin body and its ensure", async () => {
    expect(
      await literal(
        'begin\n  p = "/a"\nrescue StandardError\n  p = "/err"\nensure\n  p += "/z"\nend\nsubject = p',
      ),
    ).toBe("/a/z");
  });
});

describe("records and sequences", () => {
  it("reads a field off a hash", async () => {
    expect(
      await literal(
        'cfg = { prefix: "/api", "v" => "1" }\nsubject = cfg[:prefix]',
      ),
    ).toBe("/api");
    expect(
      await literal('cfg = { prefix: "/api", "v" => "1" }\nsubject = cfg["v"]'),
    ).toBe("1");
  });

  it.each([
    ["{ id: '/symbol' }", ":id", "/symbol"],
    ["{ :id => '/symbol' }", '"id"', null],
    ["{ 'id' => '/text' }", '"id"', "/text"],
    ["{ 'id' => '/text' }", ":id", null],
    ["{ 'id': '/symbol' }", ":id", "/symbol"],
    ["{ 'id': '/symbol' }", '"id"', null],
    ["{ :'id' => '/symbol' }", ":id", "/symbol"],
    ["{ 1 => '/number' }", "1", "/number"],
    ["{ 1 => '/number' }", '"1"', null],
  ])("reads %s under %s as Ruby does", async (hash, key, value) => {
    expect(await literal(`cfg = ${hash}\nsubject = cfg[${key}]`)).toBe(value);
  });

  it("takes a key it reads from a name for either kind", async () => {
    const at = (key: string) =>
      literal(`cfg = { id: "/a" }\nkey = ${key}\nsubject = cfg[key]`);
    expect(await at(":id")).toBe("/a");
    expect(await at('"id"')).toBe("/a");
  });

  it("doesn't know what either key has when a hash has both", async () => {
    const hash = 'cfg = { id: "/symbol", "id" => "/text" }\n';
    expect((await subjectOf(`${hash}subject = cfg[:id]`)).kind).toBe("hole");
    expect((await subjectOf(`${hash}subject = cfg["id"]`)).kind).toBe("hole");
  });

  it("reads a hash field written with no value as the name it spells", async () => {
    expect(
      await literal(
        'prefix = "/api"\ncfg = { prefix: }\nsubject = cfg[:prefix]',
      ),
    ).toBe("/api");
    const { subject } = await projectValues({
      "a.rb":
        'def prefix\n  "/api"\nend\nPATH = "/v1"\nsubject = { prefix:, PATH: }[:prefix] + { prefix:, PATH: }[:PATH]',
    });
    expect(literalOf(subject("a.rb"))).toBe("/api/v1");
  });

  it("reads an element off an array", async () => {
    expect(await literal('xs = ["/a", "/b"]\nsubject = xs[1]')).toBe("/b");
  });

  it("reads through a spread hash", async () => {
    expect(
      await literal(
        'base = { prefix: "/api" }\ncfg = { **base, other: 1 }\nsubject = cfg[:prefix]',
      ),
    ).toBe("/api");
  });

  it.each([
    ["a list written in the statement", 'a, b = "/x", "/y"\nsubject = b', "/y"],
    [
      "a list under a name",
      'list = ["/x", "/y"]\na, b = list\nsubject = b',
      "/y",
    ],
    ["a list in a list", 'a, (b, c) = "/x", ["/y", "/z"]\nsubject = c', "/z"],
    ["a starred name", 'a, *b = "/x", "/y"\nsubject = a', "/x"],
  ])("unpacks %s", async (_name, source, expected) => {
    expect(await literal(source)).toBe(expected);
  });

  it.each([
    ["what a call gives", "a, b = pair\nsubject = a"],
    ["a starred name", 'a, *b = "/x", "/y"\nsubject = b'],
    ["a name after a starred one", 'a, *b, c = "/x", "/y"\nsubject = c'],
    ["a field", 'cfg = other\ncfg.a, b = "/x", "/y"\nsubject = cfg'],
  ])("doesn't read %s that is unpacked", async (_name, source) => {
    expect(await literal(source)).toBeNull();
  });

  it("reads what a hash has under a key, and what it has none under", async () => {
    const cfg = 'cfg = { prefix: "/api", nested: { path: "/v1" } }\n';
    expect(await literal(`${cfg}subject = cfg.fetch(:prefix, "/x")`)).toBe(
      "/api",
    );
    expect(await literal(`${cfg}subject = cfg.fetch(:other, "/x")`)).toBe("/x");
    expect(await literal(`${cfg}subject = cfg.dig(:nested, :path)`)).toBe(
      "/v1",
    );
    expect(await literal(`${cfg}subject = cfg.dig(name, :path)`)).toBeNull();
    expect(await literal(`${cfg}subject = cfg.dig(:other) || "/z"`)).toBe("/z");
    expect(
      await literal(`${cfg}subject = cfg.fetch(:other) { "/y" }`),
    ).toBeNull();
  });

  it("keeps a field that a default is written over", async () => {
    expect(
      await literal(
        'cfg = { prefix: "/api" }\ncfg[:prefix] ||= "/x"\nsubject = cfg[:prefix]',
      ),
    ).toBe("/api");
    expect(
      await literal('cfg = {}\ncfg[:prefix] ||= "/x"\nsubject = cfg[:prefix]'),
    ).toBe("/x");
  });

  it("skips a comment inside a hash and a body", async () => {
    expect(
      await literal(
        '# lead\ncfg = {\n  # inside\n  prefix: "/api",\n}\nsubject = cfg[:prefix] # trailing',
      ),
    ).toBe("/api");
  });

  it("keeps a list a method only iterates or asks about", async () => {
    const value = await subjectOf(
      [
        "KEYS = %w(a b).freeze",
        "def read",
        "  KEYS.each { |key| key }",
        "  KEYS.include?('a')",
        "end",
        "subject = KEYS",
      ].join("\n"),
    );
    expect(value).toMatchObject({ kind: "sequence" });
  });

  it("gives back the list itself for each, and nothing for what a list is asked", async () => {
    expect(
      await subjectOf(
        "KEYS = %w(a b).freeze\nsubject = KEYS.each { |key| key }",
      ),
    ).toMatchObject({ kind: "sequence" });
    expect(
      await subjectOf('KEYS = %w(a b).freeze\nsubject = KEYS.include?("a")'),
    ).toMatchObject({ kind: "hole" });
  });

  it("widens a list a method calls something else on", async () => {
    const value = await subjectOf(
      [
        "KEYS = %w(a b).freeze",
        "def write",
        "  KEYS.delete('a')",
        "end",
        "subject = KEYS",
      ].join("\n"),
    );
    expect(value).toMatchObject({ kind: "unbounded" });
  });

  it("keeps a list a library's class macro is handed, and follows a macro the class defines", async () => {
    const subjectInClass = async (lines: string[]) => {
      const tree = await parseRuby(
        ["class Orders", ...lines.map((line) => `  ${line}`), "end"].join("\n"),
      );
      const body = bodyStatements(tree.rootNode)[0];
      return evaluatedValue(
        subjectNodeIn(field(body as RbNode, "body") as RbNode),
      );
    };

    const handed = await subjectInClass([
      "OPEN = %i[logo]",
      "before_action :require_admin, except: OPEN",
      "subject = OPEN",
    ]);
    expect(handed).toMatchObject({ kind: "sequence" });

    const added = await subjectInClass([
      "OPEN = %i[logo]",
      "def self.register(list)",
      "  list << :favicon",
      "end",
      "register(OPEN)",
      "subject = OPEN",
    ]);
    expect(added.kind === "sequence" ? added.items.length : 0).toBe(2);
  });
});

describe("functions", () => {
  it("reads a method's implicit return through the engine", async () => {
    expect(
      await literal('def prefix\n  "/api"\nend\nsubject = prefix() + "/x"'),
    ).toBe("/api/x");
  });

  it("evaluates a call site's argument inside the method body", async () => {
    expect(
      await literal(
        'def versioned(v)\n  "/api/" + v\nend\nsubject = versioned("v2")',
      ),
    ).toBe("/api/v2");
  });

  it("reads a branch in tail position as the return", async () => {
    expect(
      await literal(
        'def pick(flag)\n  if flag\n    "/on"\n  else\n    "/off"\n  end\nend\nsubject = pick(true)',
      ),
    ).toBe("/on");
  });

  it("reads an endless method and an explicit return", async () => {
    expect(await literal('def p = "/e"\nsubject = p()')).toBe("/e");
    expect(
      await literal('def p\n  return "/r"\n  "/never"\nend\nsubject = p()'),
    ).toBe("/r");
  });

  it("inlines a lambda through call", async () => {
    expect(
      await literal('f = ->(v) { "/api/" + v }\nsubject = f.call("v1")'),
    ).toBe("/api/v1");
    expect(
      await literal('f = lambda { |v| "/api/" + v }\nsubject = f.call("v1")'),
    ).toBe("/api/v1");
  });

  it("reads an outer name from inside a block", async () => {
    expect(
      await literal(
        'prefix = "/api"\nwrap do\n  inner = prefix + "/v1"\n  subject = inner\nend\nsubject = prefix',
      ),
    ).toBe("/api");
  });

  it("widens a name a block assigns", async () => {
    expect(
      await literal('p = "/a"\nitems.each { |i| p = i }\nsubject = p'),
    ).toBeNull();
  });

  it("widens a name a nested block calls an unmodelled method on", async () => {
    expect(
      await literal(
        'parts = ["", "api"]\nitems.each { |i| parts.unshift(i) }\nsubject = parts.join("/")',
      ),
    ).toBeNull();
  });

  it("leaves a call it cannot place as a hole", async () => {
    expect(await route('subject = "/api" + unknown_call("x")')).toBe(
      "/api{unknown_call}",
    );
  });

  it("passes the local a keyword written with no value spells", async () => {
    expect(
      await literal('def p(v:)\n  v\nend\nv = "/x"\nsubject = p(v:)'),
    ).toBe("/x");
    expect(
      await literal(
        'def p(v:)\n  v\nend\ndef run(v)\n  p(v:)\nend\nsubject = run("/y")',
      ),
    ).toBe("/y");
  });

  it("binds a keyword argument and takes a keyword default", async () => {
    expect(await literal('def p(v:)\n  v\nend\nsubject = p(v: "/x")')).toBe(
      "/x",
    );
    expect(
      await literal(
        'def p(base, v: "/v1", x: "/z")\n  base + v + x\nend\nsubject = p("/api", x: "/y")',
      ),
    ).toBe("/api/v1/y");
  });

  it("takes an optional parameter default when the call leaves it out", async () => {
    expect(
      await literal(
        'def p(v = "v1")\n  "/api/" + v\nend\nsubject = p() + "/x"',
      ),
    ).toBe("/api/v1/x");
    expect(
      await literal(
        'VERSION = "v2"\ndef p(a, v = VERSION, w = v)\n  a + v + w\nend\nsubject = p("/")',
      ),
    ).toBe("/v2v2");
  });

  it("leaves a call with a hash splat or a block as a hole", async () => {
    expect(
      await literal(
        'def p(v: "/x")\n  v\nend\nopts = { v: "/y" }\nsubject = p(**opts)',
      ),
    ).toBeNull();
    expect(
      await literal('def p\n  yield\nend\nsubject = p { "/x" }'),
    ).toBeNull();
  });

  it("reads a parameter as a hole named after it", async () => {
    const tree = await parseRuby(
      'def p(version)\n  subject = "/api/" + version\nend',
    );
    const method = bodyStatements(tree.rootNode)[0] as RbNode;
    const body = field(method, "body") as RbNode;
    const assignment = bodyStatements(body)[0] as RbNode;
    const right = field(assignment, "right") as RbNode;
    expect(pathOf(evaluatedValue(right))).toBe("/api/{version}");
  });

  it("follows a constant from another file", async () => {
    const { subject } = await projectValues({
      "config.rb": 'module Config\n  PREFIX = "/api"\nend',
      "routes.rb": 'require "config"\nsubject = Config::PREFIX + "/x"',
    });
    expect(literalOf(subject("routes.rb"))).toBe("/api/x");
  });

  it("follows a constant written as a fallback to the branch it can read", async () => {
    const { subject } = await projectValues({
      "config.rb":
        'module Config\n  API_PREFIX = ENV.fetch("API_PREFIX", nil) || "/api"\nend',
      "routes.rb": 'require "config"\nsubject = Config::API_PREFIX + "/orders"',
    });
    expect(literalOf(subject("routes.rb"))).toBe("/api/orders");
  });

  it("runs the method a constant is set to with the arguments of that call", async () => {
    const { subject } = await projectValues({
      "config.rb": [
        "module Config",
        "  def self.join(name)",
        '    "/api/" + name',
        "  end",
        "",
        "  def self.outer(name)",
        "    join(name)",
        "  end",
        "",
        '  FIRST = join("a")',
        '  SECOND = join("b")',
        '  THIRD = outer("c")',
        '  FOURTH = outer("d")',
        "end",
      ].join("\n"),
      "first.rb": 'require "config"\nsubject = Config::FIRST',
      "second.rb": 'require "config"\nsubject = Config::SECOND',
      "third.rb": 'require "config"\nsubject = Config::THIRD',
      "fourth.rb": 'require "config"\nsubject = Config::FOURTH',
    });
    expect(
      ["first.rb", "second.rb", "third.rb", "fourth.rb"].map((file) =>
        literalOf(subject(file)),
      ),
    ).toEqual(["/api/a", "/api/b", "/api/c", "/api/d"]);
  });

  it("follows a constant computed from another constant across files", async () => {
    const { subject } = await projectValues({
      "config.rb":
        'module Config\n  BASE = "/api"\n  PREFIX = BASE + "/v1"\nend',
      "routes.rb": 'require "config"\nsubject = Config::PREFIX + "/x"',
    });
    expect(literalOf(subject("routes.rb"))).toBe("/api/v1/x");
  });

  it("follows a constant written as an interpolated string across files", async () => {
    const { subject } = await projectValues({
      "config.rb": 'BASE = "/api"\nPREFIX = "#{BASE}/v1"',
      "routes.rb": 'require "config"\nsubject = PREFIX + "/x"',
    });
    expect(literalOf(subject("routes.rb"))).toBe("/api/v1/x");
  });

  it("follows a word array from another file", async () => {
    const { subject } = await projectValues({
      "config.rb": "ROLES = %w[admin editor]",
      "routes.rb": 'require "config"\nsubject = "/" + ROLES[1]',
    });
    expect(literalOf(subject("routes.rb"))).toBe("/editor");
  });

  it("runs the module body a constant is computed in", async () => {
    const tree = await parseRuby(
      'module Config\n  BASE = "/api"\n  PREFIX = BASE + "/v1"\nend',
    );
    const module = bodyStatements(tree.rootNode)[0] as RbNode;
    const body = field(module, "body") as RbNode;
    const prefix = bodyStatements(body)[1] as RbNode;
    const right = field(prefix, "right") as RbNode;
    expect(literalOf(evaluatedValue(right))).toBe("/api/v1");
  });

  it("follows a method the facts resolve", async () => {
    const { subject } = await projectValues({
      "a.rb": 'def prefix\n  "/api"\nend\nsubject = prefix() + "/x"',
    });
    expect(literalOf(subject("a.rb"))).toBe("/api/x");
  });

  it("reads a hash a method returns each time the name bound to it is read", async () => {
    const { subject } = await projectValues({
      "a.rb": [
        "def options_for(token)",
        '  { method: "DELETE", headers: { "Authorization" => token } }',
        "end",
        'options = options_for("secret")',
        "subject = options",
      ].join("\n"),
    });
    const methodOf = (value: Value): string | null =>
      value.kind === "record"
        ? literalOf(value.fields.get("method")?.value ?? value)
        : value.kind;
    expect(methodOf(subject("a.rb"))).toBe("DELETE");
    expect(methodOf(subject("a.rb"))).toBe("DELETE");
  });

  it("reads a key of a hash a method returns with the call's own arguments", async () => {
    const { subject } = await projectValues({
      "a.rb": [
        "def options_for(method)",
        "  { method: method }",
        "end",
        'other = options_for("GET")',
        'made = options_for("PUT")',
        "subject = made[:method]",
      ].join("\n"),
    });
    expect(literalOf(subject("a.rb"))).toBe("PUT");
  });

  it("keeps a hash a method returns from inside an if", async () => {
    const { subject } = await projectValues({
      "a.rb": [
        "def options_for(fresh)",
        "  if fresh",
        '    return { method: "POST" }',
        "  end",
        '  { method: "GET" }',
        "end",
        "subject = options_for(params[:fresh])",
      ].join("\n"),
    });
    const value = subject("a.rb");
    expect(
      value.kind === "record" &&
        literalsOf(value.fields.get("method")?.value ?? hole("method"), 4),
    ).toEqual(["GET", "POST"]);
  });

  it("reads a file the project did not bind without the facts", async () => {
    const { db } = await projectValues({ "a.rb": 'subject = "/a"' });
    const tree = await parseRuby('P = "/b"\nsubject = P');
    expect(literalOf(evaluatedValue(subjectNodeIn(tree.rootNode), db))).toBe(
      "/b",
    );
    const unbound = await parseRuby('subject = "/b" + other + more()');
    expect(pathOf(evaluatedValue(subjectNodeIn(unbound.rootNode), db))).toBe(
      "/b{other}{more}",
    );
  });

  it("keys a parameter read under its method", async () => {
    const { db, parsed } = await projectValues({
      "a.rb": 'def p(v)\n  subject = "/api/" + v\nend',
    });
    const root = (parsed[0] as EvaluatedFile).root;
    const method = bodyStatements(root)[0] as RbNode;
    const body = field(method, "body") as RbNode;
    const right = field(bodyStatements(body)[0] as RbNode, "right") as RbNode;
    expect(pathOf(evaluatedValue(right, db))).toBe("/api/{v}");
  });

  it("loses an array a lambda handed to an unknown call can reach", async () => {
    expect(
      await literal(
        'parts = ["", "api"]\nregister(->(x) { parts << x })\nsubject = parts.join("/")',
      ),
    ).toBeNull();
    expect(
      await literal(
        'parts = ["", "api"]\nregister(lambda { |x| parts.push(x) })\nsubject = parts.join("/")',
      ),
    ).toBeNull();
  });

  it("reads a method defined on self and an optional parameter given a value", async () => {
    expect(
      await literal(
        'def self.prefix(v)\n  "/api/" + v\nend\nsubject = self.prefix("v1") + "/x"',
      ),
    ).toBe("/api/v1/x");
    expect(
      await literal('def p(v = "v1")\n  "/api/" + v\nend\nsubject = p("v2")'),
    ).toBe("/api/v2");
  });

  it("reads the tail of a modifier, a begin, parentheses and an elsif", async () => {
    expect(await literal('def p(f)\n  "/a" if f\nend\nsubject = p(true)')).toBe(
      "/a",
    );
    expect(
      await literal(
        'def p\n  begin\n    "/a"\n  ensure\n    cleanup\n  end\nend\nsubject = p()',
      ),
    ).toBe("/a");
    expect(await literal('def p\n  ("/a")\nend\nsubject = p()')).toBe("/a");
    expect(
      await literal(
        'def p(f)\n  if f == 1\n    "/a"\n  elsif f == 2\n    "/b"\n  else\n    "/c"\n  end\nend\nsubject = p(2)',
      ),
    ).toBe("/b");
  });

  it("joins the arms of a case in tail position", async () => {
    expect(
      await route(
        'def p(f)\n  case f\n  when 1\n    "/a"\n  when 2\n    "/b"\n  else\n    "/c"\n  end\nend\nsubject = p(2)',
      ),
    ).toBe("(/a|/b|/c)");
  });

  it("has no value for a method with no body or with two return values", async () => {
    expect(await literal("def p; end\nsubject = p()")).toBeNull();
    expect(
      await literal('def p\n  return "/a", "/b"\nend\nsubject = p()'),
    ).toBeNull();
  });

  it("has no value for call on something other than a lambda", async () => {
    expect(await literal('f = "x"\nsubject = f.call("a")')).toBeNull();
    expect(await literal('subject = a.b.call("a")')).toBeNull();
  });

  it("leaves a call on an unknown receiver or a constant path as a hole", async () => {
    expect(await route('subject = "/a" + thing.join("/")')).toBe("/a{join}");
    expect(await route('subject = "/a" + Paths::Api.join("/")')).toBe(
      "/a{join}",
    );
    expect(await literal('subject = ::File.join("/a", "b")')).toBe("/a/b");
  });

  it("widens a name a loop or a block with parameters writes", async () => {
    expect(
      await literal('p = "/a"\nfor i in items\n  p = i\nend\nsubject = p'),
    ).toBeNull();
    expect(
      await literal('p = "/a"\nuntil done\n  p = "/b"\nend\nsubject = p'),
    ).toBeNull();
    expect(
      await literal('p = "/a"\nitems.each do |i|\n  p = i\nend\nsubject = p'),
    ).toBeNull();
  });

  it("leaves an unless body out when the condition holds", async () => {
    expect(
      await literal('p = "/a"\nunless true\n  p = "/b"\nend\nsubject = p'),
    ).toBe("/a");
    expect(await literal('p = "/a"\np = "/b" unless true\nsubject = p')).toBe(
      "/a",
    );
  });

  it("reads a float, a %i array and a two-index element as written", async () => {
    expect(await subjectOf("subject = 1.5")).toEqual({
      kind: "constant",
      options: [1.5],
      floats: "all",
    });
    expect(await literal('subject = %i[api v1].join("/")')).toBe("api/v1");
    expect(await literal("subject = parts[1, 2]")).toBeNull();
  });

  it("writes through an attribute on an unknown object", async () => {
    expect(await literal('cfg.prefix = "/a"\nsubject = cfg.prefix')).toBeNull();
  });
});

describe("stringValueOf", () => {
  it("gives the string a node comes down to, or null", async () => {
    const tree = await parseRuby('P = "/a"\nsubject = P\nother = x');
    expect(stringValueOf(subjectNodeIn(tree.rootNode))).toBe("/a");
    const statements = bodyStatements(tree.rootNode);
    const other = field(statements[2] as RbNode, "right") as RbNode;
    expect(stringValueOf(other)).toBeNull();
  });

  it("reads a block parameter as the string a caller supplies for it", async () => {
    const tree = await parseRuby(
      '%w[users u].each do |root_path|\n  subject = "#{root_path}/x"\nend',
    );
    const block = field(bodyStatements(tree.rootNode)[0] as RbNode, "block");
    const body = field(block as RbNode, "body") as RbNode;
    const node = subjectNodeIn(body);
    expect(stringValueOf(node)).toBeNull();
    expect(stringValueOf(node, undefined, new Map([["root_path", "u"]]))).toBe(
      "u/x",
    );
  });

  it("reads the key of a keyword written in Ruby 3.1's shorthand as the local it spells", async () => {
    const keysOf = (call: RbNode): RbNode[] =>
      bodyStatements(field(call, "arguments") as RbNode)
        .slice(1)
        .map((pair) => field(pair, "key") as RbNode);
    const local = await parseRuby(
      'action = "show"\nget "x", action:, format: "html"\n',
    );
    const [shorthand, written] = keysOf(
      bodyStatements(local.rootNode)[1] as RbNode,
    );
    expect(stringValueOf(shorthand as RbNode)).toBe("show");
    expect(stringValueOf(written as RbNode)).toBeNull();

    const loop = await parseRuby(
      '%w[diff].each do |action|\n  get "x", action:\nend\n',
    );
    const block = field(bodyStatements(loop.rootNode)[0] as RbNode, "block");
    const body = field(block as RbNode, "body") as RbNode;
    const [variable] = keysOf(bodyStatements(body)[0] as RbNode);
    expect(
      stringValueOf(
        variable as RbNode,
        undefined,
        new Map([["action", "diff"]]),
      ),
    ).toBe("diff");
  });
});

describe("reading a value under one construction", () => {
  async function boundTo(source: string): Promise<{
    db: Database;
    root: RbNode;
  }> {
    const tree = await parseRuby(source);
    const db = new Database();
    emitValueFacts(db, "f.rb", tree.rootNode);
    bindEvaluator(db, {
      files: [{ file: "f.rb", root: tree.rootNode }],
      definitions: methodDefinitionsIn("f.rb", tree.rootNode),
    });
    return { db, root: tree.rootNode };
  }

  it("reads the ivar the construction filled, with a binding map supplied too", async () => {
    const { db, root } = await boundTo(
      [
        "class Resource",
        "  def initialize(base)",
        "    @base = base",
        "  end",
        "",
        "  def list",
        '    subject = "#{@base}/items"',
        "  end",
        "end",
        'USERS = Resource.new("/users")',
      ].join("\n"),
    );
    const method = [...methodDefinitionsIn("f.rb", root).values()].find(
      (one) => field(one, "name")?.text === "list",
    ) as RbNode;
    const node = subjectNodeIn(field(method, "body") as RbNode);
    const sites = constructionSitesOf(node, db);

    expect(sites).toHaveLength(1);
    expect(pathOf(evaluatedValue(node, db))).toBe("{base}/items");
    expect(pathOf(evaluatedValue(node, db, undefined, sites[0]))).toBe(
      "/users/items",
    );
    expect(pathOf(evaluatedValue(node, db, new Map(), sites[0]))).toBe(
      "/users/items",
    );
  });

  it("finds nothing to read under for a node outside a class, or with no facts", async () => {
    const { db, root } = await boundTo('subject = "/x"');
    const node = subjectNodeIn(root);

    expect(constructionSitesOf(node, db)).toEqual([]);
    expect(constructionSitesOf(node, undefined)).toEqual([]);
  });

  it("lists every expression a ternary's value was written as, through a method", async () => {
    const { db, root } = await boundTo(
      [
        "class Resolver",
        "  def resolve",
        "    subject = ok? ? found : failure",
        "  end",
        "",
        "  def failure",
        '    Failure.new("no")',
        "  end",
        "end",
      ].join("\n"),
    );
    const method = [...methodDefinitionsIn("f.rb", root).values()].find(
      (one) => field(one, "name")?.text === "resolve",
    ) as RbNode;
    const node = subjectNodeIn(field(method, "body") as RbNode);

    expect(possibleValueNodes(node, db).map((one) => one?.text)).toEqual([
      "found",
      'Failure.new("no")',
    ]);
    expect(possibleValueNodes(node, undefined)).toEqual([]);
  });

  it("takes each arm of a case a called method returns", async () => {
    const { db, root } = await boundTo(
      [
        "class Resolver",
        "  def resolve",
        "    subject = failure",
        "  end",
        "",
        "  def failure",
        "    case kind",
        "    when :a then Missing.new",
        "    else Failure.new",
        "    end",
        "  end",
        "end",
      ].join("\n"),
    );
    const method = [...methodDefinitionsIn("f.rb", root).values()].find(
      (one) => field(one, "name")?.text === "resolve",
    ) as RbNode;
    const node = subjectNodeIn(field(method, "body") as RbNode);

    expect(possibleValueNodes(node, db).map((one) => one?.text)).toEqual([
      "Missing.new",
      "Failure.new",
    ]);
  });

  it("reads the same value again after forgetting what it computed", async () => {
    const { db, root } = await boundTo(
      'BASE = "/api"\nsubject = "#{BASE}/items"',
    );
    const node = subjectNodeIn(root);
    expect(literalOf(evaluatedValue(node, db))).toBe("/api/items");

    forgetEvaluations(db);
    forgetEvaluations(new Database());

    expect(literalOf(evaluatedValue(node, db))).toBe("/api/items");
  });

  it("follows a name that kept a rescued exception to the rescue that caught it", async () => {
    const { db, root } = await boundTo(
      [
        "class Batch",
        "  def run(ids)",
        "    error = nil",
        "    ids.each do |id|",
        "      take(id)",
        "    rescue Missing => e",
        "      error ||= e",
        "    end",
        "    raise error if error",
        "  end",
        "end",
      ].join("\n"),
    );
    const raised = nodeWithText(root, "raise error") as RbNode;
    const first = children(field(raised, "arguments") as RbNode)[0] as RbNode;

    expect(writtenNodesOf(first, db).map((one) => one?.text)).toEqual([
      "rescue Missing => e\n      error ||= e",
    ]);
    expect(possibleValueNodes(first, db).map((one) => one?.type)).toEqual([
      "rescue",
    ]);
    expect(writtenNodesOf(first, undefined)).toEqual([]);
  });
});

/** What the one call to `transmit` is given, in a method of `Client` and with `after` below the module. */
async function givenToTransmit(
  signature: string,
  body: readonly string[],
  after: string,
): Promise<readonly string[] | null> {
  const { db, parsed } = await projectValues({
    "app/client.rb": [
      "module Client",
      `  def self.${signature}`,
      ...body.map((line) => `    ${line}`),
      "  end",
      "end",
      "",
      after,
    ].join("\n"),
  });
  const [transmit] = (parsed[0] as EvaluatedFile).root
    .descendantsOfType("call")
    .filter((call) => field(call, "method")?.text === "transmit");
  const [url] = children(field(transmit as RbNode, "arguments"));
  return literalsOf(evaluatedValue(url as RbNode, db), 16);
}

describe("a local written more than once", () => {
  /** What `transmit` is given in a method nobody calls. */
  const sent = (body: readonly string[]): Promise<readonly string[] | null> =>
    givenToTransmit("go(rows, flag)", body, "");

  it.each([
    [
      "in both arms of a test",
      [
        "if flag",
        '  path = "/a"',
        "else",
        '  path = "/b"',
        "end",
        "transmit(path)",
      ],
      ["/a", "/b"],
    ],
    [
      "in an arm that never runs",
      ['path = "/a"', "path = rows.first if false", "transmit(path)"],
      ["/a"],
    ],
    [
      "by adding to it",
      ['path = "/a"', 'path += "/b"', "transmit(path)"],
      ["/a/b"],
    ],
    [
      "and then appended to",
      ['path = "/a"', 'path = "/b"', 'path << "/c"', "transmit(path)"],
      ["/b/c"],
    ],
    [
      "as a list that gets another item",
      [
        'parts = ["a"]',
        'parts = ["b"]',
        'parts << "c"',
        'transmit(parts.join("/"))',
      ],
      ["b/c"],
    ],
    [
      "with an entry set after that",
      [
        "found = {}",
        "found = {}",
        'found[:path] = "/a"',
        "transmit(found[:path])",
      ],
      ["/a"],
    ],
    [
      "after the read",
      ['path = "/a"', "transmit(path)", "path = rows.first"],
      ["/a"],
    ],
  ])(
    "has what the run came to when it's written %s",
    async (_how, body, paths) => {
      expect(await sent(body)).toEqual(paths);
    },
  );

  it.each([
    [
      "by a loop",
      ['path = "/a"', "for path in rows do", "  transmit(path)", "end"],
    ],
    [
      "by a loop before the read",
      ['path = "/a"', "for path in rows do", "  flag", "end", "transmit(path)"],
    ],
    [
      "by a block",
      ['path = "/a"', "rows.each { |row| path = row }", "transmit(path)"],
    ],
    [
      "by a rescue",
      [
        'path = "/a"',
        "begin",
        "  rows.load",
        "rescue KeyError => path",
        "  transmit(path)",
        "end",
      ],
    ],
    [
      "with another name",
      ['path = "/a"', "path, one = rows", "transmit(path)"],
    ],
    [
      "once, and a block has a parameter with its text",
      ['path = "/a"', "rows.each { |path| transmit(path) }"],
    ],
  ])("isn't sure when it's written %s", async (_how, body) => {
    expect(await sent(body)).toBeNull();
  });

  it.each([
    "for path in rows do transmit(path) end",
    "for path in rows do flag end\ntransmit(path)",
    "for one, path in rows do transmit(path) end",
    "rows.each { |one, path| transmit(path) }",
    "rows.each { |(one, path), two| transmit(path) }",
    "rows.each { |*path| transmit(path) }",
    "rows.each { |one; path| transmit(path) }",
    "begin\n  rows.load\nrescue => path\n  transmit(path)\nend",
    "one, (two, path) = rows\ntransmit(path)",
    "one, *path = rows\ntransmit(path)",
    "one = path = rows.first\ntransmit(path)",
    "path &&= rows.first\ntransmit(path)",
    "if (path = rows.first) then transmit(path) end",
    "while path = rows.shift do transmit(path) end",
    "rows.push(path = rows.first)\ntransmit(path)",
    "case rows\nin path then transmit(path)\nend",
    "case rows\nin [one, path] then transmit(path)\nend",
    "case rows\nin {one: path} then transmit(path)\nend",
    "case rows\nin {path:} then transmit(path)\nend",
    "rows => path\ntransmit(path)",
    "rows => {path:}\ntransmit(path)",
    "rows in path\ntransmit(path)",
    "/(?<path>.)/ =~ rows.first\ntransmit(path)",
  ])("doesn't take the value from above after `%s`", async (form) => {
    expect(await sent(['path = "/a"', ...form.split("\n")])).toBeNull();
  });

  it.each([
    "path ||= rows.first\ntransmit(path)",
    "rows.each { |path| flag }\ntransmit(path)",
  ])("still has the value from above after `%s`", async (form) => {
    expect(await sent(['path = "/a"', ...form.split("\n")])).toEqual(["/a"]);
  });
});

describe("a parameter its own method writes again", () => {
  /** What `transmit` is given, in a method its one caller passes "/orders". */
  const sent = (
    body: readonly string[],
    caller = 'Client.fetch_from("/orders")',
  ): Promise<readonly string[] | null> =>
    givenToTransmit("fetch_from(url = nil)", body, caller);

  const DEFAULTED = 'url = "/carts" unless url';
  const IN_A_BLOCK = "rows.each { |row| transmit(url) }";

  it.each([
    ["before it writes it", ["transmit(url)", 'url = "/carts"'], ["/orders"]],
    ["after it writes it", ['url = "/carts"', "transmit(url)"], ["/carts"]],
    ["after a default", [DEFAULTED, "transmit(url)"], ["/orders"]],
    [
      "after a default for nil",
      ['url = "/carts" if url.nil?', "transmit(url)"],
      ["/orders"],
    ],
    ["after adding to it", ['url += "/1"', "transmit(url)"], ["/orders/1"]],
    ["in a block after a default", [DEFAULTED, IN_A_BLOCK], ["/orders"]],
    ["in a block after a write", ['url = "/carts"', IN_A_BLOCK], ["/carts"]],
    [
      "in a lambda that nothing calls",
      ['url = "/carts"', "go = -> { transmit(url) }"],
      ["/carts"],
    ],
    [
      "after a block whose own parameter has its text",
      ['rows.each { |url| url = "/carts" }', "transmit(url)"],
      ["/orders"],
    ],
  ])(
    "is what the caller passed or the write gave: %s",
    async (_when, body, paths) => {
      expect(await sent(body)).toEqual(paths);
    },
  );

  it.each([
    [
      "under a test suss can't settle",
      ['url = "/carts" if flag', "transmit(url)"],
    ],
    ["in a block", ['rows.each { url = "/carts" }', "transmit(url)"]],
    [
      "after the lambda that reads it",
      ["go = -> { transmit(url) }", "url = rows", "go.call"],
    ],
    [
      "by a block, which has a parameter with its text",
      ["rows.each { |url| transmit(url) }"],
    ],
    [
      "by a block, which may write its parameter again",
      ['rows.each { |url| url = "/carts" if flag; transmit(url) }'],
    ],
  ])(
    "isn't taken for what the caller passed when it's written %s",
    async (_where, body) => {
      expect(await sent(body)).toBeNull();
    },
  );

  it.each([
    ["", [DEFAULTED, "transmit(url)"]],
    [" in a block", [DEFAULTED, IN_A_BLOCK]],
  ])(
    "isn't taken for the default%s when nobody calls it",
    async (_where, body) => {
      expect(await sent(body, "")).toBeNull();
    },
  );
});

describe("a parameter its callers fill", () => {
  /**
   * The `subject = ...` line inside `Picker.pick`, evaluated against the
   * project's facts, with `callers` written in a class beside it.
   */
  async function pickedIn(callers: string): Promise<Value> {
    const { db, parsed } = await projectValues({
      "app/orders.rb": [
        "module Picker",
        "  def self.pick(code)",
        "    subject = code",
        "  end",
        "",
        "  def self.relay(n)",
        "    pick(n)",
        "  end",
        "end",
        "",
        "class Orders",
        callers,
        "end",
      ].join("\n"),
    });
    const root = (parsed[0] as EvaluatedFile).root;
    const pick = [...methodDefinitionsIn("orders.rb", root).values()].find(
      (one) => field(one, "name")?.text === "pick",
    ) as RbNode;
    return evaluatedValue(subjectNodeIn(field(pick, "body") as RbNode), db);
  }

  it("reads a hole when one caller passes a value nothing settles", async () => {
    const value = await pickedIn(
      [
        "  def from_request",
        "    Picker.pick(@code)",
        "  end",
        "",
        "  def fixed",
        '    Picker.pick("closed")',
        "  end",
      ].join("\n"),
    );
    expect(value.kind).toBe("hole");
  });

  it("reads a hole when a caller further out passes a value nothing settles", async () => {
    const value = await pickedIn(
      [
        "  def from_request",
        "    Picker.relay(@code)",
        "  end",
        "",
        "  def fixed",
        '    Picker.pick("closed")',
        "  end",
      ].join("\n"),
    );
    expect(value.kind).toBe("hole");
  });

  it("reads the literal when both callers pass the same one", async () => {
    const value = await pickedIn(
      [
        '  CLOSED = "closed"',
        "",
        "  def first",
        "    Picker.pick(CLOSED)",
        "  end",
        "",
        "  def second",
        "    Picker.pick(CLOSED)",
        "  end",
      ].join("\n"),
    );
    expect(literalOf(value)).toBe("closed");
  });

  it("reads the literal through a caller that passes on its own parameter", async () => {
    const value = await pickedIn(
      ["  def fixed", '    Picker.relay("closed")', "  end"].join("\n"),
    );
    expect(literalOf(value)).toBe("closed");
  });

  it("reads each construction's own argument under its site", async () => {
    const { db, parsed } = await projectValues({
      "app/client.rb": [
        "class Client",
        "  def initialize(base)",
        "    @base = base",
        "  end",
        "",
        "  def url",
        '    subject = "#{@base}/items"',
        "  end",
        "end",
        "",
        'USERS = Client.new("/users")',
        "OTHERS = Client.new(@base)",
      ].join("\n"),
    });
    const root = (parsed[0] as EvaluatedFile).root;
    const url = [...methodDefinitionsIn("client.rb", root).values()].find(
      (one) => field(one, "name")?.text === "url",
    ) as RbNode;
    const node = subjectNodeIn(field(url, "body") as RbNode);
    const sites = constructionSitesOf(node, db);
    expect(
      sites.map((site) => pathOf(evaluatedValue(node, db, undefined, site))),
    ).toEqual(["/users/items", "{base}/items"]);
  });
});

describe("what a parameter takes when a caller passes nothing", () => {
  it("reads a positional default and a keyword's, and quotes one worked out at run time", async () => {
    const tree = await parseRuby(
      "def fetch(url, method = :get, body = nil, retries: 3, at: Time.now, verbose:)\nend",
    );
    const [method] = methodDefinitionsIn("http.rb", tree.rootNode).values();

    expect(Object.fromEntries(parameterDefaults(method as RbNode))).toEqual({
      method: { type: "literal", value: "get" },
      body: { type: "literal", value: null },
      retries: { type: "literal", value: 3 },
      at: { type: "unresolved", sourceText: "Time.now" },
    });
  });

  it("quotes a default that only falls back to a literal, written there or in a method", async () => {
    const { parsed, db } = await projectValues({
      "portal.rb": [
        "class Portal",
        "  def title(locale = default_locale, format = usual_format, theme = ENV['THEME'] || 'light')",
        "  end",
        "",
        "  def default_locale",
        "    config_value('locale').presence || 'en'",
        "  end",
        "",
        "  def usual_format",
        "    'html'",
        "  end",
        "end",
      ].join("\n"),
    });
    const root = (parsed[0] as EvaluatedFile).root;
    const title = [...methodDefinitionsIn("portal.rb", root).values()].find(
      (one) => field(one, "name")?.text === "title",
    ) as RbNode;

    expect(Object.fromEntries(parameterDefaults(title, db))).toEqual({
      locale: { type: "unresolved", sourceText: "default_locale" },
      format: { type: "literal", value: "html" },
      theme: { type: "unresolved", sourceText: "ENV['THEME'] || 'light'" },
    });
  });
});
