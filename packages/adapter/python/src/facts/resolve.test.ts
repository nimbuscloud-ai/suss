import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { Database, profileEvaluation } from "@suss/datalog";
import { askResolution, spanOfKey } from "@suss/resolution";

import { emitModuleImportFacts } from "../facts.js";
import { findPythonFiles } from "../index.js";
import { parsePython } from "../parser.js";
import { bindModule } from "../scope.js";
import { emitStarImportFacts, type StarImporter } from "../starImports.js";
import {
  constructionSites,
  containedValues,
  objectReturnedBy,
  originsOf,
  resolveCalls,
  resolvedFunctions,
  subjectConstructions,
  writtenValueOf,
  writtenValueUnder,
} from "./resolve.js";
import { emitValueFacts } from "./values.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A project on disk, since resolution is about how files reach each other. */
function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "resolve-"));
  tempDirs.push(dir);
  for (const [name, source] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, source);
  }
  return dir;
}

/**
 * The facts a reader that wants to follow a value builds for itself, which is
 * what the router index will do when it enumerates a loop over a call.
 */
async function factsFor(files: Record<string, string>) {
  const dir = project(files);
  const db = new Database();
  const modules: StarImporter[] = [];
  for (const file of findPythonFiles(dir)) {
    const tree = await parsePython(fs.readFileSync(file, "utf8"));
    const module = bindModule(tree.rootNode);
    modules.push({ file, module });
    emitModuleImportFacts(db, file, module, { roots: [dir] });
    emitValueFacts(db, file, tree.rootNode);
  }
  emitStarImportFacts(db, modules, { roots: [dir] });
  return { facts: db, dir };
}

/** `connect` from the project's `lib.py`, under the file and under the module as written. */
function connectFromLib(dir: string) {
  return [
    { module: path.join(dir, "lib.py"), name: "connect" },
    { module: "lib", name: "connect" },
  ];
}

describe("a module-level name bound to an import", () => {
  const ALIASED = {
    "lib.py": "def connect():\n    return 1\n",
    "shared.py": "from lib import connect\nopen_db = connect\n",
    "app.py": "from shared import open_db\nopen_db()\n",
  };

  it("forwards the module's export to the import, in the call-origin question", async () => {
    const { facts, dir } = await factsFor(ALIASED);
    const openDb = `${path.join(dir, "app.py")}#open_db`;
    askResolution(facts, [openDb], "wantedCallOrigin");

    expect(
      facts
        .lookup("wantedCallOriginPair", 0, openDb)
        .map((row) => String(row[2])),
    ).toContain("connect");
  });

  it("comes from the import it is bound to", async () => {
    const { facts, dir } = await factsFor(ALIASED);

    expect(originsOf(facts, `${path.join(dir, "app.py")}#open_db`)).toEqual(
      expect.arrayContaining(connectFromLib(dir)),
    );
  });
});

describe("a module that takes another's names with from x import *", () => {
  const MODULES = {
    "inner.py": "def run():\n    return 'inner'\n",
    "other.py": "def run():\n    return 'other'\n",
  };

  it.each([
    [
      "the module's own function written after the import",
      "from inner import *\n\ndef run():\n    return 'own'\n",
      ["own"],
    ],
    [
      "a name imported after the star",
      "from inner import *\nfrom other import run\n",
      ["other"],
    ],
    ["the function the star brings in", "from inner import *\n", ["inner"]],
    [
      "the star's when it comes after the module's own",
      "def run():\n    return 'own'\n\nfrom inner import *\n",
      ["inner"],
    ],
    [
      "the star's when it comes after a name the module imports",
      "from other import run\nfrom inner import *\n",
      ["inner"],
    ],
    [
      "the later of two stars",
      "from inner import *\nfrom other import *\n",
      ["other"],
    ],
    [
      "the later of two stars, when one is written twice",
      "from inner import *\nfrom other import *\nfrom inner import *\n",
      ["inner"],
    ],
    [
      "a name assigned after the star",
      "import other\nfrom inner import *\nrun = other.run\n",
      ["other"],
    ],
    [
      "the star's when the module only declares the name's type afterwards",
      "from inner import *\nrun: object\n",
      ["inner"],
    ],
    ["nothing once the name is deleted", "from inner import *\ndel run\n", []],
    [
      "the function that wins, through a star of the module",
      "from shadowing import *\n",
      ["own"],
    ],
    [
      "the module's own over a star whose module lists names without it",
      "def run():\n    return 'own'\n\nfrom unlisted import *\n",
      ["own"],
    ],
    [
      "the star's when its module adds the name to its list",
      "def run():\n    return 'own'\n\nfrom added import *\n",
      ["added"],
    ],
    [
      "both when the star's module builds its list",
      "def run():\n    return 'own'\n\nfrom computed import *\n",
      ["computed", "own"],
    ],
    [
      "both when the star's module may not have the name",
      "def run():\n    return 'own'\n\nfrom sometimes import *\n",
      ["own", "sometimes"],
    ],
    [
      "both when an if may define the name after the star",
      "from inner import *\nif FAST:\n    def run():\n        return 'own'\n",
      ["inner", "own"],
    ],
    [
      "both when an else may",
      "from inner import *\nif FAST:\n    pass\nelse:\n    def run():\n        return 'own'\n",
      ["inner", "own"],
    ],
    [
      "both when a TYPE_CHECKING block may",
      "from inner import *\nif TYPE_CHECKING:\n    def run():\n        return 'own'\n",
      ["inner", "own"],
    ],
    [
      "both when a try may",
      "from inner import *\ntry:\n    def run():\n        return 'own'\nexcept ImportError:\n    pass\n",
      ["inner", "own"],
    ],
    [
      "both when an except ImportError may",
      "try:\n    from inner import *\nexcept ImportError:\n    def run():\n        return 'own'\n",
      ["inner", "own"],
    ],
    [
      "both when a loop may",
      "from inner import *\nfor _ in FLAGS:\n    def run():\n        return 'own'\n",
      ["inner", "own"],
    ],
    [
      "both when a with may skip the rest of its body",
      "from inner import *\nwith suppress(ImportError):\n    def run():\n        return 'own'\n",
      ["inner", "own"],
    ],
    [
      "both stars when one is in a try and the other in its except",
      "try:\n    from inner import *\nexcept ImportError:\n    from other import *\n",
      ["inner", "other"],
    ],
    [
      "both when the star that comes after may not run",
      "def run():\n    return 'own'\n\nif FAST:\n    from inner import *\n",
      ["inner", "own"],
    ],
  ])("reads %s", async (_which, barrel, expected) => {
    expect(await runsThrough(barrel)).toEqual(expected);
  });

  // An import inside a try states no facts, so nothing has the second one.
  it.fails(
    "reads both when a name may be imported after the star",
    async () => {
      expect(
        await runsThrough(
          "from inner import *\ntry:\n    from other import run\nexcept ImportError:\n    pass\n",
        ),
      ).toEqual(["inner", "other"]);
    },
  );

  /** What each function `run` can be returns, when it is imported from a module with this source. */
  async function runsThrough(barrel: string): Promise<string[]> {
    const { facts, dir } = await factsFor({
      ...MODULES,
      "unlisted.py":
        "__all__ = ['stop']\n\ndef run():\n    return 'unlisted'\n\ndef stop():\n    pass\n",
      "added.py":
        "__all__ = []\n__all__ += ['run']\n\ndef run():\n    return 'added'\n",
      "computed.py":
        "__all__ = [name for name in dir()]\n\ndef run():\n    return 'computed'\n",
      "sometimes.py": "if FAST:\n    def run():\n        return 'sometimes'\n",
      "shadowing.py": "from inner import *\n\ndef run():\n    return 'own'\n",
      "barrel.py": barrel,
      "app.py": "from barrel import run\nrun()\n",
    });
    const run = `${path.join(dir, "app.py")}#run`;

    askResolution(facts, [run], "wanted");
    const returned = resolvedFunctions(facts, run).map((key) => {
      const span = spanOfKey(key);
      const source = fs.readFileSync(span?.file ?? "", "utf8");
      return source.slice(span?.start, span?.end).replace(/^[^']*'|'$/g, "");
    });
    return returned.sort();
  }

  it.each([
    ["leaves out", "", 0],
    ["brings in, when __all__ lists it,", "__all__ = ['_run']\n", 1],
  ])(
    "%s a name that starts with an underscore",
    async (_which, listed, found) => {
      const { facts, dir } = await factsFor({
        "inner.py": `${listed}def _run():\n    pass\n`,
        "barrel.py": "from inner import *\n",
        "app.py": "from barrel import _run\n_run()\n",
      });
      const run = `${path.join(dir, "app.py")}#_run`;

      askResolution(facts, [run], "wanted");
      expect(resolvedFunctions(facts, run)).toHaveLength(found);
    },
  );
});

describe("where a name came from", () => {
  it("answers without walking the library calls the name's function makes", async () => {
    const { facts, dir } = await factsFor({
      "lib.py": "def connect():\n    return 1\n",
      "helpers.py":
        "from lib import connect\n\n\ndef open_db():\n    return connect()\n",
      "app.py": "from helpers import open_db\nopen_db()\n",
    });
    const openDb = `${path.join(dir, "app.py")}#open_db`;

    const { result, profile } = profileEvaluation(() =>
      originsOf(facts, openDb),
    );

    expect(result).toEqual(
      expect.arrayContaining([
        { module: path.join(dir, "helpers.py"), name: "open_db" },
        { module: "helpers", name: "open_db" },
      ]),
    );
    expect(
      profile.rules
        .map((one) => one.head)
        .filter((head) => head.includes("callsInto")),
    ).toEqual([]);
  });
});

describe("resolving a value across files", () => {
  it("follows a call into the list the function in another file returns", async () => {
    const { facts, dir } = await factsFor({
      "loader.py": [
        "from endpoint.orders import ns as orders_ns",
        "",
        "def all_namespaces():",
        "    return [orders_ns]",
        "",
      ].join("\n"),
      "endpoint/__init__.py": "",
      "endpoint/orders.py": "ns = 1\n",
      "app.py": [
        "from loader import all_namespaces",
        "",
        "registry = all_namespaces()",
        "",
      ].join("\n"),
    });

    const call = facts
      .facts("call")
      .find((row) => String(row[1]).endsWith("#all_namespaces"));
    expect(call, "the call was not recorded").toBeDefined();

    resolveCalls(facts, [String(call?.[0])]);
    const returned = objectReturnedBy(facts, String(call?.[0]));
    expect(returned, "the call did not resolve to an object").not.toBeNull();
    expect(containedValues(facts, returned as string)).toEqual([
      `${path.join(dir, "loader.py")}#orders_ns`,
    ]);
  });

  it("follows a parameter to what a caller in a function only the script guard runs passed", async () => {
    const { facts, dir } = await factsFor({
      "menu.py": [
        "def build_menu(on_open):",
        "    return [lambda: on_open()]",
        "",
      ].join("\n"),
      "main.py": [
        "from menu import build_menu",
        "",
        "def show_app():",
        "    pass",
        "",
        "def refresh_menu():",
        "    build_menu(show_app)",
        "",
        'if __name__ == "__main__":',
        "    refresh_menu()",
        "",
      ].join("\n"),
    });

    const call = facts
      .facts("call")
      .find((row) => String(row[1]).endsWith("#on_open"));
    expect(call, "the call was not recorded").toBeDefined();
    const showApp = facts
      .facts("func")
      .map((row) => String(row[0]))
      .find((key) => key.startsWith(path.join(dir, "main.py")));

    resolveCalls(facts, [String(call?.[1])]);
    expect(resolvedFunctions(facts, String(call?.[1]))).toEqual([showApp]);
  });

  it("follows a call off a module that another module imported", async () => {
    const { facts, dir } = await factsFor({
      "orders/__init__.py": "",
      "orders/service.py": "def get():\n    return 1\n",
      "orders/flows.py": "from orders import service as order_service\n",
      "app.py": [
        "from orders.flows import order_service",
        "",
        "order_service.get()",
        "",
      ].join("\n"),
    });
    const [call] = facts.facts("call");
    const get = facts
      .facts("func")
      .map((row) => String(row[0]))
      .find((key) => key.startsWith(path.join(dir, "orders/service.py")));

    resolveCalls(facts, [String(call?.[1])]);
    expect(get, "the function was not recorded").toBeDefined();
    expect(resolvedFunctions(facts, String(call?.[1]))).toEqual([get]);
  });

  it("keeps the local name when an import renames what it brings in", async () => {
    const { facts, dir } = await factsFor({
      "source.py": "value = 1\n",
      "app.py": "from source import value as renamed\n",
    });
    expect(facts.facts("imports").map((row) => row.map(String))).toEqual([
      [
        `${path.join(dir, "app.py")}#renamed`,
        path.join(dir, "source.py"),
        "value",
      ],
      [`${path.join(dir, "app.py")}#renamed`, "source", "value"],
    ]);
  });

  it("says what a module exports under each name", async () => {
    const { facts, dir } = await factsFor({
      "source.py": "def build():\n    pass\n\nalias = build\n",
    });
    const names = facts
      .facts("exportsAs")
      .filter((row) => row[0] === path.join(dir, "source.py"))
      .map((row) => String(row[1]))
      .sort();
    expect(names).toEqual(["alias", "build"]);
  });

  it("reads a method off the result of a function annotated with a class in another file", async () => {
    const { facts } = await factsFor({
      "models.py": [
        "class User:",
        "    def save(self):",
        "        pass",
        "",
      ].join("\n"),
      "app.py": [
        "from models import User",
        "",
        "def current_user() -> User: ...",
        "",
        "u = current_user()",
        "u.save()",
        "",
      ].join("\n"),
    });

    const read = facts
      .facts("readsProperty")
      .find((row) => String(row[2]) === "save");
    expect(read, "the method read was not recorded").toBeDefined();
    const method = facts
      .facts("holdsProperty")
      .find((row) => String(row[1]) === "save")?.[2];

    resolveCalls(facts, [String(read?.[0])]);
    expect(
      facts
        .facts("wantedResolves")
        .filter((row) => String(row[0]) === String(read?.[0]))
        .map((row) => String(row[1])),
    ).toEqual([String(method)]);
  });

  it("settles a method a subclass overrides on the subclass's own", async () => {
    const { facts } = await factsFor({
      "users.py": [
        "class Repository:",
        "    def save(self):",
        '        return "base"',
        "",
        "class Accounts(Repository):",
        "    def save(self):",
        '        return "accounts"',
        "",
        "def load():",
        "    accounts = Accounts()",
        "    return accounts.save()",
        "",
      ].join("\n"),
    });

    const read = String(
      facts
        .facts("readsProperty")
        .find((row) => String(row[2]) === "save")?.[0],
    );
    const startOf = (key: string): number =>
      Number(key.slice(key.lastIndexOf(":") + 1).split("-")[0]);
    const [baseSave, ownSave] = facts
      .facts("holdsProperty")
      .filter((row) => String(row[1]) === "save")
      .map((row) => String(row[2]))
      .sort((left, right) => startOf(left) - startOf(right));
    resolveCalls(facts, [read]);
    expect(resolvedFunctions(facts, read)).toEqual([ownSave]);
    expect(baseSave).not.toBe(ownSave);
  });

  it("finds a method a class inherits through a subscripted base", async () => {
    const { facts } = await factsFor({
      "repos.py": [
        "class Repository[Model]:",
        "    def get_one(self, key):",
        "        return key",
        "",
        "class GroupRepository[Model](Repository[Model]):",
        "    pass",
        "",
        "def load():",
        "    return GroupRepository().get_one(1)",
        "",
      ].join("\n"),
    });

    const read = String(
      facts
        .facts("readsProperty")
        .find((row) => String(row[2]) === "get_one")?.[0],
    );
    const getOne = facts
      .facts("holdsProperty")
      .find((row) => String(row[1]) === "get_one")?.[2];
    resolveCalls(facts, [read]);
    expect(resolvedFunctions(facts, read)).toEqual([String(getOne)]);
  });

  it("reads a method off what a property's getter stores on the instance the first time it runs", async () => {
    const { facts } = await factsFor({
      "controllers.py": [
        "class Repositories:",
        "    def tools(self):",
        "        return 1",
        "",
        "class Controller:",
        "    _repos = None",
        "",
        "    @property",
        "    def repos(self):",
        "        if not self._repos:",
        "            self._repos = Repositories()",
        "        return self._repos",
        "",
        "def load():",
        "    return Controller().repos.tools()",
        "",
      ].join("\n"),
    });

    const read = String(
      facts
        .facts("readsProperty")
        .find((row) => String(row[2]) === "tools")?.[0],
    );
    const tools = facts
      .facts("holdsProperty")
      .find((row) => String(row[1]) === "tools")?.[2];
    resolveCalls(facts, [read]);
    expect(resolvedFunctions(facts, read)).toEqual([String(tools)]);
  });

  it("keeps both methods for a receiver that can be the base or the subclass", async () => {
    const { facts } = await factsFor({
      "users.py": [
        "class Repository:",
        "    def save(self):",
        '        return "base"',
        "",
        "class Accounts(Repository):",
        "    def save(self):",
        '        return "accounts"',
        "",
        "def persist(repository):",
        "    return repository.save()",
        "",
        "persist(Accounts())",
        "persist(Repository())",
        "",
      ].join("\n"),
    });

    const read = String(
      facts
        .facts("readsProperty")
        .find((row) => String(row[2]) === "save")?.[0],
    );
    resolveCalls(facts, [read]);
    expect(resolvedFunctions(facts, read)).toHaveLength(2);
  });

  it("finds a class method off the class and off an instance alike, since a class has one namespace", async () => {
    const { facts } = await factsFor({
      "reports.py": [
        "class Report:",
        "    @classmethod",
        "    def build(cls):",
        '        return "built"',
        "",
        "def by_class():",
        "    return Report.build()",
        "",
        "def by_instance():",
        "    return Report().build()",
        "",
      ].join("\n"),
    });

    const reads = facts
      .facts("readsProperty")
      .filter((row) => String(row[2]) === "build")
      .map((row) => String(row[0]));
    const build = facts
      .facts("func")
      .map((row) => String(row[0]))
      .find((key) => !key.includes("by_"));
    resolveCalls(facts, reads);
    expect(reads).toHaveLength(2);
    for (const read of reads) {
      expect(resolvedFunctions(facts, read)).toEqual([build]);
    }
  });

  it("claims nothing for a call whose callee it never reached", async () => {
    const { facts } = await factsFor({ "app.py": "registry = missing()\n" });
    const call = facts.facts("call")[0];
    resolveCalls(facts, [String(call?.[0])]);
    expect(objectReturnedBy(facts, String(call?.[0]))).toBeNull();
  });
  it("derives nothing when nobody asked about a call", async () => {
    const { facts } = await factsFor({ "app.py": "registry = build()\n" });
    const before = facts.size("wantedObjectOf");
    resolveCalls(facts, []);
    expect(facts.size("wantedObjectOf")).toBe(before);
  });

  it("reads what a name is written as without resolving what it calls", async () => {
    const { facts, dir } = await factsFor({
      "app.py": [
        "def run():",
        "    pass",
        "",
        "timeout = 30",
        "handler = run",
        "",
      ].join("\n"),
    });
    const app = path.join(dir, "app.py");

    expect(writtenValueOf(facts, `${app}#timeout`)).not.toBeNull();
    writtenValueOf(facts, `${app}#handler`);
    expect(facts.facts("wantedResolves")).toEqual([]);

    resolveCalls(facts, [`${app}#handler`]);
    expect(resolvedFunctions(facts, `${app}#handler`)).toHaveLength(1);
  });

  describe("a call to a function with more than one return", () => {
    const SIZE = [
      "import os",
      "",
      "",
      "def dir_size(path):",
      "    try:",
      "        total = os.path.getsize(path)",
      "    except FileNotFoundError:",
      "        return 0",
      "    for item in os.listdir(path):",
      "        total += os.path.getsize(item)",
      "    return total",
      "",
      "",
      "NOTHING = 0",
      "",
      "",
      "def zero(path):",
      "    if path:",
      "        return NOTHING",
      "    return NOTHING",
      "",
      "",
      'size = dir_size("/tmp")',
      'empty = zero("/tmp")',
      "",
    ].join("\n");

    /** The key of the expression written at `text`'s first place in the source. */
    function keyAt(file: string, text: string, after = 0): string {
      const start = SIZE.indexOf(text, after);
      return `${file}:${start}-${start + text.length}`;
    }

    it("settles on no return when one of them settles on nothing", async () => {
      const { facts, dir } = await factsFor({ "app.py": SIZE });
      const app = path.join(dir, "app.py");

      // `return total` reads a name an augmented write leaves unstated,
      // so `return 0` alone must not become the call's value.
      expect(writtenValueOf(facts, `${app}#size`)).toBe(
        keyAt(app, 'dir_size("/tmp")', SIZE.indexOf("size = ")),
      );
    });

    it("settles on the value every return gives", async () => {
      const { facts, dir } = await factsFor({ "app.py": SIZE });
      const app = path.join(dir, "app.py");

      expect(writtenValueOf(facts, `${app}#empty`)).toBe(
        keyAt(app, "0", SIZE.indexOf("NOTHING = ")),
      );
    });
  });

  it("reads a returned list back in the order the source writes it", async () => {
    const { facts, dir } = await factsFor({
      "loader.py": [
        "def all_types():",
        "    return [first, second, third]",
        "",
      ].join("\n"),
      "app.py": [
        "from loader import all_types",
        "",
        "registry = all_types()",
        "",
      ].join("\n"),
    });
    const call = facts
      .facts("call")
      .find((row) => String(row[1]).endsWith("#all_types"));
    resolveCalls(facts, [String(call?.[0])]);
    const returned = objectReturnedBy(facts, String(call?.[0]));
    expect(containedValues(facts, returned as string)).toEqual([
      `${path.join(dir, "loader.py")}#first`,
      `${path.join(dir, "loader.py")}#second`,
      `${path.join(dir, "loader.py")}#third`,
    ]);
  });

  it("reads one key's rows through the column index instead of scanning every row", async () => {
    const { facts, dir } = await factsFor({
      "lib.py": "def connect():\n    pass\n",
      "loader.py": [
        "from lib import connect",
        "",
        "def all_types():",
        "    return [first, second]",
        "",
      ].join("\n"),
      "app.py": [
        "from loader import all_types",
        "",
        "registry = all_types()",
        "",
      ].join("\n"),
    });
    const call = facts
      .facts("call")
      .find((row) => String(row[1]).endsWith("#all_types"));
    resolveCalls(facts, [String(call?.[0])]);
    const connect = `${path.join(dir, "loader.py")}#connect`;
    // Asked once first, so the reads below find it asked and evaluate nothing.
    originsOf(facts, connect);
    const scanned: string[] = [];
    const allRows = facts.facts.bind(facts);
    vi.spyOn(facts, "facts").mockImplementation((relation) => {
      scanned.push(relation);
      return allRows(relation);
    });

    const returned = objectReturnedBy(facts, String(call?.[0]));
    expect(containedValues(facts, returned as string)).toHaveLength(2);
    expect(originsOf(facts, connect)).toEqual(connectFromLib(dir));
    expect(scanned).not.toContain("wantedObjectOf");
    expect(scanned).not.toContain("holdsProperty");
    expect(scanned).not.toContain("wantedComesFrom");
  });

  it("derives a call reached through a wrapper as written by the construction it returns", async () => {
    const { facts } = await factsFor({
      "lib.py": "class Client:\n    pass\n",
      "client.py": [
        "from lib import Client",
        "",
        "def make_client():",
        "    return Client()",
        "",
      ].join("\n"),
      "app.py": [
        "from client import make_client",
        "",
        "make_client().send()",
        "",
      ].join("\n"),
    });

    const outerCall = facts
      .facts("call")
      .find((row) => String(row[1]).endsWith("#make_client"));
    expect(outerCall, "the wrapper call was not recorded").toBeDefined();
    const innerCall = facts
      .facts("call")
      .find((row) => String(row[1]).endsWith("#Client"));
    expect(innerCall, "the construction was not recorded").toBeDefined();

    // The relation itself, since subjectConstructions folds it into one
    // answer or none.
    subjectConstructions(facts, [String(outerCall?.[0])]);
    const written = facts
      .facts("wantedSubjectWritten")
      .filter((row) => row[0] === outerCall?.[0])
      .map((row) => String(row[1]));
    expect(written).toContain(String(innerCall?.[0]));
  });

  it("settles a name bound to a wrapper call on the construction the wrapper returns", async () => {
    const { facts, dir } = await factsFor({
      "lib.py": "def connect():\n    pass\n",
      "client.py": [
        "from lib import connect",
        "",
        "def make_client():",
        "    return connect()",
        "",
      ].join("\n"),
      "app.py": [
        "from client import make_client",
        "",
        "router = make_client()",
        "",
      ].join("\n"),
    });

    const construction = facts
      .facts("call")
      .find((row) => String(row[1]).endsWith("#connect"));
    expect(construction, "the construction was not recorded").toBeDefined();

    const nameKey = `${path.join(dir, "app.py")}#router`;
    const settled = subjectConstructions(facts, [nameKey]);
    expect(settled.get(nameKey)).toEqual({
      constructionKey: String(construction?.[0]),
      origins: connectFromLib(dir),
    });
  });

  it("settles a name built by a member of a plain module import", async () => {
    const { facts, dir } = await factsFor({
      "app.py": ["import fastapi", "", "router = fastapi.APIRouter()", ""].join(
        "\n",
      ),
    });

    const construction = facts.facts("call")[0];
    expect(construction, "the construction was not recorded").toBeDefined();

    const nameKey = `${path.join(dir, "app.py")}#router`;
    const settled = subjectConstructions(facts, [nameKey]);
    expect(settled.get(nameKey)).toEqual({
      constructionKey: String(construction?.[0]),
      origins: [{ module: "fastapi", name: "APIRouter" }],
    });
  });

  it("settles a call to a wrapper on the construction the wrapper returns", async () => {
    const { facts, dir } = await factsFor({
      "lib.py": "def connect():\n    pass\n",
      "client.py": [
        "from lib import connect",
        "",
        "def make_client():",
        "    return connect()",
        "",
      ].join("\n"),
      "app.py": [
        "from client import make_client",
        "",
        "make_client().send()",
        "",
      ].join("\n"),
    });

    const wrapperCall = facts
      .facts("call")
      .find((row) => String(row[1]).endsWith("#make_client"));
    expect(wrapperCall, "the wrapper call was not recorded").toBeDefined();
    const construction = facts
      .facts("call")
      .find((row) => String(row[1]).endsWith("#connect"));
    expect(construction, "the construction was not recorded").toBeDefined();

    const settled = subjectConstructions(facts, [String(wrapperCall?.[0])]);
    expect(settled.get(String(wrapperCall?.[0]))).toEqual({
      constructionKey: String(construction?.[0]),
      origins: connectFromLib(dir),
    });
  });

  it("settles a name written as None and then as a construction behind a guard", async () => {
    const { facts, dir } = await factsFor({
      "lib.py": "def connect():\n    pass\n",
      "client.py": [
        "from lib import connect",
        "",
        "_client = None",
        "",
        "def client():",
        "    global _client",
        "    if _client is None:",
        "        _client = connect()",
        "    return _client",
        "",
      ].join("\n"),
    });

    const construction = facts
      .facts("call")
      .find((row) => String(row[1]).endsWith("#connect"));
    expect(construction, "the construction was not recorded").toBeDefined();

    const nameKey = `${path.join(dir, "client.py")}#_client`;
    const settled = subjectConstructions(facts, [nameKey]);
    expect(settled.get(nameKey)).toEqual({
      constructionKey: String(construction?.[0]),
      origins: connectFromLib(dir),
    });
  });

  it("declines a name written as None and then as two different constructions", async () => {
    const { facts, dir } = await factsFor({
      "lib.py": "def connect():\n    pass\n\ndef attach():\n    pass\n",
      "client.py": [
        "from lib import connect, attach",
        "",
        "_client = None",
        "",
        "def client(local):",
        "    global _client",
        "    if local:",
        "        _client = attach()",
        "    else:",
        "        _client = connect()",
        "    return _client",
        "",
      ].join("\n"),
    });

    const nameKey = `${path.join(dir, "client.py")}#_client`;
    expect(subjectConstructions(facts, [nameKey]).has(nameKey)).toBe(false);
  });

  /** What the last `read` in the source is written as, as text. */
  async function lastReadIn(source: string, read: string) {
    const { facts, dir } = await factsFor({ "client.py": source });
    const file = path.join(dir, "client.py");
    const start = source.lastIndexOf(read);
    const key = `${file}:${start}-${start + read.length}`;
    resolveCalls(facts, [key]);
    const written = writtenValueOf(facts, key);
    const place = written?.slice(file.length + 1).split("-") ?? null;
    return place === null
      ? null
      : source.slice(Number(place[0]), Number(place[1]));
  }

  it("has no single value where a guard writes something it can't read", async () => {
    const source = [
      "def list(request):",
      '    path = "/orders"',
      "    if request.path:",
      "        path = request.path",
      "    get(path)",
      "",
    ].join("\n");

    expect(await lastReadIn(source, "path")).toBeNull();
  });

  it("gives a function nothing calls the later write of a parameter, and not what the caller passed", async () => {
    const source = [
      "def fetch_from(url):",
      '    url = "/carts"',
      "    def go():",
      "        send(url)",
      "",
      'fetch_from("/orders")',
      "",
    ].join("\n");

    expect(await lastReadIn(source, "url")).toBe('"/carts"');
  });

  it("settles a name on the text a guard writes over None", async () => {
    const source = [
      "def list(flag):",
      "    url = None",
      "    if flag:",
      '        url = "/orders"',
      "    get(url)",
      "",
    ].join("\n");

    expect(await lastReadIn(source, "url")).toBe('"/orders"');
  });

  it("settles a field on the text a method writes over None or over nothing", async () => {
    const withField = (field: string): string =>
      [
        "class Orders:",
        `    ${field}`,
        "",
        "    def open(self):",
        '        self.url = "/orders"',
        "",
        "    def list(self):",
        "        get(self.url)",
        "",
      ].join("\n");

    expect(await lastReadIn(withField("url = None"), "self.url")).toBe(
      '"/orders"',
    );
    expect(await lastReadIn(withField("url: str"), "self.url")).toBe(
      '"/orders"',
    );
  });

  it("has no single value for a field that a method gives something unread", async () => {
    const source = [
      "class Orders:",
      '    url = "/orders"',
      "",
      "    def configure(self, settings):",
      "        self.url = settings.orders_url",
      "",
      "    def list(self):",
      "        get(self.url)",
      "",
    ].join("\n");

    expect(await lastReadIn(source, "self.url")).toBeNull();
  });

  it("has no single value for a field of an object that another write replaces", async () => {
    const guarded = (first: string, second: string): string =>
      [
        "class Orders:",
        '    url = "/orders"',
        "",
        "def list(flag):",
        `    service = ${first}`,
        "    if flag:",
        `        service = ${second}`,
        "    get(service.url)",
        "",
      ].join("\n");
    const read = "service.url";

    expect(await lastReadIn(guarded("Orders()", "given()"), read)).toBeNull();
    expect(await lastReadIn(guarded("None", "Orders()"), read)).toBe(
      '"/orders"',
    );
  });
});

describe("reading a value under one construction", () => {
  const RESOURCE = [
    "class Resource:",
    "    def __init__(self, base):",
    "        self.base = base",
    "",
    "    def list(self):",
    "        return self.base",
    "",
  ];

  /** The attribute read in `list`, keyed the way the facts key it. */
  function readInList(db: Database): string {
    const row = db
      .facts("readsProperty")
      .find((one) => String(one[2]) === "base");
    if (row === undefined) {
      throw new Error("the attribute read was not emitted");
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
    const { facts } = await factsFor({
      "app.py": [
        ...RESOURCE,
        'users = Resource("/users")',
        'orders = Resource("/orders")',
      ].join("\n"),
    });
    const read = readInList(facts);

    const written = constructionSites(facts, classKeyOf(facts))
      .map((site) => writtenValueUnder(facts, read, site))
      .map((answer) => (answer === null ? "nothing" : answer));
    expect(written).toHaveLength(2);
    expect(new Set(written).size).toBe(2);
    expect(written).not.toContain("nothing");
  });

  it("gives nothing for an attribute the constructor writes twice", async () => {
    const { facts } = await factsFor({
      "app.py": [
        "class Resource:",
        "    def __init__(self, flag):",
        "        if flag:",
        '            self.base = "/users"',
        "        else:",
        '            self.base = "/orders"',
        "",
        "    def list(self):",
        "        return self.base",
        "",
        "users = Resource(True)",
      ].join("\n"),
    });
    const read = readInList(facts);

    const sites = constructionSites(facts, classKeyOf(facts));
    expect(sites).toHaveLength(1);
    expect(writtenValueUnder(facts, read, sites[0] as string)).toBe(null);
  });

  it("reads an attribute written as a fallback as the fallback, as a read with no site does", async () => {
    const source = [
      "import os",
      "",
      "class Resource:",
      "    def __init__(self, base):",
      '        self.base = base or "/api"',
      "",
      "    def list(self):",
      "        return self.base",
      "",
      'users = Resource(os.environ.get("USERS_BASE"))',
    ].join("\n");
    const { facts, dir } = await factsFor({ "app.py": source });
    const read = readInList(facts);
    const start = source.indexOf('base or "/api"');
    const fallback = `${path.join(dir, "app.py")}:${start}-${start + 'base or "/api"'.length}`;

    const sites = constructionSites(facts, classKeyOf(facts));
    expect(sites).toHaveLength(1);
    expect(writtenValueUnder(facts, read, sites[0] as string)).toBe(fallback);
  });

  it("does not find a construction for a class nothing builds", async () => {
    const { facts } = await factsFor({ "app.py": RESOURCE.join("\n") });

    expect(constructionSites(facts, classKeyOf(facts))).toEqual([]);
  });
});

describe("a method a base class calls on self", () => {
  function sourceOf(key: string): string {
    const at = key.lastIndexOf(":");
    const [start, end] = key
      .slice(at + 1)
      .split("-")
      .map(Number);
    return fs
      .readFileSync(key.slice(0, at), "utf8")
      .slice(start, end)
      .replace(/\s+/g, " ");
  }

  /** What the `mode` parameter of the method in `server.py` is written as. */
  async function modeInServer(
    files: Record<string, string>,
  ): Promise<string | null> {
    const { facts, dir } = await factsFor(files);
    const serverPath = path.join(dir, "server.py");
    const param = facts
      .facts("paramNamed")
      .find(
        (row) =>
          String(row[0]).startsWith(serverPath) && String(row[1]) === "mode",
      );
    if (param === undefined) {
      throw new Error("server.py has no mode parameter");
    }
    const written = writtenValueOf(facts, String(param[2]));
    return written === null ? null : sourceOf(written);
  }

  const SERVER = [
    "from base import Base",
    "",
    "class Server(Base):",
    "    def configure(self, mode):",
    "        return mode",
    "",
  ].join("\n");

  it("passes what a call on self sends to a subclass's override", async () => {
    expect(
      await modeInServer({
        "base.py": [
          "class Base:",
          "    def start(self):",
          '        return self.configure("prod")',
          "",
          "    def configure(self, mode):",
          "        return mode",
          "",
        ].join("\n"),
        "server.py": SERVER,
      }),
    ).toBe('"prod"');
  });

  it("passes it to the override of an abstract method", async () => {
    expect(
      await modeInServer({
        "base.py": [
          "from abc import ABC, abstractmethod",
          "",
          "class Base(ABC):",
          "    def start(self):",
          '        return self.configure("prod")',
          "",
          "    @abstractmethod",
          "    def configure(self, mode): ...",
          "",
        ].join("\n"),
        "server.py": SERVER,
      }),
    ).toBe('"prod"');
  });

  it("passes it to the override of a method that only raises NotImplementedError", async () => {
    expect(
      await modeInServer({
        "base.py": [
          "class Base:",
          "    def start(self):",
          '        return self.configure("prod")',
          "",
          "    def configure(self, mode):",
          "        raise NotImplementedError",
          "",
        ].join("\n"),
        "server.py": SERVER,
      }),
    ).toBe('"prod"');
  });

  it("passes it to a subclass's override for a call on cls in a class method", async () => {
    expect(
      await modeInServer({
        "base.py": [
          "class Base:",
          "    @classmethod",
          "    def start(cls):",
          '        return cls.configure("prod")',
          "",
          "    @classmethod",
          "    def configure(cls, mode):",
          "        raise NotImplementedError",
          "",
        ].join("\n"),
        "server.py": [
          "from base import Base",
          "",
          "class Server(Base):",
          "    @classmethod",
          "    def configure(cls, mode):",
          "        return mode",
          "",
        ].join("\n"),
      }),
    ).toBe('"prod"');
  });

  it("passes nothing to an override from a call on super()", async () => {
    expect(
      await modeInServer({
        "base.py": [
          "class Root:",
          "    def configure(self, mode):",
          "        return mode",
          "",
          "class Base(Root):",
          "    def configure(self, mode):",
          '        return super().configure("prod")',
          "",
        ].join("\n"),
        "server.py": SERVER,
      }),
    ).toBeNull();
  });

  it("passes nothing to a subclass's method of a name Python mangles", async () => {
    expect(
      await modeInServer({
        "base.py": [
          "class Base:",
          "    def start(self):",
          '        return self.__configure("prod")',
          "",
          "    def __configure(self, mode):",
          "        return mode",
          "",
        ].join("\n"),
        "server.py": [
          "from base import Base",
          "",
          "class Server(Base):",
          "    def __configure(self, mode):",
          "        return mode",
          "",
        ].join("\n"),
      }),
    ).toBeNull();
  });

  it("reads a value off self as the class's own member, whatever a subclass overrides", async () => {
    const { facts, dir } = await factsFor({
      "base.py": [
        "class Base:",
        "    def start(self):",
        '        return self.configure("prod")',
        "",
        "    def configure(self, mode):",
        "        return mode",
        "",
      ].join("\n"),
      "server.py": SERVER,
    });
    const basePath = path.join(dir, "base.py");
    const read = facts
      .facts("readsProperty")
      .find(
        (row) =>
          String(row[2]) === "configure" && String(row[0]).startsWith(basePath),
      );
    const fileOf = (key: string): string =>
      path.basename(key.slice(0, key.lastIndexOf(":")));
    expect(resolvedAfterAsking(facts, String(read?.[0])).map(fileOf)).toEqual([
      "base.py",
    ]);
  });
});

describe("which parameter the first written argument fills", () => {
  /** The classes whose `post` the call on `ledger` in the last file comes to. */
  async function postedTo(lines: readonly string[]): Promise<string[]> {
    const { facts, dir } = await factsFor({
      "ledger.py": [
        "class Ledger:",
        "    def post(self):",
        "        return 1",
        "class Journal:",
        "    def post(self):",
        "        return 2",
        "",
      ].join("\n"),
      "app.py": ["from ledger import Journal, Ledger", ...lines, ""].join("\n"),
    });
    const source = fs.readFileSync(path.join(dir, "ledger.py"), "utf8");
    return resolvedAfterAsking(facts, attributeRead(facts, "post")).map(
      (key) => {
        const offset = Number(
          key.slice(key.lastIndexOf(":") + 1).split("-")[0],
        );
        return offset < source.indexOf("class Journal") ? "Ledger" : "Journal";
      },
    );
  }

  it.each([
    [
      "through a module's name",
      ["run = lambda ledger: ledger.post()", "run(Ledger())"],
    ],
    [
      "through a local",
      [
        "def close():",
        "    run = lambda ledger: ledger.post()",
        "    run(Ledger())",
      ],
    ],
  ])("is a lambda's first when it's called %s", async (_, lines) => {
    expect(await postedTo(lines)).toEqual(["Ledger"]);
  });

  it("is a staticmethod's first", async () => {
    expect(
      await postedTo([
        "class Tools:",
        "    @staticmethod",
        "    def record(journal, ledger):",
        "        return ledger.post()",
        "",
        "Tools.record(Journal(), Ledger())",
      ]),
    ).toEqual(["Ledger"]);
  });

  it("is a classmethod's second, whose first is the class", async () => {
    expect(
      await postedTo([
        "class Tools:",
        "    @classmethod",
        "    def record(cls, ledger):",
        "        return ledger.post()",
        "",
        "Tools.record(Ledger())",
      ]),
    ).toEqual(["Ledger"]);
  });

  it.each([
    ["Base.record(self, ledger, 1)", "Base"],
    ["Base.record(self, ledger, 1)", "Generic[T], Base[T]"],
    ["Base.__init__(self, ledger, 1)", "Middle"],
    ["(lambda: Base.record(self, ledger, 1))()", "Base"],
  ])("is the one after self in %s, with the bases %s", async (call, bases) => {
    const method = call.includes("__init__") ? "__init__" : "record";
    expect(
      await postedTo([
        "class Base:",
        `    def ${method}(self, ledger, count):`,
        "        ledger.post()",
        "",
        "class Middle(Base):",
        "    pass",
        "",
        `class Orders(${bases}):`,
        "    def close(self, count):",
        "        ledger = Ledger()",
        `        ${call}`,
        "",
        "    def post(self):",
        "        pass",
      ]),
    ).toEqual(["Ledger"]);
  });

  it.each([
    ["a function in a module", "def close(self):", "audit.record(self, 1)"],
    ["a method of self", "def close(self):", "self.record(self, 1)"],
    [
      "a method called through its class in a classmethod",
      "@classmethod\n    def close(cls):",
      "Base.record(cls, 1)",
    ],
  ])("is self itself for %s", async (_, opening, call) => {
    const { facts } = await factsFor({
      "app.py": `import audit\n\nclass Orders(Base):\n    ${opening}\n        ${call}\n`,
    });
    expect(facts.facts("callArg").map((row) => row[1])).toEqual(["0", "1"]);
  });

  it("is the one after self when a method calls another through its own class", async () => {
    const { facts } = await factsFor({
      "app.py":
        "class Orders:\n    def close(self):\n        Orders.record(self, 1)\n",
    });
    expect(facts.facts("callArg").map((row) => row[1])).toEqual(["0"]);
  });

  it("is the first parameter after self on __call__ when an instance is called", async () => {
    expect(
      await postedTo([
        "class Runner:",
        "    def __call__(self, ledger):",
        "        return ledger.post()",
        "",
        "run = Runner()",
        "run(Ledger())",
      ]),
    ).toEqual(["Ledger"]);
  });

  it("settles a subclass override of __call__ and returns what an inherited __call__ gives back", async () => {
    const source = [
      "class BaseRunner:",
      "    def __call__(self):",
      "        pass",
      "",
      "class SubRunner(BaseRunner):",
      "    def __call__(self):",
      "        pass",
      "",
      "run = SubRunner()",
    ].join("\n");
    const { facts, dir } = await factsFor({ "app.py": source });
    const resolved = resolvedAfterAsking(
      facts,
      `${path.join(dir, "app.py")}#run`,
    );
    expect(resolved).toHaveLength(1);
    const offset = Number(
      (resolved[0] ?? "")
        .slice((resolved[0] ?? "").lastIndexOf(":") + 1)
        .split("-")[0],
    );
    expect(offset).toBeGreaterThan(source.indexOf("class SubRunner"));

    expect(
      await postedTo([
        "class BaseMaker:",
        "    def __call__(self):",
        "        return Ledger()",
        "",
        "class SubMaker(BaseMaker):",
        "    pass",
        "",
        "run = SubMaker()",
        "run().post()",
      ]),
    ).toEqual(["Ledger"]);
  });
});

function attributeRead(db: Database, name: string): string {
  const row = db.facts("readsProperty").find((one) => String(one[2]) === name);
  if (row === undefined) {
    throw new Error(`no read of ${name} was emitted`);
  }
  return String(row[0]);
}

function resolvedAfterAsking(db: Database, key: string): string[] {
  resolveCalls(db, [key]);
  return resolvedFunctions(db, key);
}
