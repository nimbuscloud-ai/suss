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

import { children, field, isFunction } from "../ast.js";
import { exceptTakes } from "../exceptionClasses.js";
import { emitValueFacts, nodeId } from "../facts/values.js";
import { emitModuleImportFacts } from "../facts.js";
import { findPythonFiles } from "../index.js";
import { parsePython } from "../parser.js";
import { settledConditionOf } from "../paths/settledConditions.js";
import { bindModule } from "../scope.js";
import {
  bindEvaluator,
  constructionSitesOf,
  evaluatedValue,
  forgetEvaluations,
  parameterDefaults,
  stringValueOf,
} from "./evaluator.js";
import { pythonTruthiness } from "./truthiness.js";

import type { Value } from "@suss/values";
import type { PyNode } from "../parser.js";
import type { EvaluatedFile } from "./evaluator.js";

/** The right side of the module-level `subject = ...` line. */
function subjectNodeIn(root: PyNode): PyNode {
  for (const statement of children(root)) {
    const inner = children(statement)[0];
    if (
      statement.type !== "expression_statement" ||
      inner?.type !== "assignment"
    ) {
      continue;
    }
    if (field(inner, "left")?.text === "subject") {
      const right = field(inner, "right");
      if (right !== null) {
        return right;
      }
    }
  }
  throw new Error("no subject assignment");
}

/** The subject of a single file, followed through the engine's own scope walk. */
async function subjectOf(source: string): Promise<Value> {
  const tree = await parsePython(source);
  return evaluatedValue(subjectNodeIn(tree.rootNode));
}

async function literal(source: string): Promise<string | null> {
  return literalOf(await subjectOf(source));
}

function literalsIn(value: Value): string[] {
  return [...(literalsOf(value, 9) ?? [])].sort();
}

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
  const definitions = new Map<string, PyNode>();
  for (const file of findPythonFiles(dir)) {
    const tree = await parsePython(fs.readFileSync(file, "utf8"));
    const module = bindModule(tree.rootNode);
    emitModuleImportFacts(db, file, module, { roots: [dir] });
    emitValueFacts(db, file, tree.rootNode);
    for (const fn of functionsIn(tree.rootNode)) {
      definitions.set(nodeId(file, fn), fn);
    }
    parsed.push({ file, root: tree.rootNode, module });
  }
  bindEvaluator(
    db,
    { files: parsed, definitions },
    undefined,
    undefined,
    (raise, classes) => exceptTakes(raise, classes, db),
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

function functionsIn(node: PyNode): PyNode[] {
  const found = isFunction(node) ? [node] : [];
  return [...found, ...children(node).flatMap(functionsIn)];
}

describe("literals and names", () => {
  it("reads a string literal", async () => {
    expect(await literal('subject = "/v1"')).toBe("/v1");
  });

  it("follows a module-level name", async () => {
    expect(await literal('PREFIX = "/api"\nsubject = PREFIX')).toBe("/api");
  });

  it("concatenates strings with +", async () => {
    expect(await literal('BASE = "/api"\nsubject = BASE + "/v1" + "/x"')).toBe(
      "/api/v1/x",
    );
  });

  it("reads an f-string over a known name", async () => {
    expect(await literal('v = "v2"\nsubject = f"/api/{v}/x"')).toBe(
      "/api/v2/x",
    );
  });

  it("halves the doubled braces of an f-string it settles", async () => {
    expect(
      await literal('PREFIX = "/v1"\nsubject = f"{PREFIX}/items/{{id}}"'),
    ).toBe("/v1/items/{id}");
  });

  it("leaves a hole in an f-string over an unknown name", async () => {
    expect(await route('subject = f"/api/{version}/x"')).toBe(
      "/api/{version}/x",
    );
  });

  it("reads adjacent string literals as one", async () => {
    expect(await literal('subject = "/api" "/v1"')).toBe("/api/v1");
  });

  it("takes the last write to a name", async () => {
    expect(await literal('p = "/a"\np = "/b"\nsubject = p')).toBe("/b");
  });

  it("appends with +=", async () => {
    expect(await literal('p = "/a"\np += "/b"\nsubject = p')).toBe("/a/b");
  });

  it("reads a number and a boolean", async () => {
    const value = await subjectOf("subject = 200");
    expect(value.kind === "constant" && value.options).toEqual([200]);
    const flag = await subjectOf("subject = True");
    expect(flag.kind === "constant" && flag.options).toEqual([true]);
  });
});

describe("formatting", () => {
  it("fills str.format placeholders in order", async () => {
    expect(await literal('v = "v1"\nsubject = "/api/{}/x".format(v)')).toBe(
      "/api/v1/x",
    );
  });

  it("leaves a named format placeholder as a hole", async () => {
    expect(await route('subject = "/api/{version}/x".format(version=v)')).toBe(
      "/api/{version}/x",
    );
  });

  it("fills a percent placeholder", async () => {
    expect(await literal('v = "v1"\nsubject = "/api/%s/x" % v')).toBe(
      "/api/v1/x",
    );
  });

  it("fills percent placeholders from a tuple", async () => {
    expect(await literal('subject = "/%s/%s" % ("a", "b")')).toBe("/a/b");
  });

  it("joins a list of strings", async () => {
    expect(
      await literal('parts = ["api", "v1"]\nsubject = "/" + "/".join(parts)'),
    ).toBe("/api/v1");
  });

  it("sees an append before the join", async () => {
    expect(
      await literal(
        'parts = ["api"]\nparts.append("v1")\nsubject = "/".join(parts)',
      ),
    ).toBe("api/v1");
  });

  it("strips whitespace off a literal", async () => {
    expect(await literal('subject = "  /x ".strip()')).toBe("/x");
    expect(await literal('subject = "  /x ".lstrip()')).toBe("/x ");
    expect(await literal('subject = "  /x ".rstrip()')).toBe("  /x");
  });

  it("leaves a strip with an argument, or of an unknown string, as a hole", async () => {
    expect(await literal('subject = "/x/".rstrip("/")')).toBeNull();
    expect(await literal('subject = ("/x" + p).strip()')).toBeNull();
  });

  it("leaves a format or percent over an unknown template as a hole", async () => {
    expect((await subjectOf('subject = template.format("a")')).kind).toBe(
      "hole",
    );
    expect((await subjectOf('subject = template % "a"')).kind).toBe("hole");
    expect((await subjectOf('subject = "/{:{}}".format("a", 5)')).kind).toBe(
      "hole",
    );
  });

  it("sees an extend and a splat before the join", async () => {
    expect(
      await literal(
        'parts = ["a"]\nparts.extend(["b"])\nsubject = "/".join(parts)',
      ),
    ).toBe("a/b");
    expect(
      await literal(
        'base = ["a"]\nparts = [*base, "b"]\nsubject = "/".join(parts)',
      ),
    ).toBe("a/b");
  });

  it("converts through str()", async () => {
    expect(await literal('subject = "/v" + str(2)')).toBe("/v2");
    expect(await literal('subject = "/v" + str(1.5)')).toBe("/v1.5");
  });

  it.each([
    ["None", "None"],
    ["True", "True"],
    ["False", "False"],
    ["1", "1"],
    ["1.0", "1.0"],
    ["1.0 + 1", "2.0"],
  ])("writes %s into a string as Python does", async (source, written) => {
    const set = `v = ${source}\n`;
    expect(await literal(`${set}subject = f"/{v}"`)).toBe(`/${written}`);
    expect(await literal(`${set}subject = "/" + str(v)`)).toBe(`/${written}`);
    expect(await literal(`${set}subject = "/{}".format(v)`)).toBe(
      `/${written}`,
    );
    expect(await literal(`${set}subject = "/%s" % v`)).toBe(`/${written}`);
  });

  it("leaves a hole where one path has 1 and another 1.0", async () => {
    expect(
      await literal('v = 1 if flag else 1.0\nsubject = f"/{v}"'),
    ).toBeNull();
  });

  it("leaves a hole where Python refuses a value that isn't a string", async () => {
    expect(await literal('subject = "/" + None')).toBeNull();
    expect(await literal('subject = "/".join(["a", 1])')).toBeNull();
    expect(await literal('subject = "/%d" % 1.5')).toBe("/1");
    expect(await literal('subject = "/%d" % None')).toBeNull();
  });

  it.each([
    ['"/%02d" % page', "/05"],
    ['"/%s%%" % kind', "/a%"],
    ['"/%(id)s/%(page)02d" % {"id": kind, "page": page}', "/a/05"],
    ['"/%r" % kind', "/'a'"],
    ['"/{:02d}/{:03}".format(page, page)', "/05/005"],
    ['"/{1}/{0}/{0}".format(page, kind)', "/a/5/5"],
    ['"/{page:02d}/{id!s}".format(id=kind, page=page)', "/05/a"],
    ['"/{!r}/{{{}}}".format(kind, page)', "/'a'/{5}"],
    ['f"/{page:02d}/{page:d}/{{{page:03}}}"', "/05/5/{005}"],
    ['f"/{kind!r}/{kind!s}/{kind:s}"', "/'a'/a/a"],
    ['f"/orders?{page=}&{kind = !s}"', "/orders?page=5&kind = a"],
  ])("writes %s as Python does", async (format, written) => {
    expect(await literal(`page = 5\nkind = "a"\nsubject = ${format}`)).toBe(
      written,
    );
  });

  it.each([
    ['"/%.1f/%s" % (ratio, kind)', "/{value}/a"],
    ['"/%5d" % page', "/{value}"],
    ['"/%(id)s" % known', "/{id}"],
    ['"/{:.1f}".format(ratio)', "/{value}"],
    ['"/{ratio:.1f}".format(ratio=ratio)', "/{ratio}"],
    ['"/{user.id}".format(user=page)', "/{user.id}"],
    ['"/{id}".format(**known)', "/{id}"],
    ['f"/{ratio:.1f}/{kind}"', "/{ratio}/a"],
    ['f"/{kind:>5}/{kind!r:>5}"', "/{kind}/{kind}"],
    ['f"/{page:{width}}"', "/{page}"],
    ['f"/{order_id:05d}"', "/{order_id}"],
  ])("leaves a hole in %s for what it can't write", async (format, written) => {
    expect(
      await route(`page = 5\nkind = "a"\nratio = 1.25\nsubject = ${format}`),
    ).toBe(written);
  });
});

describe("branches and choices", () => {
  it("takes the arm a settled condition picks", async () => {
    expect(
      await literal(
        'flag = True\nif flag:\n    p = "/a"\nelse:\n    p = "/b"\nsubject = p',
      ),
    ).toBe("/a");
  });

  it("joins both arms when the condition is unknown", async () => {
    expect(
      await route('if flag:\n    p = "/a"\nelse:\n    p = "/b"\nsubject = p'),
    ).toBe("(/a|/b)");
  });

  it("keeps a segment one arm builds around holes to one segment", async () => {
    expect(
      await route(
        'prefix = "latest" if flag else f"v{major}.{minor}"\nsubject = f"{base}/{prefix}/archive.tar.gz"',
      ),
    ).toBe("{base}/{value}/archive.tar.gz");
  });

  it("reads an optional query string as a hole that may be empty", async () => {
    expect(
      await route(
        "subject = f\"{base}/events{'?' + params if params else ''}\"",
      ),
    ).toBe("{base}/events{value?}");
  });

  it("leaves out a value only an arm that raises keeps", async () => {
    expect(
      await route(
        [
          'base = ""',
          'if kind == "shipping":',
          '    base = "/shipping/v3"',
          'elif kind == "returns":',
          '    base = "/returns/v2"',
          "else:",
          "    raise ValueError(kind)",
          'subject = base + "/orders"',
        ].join("\n"),
      ),
    ).toBe("(/returns/v2|/shipping/v3)/orders");
  });

  it("keeps running after a raise an except in the same function catches", async () => {
    const { subject } = await projectValues({
      "app.py": [
        "def pick():",
        "    try:",
        "        raise ValueError()",
        "    except ValueError:",
        "        pass",
        '    return "/after"',
        "",
        "subject = pick()",
        "",
      ].join("\n"),
    });
    expect(literalOf(subject("app.py"))).toBe("/after");
  });

  it("gives a function only the values of the paths that do not raise", async () => {
    const { subject } = await projectValues({
      "app.py": [
        "def pick(flag):",
        "    if flag:",
        '        return "/on"',
        '    raise ValueError("off")',
        "",
        "subject = pick(x)",
        "",
      ].join("\n"),
    });
    expect(literalOf(subject("app.py"))).toBe("/on");
  });

  it("follows an elif chain", async () => {
    expect(
      await literal(
        'n = 2\nif n == 1:\n    p = "/a"\nelif n == 2:\n    p = "/b"\nelse:\n    p = "/c"\nsubject = p',
      ),
    ).toBe("/b");
  });

  it("keeps the earlier write when no arm of an elif chain is taken", async () => {
    expect(
      await literal(
        'p = "/c"\nn = 3\nif n == 1:\n    p = "/a"\nelif n == 2:\n    p = "/b"\nsubject = p',
      ),
    ).toBe("/c");
  });

  it("runs the statements before a read in the else after an elif", async () => {
    const { db, parsed } = await projectValues({
      "app.py": [
        'if kind == "a":',
        '    parts = ["a"]',
        'elif kind == "b":',
        '    parts = ["b"]',
        "else:",
        '    parts = ["c"]',
        '    parts.append("d")',
        '    send("/".join(parts))',
        "",
      ].join("\n"),
    });
    const send = (parsed[0] as EvaluatedFile).root
      .descendantsOfType("call")
      .find((call) => field(call as PyNode, "function")?.text === "send");
    const [url] = children(field(send as PyNode, "arguments"));
    expect(literalOf(evaluatedValue(url as PyNode, db))).toBe("c/d");
  });

  it("runs a try body and its finally", async () => {
    expect(
      await literal(
        'try:\n    p = "/a"\nfinally:\n    p = p + "/b"\nsubject = p',
      ),
    ).toBe("/a/b");
  });

  it.each([
    ["returns", ['return "a"'], ['return "b"'], ["b"]],
    [
      "returns on some paths",
      ['return "a"'],
      ["if flag:", '    return "b"'],
      ["a", "b"],
    ],
    ["returns after a raise", ["raise ValueError()"], ['return "b"'], ["b"]],
    [
      "returns a name the body sets",
      ['code = "c"', "return code"],
      ["return code"],
      ["c"],
    ],
    ["sets a name the body returned", ["return code"], ['code = "b"'], ["a"]],
  ])(
    "gives what a function returns when its finally %s",
    async (_, steps, cleanup, given) => {
      const { subject } = await projectValues({
        "app.py": [
          "def pick(flag):",
          '    code = "a"',
          "    try:",
          ...steps.map((line) => `        ${line}`),
          "    finally:",
          ...cleanup.map((line) => `        ${line}`),
          "",
          "subject = pick(x)",
          "",
        ].join("\n"),
      });
      expect(literalsOf(subject("app.py"), 9)).toEqual(given);
    },
  );

  it.each([
    [
      "an except after a call",
      ["load()", 'return "a"'],
      ["except KeyError:", '    return "b"'],
      ["a", "b"],
    ],
    [
      "an except after nothing that may fail",
      ['return "a"'],
      ["except KeyError:", '    return "b"'],
      ["a"],
    ],
    [
      "the else instead of the except",
      ["load()"],
      [
        "except KeyError as error:",
        '    return "b"',
        "else:",
        '    return "a"',
      ],
      ["a", "b"],
    ],
    [
      "an except that sets a name",
      ["load()", 'code = "a"'],
      ["except KeyError:", '    code = "b"', "return code"],
      ["a", "b"],
    ],
    [
      "each except of a call",
      ["load()", 'return "a"'],
      [
        "except KeyError:",
        '    return "b"',
        "except (OSError, ValueError):",
        '    return "c"',
      ],
      ["a", "b", "c"],
    ],
    [
      "the except for the class it raises",
      ["raise KeyError()"],
      [
        "except ValueError:",
        '    return "a"',
        "except LookupError:",
        '    return "b"',
        "except Exception:",
        '    return "c"',
      ],
      ["b"],
    ],
    [
      "an except for another class",
      ["if flag:", "    raise KeyError()", 'return "a"'],
      ["except ValueError:", '    return "b"'],
      ["a"],
    ],
    [
      "an except that raises again",
      ["load()", 'return "a"'],
      ["except KeyError:", "    raise"],
      ["a"],
    ],
  ])("gives a function's values with %s", async (_, steps, clauses, given) => {
    const { subject } = await projectValues({
      "app.py": [
        "def pick(flag):",
        '    code = "a"',
        "    try:",
        ...steps.map((line) => `        ${line}`),
        ...clauses.map((line) => `    ${line}`),
        "",
        "subject = pick(x)",
        "",
      ].join("\n"),
    });
    expect(literalsIn(subject("app.py"))).toEqual(given);
  });

  it("runs the body of a with", async () => {
    expect(
      await literal('with open("f") as fh:\n    p = "/a"\nsubject = p + "/b"'),
    ).toBe("/a/b");
  });

  it("reads a conditional expression", async () => {
    expect(
      await literal('debug = False\nsubject = "/dev" if debug else "/prod"'),
    ).toBe("/prod");
  });

  it("reads `or` as the other side when one side is unknown", async () => {
    expect(await literal('subject = unknown or "/v1"')).toBe("/v1");
  });

  it("reads `and` as the right side when the left is truthy", async () => {
    expect(await literal('subject = "/a" and "/b"')).toBe("/b");
    expect(await literal('subject = "" and "/b"')).toBe("");
  });

  it("decides `!=`, `is`, `is not` and `not` over settled values", async () => {
    const arm = (condition: string) =>
      literal(
        `flag = None\nn = 1\nif ${condition}:\n    p = "/a"\nelse:\n    p = "/b"\nsubject = p`,
      );
    expect(await arm("n != 1")).toBe("/b");
    expect(await arm("flag is None")).toBe("/a");
    expect(await arm("flag is not None")).toBe("/b");
    expect(await arm("not flag")).toBe("/a");
  });

  it("gives up on a loop body it cannot bound", async () => {
    const value = await subjectOf(
      'items = []\nwhile more():\n    items.append("/x")\nsubject = "".join(items)',
    );
    expect(literalOf(value)).toBeNull();
  });

  it("reads an environment default", async () => {
    expect(
      await literal('import os\nsubject = os.environ.get("PREFIX", "/v1")'),
    ).toBe("/v1");
    expect(
      await literal('import os\nsubject = os.getenv("PREFIX", "/v2")'),
    ).toBe("/v2");
  });

  it.each([
    'import os\nsubject = os.getenv("PREFIX") + "/x"',
    'import os\nsubject = os.environ["PREFIX"] + "/x"',
    "import os\nsubject = f\"{os.environ['PREFIX']}/x\"",
    'from os import environ\nsubject = environ["PREFIX"] + "/x"',
    'from os import environ as env\nsubject = env["PREFIX"] + "/x"',
  ])(
    "names an environment read with no default after the variable: %s",
    async (source) => {
      expect(await route(source)).toBe("{PREFIX}/x");
    },
  );

  it("gives an entry of any other mapping no such name", async () => {
    expect(await route('subject = settings["PREFIX"] + "/x"')).toBe(
      "{param}/x",
    );
  });

  it.each([
    ["import os\n", 'os.environ["AREA"]'],
    ["import os\n", 'os.environ.get("AREA")'],
    ["import os\n", 'os.getenv("AREA")'],
    ["from os import environ\n", 'environ["AREA"]'],
    ["from os import environ as env\n", 'env["AREA"]'],
    ["from os import getenv\n", 'getenv("AREA")'],
    ['import os\nAREA = os.environ["AREA"]\n', "AREA"],
    ['import os\nAREA = os.environ["AREA"]\n', "str(AREA)"],
  ])(
    "knows a part of a path as an environment variable: %s%s",
    async (before, read) => {
      const value = await subjectOf(
        `${before}subject = f"/api/{${read.replaceAll('"', "'")}}/orders"`,
      );
      expect(pathOf(value)).toBe("/api/{AREA}/orders");
      expect(environmentPartsOf(value)).toEqual(["AREA"]);
    },
  );

  it("knows one whose name is worked out", async () => {
    const value = await subjectOf(
      'import os\nsubject = "/api/" + os.environ[key]',
    );
    expect(environmentPartsOf(value)).toHaveLength(1);
  });

  it.each(['settings["AREA"]', "area", 'int(os.environ["AREA"])'])(
    "knows nothing of the kind for %s",
    async (read) => {
      const value = await subjectOf(
        `import os\nsubject = "/api/" + ${read} + "/orders"`,
      );
      expect(environmentPartsOf(value)).toEqual([]);
    },
  );

  it("names an environment read that passes no variable as a value", async () => {
    expect(await route('import os\nsubject = os.environ.get() + "/x"')).toBe(
      "{value}/x",
    );
  });

  it("joins path segments through os.path.join", async () => {
    expect(
      await literal('import os\nsubject = os.path.join("/api", "v1", "x")'),
    ).toBe("/api/v1/x");
    expect(
      await literal('from os.path import join\nsubject = join("/api", "v1")'),
    ).toBe("/api/v1");
    expect(
      await literal('import os.path\nsubject = os.path.join("/api", "v1")'),
    ).toBe("/api/v1");
  });
});

describe("records and sequences", () => {
  it("reads a field off a dictionary", async () => {
    expect(
      await literal('cfg = {"prefix": "/api"}\nsubject = cfg["prefix"]'),
    ).toBe("/api");
  });

  it("reads an element off a list", async () => {
    expect(await literal('items = ["/a", "/b"]\nsubject = items[1]')).toBe(
      "/b",
    );
  });

  it("reads through a spread dictionary", async () => {
    expect(
      await literal(
        'base = {"prefix": "/api"}\ncfg = {**base, "x": 1}\nsubject = cfg["prefix"]',
      ),
    ).toBe("/api");
  });

  it("reads a field whose key is a name", async () => {
    expect(
      await literal('k = "prefix"\ncfg = {k: "/api"}\nsubject = cfg["prefix"]'),
    ).toBe("/api");
  });

  it.each([
    [
      "a tuple written in the statement",
      'a, b = "/x", "/y"\nsubject = b',
      "/y",
    ],
    ["a list under a name", 'l = ["/x", "/y"]\na, b = l\nsubject = b', "/y"],
    ["a tuple in a tuple", 'a, (b, c) = "/x", ("/y", "/z")\nsubject = c', "/z"],
    ["a starred name", 'a, *b = "/x", "/y"\nsubject = a', "/x"],
  ])("unpacks %s", async (_name, source, expected) => {
    expect(await literal(source)).toBe(expected);
  });

  it.each([
    ["what a call gives", "a, b = pair()\nsubject = a"],
    ["a starred name", 'a, *b = "/x", "/y"\nsubject = b'],
    ["a name after a starred one", 'a, *b, c = "/x", "/y"\nsubject = c'],
    ["a field", 'cfg = other\ncfg.a, b = "/x", "/y"\nsubject = cfg'],
  ])("doesn't read %s that is unpacked", async (_name, source) => {
    expect((await subjectOf(source)).kind).toBe("hole");
  });

  it("reads what a dictionary has under a key, or the default for a missing one", async () => {
    const cfg = 'cfg = {"prefix": "/api"}\n';
    expect(await literal(`${cfg}subject = cfg.get("prefix", "/x")`)).toBe(
      "/api",
    );
    expect(await literal(`${cfg}subject = cfg.pop("prefix")`)).toBe("/api");
    expect(await literal(`${cfg}subject = cfg.get("other", "/x")`)).toBe("/x");
  });

  it("keeps two kinds of key apart in a method that reads or removes one", async () => {
    const cfg = 'cfg = {1: "/number"}\n';
    expect(await literal(`${cfg}subject = cfg.get(1, "/x")`)).toBe("/number");
    expect(await literal(`${cfg}subject = cfg.get("1", "/x")`)).toBe("/x");
    expect(await literal(`${cfg}cfg.pop("1", None)\nsubject = cfg[1]`)).toBe(
      "/number",
    );
  });

  it("keeps the number 1 and the string 1 apart as keys", async () => {
    const at = (table: string, key: string) =>
      literal(`table = ${table}\nsubject = table[${key}]`);
    expect(await at('{1: "/number"}', "1")).toBe("/number");
    expect(await at('{1: "/number"}', '"1"')).toBeNull();
    expect(await at('{"1": "/text"}', '"1"')).toBe("/text");
    expect(await at('{"1": "/text"}', "1")).toBeNull();
    expect(await at('{True: "/on", "true": "/text", 2: "/two"}', "2")).toBe(
      "/two",
    );
  });

  it("leaves a hole for a key the dict doesn't have, where Python raises", async () => {
    const at = (table: string, key: string) =>
      route(`table = ${table}\nsubject = f"/items/{table[${key}]}"`);
    expect(await at('{1: "a"}', '"1"')).toBe("/items/{param}");
    expect(await at('{"one": "a"}', '"two"')).toBe("/items/{param}");
  });

  it("doesn't know what either key has when a dict has both", async () => {
    const table = 'table = {1: "/number", "1": "/text"}\n';
    expect((await subjectOf(`${table}subject = table[1]`)).kind).toBe("hole");
    expect((await subjectOf(`${table}subject = table["1"]`)).kind).toBe("hole");
    const written = 'table = {1: "/number"}\ntable["1"] = "/text"\n';
    expect((await subjectOf(`${written}subject = table[1]`)).kind).toBe("hole");
  });

  it("keeps two kinds of key apart in a dict from another file", async () => {
    const { subject } = await projectValues({
      "tables.py": 'ROUTES = {1: "/number"}\n',
      "a.py": "from tables import ROUTES\nsubject = ROUTES[1]\n",
      "b.py": 'from tables import ROUTES\nsubject = ROUTES["1"]\n',
    });
    expect(literalOf(subject("a.py"))).toBe("/number");
    expect(literalOf(subject("b.py"))).toBeNull();
  });

  it("leaves an annotation without a value, a slice and a chained comparison alone", async () => {
    expect((await subjectOf("p: str\nsubject = p")).kind).toBe("hole");
    expect((await subjectOf('items = ["/a"]\nsubject = items[1:]')).kind).toBe(
      "hole",
    );
    expect(
      await literal('n = 2\nsubject = "/a" if 1 < n < 3 else "/b"'),
    ).toBeNull();
  });

  it("skips a comment inside a dictionary", async () => {
    expect(
      await literal(
        'cfg = {\n    "prefix": "/api",  # the mount point\n}\nsubject = cfg["prefix"]',
      ),
    ).toBe("/api");
  });
});

describe("functions", () => {
  it("loses a list a callback handed to an unknown call can reach", async () => {
    const value = await subjectOf(
      'parts = ["a"]\nregister(lambda: parts.append("b"))\nsubject = "/".join(parts)',
    );
    expect(literalOf(value)).toBeNull();
    const withParameter = await subjectOf(
      'parts = ["a"]\nregister(lambda x: parts.append(x, sep=""))\nsubject = "/".join(parts)',
    );
    expect(literalOf(withParameter)).toBeNull();
  });

  it("widens a name a nested function calls an unmodelled method on", async () => {
    expect(
      await literal(
        'cfg = {"prefix": "/a"}\ndef setup():\n    cfg.update(prefix="/b")\nsubject = cfg["prefix"]',
      ),
    ).toBeNull();
    expect(
      await literal(
        'BASE = "/api"\ndef setup():\n    return BASE.rstrip("/")\nsubject = BASE + "/x"',
      ),
    ).toBe("/api/x");
  });

  it("leaves a call it cannot place as a hole", async () => {
    for (const source of [
      'subject = handlers["x"]("/y")',
      'subject = unknown.thing("/x")',
      'f = make()\nsubject = f("/x")',
      'from .lib import join\nsubject = join("/a", "b")',
      'import os\nsubject = os("/x")',
      'import join\nsubject = join("/a", "b")',
      'def join(a, b):\n    return a\n\nsubject = join("/a", "b")',
      'subject = handlers["x"].getenv("K")',
    ]) {
      expect((await subjectOf(source)).kind).toBe("hole");
    }
  });
  it("evaluates a call site's argument inside the function body", async () => {
    const { subject } = await projectValues({
      "app.py": [
        "def prefixed(p):",
        '    return "/v1" + p',
        "",
        'subject = prefixed("/x")',
        "",
      ].join("\n"),
    });
    expect(literalOf(subject("app.py"))).toBe("/v1/x");
  });

  it("evaluates what a staticmethod's first parameter is passed", async () => {
    const { subject } = await projectValues({
      "app.py": [
        "class Paths:",
        "    @staticmethod",
        "    def prefixed(p):",
        '        return "/v1" + p',
        "",
        'subject = Paths.prefixed("/x")',
        "",
      ].join("\n"),
    });
    expect(literalOf(subject("app.py"))).toBe("/v1/x");
  });

  it("evaluates what a method called through its class is passed after self", async () => {
    const { subject } = await projectValues({
      "app.py": [
        "class Base:",
        "    def prefixed(self, p):",
        '        return "/v1" + p',
        "",
        "class Paths(Base):",
        "    def path(self):",
        '        return Base.prefixed(self, "/x")',
        "",
        "subject = Paths().path()",
        "",
      ].join("\n"),
    });
    expect(literalOf(subject("app.py"))).toBe("/v1/x");
  });

  it("reads a module constant from inside a function", async () => {
    const { subject } = await projectValues({
      "app.py": [
        'BASE = "/api"',
        "",
        "def make():",
        '    return BASE + "/x"',
        "",
        "subject = make()",
        "",
      ].join("\n"),
    });
    expect(literalOf(subject("app.py"))).toBe("/api/x");
  });

  it("runs the function an imported name is set to with the arguments of that call", async () => {
    const { subject } = await projectValues({
      "settings.py": [
        "def join(name):",
        '    return "/api/" + name',
        "",
        "def outer(name):",
        "    return join(name)",
        "",
        'FIRST = join("a")',
        'SECOND = join("b")',
        'THIRD = outer("c")',
        'FOURTH = outer("d")',
        "",
      ].join("\n"),
      "first.py": "from settings import FIRST\n\nsubject = FIRST\n",
      "second.py": "from settings import SECOND\n\nsubject = SECOND\n",
      "third.py": "from settings import THIRD\n\nsubject = THIRD\n",
      "fourth.py": "from settings import FOURTH\n\nsubject = FOURTH\n",
    });
    expect(
      ["first.py", "second.py", "third.py", "fourth.py"].map((file) =>
        literalOf(subject(file)),
      ),
    ).toEqual(["/api/a", "/api/b", "/api/c", "/api/d"]);
  });

  it("follows a name imported from another file", async () => {
    const { subject } = await projectValues({
      "settings.py": 'PREFIX = "/api/v1"\n',
      "app.py": 'from settings import PREFIX\n\nsubject = PREFIX + "/x"\n',
    });
    expect(literalOf(subject("app.py"))).toBe("/api/v1/x");
  });

  it("follows an imported name computed from another name", async () => {
    const { subject } = await projectValues({
      "settings.py": 'BASE = "/api"\nPREFIX = BASE + "/v1"\n',
      "app.py": 'from settings import PREFIX\n\nsubject = PREFIX + "/x"\n',
    });
    expect(literalOf(subject("app.py"))).toBe("/api/v1/x");
  });

  it("reads an element of a list from another file", async () => {
    const { subject } = await projectValues({
      "settings.py": 'ROLES = ["admin", "editor"]\n',
      "app.py": 'from settings import ROLES\n\nsubject = "/" + ROLES[1]\n',
    });
    expect(literalOf(subject("app.py"))).toBe("/editor");
  });

  it("follows an imported name written as a conditional", async () => {
    const { subject } = await projectValues({
      "settings.py": 'DEBUG = False\nPREFIX = "/dev" if DEBUG else "/api"\n',
      "app.py": 'from settings import PREFIX\n\nsubject = PREFIX + "/x"\n',
    });
    expect(literalOf(subject("app.py"))).toBe("/api/x");
  });

  it("follows an imported name written as a fallback to the branch it can read", async () => {
    const { subject } = await projectValues({
      "settings.py":
        'import os\n\nAPI_PREFIX = os.environ.get("API_PREFIX") or "/api"\n',
      "app.py":
        'from settings import API_PREFIX\n\nsubject = API_PREFIX + "/orders"\n',
    });
    expect(literalOf(subject("app.py"))).toBe("/api/orders");
  });

  it("inlines a lambda", async () => {
    const { subject } = await projectValues({
      "app.py": 'prefixed = lambda p: "/v1" + p\n\nsubject = prefixed("/x")\n',
    });
    expect(literalOf(subject("app.py"))).toBe("/v1/x");
  });

  it("leaves a name imported from a module it cannot find as a hole", async () => {
    const { subject } = await projectValues({
      "app.py":
        'from vendor.settings import PREFIX\n\nsubject = PREFIX + "/x"\n',
    });
    expect(pathOf(subject("app.py"))).toBe("{PREFIX}/x");
  });

  it("reads a file the project did not bind without the facts", async () => {
    const { db } = await projectValues({
      "settings.py": 'PREFIX = "/api/v1"\n',
    });
    const tree = await parsePython(
      'from settings import PREFIX\n\nsubject = PREFIX + make("/x")\n',
    );
    const value = evaluatedValue(subjectNodeIn(tree.rootNode), db);
    expect(literalOf(value)).toBeNull();
    expect(pathOf(value)).toBe("{PREFIX}{param}");
  });

  it("binds a keyword argument and takes a default for the rest", async () => {
    const { subject } = await projectValues({
      "app.py": [
        'def prefixed(p, base="/v1"):',
        "    return base + p",
        "",
        'subject = prefixed(p="/x")',
        "",
      ].join("\n"),
    });
    expect(literalOf(subject("app.py"))).toBe("/v1/x");
  });

  it("reads a default from a module constant and a typed parameter", async () => {
    const { subject } = await projectValues({
      "app.py": [
        'VERSION = "/v2"',
        "",
        'def prefixed(p: str, base: str = VERSION, extra: str = ""):',
        "    return base + p + extra",
        "",
        'subject = prefixed("/x", extra="/y")',
        "",
      ].join("\n"),
    });
    expect(literalOf(subject("app.py"))).toBe("/v2/x/y");
  });

  it("reads the callee's return with its parameters open when a call splats a dictionary", async () => {
    const { subject } = await projectValues({
      "app.py": [
        'def prefixed(p, base="/v1"):',
        "    return base + p",
        "",
        'options = {"p": "/x"}',
        "subject = prefixed(**options)",
        "",
      ].join("\n"),
    });
    expect(pathOf(subject("app.py"))).toBe("{base}{p}");
  });

  it("reads a parameter as a hole named after it", async () => {
    const tree = await parsePython(
      ["def handler(p):", '    subject = "/v1" + p', ""].join("\n"),
    );
    const fn = children(tree.rootNode)[0] as PyNode;
    const body = field(fn, "body") as PyNode;
    const node = subjectNodeIn(body);
    expect(pathOf(evaluatedValue(node))).toBe("/v1{p}");
  });

  it("leaves a method's receiver as a hole and binds the argument", async () => {
    const { subject } = await projectValues({
      "app.py": [
        "class Api:",
        "    def path(self, p):",
        "        return self.base + p",
        "",
        'subject = Api().path("/x")',
        "",
      ].join("\n"),
    });
    const value = subject("app.py");
    expect(literalOf(value)).toBeNull();
    expect(pathOf(value)).toBe("{base}/x");
  });

  it("reads a dictionary a project function returns each time the name bound to it is read", async () => {
    const { subject } = await projectValues({
      "app.py": [
        "def options_for(token):",
        '    return {"method": "DELETE", "headers": {"Authorization": token}}',
        "",
        'options = options_for("secret")',
        "subject = options",
        "",
      ].join("\n"),
    });
    const methodOf = (value: Value): string | null =>
      value.kind === "record"
        ? literalOf(value.fields.get("method")?.value ?? value)
        : value.kind;
    expect(methodOf(subject("app.py"))).toBe("DELETE");
    expect(methodOf(subject("app.py"))).toBe("DELETE");
  });

  it("reads a key of a dictionary a call returns with the call's own arguments", async () => {
    const { subject } = await projectValues({
      "app.py": [
        "def options_for(method):",
        '    return {"method": method}',
        "",
        'other = options_for("GET")',
        'made = options_for("PUT")',
        'subject = made["method"]',
        "",
      ].join("\n"),
    });
    expect(literalOf(subject("app.py"))).toBe("PUT");
  });

  it("keeps a dictionary a function returns from inside an if", async () => {
    const { subject } = await projectValues({
      "app.py": [
        "def options_for(fresh):",
        "    if fresh:",
        '        return {"method": "POST"}',
        '    return {"method": "GET"}',
        "",
        "subject = options_for(flag)",
        "",
      ].join("\n"),
    });
    const value = subject("app.py");
    expect(
      value.kind === "record" &&
        literalsOf(value.fields.get("method")?.value ?? hole("method"), 4),
    ).toEqual(["GET", "POST"]);
  });
});

describe("a parameter annotated as a few strings", () => {
  /** The `subject = ...` line inside the first function of a file. */
  function subjectInFunction(root: PyNode): PyNode {
    const fn = functionsIn(root)[0] as PyNode;
    return subjectNodeIn(field(fn, "body") as PyNode);
  }

  async function subjectsIn(source: string): Promise<readonly string[] | null> {
    const tree = await parsePython(source);
    return literalsOf(evaluatedValue(subjectInFunction(tree.rootNode)), 16);
  }

  it("reads a Literal annotation through a lower-cased f-string", async () => {
    expect(
      await subjectsIn(
        [
          "from typing import Literal",
          "",
          'def publish(operation: Literal["INSERT", "UPDATE", "DELETE"]):',
          '    subject = f"record.{operation.lower()}"',
          "",
        ].join("\n"),
      ),
    ).toEqual(["record.delete", "record.insert", "record.update"]);
  });

  it("reads Literal through the typing module and beside a default", async () => {
    expect(
      await subjectsIn(
        [
          "import typing",
          "",
          'def publish(kind: typing.Literal["opened", "closed"] = "opened"):',
          '    subject = "account." + kind.upper()',
          "",
        ].join("\n"),
      ),
    ).toEqual(["account.CLOSED", "account.OPENED"]);
  });

  it("reads a Literal nested in another one as one list of strings", async () => {
    expect(
      await subjectsIn(
        [
          "from typing import Literal",
          "",
          'def publish(kind: Literal[Literal["opened"], "closed"]):',
          '    subject = "account." + kind',
          "",
        ].join("\n"),
      ),
    ).toEqual(["account.closed", "account.opened"]);
  });

  it("reads a Literal alias declared in another file", async () => {
    const { db, parsed } = await projectValues({
      "periods.py":
        'from typing import Literal\n\nReportPeriod = Literal["daily", "weekly"]\n',
      "app.py": [
        "from periods import ReportPeriod",
        "",
        "def publish(period: ReportPeriod):",
        '    subject = f"report.{period}"',
        "",
      ].join("\n"),
    });
    const app = parsed.find((entry) => entry.file.endsWith("app.py"));
    const node = subjectInFunction(app?.root as PyNode);
    expect(literalsOf(evaluatedValue(node, db), 16)).toEqual([
      "report.daily",
      "report.weekly",
    ]);
  });

  it("leaves a parameter annotated as any string a hole", async () => {
    const tree = await parsePython(
      'def publish(kind: str):\n    subject = f"record.{kind}"\n',
    );
    expect(pathOf(evaluatedValue(subjectInFunction(tree.rootNode)))).toBe(
      "record.{kind}",
    );
  });
});

/** What the one call to `send` in a file is given. */
async function givenToSend(
  lines: readonly string[],
): Promise<readonly string[] | null> {
  const { db, parsed } = await projectValues({
    "app.py": [...lines, ""].join("\n"),
  });
  const [send] = (parsed[0]?.root as PyNode)
    .descendantsOfType("call")
    .filter((call) => field(call, "function")?.text === "send");
  const [url] = children(field(send as PyNode, "arguments"));
  return literalsOf(evaluatedValue(url as PyNode, db), 16);
}

describe("a name written more than once", () => {
  /** What `send` is given in a function nobody calls. */
  const sent = (body: readonly string[]): Promise<readonly string[] | null> =>
    givenToSend([
      'BASE = "/base"',
      "def go(rows, flag, opened):",
      ...body.map((line) => `    ${line}`),
    ]);

  it.each([
    [
      "in both arms of a test",
      ["if flag:", '    path = "/a"', "else:", '    path = "/b"', "send(path)"],
      ["/a", "/b"],
    ],
    [
      "in an arm that never runs",
      ['path = "/a"', "if False:", "    path = rows[0]", "send(path)"],
      ["/a"],
    ],
    [
      "by adding to it",
      ['path = "/a"', 'path += "/b"', "send(path)"],
      ["/a/b"],
    ],
    [
      "and then appended to",
      [
        'parts = ["a"]',
        'parts = ["b"]',
        'parts.append("c")',
        'send("/".join(parts))',
      ],
      ["b/c"],
    ],
    [
      "with an entry set after that",
      [
        "found = {}",
        "found = {}",
        'found["path"] = "/a"',
        'send(found["path"])',
      ],
      ["/a"],
    ],
    [
      "in a comprehension, which has a variable of its own",
      ['path = "/a"', "every = [path for path in rows]", "send(path)"],
      ["/a"],
    ],
    ["after the read", ['path = "/a"', "send(path)", "path = rows[0]"], ["/a"]],
  ])(
    "has what the run came to when it's written %s",
    async (_how, body, paths) => {
      expect(await sent(body)).toEqual(paths);
    },
  );

  it.each([
    ["by a loop", ['path = "/a"', "for path in rows:", "    send(path)"]],
    [
      "by a loop before the read",
      ['path = "/a"', "for path in rows:", "    pass", "send(path)"],
    ],
    [
      "by a loop over pairs",
      ['path = "/a"', "for _, path in rows:", "    send(path)"],
    ],
    [
      "by a loop, with the text of a constant",
      ["for BASE in rows:", "    send(BASE)"],
    ],
    ["by a with", ['path = "/a"', "with opened as path:", "    send(path)"]],
    [
      "inside a condition",
      ['path = "/a"', "if (path := rows[0]):", "    send(path)"],
    ],
    [
      "by an except",
      [
        'path = "/a"',
        "try:",
        "    rows.load()",
        "except KeyError as path:",
        "    send(path)",
      ],
    ],
    [
      "by a comprehension around the read",
      ['path = "/a"', "every = [send(path) for path in rows]"],
    ],
    [
      "by a comprehension in a class around the read",
      [
        'path = "/a"',
        "class Page:",
        "    every = [send(path) for path in rows]",
      ],
    ],
    [
      "by a class around the read",
      [
        'path = "/a"',
        "class Page:",
        "    path = rows[0]",
        "    send(path)",
        "path = rows[1]",
      ],
    ],
    [
      "by a function inside",
      [
        'path = "/a"',
        "def reset():",
        "    nonlocal path",
        "    path = rows[0]",
        "reset()",
        "send(path)",
      ],
    ],
    ["with another name", ['path = "/a"', "path, one = rows", "send(path)"]],
  ])("isn't sure when it's written %s", async (_how, body) => {
    expect(await sent(body)).toBeNull();
  });

  it.each([
    "for path in rows: send(path)",
    "for path in rows: pass\nsend(path)",
    "for [one, path] in rows: send(path)",
    "for one, *path in rows: send(path)",
    "async for path in rows: send(path)",
    "with rows as path: pass\nsend(path)",
    "with rows as (one, path): send(path)",
    "try: rows()\nexcept E as path: send(path)",
    "while (path := rows[0]): send(path)",
    "rows((path := rows[0]))\nsend(path)",
    "[path := one for one in rows]\nsend(path)",
    "[one, path] = rows\nsend(path)",
    "(one, (two, path)) = rows\nsend(path)",
    "one, *path = rows\nsend(path)",
    "one = path = rows[0]\nsend(path)",
    "path: str = rows[0]\nsend(path)",
    "def path(): pass\nsend(path)",
    "class path: pass\nsend(path)",
    "match rows:\n    case path: send(path)",
    "match rows:\n    case [one, path]: send(path)",
    "match rows:\n    case E(x=path): send(path)",
    "match rows:\n    case E() as path: send(path)",
  ])("doesn't take the value from above after `%s`", async (form) => {
    const body = form.split("\n");
    expect(await sent(['path = "/a"', ...body])).toBeNull();

    const below = body.map((line) => `    ${line}`);
    expect(
      await givenToSend(['path = "/a"', "def go(rows):", ...below]),
    ).toBeNull();
  });

  it.each([
    "import path",
    "import rows.one as path",
    "from rows import path",
    "from rows import one as path",
  ])(
    "doesn't take the module's value where a function has `%s`",
    async (line) => {
      const go = ["def go():", `    ${line}`, "    send(path)"];
      expect(await givenToSend(['path = "/a"', ...go])).toBeNull();
    },
  );

  it.each([
    ["from os import path", "def go():", '    path = "/a"', "    send(path)"],
    [
      "def go():",
      "    try:",
      "        from rows import path",
      "    except ImportError:",
      '        path = "/a"',
      "    send(path)",
    ],
  ])(
    "still has the value that a function gives a name in\n%s\n%s\n%s\n%s",
    async (...lines) => {
      expect(await givenToSend(lines)).toEqual(["/a"]);
    },
  );

  it.each([
    [
      "in the rest of the body",
      ["class Client:", '    URL = "/b"', '    send(URL + "/x")'],
      "/b/x",
    ],
    [
      "in a field that a method reads",
      [
        "class Client:",
        '    URL = "/b"',
        '    API = URL + "/x"',
        "    def get(self):",
        "        send(self.API)",
      ],
      "/b/x",
    ],
    [
      "in a function that has the name too",
      [
        "def go():",
        '    URL = "/c"',
        "    class Client:",
        '        URL = "/b"',
        '        send(URL + "/x")',
      ],
      "/b/x",
    ],
    [
      "only after it has worked out the module's",
      ["class Client:", '    URL = URL + "/x"', "    send(URL)"],
      "/a/x",
    ],
    [
      "but not in a comprehension, which reads the module's",
      [
        "class Client:",
        '    URL = "/b"',
        "    sent = [send(URL) for _ in rows]",
      ],
      "/a",
    ],
  ])("has what a class body gives it %s", async (_where, body, expected) => {
    expect(await givenToSend(['URL = "/a"', ...body])).toEqual([expected]);
  });

  it.each([
    ["an object suss can't read", ["def start(given):"], "given"],
    [
      "what another function returns",
      ["def load():", '    return {"url": "/b"}', "def start():"],
      "load()",
    ],
  ])(
    "isn't sure of a field when a function gives the name %s",
    async (_what, before, given) => {
      const lines = [
        'conf = {"url": "/a"}',
        ...before,
        "    global conf",
        `    conf = ${given}`,
        "def go():",
        '    send(conf["url"])',
      ];
      expect(await givenToSend(lines)).toBeNull();
    },
  );
});

describe("a parameter its own function writes again", () => {
  /** What `send` is given, in a function its one caller passes "/orders". */
  const sent = (
    body: readonly string[],
    caller = 'fetch_from("/orders")',
  ): Promise<readonly string[] | null> =>
    givenToSend([
      "def fetch_from(url=None):",
      ...body.map((line) => `    ${line}`),
      "",
      caller,
    ]);

  const DEFAULTED = ["if url is None:", '    url = "/carts"'];
  const IN_A_FUNCTION = ["def go():", "    send(url)"];

  it.each([
    ["before it writes it", ["send(url)", 'url = "/carts"'], ["/orders"]],
    ["after it writes it", ['url = "/carts"', "send(url)"], ["/carts"]],
    ["after a default for None", [...DEFAULTED, "send(url)"], ["/orders"]],
    [
      "after a default for a falsy one",
      ["if not url:", '    url = "/carts"', "send(url)"],
      ["/orders"],
    ],
    ["after adding to it", ['url += "/1"', "send(url)"], ["/orders/1"]],
    [
      "in a function after a default",
      [...DEFAULTED, ...IN_A_FUNCTION, "go()"],
      ["/orders"],
    ],
    [
      "in a function after a write",
      ['url = "/carts"', ...IN_A_FUNCTION, "go()"],
      ["/carts"],
    ],
    [
      "in a function that nothing calls, after a write",
      ['url = "/carts"', ...IN_A_FUNCTION],
      ["/carts"],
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
      ["if flag:", '    url = "/carts"', "send(url)"],
    ],
    ["as the target of a loop", ["for url in rows:", "    send(url)"]],
    [
      "after the function that reads it",
      [...IN_A_FUNCTION, "url = rows", "go()"],
    ],
  ])(
    "isn't taken for what the caller passed when it's written %s",
    async (_where, body) => {
      expect(await sent(body)).toBeNull();
    },
  );

  it.each([
    ["", [...DEFAULTED, "send(url)"]],
    [" in a function", [...DEFAULTED, ...IN_A_FUNCTION, "go()"]],
  ])(
    "isn't taken for the default%s when nobody calls it",
    async (_where, body) => {
      expect(await sent(body, "")).toBeNull();
    },
  );
});

describe("a parameter its callers fill", () => {
  /** The `subject = ...` line inside `pick`, evaluated against the project's facts. */
  async function pickedIn(source: string): Promise<Value> {
    const { db, parsed } = await projectValues({ "app.py": source });
    const pick = functionsIn(parsed[0]?.root as PyNode).find(
      (fn) => field(fn, "name")?.text === "pick",
    ) as PyNode;
    return evaluatedValue(subjectNodeIn(field(pick, "body") as PyNode), db);
  }

  const pick = ["def pick(code):", "    subject = code", "    return subject"];

  it("reads a hole when one caller passes a value nothing settles", async () => {
    const value = await pickedIn(
      [
        "from flask import request",
        "",
        ...pick,
        "",
        "def from_request():",
        "    return pick(request.code)",
        "",
        "def fixed():",
        "    return pick(200)",
        "",
      ].join("\n"),
    );
    expect(value.kind).toBe("hole");
  });

  it("reads a hole when one caller passes a dict and another a value nothing settles", async () => {
    const { db, parsed } = await projectValues({
      "app.py": [
        "from flask import request",
        "",
        "def pick(options):",
        '    subject = options["code"]',
        "    return subject",
        "",
        "def from_request():",
        "    return pick(request.options)",
        "",
        "def fixed():",
        '    return pick({"code": "closed"})',
        "",
      ].join("\n"),
    });
    const pick = functionsIn(parsed[0]?.root as PyNode)[0] as PyNode;
    const value = evaluatedValue(
      subjectNodeIn(field(pick, "body") as PyNode),
      db,
    );
    expect(value.kind).toBe("hole");
  });

  it("reads a hole when a caller further out passes a value nothing settles", async () => {
    const value = await pickedIn(
      [
        "from flask import request",
        "",
        ...pick,
        "",
        "def relay(n):",
        "    return pick(n)",
        "",
        "def from_request():",
        "    return relay(request.code)",
        "",
        "def fixed():",
        "    return pick(200)",
        "",
      ].join("\n"),
    );
    expect(value.kind).toBe("hole");
  });

  it("reads the literal when both callers pass the same one", async () => {
    const value = await pickedIn(
      [
        'CLOSED = "closed"',
        "",
        ...pick,
        "",
        "def first():",
        "    return pick(CLOSED)",
        "",
        "def second():",
        "    return pick(CLOSED)",
        "",
      ].join("\n"),
    );
    expect(literalOf(value)).toBe("closed");
  });

  it("reads the literal through a caller that passes on its own parameter", async () => {
    const value = await pickedIn(
      [
        ...pick,
        "",
        "def relay(n):",
        "    return pick(n)",
        "",
        "def fixed():",
        '    return relay("closed")',
        "",
      ].join("\n"),
    );
    expect(literalOf(value)).toBe("closed");
  });

  it("reads each construction's own argument under its site", async () => {
    const { db, parsed } = await projectValues({
      "app.py": [
        "from flask import request",
        "",
        "class Client:",
        "    def __init__(self, base):",
        "        self.base = base",
        "",
        "    def url(self):",
        "        subject = self.base",
        "        return subject",
        "",
        "def fixed():",
        '    return Client("/a")',
        "",
        "def from_request():",
        "    return Client(request.base)",
        "",
      ].join("\n"),
    });
    const url = functionsIn(parsed[0]?.root as PyNode).find(
      (fn) => field(fn, "name")?.text === "url",
    ) as PyNode;
    const node = subjectNodeIn(field(url, "body") as PyNode);
    const sites = constructionSitesOf(node, db);
    expect(
      sites.map((site) => literalOf(evaluatedValue(node, db, site))),
    ).toEqual(["/a", null]);
    expect(evaluatedValue(node, db).kind).toBe("hole");
  });
});

describe("forgetEvaluations", () => {
  it("reads the same value again after forgetting what it computed", async () => {
    const { db, subject } = await projectValues({
      "app/paths.py": 'BASE = "/api"\n',
      "app/routes.py":
        'from app.paths import BASE\n\nsubject = f"{BASE}/items"\n',
    });
    expect(literalOf(subject("routes.py"))).toBe("/api/items");

    forgetEvaluations(db);
    forgetEvaluations(new Database());

    expect(literalOf(subject("routes.py"))).toBe("/api/items");
  });
});

/** The condition of the first `if` in `def check`, and what it comes to on every run. */
/** What the sound evaluator settles about the first `if` in `check`, or the one testing `testing`. */
async function settledCheck(source: string, testing?: string) {
  const { db, parsed } = await projectValues({ "app/main.py": source });
  const root = parsed[0]?.root;
  const check = root
    ?.descendantsOfType("function_definition")
    .find((fn) => field(fn, "name")?.text === "check");
  const test = check
    ?.descendantsOfType("if_statement")
    .find(
      (each) =>
        testing === undefined || field(each, "condition")?.text === testing,
    );
  const condition = test === undefined ? null : field(test, "condition");
  if (condition === null) {
    throw new Error("check has no if");
  }
  return settledConditionOf(condition, db);
}

describe("a condition read with the sound evaluator", () => {
  it("reads a dict every path of a helper returns as true", async () => {
    expect(
      await settledCheck(`
def load_order(order_id):
    row = db.get(order_id)
    if row is None:
        return {"id": order_id, "missing": True}
    return {"id": row.id}

def check(order_id):
    order = load_order(order_id)
    if not order:
        pass
`),
    ).toMatchObject({ truth: false, every: "truthy" });
  });

  it("reads an awaited async helper", async () => {
    expect(
      await settledCheck(`
async def load_order():
    return {"id": 1}

async def check():
    order = await load_order()
    if not order:
        pass
`),
    ).toMatchObject({ truth: false, every: "truthy" });
  });

  it("counts an empty string and zero as false", async () => {
    expect(
      await settledCheck(`
def check():
    name = ""
    if name:
        pass
`),
    ).toMatchObject({ truth: false, every: "falsy" });
    expect(
      await settledCheck(`
def check():
    count = 0
    if count:
        pass
`),
    ).toMatchObject({ truth: false, every: "falsy" });
  });

  it("reads a name bound inside a with", async () => {
    expect(
      await settledCheck(`
def check():
    with lock():
        order = {"id": 1}
        if not order:
            pass
`),
    ).toMatchObject({ truth: false, every: "truthy" });
  });

  const unsettled = async (source: string) =>
    expect(await settledCheck(source)).toBeNull();

  it("leaves a dict that may be empty alone", async () => {
    await unsettled(`
def to_order(row):
    return {"id": row.id}

def load_order(order_id):
    row = db.get(order_id)
    return to_order(row) if row else {}

def check(order_id):
    order = load_order(order_id)
    if not order:
        pass
`);
  });

  it("leaves a dict alone once a call it cannot see may have emptied it", async () => {
    await unsettled(`
def check():
    order = {"id": 1}
    order.pop("id")
    if not order:
        pass
`);
    await unsettled(`
def check():
    order = {"id": 1}
    clear_all(order)
    if not order:
        pass
`);
  });

  it("leaves a dict alone after a del", async () => {
    await unsettled(`
def check():
    order = {"id": 1}
    del order["id"]
    if not order:
        pass
`);
  });

  it("leaves a name a loop or a walrus writes alone", async () => {
    await unsettled(`
def check(rows):
    order = {"id": 1}
    for order in rows:
        pass
    if not order:
        pass
`);
    await unsettled(`
def check(rows):
    order = {"id": 1}
    if (order := rows):
        pass
`);
  });

  it("follows a name assigned again in order, through the arms of an if", async () => {
    const truthy = { truth: false, every: "truthy" };
    expect(
      await settledCheck(`
def check():
    order = None
    order = {"id": 1}
    if not order:
        pass
`),
    ).toMatchObject(truthy);
    expect(
      await settledCheck(
        `
def check(flag):
    order = None
    if flag:
        order = {"id": 1}
    elif other():
        order = {"id": 2}
    else:
        order = {"id": 3}
    if not order:
        pass
`,
        "not order",
      ),
    ).toMatchObject(truthy);
    expect(
      await settledCheck(
        `
def check(flag):
    order = {"id": 1}
    if flag:
        order = None
    if not order:
        pass
`,
        "not order",
      ),
    ).toBeNull();
  });

  it("leaves a name assigned again in a loop, a try or a with alone", async () => {
    for (const block of [
      ["for row in rows():", '    order = {"id": 1}'],
      ["try:", '    order = {"id": 1}', "finally:", "    pass"],
      ["with lock():", '    order = {"id": 1}'],
    ]) {
      const body = ["order = None", ...block, "if not order:", "    pass"];
      const source = `def check():\n${body.map((line) => `    ${line}`).join("\n")}\n`;
      expect([block[0], await settledCheck(source, "not order")]).toEqual([
        block[0],
        null,
      ]);
    }
  });

  it("leaves a name bound inside a with alone after the with", async () => {
    await unsettled(`
def check():
    with lock():
        order = {"id": 1}
    if not order:
        pass
`);
  });

  it("leaves a helper behind a try with an except alone", async () => {
    await unsettled(`
def load_order():
    try:
        return {"id": 1}
    except KeyError:
        return None

def check():
    order = load_order()
    if not order:
        pass
`);
  });

  it("leaves calls it cannot be sure of alone", async () => {
    await unsettled(`
async def load_order():
    return {"id": 1}

def check():
    order = load_order()
    if not order:
        pass
`);
    await unsettled(`
def load_order():
    yield None
    return {"id": 1}

def check():
    order = load_order()
    if not order:
        pass
`);
    await unsettled(`
@cached
def load_order():
    return {"id": 1}

def check():
    order = load_order()
    if not order:
        pass
`);
    await unsettled(`
class Order:
    def __init__(self):
        self.id = 1

def check():
    order = Order()
    if not order:
        pass
`);
    await unsettled(`
def load_order(*args):
    return {"id": 1}

def check():
    order = load_order()
    if not order:
        pass
`);
    await unsettled(`
def load_order(*found: int):
    return found

def check():
    order = load_order(0)
    if not order:
        pass
`);
  });

  it("leaves a helper whose finally returns alone", async () => {
    await unsettled(`
def load_order():
    try:
        return {"id": 1}
    finally:
        return None

def check():
    order = load_order()
    if not order:
        pass
`);
  });

  it("leaves a default that every call shares alone", async () => {
    await unsettled(`
def load_order(found=[]):
    return found

def check():
    order = load_order()
    if not order:
        pass
`);
  });

  it("leaves a parameter alone", async () => {
    await unsettled(`
def check(order):
    if not order:
        pass
`);
  });

  it("reads a parenthesized test and a parenthesized await", async () => {
    expect(
      await settledCheck(`
async def load_order():
    return {"id": 1}

async def check():
    order = (await load_order())
    if (not order):
        pass
`),
    ).toMatchObject({ truth: false, every: "truthy" });
  });

  it("reads a file on its own, without the project's facts", async () => {
    const tree = await parsePython(`
def check():
    order = {"id": 1}
    if not order:
        pass
`);
    const test = tree.rootNode.descendantsOfType("if_statement")[0];
    const condition = test === undefined ? null : field(test, "condition");
    expect(
      condition === null ? null : settledConditionOf(condition, undefined),
    ).toMatchObject({ truth: false, every: "truthy" });
  });

  it.each([
    [
      "a match with no wildcard",
      'match order_id:\n        case "a":\n            return {"id": 1}',
    ],
    [
      "a match with no wildcard before a None",
      'match order_id:\n        case "a":\n            return {"id": 1}\n    return None',
    ],
    [
      "a match that binds a name",
      'row = {"id": 1}\n    match order_id:\n        case {"row": row}:\n            pass\n    return row',
    ],
    [
      "a match that assigns a name",
      'row = {"id": 1}\n    match order_id:\n        case 1:\n            row = None\n    return row',
    ],
    [
      "a match a break leaves",
      'while order_id:\n        match order_id:\n            case 1:\n                break\n            case _:\n                return {"id": 1}\n    return None',
    ],
  ])("leaves a helper with %s alone", async (_, body) => {
    await unsettled(`
def load_order(order_id):
    ${body}

def check(order_id):
    order = load_order(order_id)
    if not order:
        pass
`);
  });

  it("leaves a name every other way of binding it writes alone", async () => {
    const bound = [
      "for order in rows:\n        pass",
      "order, other = {}, 1",
      "with lock() as order:\n        pass",
      "from app import order",
      "match rows:\n        case [order]:\n            pass",
    ];
    for (const binding of bound) {
      await unsettled(`
def check(rows):
    ${binding}
    if not order:
        pass
`);
    }
  });

  it("leaves an object alone once a nested function or a loop's else may change it", async () => {
    await unsettled(`
def check():
    order = {"id": 1}
    def clear():
        order.clear()
    if not order:
        pass
`);
    await unsettled(`
def check(rows):
    order = {"id": 1}
    for row in rows:
        pass
    else:
        order.clear()
    if not order:
        pass
`);
  });
});

describe("Python's rule for what counts as true", () => {
  it("counts an empty list as false and cannot tell for a reference", () => {
    expect(pythonTruthiness(sequence([]))).toBe(false);
    expect(pythonTruthiness(unbounded(hole("x")))).toBeNull();
    expect(pythonTruthiness({ kind: "ref", id: 0 })).toBeNull();
    expect(pythonTruthiness(hole("x"))).toBeNull();
  });
});

describe("stringValueOf", () => {
  it("gives the string a node comes down to, or null", async () => {
    const tree = await parsePython('P = "/a"\nsubject = P\nother = unknown\n');
    const statements = children(tree.rootNode);
    const second = field(
      children(statements[1] as PyNode)[0] as PyNode,
      "right",
    ) as PyNode;
    const third = field(
      children(statements[2] as PyNode)[0] as PyNode,
      "right",
    ) as PyNode;
    expect(stringValueOf(second)).toBe("/a");
    expect(stringValueOf(third)).toBeNull();
  });
});

describe("what a parameter takes when a caller passes nothing", () => {
  it("reads a positional default and a keyword-only one, and quotes one worked out at run time", async () => {
    const tree = await parsePython(
      'def fetch(url, method="get", body=None, *, retries=3, at=time.time(), verbose):\n    pass',
    );
    const fn = children(tree.rootNode).find(isFunction) as PyNode;

    expect(Object.fromEntries(parameterDefaults(fn))).toEqual({
      method: { type: "literal", value: "get" },
      body: { type: "literal", value: null },
      retries: { type: "literal", value: 3 },
      at: { type: "unresolved", sourceText: "time.time()" },
    });
  });

  it("quotes a default that only falls back to a literal", async () => {
    const tree = await parsePython(
      [
        "import os",
        'def title(theme=os.environ.get("THEME") or "light", region=os.getenv("REGION", "eu"), format="html"):',
        "    pass",
      ].join("\n"),
    );
    const fn = children(tree.rootNode).find(isFunction) as PyNode;

    expect(Object.fromEntries(parameterDefaults(fn))).toEqual({
      theme: {
        type: "unresolved",
        sourceText: 'os.environ.get("THEME") or "light"',
      },
      region: {
        type: "unresolved",
        sourceText: 'os.getenv("REGION", "eu")',
      },
      format: { type: "literal", value: "html" },
    });
  });
});
