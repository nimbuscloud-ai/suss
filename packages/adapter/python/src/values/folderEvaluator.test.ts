import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { constantOf, itemsOf, literalOf } from "@suss/values";

import { children, field } from "../ast.js";
import { findPythonFiles } from "../index.js";
import { parsePython } from "../parser.js";
import { bindModule } from "../scope.js";
import { folderReaderFor, runFoldersOf } from "./folderEvaluator.js";

import type { Value } from "@suss/values";

const FILES = [
  "app/__init__.py",
  "app/main.py",
  "app/routers/__init__.py",
  "app/routers/admin/__init__.py",
  "app/routers/admin/audit.py",
  "app/routers/orders.py",
];

const START = `
import glob
import os
import os.path
from pathlib import Path

GIVEN = os.environ["GIVEN"]
`;

let root = "";

beforeAll(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "folder-values-")),
  );
  for (const file of FILES) {
    fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), "");
  }
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

type Plain = string | number | boolean | null | Plain[];

/** A value as JSON writes it, with ROOT for the project's folder, and "unread" for one suss can't tell. */
function plain(value: Value): Plain {
  const items = itemsOf(value);
  if (items !== null) {
    return items.map(plain);
  }

  const known = literalOf(value) ?? constantOf(value);
  return typeof known === "string"
    ? known.replace(root, "ROOT")
    : ((known as Plain | undefined) ?? "unread");
}

/** What an expression in `app/main.py` comes to, below the lines before it. */
async function read(expression: string, before = ""): Promise<Plain> {
  const tree = await parsePython(`${START}${before}subject = ${expression}\n`);
  const assignment = children(children(tree.rootNode).at(-1) ?? null)[0];
  const written = field(assignment ?? tree.rootNode, "right");
  if (written === null) {
    throw new Error(`no value in ${expression}`);
  }

  const reader = folderReaderFor(
    {
      file: path.join(root, "app/main.py"),
      root: tree.rootNode,
      module: bindModule(tree.rootNode),
    },
    runFoldersOf(findPythonFiles(root), { root, roots: [root] }),
    null,
  );
  return plain(reader(written, new Map()));
}

/** Each expression with what Python 3 gives for it, when it runs in the project's folder. */
const AS_PYTHON: readonly (readonly [string, Plain])[] = [
  [`"orders.py".removesuffix(".py")`, "orders"],
  [`"orders.py".removesuffix(".js")`, "orders.py"],
  [`"api_orders".removeprefix("api_")`, "orders"],
  [`"orders".removeprefix("api_")`, "orders"],
  [`"orders.py".find(".")`, 6],
  [`"orders.py".endswith((".pyi", ".py"))`, true],
  [`"a.b.c".split(".", 1)`, ["a", "b.c"]],
  [`"a.b.c".split(".", 5)`, ["a", "b", "c"]],
  [`"a.b.c".rsplit(".", maxsplit=1)`, ["a.b", "c"]],
  [`"a.b.c".partition(".")`, ["a", ".", "b.c"]],
  [`"abc".partition(".")`, ["abc", "", ""]],
  [`"a.b.c".rpartition(".")`, ["a.b", ".", "c"]],
  [`"abc".rpartition(".")`, ["", "", "abc"]],
  [`" orders ".strip()`, "orders"],
  [`"__orders__".strip("_")`, "orders"],
  [`"__orders__".lstrip("_")`, "orders__"],
  [`"__orders__".rstrip("_")`, "__orders"],
  [`"orders"[1:3]`, "rd"],
  [`"orders"[2:]`, "ders"],
  [`"orders"[:-3]`, "ord"],
  [`"orders"[-1]`, "s"],
  [`["a", "b", "c"][1:]`, ["b", "c"]],
  [`["a", "b"].copy()`, ["a", "b"]],
  [`"b" in ["a", "b"]`, true],
  [`"b" not in ["a", "b"]`, false],
  [
    `[(at, name) for at, name in enumerate(["a", "b"])]`,
    [
      [0, "a"],
      [1, "b"],
    ],
  ],
  [`[key for key in {"a": "/a", "b": "/b"}.keys()]`, ["a", "b"]],
  [`[one for one in {"a": "/a", "b": "/b"}.values()]`, ["/a", "/b"]],
  [`[(key, one) for key, one in {"a": "/a"}.items()]`, [["a", "/a"]]],
  ["os.sep", "/"],
  ["os.getcwd()", "ROOT"],
  [`os.fspath(Path("app"))`, "app"],
  [
    `[one.path for one in sorted(os.scandir("app"), key=lambda one: one.name)]`,
    ["app/__init__.py", "app/main.py", "app/routers"],
  ],
  [`[one.name for one in os.scandir("app") if one.is_dir()]`, ["routers"]],
  [
    `[one.name for one in os.scandir("app/routers") if one.is_file() and one.name != "__init__.py"]`,
    ["orders.py"],
  ],
  [
    `[(at, folders) for at, folders, files in os.walk("app")]`,
    [
      ["app", ["routers"]],
      ["app/routers", ["admin"]],
      ["app/routers/admin", []],
    ],
  ],
  [`os.path.normpath("app/../app/routers")`, "app/routers"],
  [`os.path.split("app/routers/orders.py")`, ["app/routers", "orders.py"]],
  [`os.path.relpath("app/routers", "app")`, "routers"],
  [`os.path.relpath("app/routers")`, "app/routers"],
  [`os.path.isdir("app/routers")`, true],
  [`os.path.isfile("app/routers/orders.py")`, true],
  [`os.path.isdir("app/routers/orders.py")`, false],
  [`os.path.exists("app/routers/users.py")`, false],
  ["str(Path.cwd())", "ROOT"],
  [`[one.name for one in Path("app").rglob("a*.py")]`, ["audit.py"]],
  [
    `str(Path("app").joinpath("routers", "orders.py"))`,
    "app/routers/orders.py",
  ],
  [`str(Path("app/orders.py").with_suffix(".txt"))`, "app/orders.txt"],
  [
    `str(Path("app/routers/orders.py").relative_to("app"))`,
    "routers/orders.py",
  ],
  [`Path("app/routers").as_posix()`, "app/routers"],
  [`Path("app/routers").exists()`, true],
  [`Path("app/routers").is_dir()`, true],
  [`Path("app/routers").is_file()`, false],
];

describe("what code does with the names in a folder", () => {
  it.each(AS_PYTHON)("reads %s as Python does", async (expression, comesTo) => {
    expect(await read(expression)).toEqual(comesTo);
  });

  it.each([
    `"orders.py".removesuffix(GIVEN)`,
    `"orders.py".endswith(GIVEN)`,
    `"a.b".split(GIVEN)`,
    `"a.b".partition(GIVEN)`,
    `"orders".strip(GIVEN)`,
    "GIVEN[1:]",
    "GIVEN[0]",
    `"orders"[9]`,
    `"orders"[::2]`,
    `GIVEN in ["a"]`,
    `"a" in GIVEN`,
    "sorted(GIVEN)",
    "enumerate(GIVEN)",
    "[one for one in GIVEN]",
    `[one for one in ["a"] if GIVEN]`,
    "os.listdir(GIVEN)",
    "os.walk(GIVEN)",
    "os.fspath(GIVEN)",
    "os.path.isdir(GIVEN)",
    "os.path.relpath(GIVEN)",
    "glob.glob(GIVEN)",
    `Path("app").joinpath(GIVEN)`,
    `Path("app").with_suffix(GIVEN)`,
    `Path("app").relative_to(GIVEN)`,
    `Path("app").rglob(GIVEN)`,
  ])("can't tell what %s comes to", async (expression) => {
    expect(await read(expression)).toBe("unread");
  });

  describe("with a starred name in a pattern", () => {
    const OUTER = 'rest = "outer"\nlast = "outer"\n';
    const LIST = '["a", "b", "c", "d"]';

    it.each([
      ["first, *rest, last", "first", "a"],
      ["first, *rest, last", "rest", "unread"],
      ["first, *rest, last", "last", "unread"],
      ["*rest, last", "last", "unread"],
    ])("after `%s = ...`, reads %s as %s", async (pattern, name, comesTo) => {
      const before = `${OUTER}${pattern} = ${LIST}\n`;
      expect(await read(name, before)).toBe(comesTo);
    });

    it.each([
      "rest for first, *rest",
      "last for first, *rest, last",
      "last for *rest, last",
    ])("leaves [%s in ...] unread", async (made) => {
      expect(await read(`[${made} in [${LIST}]]`, OUTER)).toBe("unread");
    });
  });

  it("can't tell whether a file that isn't Python is there", async () => {
    expect(await read(`os.path.exists("app/logo.png")`)).toBe("unread");
  });
});
