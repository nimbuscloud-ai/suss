/**
 * The calls that run a function, asked from the function, in TypeScript,
 * Python and Ruby. Each program calls a function under another name and
 * from another file, a method on an instance, on the class and on a
 * subclass, a method on its own receiver, a constructor, a function
 * through a parameter, and a method through a subscript. Every call whose
 * callee comes to a function has to be on that function's list.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Node } from "ts-morph";
import { afterAll, describe, expect, it } from "vitest";

import {
  bindModule,
  emitModuleImportFacts,
  emitValueFacts as emitPythonFacts,
  parsePython,
  pythonFactSource,
} from "@suss/adapter-python";
import {
  collectFileConstants,
  emitConstantBindings,
  emitValueFacts as emitRubyFacts,
  parseRuby,
  rubyFactSource,
} from "@suss/adapter-ruby";
import { ResolutionStore, statedFactKey } from "@suss/adapter-typescript";
import { Database } from "@suss/datalog";
import { factCallOps } from "@suss/recognize/ops";
import { spanOfKey } from "@suss/resolution";
import { createTestProject } from "@suss/test-project";

import type { FileConstants } from "@suss/adapter-ruby";
import type { FactSource } from "@suss/extractor";
import type { Caller } from "@suss/resolution";

/** A program's functions and calls, by key. `runs` is the function that a call's callee comes to. */
interface Program {
  readonly functions: readonly { key: string; name: string }[];
  readonly calls: readonly { key: string; runs: string | null }[];
  readonly callers: ReadonlyMap<string, readonly Caller[]>;
  /** Whether a function may have callers that aren't among those, by its key. */
  readonly mayMissSome: ReadonlyMap<string, boolean>;
  readonly textOf: (key: string) => string;
}

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function onDisk(files: Record<string, string>): string {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-callers-")),
  );
  roots.push(root);
  for (const [name, source] of Object.entries(files)) {
    fs.writeFileSync(path.join(root, name), source);
  }
  return root;
}

function lines(...written: string[]): string {
  return `${written.join("\n")}\n`;
}

/** The source a node key spans, read off the file on disk. */
function spannedText(key: string): string {
  const span = spanOfKey(key);
  return span === null
    ? key
    : fs.readFileSync(span.file, "utf8").slice(span.start, span.end);
}

function typescriptProgram(files: Record<string, string>): Program {
  const project = createTestProject();
  const written = Object.entries(files).map(([name, source]) =>
    project.createSourceFile(`/src/${name}`, source),
  );
  const store = new ResolutionStore();
  const nodes = written.flatMap((file) => file.getDescendants());
  const byKey = new Map(
    nodes.map((node) => [statedFactKey(node, store), node]),
  );
  const named = nodes.flatMap((node) => {
    const name = nameOfFunction(node);
    return name === null ? [] : [{ node, name }];
  });
  const calls = nodes.filter(Node.isCallExpression).map((node) => {
    const runs = store.resolveCalledFunction(node.getExpression());
    return {
      key: statedFactKey(node, store),
      runs: runs === null ? null : statedFactKey(runs, store),
    };
  });
  const callers = store.callersOf(named.map(({ node }) => node));
  return {
    functions: named.map(({ node, name }) => ({
      key: statedFactKey(node, store),
      name,
    })),
    calls,
    callers,
    mayMissSome: new Map(
      named.map(({ node }) => [
        statedFactKey(node, store),
        store.mayHaveUnreadCallers(node),
      ]),
    ),
    textOf: (key) => byKey.get(key)?.getText() ?? key,
  };
}

function nameOfFunction(node: Node): string | null {
  if (Node.isFunctionDeclaration(node) || Node.isMethodDeclaration(node)) {
    return node.getName() ?? null;
  }

  return Node.isConstructorDeclaration(node) ? "constructor" : null;
}

async function pythonProgram(files: Record<string, string>): Promise<Program> {
  const root = onDisk(files);
  const db = new Database();
  for (const name of Object.keys(files)) {
    const file = path.join(root, name);
    const tree = await parsePython(fs.readFileSync(file, "utf8"));
    emitModuleImportFacts(db, file, bindModule(tree.rootNode), {
      roots: [root],
    });
    emitPythonFacts(db, file, tree.rootNode);
  }
  return programOf(db, pythonFactSource(db));
}

async function rubyProgram(files: Record<string, string>): Promise<Program> {
  const root = onDisk(files);
  const db = new Database();
  const constants: FileConstants[] = [];
  for (const name of Object.keys(files)) {
    const file = path.join(root, name);
    const tree = await parseRuby(fs.readFileSync(file, "utf8"));
    emitRubyFacts(db, file, tree.rootNode);
    constants.push(collectFileConstants(file, tree.rootNode));
  }
  emitConstantBindings(db, constants);
  return programOf(db, rubyFactSource(db));
}

/** The functions written with `def`, and every call, off the facts. */
function programOf(db: Database, source: FactSource): Program {
  const functions = db.facts("func").flatMap(([row]) => {
    const key = String(row);
    const name = /^def (?:self\.)?(\w+|\[\])/.exec(spannedText(key))?.[1];
    return name === undefined ? [] : [{ key, name }];
  });
  const calls = db.facts("call").map(([row]) => {
    const key = String(row);
    const runs = factCallOps(key, source)?.functionCalled?.()?.site?.() ?? null;
    return { key, runs };
  });
  const callers =
    source.callers?.callersOf(functions.map(({ key }) => key)) ?? new Map();
  const mayMissSome = new Map(
    functions.map(({ key }) => [
      key,
      source.callers?.mayHaveUnreadCallers(key) ?? false,
    ]),
  );
  return { functions, calls, callers, mayMissSome, textOf: spannedText };
}

function callersIn({
  functions,
  callers,
  textOf,
}: Program): Record<string, string[]> {
  return Object.fromEntries(
    functions.map(({ key, name }) => [
      name,
      (callers.get(key) ?? []).map(({ call }) => textOf(call)).sort(),
    ]),
  );
}

/** Each call whose callee comes to one of the functions, with whether it is on that function's list. */
function callsListed(program: Program): Record<string, boolean> {
  const { calls, callers, textOf } = program;
  return Object.fromEntries(
    calls.flatMap(({ key, runs }) => {
      const list = callers.get(runs ?? "");
      return list === undefined
        ? []
        : [[textOf(key), list.some(({ call }) => call === key)]];
    }),
  );
}

const TYPESCRIPT = {
  "shelf.ts": lines(
    "export function stock(n: number) { return n; }",
    "export class Shelf {",
    "  constructor(readonly size: number) {}",
    "  count(n: number) { return n; }",
    "  recount(n: number) { return this.count(n); }",
    "  static named(n: number) { return n; }",
    "}",
    "export class Low extends Shelf {}",
  ),
  "main.ts": lines(
    'import { Low, Shelf, stock as fill } from "./shelf";',
    "function add(n: number) { return n; }",
    "function passed(n: number) { return n; }",
    "function run(each: (n: number) => number) { return each(9); }",
    "add(1);",
    "const also = add;",
    "also(2);",
    "fill(3);",
    "const shelf = new Shelf(4);",
    "shelf.count(5);",
    "new Low(6).count(7);",
    "Shelf.named(8);",
    "shelf.recount(9);",
    "run(passed);",
  ),
};

const PYTHON = {
  "shelf.py": lines(
    "def stock(n):",
    "    return n",
    "class Shelf:",
    "    def __init__(self, size):",
    "        self.size = size",
    "    def __getitem__(self, n):",
    "        return n",
    "    def count(self, n):",
    "        return n",
    "    def recount(self, n):",
    "        return self.count(n)",
    "    @classmethod",
    "    def named(cls, n):",
    "        return n",
    "class Low(Shelf):",
    "    pass",
  ),
  "main.py": lines(
    "from shelf import Low, Shelf, stock as fill",
    "def add(n):",
    "    return n",
    "def passed(n):",
    "    return n",
    "def run(each):",
    "    return each(9)",
    "add(1)",
    "also = add",
    "also(2)",
    "fill(3)",
    "shelf = Shelf(4)",
    "shelf.count(5)",
    "Low(6).count(7)",
    "Shelf.named(8)",
    "shelf.recount(9)",
    "run(passed)",
    "shelf[10]",
    "plain = {}",
    "plain[11]",
    "Low(12)[13]",
  ),
};

const RUBY = {
  "shelf.rb": lines(
    "class Shelf",
    "  def initialize(size)",
    "    @size = size",
    "  end",
    "  def [](n)",
    "    n",
    "  end",
    "  def count(n)",
    "    n",
    "  end",
    "  def recount(n)",
    "    count(n)",
    "  end",
    "  def self.named(n)",
    "    n",
    "  end",
    "end",
    "class Low < Shelf",
    "end",
  ),
  "main.rb": lines(
    "class Main",
    "  def add(n)",
    "    n",
    "  end",
    "  def run",
    "    add(1)",
    "    self.add(2)",
    "    shelf = Shelf.new(4)",
    "    shelf.count(5)",
    "    Low.new(6).count(7)",
    "    Shelf.named(8)",
    "    shelf.recount(9)",
    "    shelf[10]",
    "    plain = {}",
    "    plain[11]",
    "    Low.new(12)[13]",
    "  end",
    "end",
  ),
};

const PROGRAMS: Record<string, () => Program | Promise<Program>> = {
  TypeScript: () => typescriptProgram(TYPESCRIPT),
  Python: () => pythonProgram(PYTHON),
  Ruby: () => rubyProgram(RUBY),
};

const EXPECTED: Record<string, Record<string, string[]>> = {
  TypeScript: {
    add: ["add(1)", "also(2)"],
    stock: ["fill(3)"],
    constructor: ["new Low(6)", "new Shelf(4)"],
    count: ["new Low(6).count(7)", "shelf.count(5)", "this.count(n)"],
    recount: ["shelf.recount(9)"],
    named: ["Shelf.named(8)"],
    passed: ["each(9)"],
    run: ["run(passed)"],
  },
  Python: {
    add: ["add(1)", "also(2)"],
    stock: ["fill(3)"],
    __init__: ["Low(12)", "Low(6)", "Shelf(4)"],
    __getitem__: ["Low(12)[13]", "shelf[10]"],
    count: ["Low(6).count(7)", "self.count(n)", "shelf.count(5)"],
    recount: ["shelf.recount(9)"],
    named: ["Shelf.named(8)"],
    passed: ["each(9)"],
    run: ["run(passed)"],
  },
  Ruby: {
    add: ["add(1)", "self.add(2)"],
    initialize: ["Low.new(12)", "Low.new(6)", "Shelf.new(4)"],
    "[]": ["Low.new(12)[13]", "shelf[10]"],
    count: ["Low.new(6).count(7)", "count(n)", "shelf.count(5)"],
    recount: ["shelf.recount(9)"],
    named: ["Shelf.named(8)"],
    run: [],
  },
};

/** A helper that a test file has for itself, which calls the function under test. */
const WITH_TESTS: Record<string, () => Program | Promise<Program>> = {
  TypeScript: () =>
    typescriptProgram({
      "stock.ts": lines(
        "export function stock(n: number) { return n; }",
        "stock(1);",
      ),
      "stock.test.ts": lines(
        'import { stock } from "./stock";',
        "function fetched(n: number) { return stock(n); }",
        'test("stock", () => { fetched(2); stock(3); });',
      ),
    }),
  Python: () =>
    pythonProgram({
      "stock.py": lines("def stock(n):", "    return n", "stock(1)"),
      "test_stock.py": lines(
        "from stock import stock",
        "def fetched(n):",
        "    return stock(n)",
        "def test_stock():",
        "    fetched(2)",
        "    stock(3)",
      ),
    }),
  Ruby: () =>
    rubyProgram({
      "stock.rb": lines(
        "class Stock",
        "  def self.stock(n)",
        "    n",
        "  end",
        "end",
        "class Main",
        "  def run",
        "    Stock.stock(1)",
        "  end",
        "end",
      ),
      "stock_test.rb": lines(
        "class StockTest < Minitest::Test",
        "  def fetched(n)",
        "    Stock.stock(n)",
        "  end",
        "  def test_stock",
        "    fetched(2)",
        "    Stock.stock(3)",
        "  end",
        "end",
      ),
    }),
};

/** A class with a method of its own, and the ways for the class to go where a call doesn't mention it. */
interface ClassMethod {
  /** The class, `Config.read(2)`, and the lines of one way. */
  readonly program: (way: readonly string[]) => Program | Promise<Program>;
  /** Each way ends in a call that passes 1. */
  readonly ways: Record<string, readonly string[]>;
}

const CLASS_METHODS: Record<string, ClassMethod> = {
  TypeScript: {
    program: (way) =>
      typescriptProgram({
        "config.ts": lines(
          'import { registry } from "registry";',
          "class Config { static read(n: number) { return n; } }",
          "Config.read(2);",
          ...way,
        ),
      }),
    ways: {
      "a library": ["registry.add(Config);", "registry.last().read(1);"],
      "a collection": [
        "const kinds = { main: Config };",
        "function pick(kind: string) { return kinds[kind].read(1); }",
      ],
      "a parameter": [
        "function use(kind) { return kind.read(1); }",
        "use(Config);",
      ],
      "another name": ["const kept = Config;", "kept.read(1);"],
    },
  },
  Python: {
    program: (way) =>
      pythonProgram({
        "config.py": lines(
          "from registry import registry",
          "class Config:",
          "    @classmethod",
          "    def read(cls, n):",
          "        return n",
          "Config.read(2)",
          ...way,
        ),
      }),
    ways: {
      "a library": ["registry.add(Config)", "registry.last().read(1)"],
      "a collection": [
        'kinds = {"main": Config}',
        "def pick(kind):",
        "    return kinds[kind].read(1)",
      ],
      "a parameter": [
        "def use(kind):",
        "    return kind.read(1)",
        "use(Config)",
      ],
      "another name": ["kept = Config", "kept.read(1)"],
    },
  },
  Ruby: {
    program: (way) =>
      rubyProgram({
        "config.rb": lines(
          "class Config",
          "  def self.read(n)",
          "    n",
          "  end",
          "end",
          "class Main",
          "  def run(which)",
          "    Config.read(2)",
          ...way,
          "  end",
          "end",
        ),
      }),
    ways: {
      "a library": ["    Registry.add(Config)", "    Registry.last.read(1)"],
      "a collection": [
        "    kinds = { main: Config }",
        "    kinds[which].read(1)",
      ],
      "a parameter": [
        "    use(Config)",
        "  end",
        "  def use(kind)",
        "    kind.read(1)",
      ],
      "another name": ["    kept = Config", "    kept.read(1)"],
    },
  },
};

describe.each(Object.entries(CLASS_METHODS))(
  "in %s, a class's own method",
  (_, { program, ways }) => {
    const callersWith = async (way: readonly string[]) => {
      const read = await program(way);
      const [fn] = read.functions.filter(({ name }) => name === "read");
      return {
        found: callersIn(read).read ?? [],
        mayMissSome: read.mayMissSome.get(fn?.key ?? ""),
      };
    };

    it("has no others when every call mentions the class", async () => {
      expect(await callersWith([])).toEqual({
        found: ["Config.read(2)"],
        mayMissSome: false,
      });
    });

    it.each(Object.entries(ways))(
      "has the call on what comes through %s, or says that it may have more",
      async (_way, way) => {
        const { found, mayMissSome } = await callersWith(way);
        expect(found).toContain("Config.read(2)");
        expect(found.length === 2 || mayMissSome).toBe(true);
      },
    );
  },
);

it.each(Object.entries(WITH_TESTS))(
  "in %s, a test's own helper has its callers, and a test doesn't call production code",
  async (_, read) => {
    const { fetched, stock } = callersIn(await read());
    expect(fetched).toEqual(["fetched(2)"]);
    expect(stock).toEqual([expect.stringMatching(/stock\(1\)$/)]);
  },
);

describe.each(Object.entries(PROGRAMS))("in %s", (language, read) => {
  it("the calls that run a function are found from the function", async () => {
    const program = await read();
    expect(callersIn(program)).toEqual(EXPECTED[language]);
  });

  it("a call whose callee comes to the function is on its list", async () => {
    const listed = callsListed(await read());
    expect(Object.keys(listed).length).toBeGreaterThan(4);
    expect(new Set(Object.values(listed))).toEqual(new Set([true]));
  });
});
