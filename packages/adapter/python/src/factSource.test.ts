import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";
import { global } from "@suss/recognize";
import { factCallOps, factValueOps } from "@suss/recognize/ops";
import { hasNoSource } from "@suss/resolution";

import { bindEnvFacts, envFactsIn } from "./envReads.js";
import { pythonFactSource } from "./factSource.js";
import { parsePython } from "./parser.js";
import { factsForFile } from "./project.js";
import { bindModule } from "./scope.js";

import type { AstCapableValueOps } from "@suss/extractor";
import type { PyNode } from "./parser.js";

const FILE = "use.py";

const ENV = global("os.environ");

const SOURCE = `
from .things import Thing
import kit
from acme import ledger
from relay import Dispatcher

def deliver(to: Dispatcher):
    to.dispatch("orders")

kind = "primary"
options = {"label": f"{kind} x", "count": 2, "comp": Thing, "kit": kit, "local": kind}

def make():
    return lambda: None

def named():
    return None

render = make()
alias = named
`;

async function sourceFor() {
  const tree = await parsePython(SOURCE);
  const root = tree.rootNode;
  const db = factsForFile({
    file: FILE,
    root,
    module: bindModule(root),
    packs: [],
  });
  const source = pythonFactSource(db);
  const [options] = source.comesTo?.(`${FILE}#options`) ?? [];
  const held = (name: string): string =>
    String(
      db
        .lookup("holdsProperty", 0, options ?? "")
        .find((row) => row[1] === name)?.[2],
    );
  return { db, source, options, held };
}

describe("the Python fact source", () => {
  it("gives the object a name was written as", async () => {
    const { source, options } = await sourceFor();

    expect(options).toBeDefined();
    expect(source.shapeOf(options ?? "")).toBe("object");
    expect(source.comesTo?.(`${FILE}#missing`)).toEqual([]);
  });

  it("gives each item of a list written out as written, and nothing for a name or an object", async () => {
    const tree = await parsePython(
      'tags = ["a", *rest]\nlabels = ("b",)\nopts = {"c": 1}\n',
    );
    const root = tree.rootNode;
    const source = pythonFactSource(
      factsForFile({ file: FILE, root, module: bindModule(root), packs: [] }),
    );
    const itemsAt = (name: string) =>
      source.writtenItemsOf?.(source.writtenAs(`${FILE}#${name}`) ?? "");

    expect(itemsAt("tags")).toEqual(['"a"', "*rest"]);
    expect(itemsAt("labels")).toEqual(['"b"']);
    expect(itemsAt("opts")).toBeNull();
    expect(source.writtenItemsOf?.(`${FILE}#tags`)).toBeNull();
  });

  it("gives the function a name comes to, and the one a factory call gives back", async () => {
    const { db, source } = await sourceFor();
    const isFunction = (key: string | null | undefined) =>
      db.lookup("func", 0, key ?? "").length === 1;

    expect(source.comesTo?.(`${FILE}#alias`).every(isFunction)).toBe(true);
    expect(source.comesTo?.(`${FILE}#alias`)).toHaveLength(1);
    expect(source.comesTo?.(`${FILE}#render`)).toEqual([]);
    expect(isFunction(source.givesBack?.(`${FILE}#render`))).toBe(true);
    expect(source.givesBack?.(`${FILE}#alias`)).toBeNull();
  });

  it("settles an f-string and a number the evaluator folds", async () => {
    const { source, held } = await sourceFor();

    expect(source.evaluatedOf?.(held("label"))).toBe("primary x");
    expect(source.evaluatedOf?.(held("count"))).toBe(2);
    expect(source.evaluatedOf?.(held("comp"))).toBeNull();
  });

  it("reads a module imported from its package as the package's own member", async () => {
    const { source } = await sourceFor();

    expect(source.importedAs(`${FILE}#ledger`, "acme.ledger")).toEqual(["*"]);
    expect(source.importedAs(`${FILE}#ledger`, "acme")).toEqual(["ledger"]);
  });

  it("checks a receiver against the class its parameter is annotated with", async () => {
    const { db, source } = await sourceFor();
    const [dispatch] = db
      .facts("call")
      .map((row) => String(row[0]))
      .filter((call) => source.textOf(call).includes("dispatch"));
    const typed = (named: string) =>
      source.typedAs?.(dispatch ?? "", {
        origin: "typed",
        importedFrom: ["relay"],
        named: [named],
      });

    expect(typed("Dispatcher")).toBe(true);
    expect(typed("Other")).toBe(false);
  });

  it("takes any class of the module when the origin lists none, asked of the call or of the member read it is made on", async () => {
    const { db, source } = await sourceFor();
    const [[dispatch, read] = []] = db
      .facts("call")
      .filter((row) => source.textOf(String(row[0])).includes("dispatch"));
    const anyOf = (module: string) => ({
      origin: "typed" as const,
      importedFrom: [module],
    });

    expect(source.typedAs?.(String(dispatch), anyOf("relay"))).toBe(true);
    expect(source.typedAs?.(String(read), anyOf("relay"))).toBe(true);
    expect(source.typedAs?.(String(read), anyOf("other"))).toBe(false);
  });

  it("names a model the way the storage reader does, and a receiver a project function says is a query as one", async () => {
    const tree = await parsePython(
      [
        "from sqlalchemy.orm import Query, Session",
        "",
        "class Order:",
        "    pass",
        "",
        "def query() -> Query:",
        "    return None",
        "",
        "def load(db: Session, order: Order, other):",
        "    db.add(order)",
        "    db.add(Order)",
        "    db.add(other)",
        "    query().first()",
        "    other.first()",
      ].join("\n"),
    );
    const root = tree.rootNode;
    const db = factsForFile({
      file: FILE,
      root,
      module: bindModule(root),
      packs: [],
    });
    const source = pythonFactSource(db);
    const callAt = (text: string) =>
      db
        .facts("call")
        .map((row) => String(row[0]))
        .find((call) => source.textOf(call) === text) ?? "";
    const classOf = (text: string) => {
      const [, , argument] =
        db.lookup("callArg", 0, callAt(text)).find((row) => row[1] === "0") ??
        [];
      return source.classNameOf?.(String(argument), ["sqlalchemy"]);
    };
    const query = {
      origin: "typed" as const,
      importedFrom: ["sqlalchemy.orm"],
      named: ["Query"],
    };

    expect(classOf("db.add(order)")).toBe("Order");
    expect(classOf("db.add(Order)")).toBe("Order");
    expect(classOf("db.add(other)")).toBeNull();
    expect(source.typedAs?.(callAt("query().first()"), query)).toBe(true);
    expect(
      source.typedAs?.(callAt("query().first()"), {
        ...query,
        named: ["Session"],
      }),
    ).toBe(false);
    expect(source.typedAs?.(callAt("other.first()"), query)).toBe(false);
  });

  it("finds the one class that a name has where two branches meet", async () => {
    const tree = await parsePython(
      [
        "class Order:",
        "    pass",
        "",
        "class Invoice:",
        "    pass",
        "",
        "def load(db, old, late):",
        "    if old:",
        "        model = Order",
        "    else:",
        "        model = Order",
        "    db.query(model)",
        "    if late:",
        "        other = Order",
        "    else:",
        "        other = Invoice",
        "    db.get(other)",
      ].join("\n"),
    );
    const root = tree.rootNode;
    const db = factsForFile({
      file: FILE,
      root,
      module: bindModule(root),
      packs: [],
    });
    const source = pythonFactSource(db);
    const classAfter = (read: string) => {
      const [, join] =
        db
          .facts("binds")
          .find(
            ([key, value]) =>
              source.textOf(String(key)) === read && hasNoSource(String(value)),
          ) ?? [];
      expect(join).toBeDefined();
      const found = source.classKeyOf?.(String(join), []);
      return typeof found === "string"
        ? source.textOf(found).split("\n")[0]
        : found;
    };

    expect(classAfter("model")).toBe("class Order:");
    expect(classAfter("other")).toBeNull();
  });

  it("gives the module an import statement spells, and nothing for a name the file assigns", async () => {
    const { source, held } = await sourceFor();

    expect(source.importSpecifierOf?.(held("comp"))).toBe(".things");
    expect(source.importSpecifierOf?.(held("kit"))).toBe("kit");
    expect(source.importSpecifierOf?.(held("local"))).toBeNull();
  });

  it("says how the source wrote a value, and hands over a lambda's own node", async () => {
    const { db, source, options, held } = await sourceFor();
    const returned = new Map(
      db
        .facts("returnsValue")
        .map((row) => String(row[1]))
        .map((key) => [source.textOf(key), key]),
    );
    const lambda = returned.get("lambda: None") ?? "";

    expect(source.formOf?.(lambda)).toBe("function");
    expect(source.formOf?.(returned.get("None") ?? "")).toBe("other");
    expect(source.formOf?.(options ?? "")).toBe("object");
    expect(source.formOf?.(held("comp"))).toBe("name");
    expect(source.formOf?.(held("count"))).toBe("other");
    const ops = factValueOps(lambda, source) as Partial<AstCapableValueOps>;
    expect((ops.ast?.() as PyNode | undefined)?.type).toBe("lambda");
    expect(
      (factValueOps(held("comp"), source) as Partial<AstCapableValueOps>).ast,
    ).toBeUndefined();
  });

  it("reads None as the literal for no value, and a lambda as none", async () => {
    const { db, source } = await sourceFor();
    const returned = new Map(
      db
        .facts("returnsValue")
        .map((row) => String(row[1]))
        .map((key) => [source.textOf(key), key]),
    );

    expect(source.writesNothing?.(returned.get("None") ?? "")).toBe(true);
    expect(source.writesNothing?.(returned.get("lambda: None") ?? "")).toBe(
      false,
    );
  });

  it("says an app a function builds and only registers on is dropped, and one it hands on, calls otherwise, or builds at the top is not", async () => {
    const tree = await parsePython(
      [
        "from lib import App",
        "",
        "app = App()",
        "",
        "def build():",
        "    local = App()",
        '    local.get("/x")',
        "",
        "def served():",
        "    kept = App()",
        "    kept.run()",
        "",
        "def handed():",
        "    passed = App()",
        "    return passed",
      ].join("\n"),
    );
    const root = tree.rootNode;
    const db = factsForFile({
      file: FILE,
      root,
      module: bindModule(root),
      packs: [],
    });
    const source = pythonFactSource(db);
    const line = (key: string) => source.lineOf?.(key) ?? 0;
    const apps = db
      .facts("call")
      .map((row) => String(row[0]))
      .filter((key) => source.textOf(key) === "App()")
      .sort((a, b) => line(a) - line(b));

    expect(apps.map((key) => source.dropped?.(key, new Set(["get"])))).toEqual([
      false,
      true,
      false,
      false,
    ]);
  });

  it("reads the standard streams and print the way the language spells them", async () => {
    const tree = await parsePython(
      [
        "import sys",
        "from sys import stderr",
        "",
        "def say(out, line):",
        "    out.write(line)",
        "",
        "def run(sys_like):",
        '    sys.stdout.write({"a": 1})',
        '    stderr.write("b")',
        '    say(sys.stdout, "c")',
        '    print("d")',
        "",
        "def quiet(log):",
        "    print = log",
        '    print("e")',
      ].join("\n"),
    );
    const root = tree.rootNode;
    const db = factsForFile({
      file: FILE,
      root,
      module: bindModule(root),
      packs: [],
    });
    const source = pythonFactSource(db);
    const writtenTo = new Map(
      db
        .facts("readsProperty")
        .filter((row) => row[2] === "write")
        .map((row) => [source.textOf(String(row[1])), String(row[1])]),
    );
    const spelled = (name: string, path: string) =>
      source.spellsGlobal?.(writtenTo.get(name) ?? "", path);
    const prints = db
      .facts("call")
      .filter((row) => source.textOf(String(row[1])) === "print")
      .map((row) => String(row[0]))
      .sort((a, b) => a.localeCompare(b));

    expect(spelled("sys.stdout", "sys.stdout")).toBe(true);
    expect(spelled("stderr", "sys.stderr")).toBe(true);
    expect(spelled("stderr", "sys.stdout")).toBe(false);
    expect(spelled("out", "sys.stdout")).toBe(false);
    expect(source.globalsReaching?.(writtenTo.get("out") ?? "")).toEqual([
      "sys.stdout",
    ]);
    expect(prints.map((call) => source.callsGlobal?.(call, "print"))).toEqual([
      true,
      false,
    ]);
    const [dictionary] = db
      .facts("callArg")
      .filter((row) => source.textOf(String(row[2])) === '{"a": 1}')
      .map((row) => String(row[2]));
    expect(source.typeShapeOf?.(dictionary ?? "")).toMatchObject({
      type: "record",
    });
    expect(source.typeShapeOf?.(writtenTo.get("out") ?? "")).toEqual({
      type: "unknown",
    });
  });

  it("gives what json.dumps was handed, when json is the module the file imported", async () => {
    const tree = await parsePython(
      [
        "import json",
        "from mylib import codec",
        "",
        'json.dumps({"a": 1})',
        'codec.dumps({"b": 2})',
        "json.dumps()",
        'json.loads("{}")',
      ].join("\n"),
    );
    const root = tree.rootNode;
    const db = factsForFile({
      file: FILE,
      root,
      module: bindModule(root),
      packs: [],
    });
    const source = pythonFactSource(db);
    const encodings = db
      .facts("call")
      .map((row) => String(row[0]))
      .sort((a, b) => source.textOf(a).localeCompare(source.textOf(b)))
      .map((call) => {
        const found = source.encodedOf?.(call) ?? null;
        return [
          source.textOf(call),
          found === null
            ? null
            : `${found.codec} ${source.textOf(found.value)}`,
        ];
      });

    expect(encodings).toEqual([
      ['codec.dumps({"b": 2})', null],
      ["json.dumps()", null],
      ['json.dumps({"a": 1})', 'json {"a": 1}'],
      ['json.loads("{}")', null],
    ]);
  });

  it("gives what json.loads was handed, and nothing for json.load, which reads a file", async () => {
    const tree = await parsePython(
      [
        "import json",
        "from mylib import codec",
        "",
        'json.loads(message["body"])',
        "json.load(handle)",
        "codec.loads(text)",
        'json.dumps({"a": 1})',
      ].join("\n"),
    );
    const root = tree.rootNode;
    const db = factsForFile({
      file: FILE,
      root,
      module: bindModule(root),
      packs: [],
    });
    const source = pythonFactSource(db);
    const decodings = db
      .facts("call")
      .map((row) => source.decodedOf?.(String(row[0])) ?? null)
      .flatMap((found) =>
        found === null ? [] : [`${found.codec} ${source.textOf(found.value)}`],
      );

    expect(decodings).toEqual(['json message["body"]']);
  });

  it("says a name is typed as a class the file imports when its annotation names it, and a name with none is not", async () => {
    const tree = await parsePython(
      [
        "from aws_lambda_typing.events import SQSRecord",
        "",
        "def read(record: SQSRecord, other):",
        '    return record["body"], other["body"]',
        "",
        "first = None",
      ].join("\n"),
    );
    const root = tree.rootNode;
    const db = factsForFile({
      file: FILE,
      root,
      module: bindModule(root),
      packs: [],
    });
    const source = pythonFactSource(db);
    const [read] = db.facts("func").map((row) => String(row[0]));
    const origin = {
      origin: "typed" as const,
      importedFrom: ["aws_lambda_typing"],
      named: ["SQSRecord"],
    };

    expect(source.valueTypedAs?.(`${read}#record`, origin)).toBe(true);
    expect(source.valueTypedAs?.(`${read}#other`, origin)).toBe(false);
    expect(source.valueTypedAs?.(`${FILE}#first`, origin)).toBe(false);
    expect(
      source.valueTypedAs?.(`${read}#record`, {
        ...origin,
        named: ["SNSRecord"],
      }),
    ).toBe(false);
  });
});

const READS = `import os

def need(name):
    return os.environ[name]

def reads(x):
    a = os.environ["A"]
    f = os.environ.get("F", "y")
    b = x.attr or "b"
    return a, f, b, need("G")
`;

describe("the Python fact source's read members", () => {
  async function readsFor() {
    const tree = await parsePython(READS);
    const root = tree.rootNode;
    const module = bindModule(root);
    const db = factsForFile({ file: FILE, root, module, packs: [] });
    bindEnvFacts(db, [envFactsIn(FILE, root, module)]);
    const source = pythonFactSource(db);
    const keys = ["readsEntry", "readsProperty", "readsKeyed", "call"].flatMap(
      (relation) => db.facts(relation).map((row) => String(row[0])),
    );
    const at = (text: string): string =>
      keys.find((key) => source.textOf(key) === text) ?? "";
    return { source, at };
  }

  it("says whether a read copes with a missing value, and what it falls back to", async () => {
    const { source, at } = await readsFor();
    const coping = (text: string) => [
      source.defaultedAt?.(at(text)),
      factValueOps(source.fallbackOf?.(at(text)) ?? "", source).evaluated?.(),
    ];

    expect(coping('os.environ["A"]')).toEqual([false, null]);
    expect(coping('os.environ.get("F", "y")')).toEqual([true, "y"]);
    expect(coping("x.attr")).toEqual([true, "b"]);
    expect(source.defaultedAt?.("nowhere")).toBe(false);
    expect(source.fallbackOf?.("nowhere")).toBeNull();
  });

  it("gives the arguments a call supplies a read's key with, once the environment is stated", async () => {
    const { source, at } = await readsFor();
    const supplied = source
      .keysSupplied?.(at('need("G")'), ENV)
      ?.map((key) => [
        key.at,
        source.textOf(key.value),
        key.forwarded,
        key.sites.map((site) => source.textOf(site)),
      ]);

    expect(supplied).toEqual([[0, '"G"', false, ["os.environ[name]"]]]);
    expect(source.keysSupplied?.(at('os.environ["A"]'), ENV)).toEqual([]);
    expect(
      pythonFactSource(new Database()).keysSupplied?.("nowhere", ENV),
    ).toEqual([]);
  });
});

const PARSES = `import os


def load(source):
    return parse(source)


def other(settings):
    return parse(settings)


load(os.environ)
`;

describe("the environment a value is", () => {
  it("is the path an import spells it as, or the first when the rules followed it in", async () => {
    const tree = await parsePython(PARSES);
    const root = tree.rootNode;
    const module = bindModule(root);
    const db = factsForFile({ file: FILE, root, module, packs: [] });
    bindEnvFacts(db, [envFactsIn(FILE, root, module)]);
    const source = pythonFactSource(db);
    const argumentOf = (text: string) =>
      String(
        db
          .facts("callArg")
          .find((row) => source.textOf(String(row[0])) === text)?.[2],
      );
    const path = (text: string, paths: string[]) =>
      factValueOps(argumentOf(text), source).runtimePath?.({
        origin: "global",
        paths,
      });

    expect(path("load(os.environ)", ["os.environ"])).toBe("os.environ");
    expect(path("parse(source)", ["os.environ", "os.getenv"])).toBe(
      "os.environ",
    );
    expect(path("parse(settings)", ["os.environ"])).toBeUndefined();
    expect(path("load(os.environ)", ["sys.stdout"])).toBeUndefined();
    expect(
      factValueOps(argumentOf("load(os.environ)"), source).runtimePath?.({
        origin: "handedIn",
        name: "env",
      }),
    ).toBeUndefined();
  });
});

const REQUESTS = `
import httpclient

class Resource:
    def __init__(self, base):
        self.base = base

    def list(self):
        return httpclient.get(self.base + "/items")

users = Resource("https://api.example.com/users")

def sync():
    url = "/users"
    httpclient.get(url)
    url = "/teams"
    httpclient.get(url=url)
`;

describe("a URL the fact source reads", () => {
  async function requestCalls() {
    const tree = await parsePython(REQUESTS);
    const root = tree.rootNode;
    const db = factsForFile({
      file: FILE,
      root,
      module: bindModule(root),
      packs: [],
    });
    const source = pythonFactSource(db);
    const calls = db
      .facts("call")
      .map((row) => String(row[0]))
      .filter((key) => source.textOf(key).startsWith("httpclient.get"))
      .map((key) => factCallOps(key, source));
    return { source, calls };
  }

  it("reads a name at the assignment that reaches each call", async () => {
    const { calls } = await requestCalls();
    const [, first, second] = calls;
    expect(first?.valueAt(0)?.url?.()).toEqual({
      path: "/users",
      host: undefined,
    });
    expect(second?.keywordAt?.("url")?.url?.()).toEqual({
      path: "/teams",
      host: undefined,
    });
  });

  it("reads a URL under each construction of the class the call is in", async () => {
    const { calls } = await requestCalls();
    const [list] = calls;
    const sites = list?.constructionSites?.() ?? [];
    expect(sites).toHaveLength(1);
    expect(list?.valueAt(0)?.url?.(sites[0])).toEqual({
      path: "/users/items",
      host: "api.example.com",
    });
  });
});
