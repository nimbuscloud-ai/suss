import { afterEach, describe, expect, it } from "vitest";

import { goFixture } from "../__fixtures__/goProject.js";
import { parseGo } from "../parser.js";
import { packageItemsOf, receiverTypeName } from "./items.js";
import { nameKey, readName } from "./names.js";

import type { GoFixture } from "../__fixtures__/goProject.js";

const GO_MOD = "module example.com/app\n\ngo 1.22\n";

let fixture: GoFixture | null = null;

afterEach(() => {
  fixture?.remove();
  fixture = null;
});

async function project(files: Record<string, string>): Promise<GoFixture> {
  fixture = await goFixture({ "go.mod": GO_MOD, ...files });
  return fixture;
}

const SERVER = {
  "app/server.go": `package app

type Server struct {
	repo *Repo
	log  Logger
}

type Logger interface {
	Info(msg string)
}
`,
  "app/repo.go": `package app

type Repo struct{}

func (r Repo) Find(id int) int { return id }
`,
  "app/routes.go": `package app

func (s *Server) routes() int {
	s.log.Info("routes")
	return s.repo.Find(1)
}
`,
};

describe("a method", () => {
  it("is a member of its receiver's type, whichever file declares the type", async () => {
    const at = await project(SERVER);
    const server = at.key("app/server.go", "Server struct", "type_spec");
    const routes = at.key(
      "app/routes.go",
      "func (s *Server)",
      "method_declaration",
    );

    expect(at.rows("holdsProperty", server)).toContain(`routes ${routes}`);
  });

  it("is found through a field's declared type, a pointer or a value receiver alike", async () => {
    const at = await project(SERVER);
    const find = at.key(
      "app/repo.go",
      "func (r Repo) Find",
      "method_declaration",
    );

    expect(
      at.resolvesTo(
        at.key("app/routes.go", "s.repo.Find", "selector_expression"),
      ),
    ).toEqual([find]);
  });

  it("states its receiver as the instance the method is called on", async () => {
    const at = await project(SERVER);
    const routes = at.key(
      "app/routes.go",
      "func (s *Server)",
      "method_declaration",
    );

    expect(at.rows("selfReceiver", routes)).toEqual([
      expect.stringContaining(nameKey(routes, "s")),
    ]);
  });

  it("reads an interface's method off a field of the interface", async () => {
    const at = await project(SERVER);
    const info = at.key("app/server.go", "Info(msg string)", "method_elem");

    expect(
      at.rows(
        "holdsProperty",
        at.key("app/server.go", "Logger interface", "type_spec"),
      ),
    ).toEqual([`Info ${info}`]);
  });

  it("knows a receiver's type name through a pointer and type arguments", async () => {
    const tree = await parseGo(
      "package app\n\nfunc (l *List[T]) Len() int { return 0 }\nfunc (Plain) Name() {}\n",
    );
    const [generic, plain] = tree.rootNode.namedChildren.filter(
      (node) => node.type === "method_declaration",
    );

    expect(generic && receiverTypeName(generic)).toBe("List");
    expect(plain && receiverTypeName(plain)).toBe("Plain");
  });
});

describe("an embedded type", () => {
  const EMBEDDED = {
    ...SERVER,
    "app/api.go": `package app

type API struct {
	*Server
}

func (a *API) handle() int {
	a.Server.routes()
	return a.routes()
}
`,
  };

  it("is a base the struct extends, so a promoted method is found", async () => {
    const at = await project(EMBEDDED);
    const routes = at.key(
      "app/routes.go",
      "func (s *Server)",
      "method_declaration",
    );

    expect(
      at.resolvesTo(at.key("app/api.go", "a.routes", "selector_expression")),
    ).toEqual([routes]);
    expect(
      at.rows("extendsNamed", at.key("app/api.go", "API struct", "type_spec")),
    ).toEqual(["Server"]);
  });

  it("is a field under its type's name", async () => {
    const at = await project(EMBEDDED);
    const routes = at.key(
      "app/routes.go",
      "func (s *Server)",
      "method_declaration",
    );

    expect(
      at.resolvesTo(
        at.key("app/api.go", "a.Server.routes", "selector_expression"),
      ),
    ).toEqual([routes]);
  });

  it("has its promoted field overridden by a field of the struct with the same name", async () => {
    const at = await project({
      "store/store.go":
        "package store\n\ntype Storage struct {\n\tAddition string\n}\n",
      "drv/driver.go": `package drv

import "example.com/app/store"

type Addition struct{}

type Open struct {
	store.Storage
	Addition
}

func (d *Open) addition() any { return &d.Addition }
`,
    });
    const read = at.key("drv/driver.go", "d.Addition", "selector_expression");
    const open = at.key("drv/driver.go", "Open struct", "type_spec");
    const promoted = at.key("store/store.go", "Addition", "field_identifier");

    expect(at.overridden(read)).toEqual([`${open} ${promoted}`]);
  });
});

describe("one name under different build constraints", () => {
  const CONSTRAINED = {
    "fsx/open_unix.go":
      '//go:build unix\n\npackage fsx\n\nvar Sep = "/"\n\nfunc Open() string { return "unix" }\n',
    "fsx/open_windows.go":
      '//go:build windows\n\npackage fsx\n\nvar Sep = "\\\\"\n\nfunc Open() string { return "windows" }\n',
    "fsx/use.go": "package fsx\n\nfunc use() string { return Open() + Sep }\n",
    "cmd/main.go":
      'package main\n\nimport "example.com/app/fsx"\n\nfunc main() { fsx.Open() }\n',
  };

  it("keeps every declaration, so a read in the package reaches each of them", async () => {
    const at = await project(CONSTRAINED);
    const unix = at.key(
      "fsx/open_unix.go",
      "func Open",
      "function_declaration",
    );
    const windows = at.key(
      "fsx/open_windows.go",
      "func Open",
      "function_declaration",
    );

    expect(at.resolvesTo(nameKey(at.path("fsx"), "Open"))).toEqual(
      [unix, windows].sort(),
    );
  });

  it("reaches each of them through an import", async () => {
    const at = await project(CONSTRAINED);
    const unix = at.key(
      "fsx/open_unix.go",
      "func Open",
      "function_declaration",
    );
    const windows = at.key(
      "fsx/open_windows.go",
      "func Open",
      "function_declaration",
    );

    expect(
      at.resolvesTo(at.key("cmd/main.go", "fsx.Open", "selector_expression")),
    ).toEqual([unix, windows].sort());
  });

  it("gives a variable each value, and says every write stated one", async () => {
    const at = await project(CONSTRAINED);
    const sep = nameKey(at.path("fsx"), "Sep");

    expect(at.rows("mayHold", sep)).toEqual(
      [
        at.key("fsx/open_unix.go", '"/"', "interpreted_string_literal"),
        at.key("fsx/open_windows.go", '"\\\\"', "interpreted_string_literal"),
      ].sort(),
    );
    expect(at.rows("writesAllStated", sep)).toEqual([""]);
  });
});

describe("a declaration in test code", () => {
  const TESTED = {
    "store/store.go": `package store

var now = clock

func clock() int { return 1 }

func Load() int { return helper() + now() }
`,
    "store/helper_test.go": `package store

func helper() int { return Load() }

func fake() int { return 2 }

func swap() { now = fake }
`,
    "store/export_test.go": "package store\n\nvar Helper = helper\n",
    "store/store_ext_test.go": `package store_test

import "example.com/app/store"

func use() int { return store.Load() + store.Helper() }
`,
    "web/web.go": `package web

import "example.com/app/store"

func page() int { return store.Load() }
`,
    "web/web_test.go": `package web

import "example.com/app/store"

func probe() int { return store.Helper() }
`,
  };

  it("does not answer a read in production code", async () => {
    const at = await project(TESTED);
    const read = readName(
      at.names("store/store.go"),
      at.node("store/store.go", "helper()", "identifier"),
    );

    expect(read.kind).toBe("undeclared");
    expect(at.resolvesTo("key" in read ? read.key : "")).toEqual([]);
  });

  it("answers a read in the package's own tests, which also read production code", async () => {
    const at = await project(TESTED);
    const helper = at.key(
      "store/helper_test.go",
      "func helper",
      "function_declaration",
    );
    const load = at.key("store/store.go", "func Load", "function_declaration");
    const names = at.names("store/helper_test.go");

    expect(names.package.testView).toBe(`${at.path("store")}@tests`);
    expect(
      at.resolvesTo(readKey(at, "store/helper_test.go", "Load()")),
    ).toEqual([load]);
    expect(
      at.resolvesTo(nameKey(`${at.path("store")}@tests`, "helper")),
    ).toEqual([helper]);
  });

  it("reaches the external test package in the same folder through its import", async () => {
    const at = await project(TESTED);
    const helper = at.key(
      "store/helper_test.go",
      "func helper",
      "function_declaration",
    );

    expect(at.names("store/store_ext_test.go").package.key).toBe(
      `${at.path("store")}@store_test`,
    );
    expect(
      at.comesTo(
        at.key(
          "store/store_ext_test.go",
          "store.Helper",
          "selector_expression",
        ),
      ),
    ).toContain(helper);
  });

  it("is not visible to a package in another folder, test or not", async () => {
    const at = await project(TESTED);
    const load = at.key("store/store.go", "func Load", "function_declaration");

    expect(
      at.resolvesTo(at.key("web/web.go", "store.Load", "selector_expression")),
    ).toEqual([load]);
    expect(
      at.comesTo(
        at.key("web/web_test.go", "store.Helper", "selector_expression"),
      ),
    ).toEqual([]);
  });

  it("is visible to every test when a build tag puts it in the package, and never to production code", async () => {
    const at = await project({
      ...TESTED,
      "store/memory.go": `//go:build test

package store

func Memory() int { return 3 }
`,
      "web/page.go": `package web

import "example.com/app/store"

func other() int { return store.Memory() }
`,
      "web/web_test.go": `package web

import "example.com/app/store"

func probe() int { return store.Memory() }
`,
    });
    const memory = at.key(
      "store/memory.go",
      "func Memory",
      "function_declaration",
    );
    const read = (file: string): string[] =>
      at.comesTo(at.key(file, "store.Memory", "selector_expression"));

    expect(read("web/web_test.go")).toContain(memory);
    expect(read("web/page.go")).toEqual([]);
  });

  it("keeps a test's write to a package variable out of what production code reads", async () => {
    const at = await project(TESTED);
    const now = nameKey(at.path("store"), "now");
    const clock = at.key(
      "store/store.go",
      "func clock",
      "function_declaration",
    );

    expect(at.resolvesTo(now)).toEqual([clock]);
  });
});

function readKey(at: GoFixture, file: string, text: string): string {
  const read = readName(at.names(file), at.node(file, text, "identifier"));
  return "key" in read ? read.key : read.kind;
}

describe("a package's items", () => {
  it("leaves out init and the blank name, and carries a const's type to the specs after it", async () => {
    const tree = await parseGo(`package app

type Level int

const (
	Low Level = iota
	High
)

var _ = 1

func init() {}
`);
    const items = packageItemsOf([
      { path: "/app/levels.go", root: tree.rootNode, inTests: false },
    ]);

    expect([...items.declarations.keys()].sort()).toEqual([
      "High",
      "Level",
      "Low",
    ]);
    expect(items.declarations.get("High")?.[0]?.type?.text).toBe("Level");
  });

  it("exports a function as itself and a variable as its name", async () => {
    const at = await project({
      "app/app.go": "package app\n\nvar Limit = 3\n\nfunc Run() {}\n",
    });
    const run = at.key("app/app.go", "func Run", "function_declaration");
    const dir = at.path("app");

    expect(at.rows("exportsAs", dir)).toEqual(
      [`Limit ${nameKey(dir, "Limit")}`, `Run ${run}`].sort(),
    );
  });
});

const SHAPES = {
  "web/web.go": `package web

import (
	"io"
	"net/http"
)

type ID = string

type Handler = http.Handler

var Default *Wrapper

type Wrapper struct {
	http.Handler
	name string
}

type ReadCloser interface {
	io.Reader
	Close() error
}

func log(prefix string, parts ...string) {}

func skip(_ int, b int) {}

func unnamed(int, string) {}

func (_ *Wrapper) Name() string { return "" }

func split() (head, _ string) {
	head = "a"
	return
}

func local() {
	type point struct{ x int }
	_ = point{}
}
`,
  "web/web_test.go": "package web\n\nfunc fake(w *Wrapper) {}\n",
};

describe("the declarations of a package", () => {
  const file = "web/web.go";

  it("binds an alias to the type it is another name for", async () => {
    const at = await project(SHAPES);
    const dir = at.path("web");
    const handler = at.key(file, "http.Handler\n\nvar", "qualified_type");

    expect(at.rows("binds", nameKey(dir, "Handler"))).toEqual([handler]);
    expect(at.comesFrom(handler)).toEqual(["net/http.Handler"]);
    expect(at.rows("writesUnstated", nameKey(dir, "ID"))).toEqual([""]);
  });

  it("states a package variable's declared type", async () => {
    const at = await project(SHAPES);

    expect(at.rows("instanceOf", nameKey(at.path("web"), "Default"))).toEqual([
      nameKey(at.path("web"), "Wrapper"),
    ]);
  });

  it("makes an embedded library type a field and a base the struct extends", async () => {
    const at = await project(SHAPES);
    const wrapper = at.key(file, "Wrapper struct", "type_spec");
    const embedded = at.key(file, "http.Handler\n\tname", "qualified_type");

    expect(at.rows("extendsNamed", wrapper)).toEqual(["http.Handler"]);
    expect(at.rows("extends", wrapper)).toEqual([embedded]);
    expect(at.rows("holdsProperty", wrapper)).toContain(`Handler ${embedded}`);
  });

  it("makes an interface embedded in an interface a base", async () => {
    const at = await project(SHAPES);
    const readCloser = at.key(file, "ReadCloser interface", "type_spec");

    expect(at.rows("extendsNamed", readCloser)).toEqual(["io.Reader"]);
  });

  it("numbers the parameters a caller passes by position, past a blank or an unnamed one", async () => {
    const at = await project(SHAPES);
    const log = at.key(file, "func log", "function_declaration");
    const skip = at.key(file, "func skip", "function_declaration");

    expect(at.rows("paramOf", log)).toEqual([`0 ${nameKey(log, "prefix")}`]);
    expect(at.rows("paramNamed", log)).toContain(
      `parts ${nameKey(log, "parts")}`,
    );
    expect(at.rows("paramOf", skip)).toEqual([`1 ${nameKey(skip, "b")}`]);
    expect(
      at.rows("paramOf", at.key(file, "func unnamed", "function_declaration")),
    ).toEqual([]);
  });

  it("states no receiver for a blank one", async () => {
    const at = await project(SHAPES);
    const name = at.key(file, "func (_ *Wrapper)", "method_declaration");

    expect(at.rows("selfReceiver", name)).toEqual([]);
  });

  it("starts a named result at its zero value", async () => {
    const at = await project(SHAPES);
    const split = at.key(file, "func split", "function_declaration");

    expect(at.rows("writesUnstated", nameKey(split, "head"))).toEqual([""]);
    expect(at.rows("mayHold", nameKey(split, "head"))).toEqual([
      at.key(file, '"a"', "interpreted_string_literal"),
    ]);
  });

  it("marks a test function that takes arguments", async () => {
    const at = await project(SHAPES);
    const fake = at.key("web/web_test.go", "func fake", "function_declaration");

    expect(at.rows("functionInTests", fake)).toEqual([""]);
    expect(
      at.rows(
        "functionInTests",
        at.key(file, "func log", "function_declaration"),
      ),
    ).toEqual([]);
  });

  it("binds a type a function declares to its spec", async () => {
    const at = await project(SHAPES);
    const local = at.key(file, "func local", "function_declaration");

    expect(at.rows("binds", nameKey(local, "point"))).toEqual([
      at.key(file, "point struct", "type_spec"),
    ]);
  });

  it("reads past a comment in a type group and in a result list", async () => {
    const at = await project({
      "web/notes.go": `package web

type (
	// Kind says what a note is.
	Kind string
)

func pair() (left Kind, /* the label */ right string) {
	return "", ""
}
`,
    });
    const notes = "web/notes.go";
    const pair = at.key(notes, "func pair", "function_declaration");
    const results = at.key(notes, "(left Kind", "parameter_list");

    expect(at.rows("binds", nameKey(at.path("web"), "Kind"))).toEqual([
      at.key(notes, "Kind string", "type_spec"),
    ]);
    expect(at.rows("holdsProperty", results)).toEqual([
      `0 ${nameKey(pair, "left")}`,
      `1 ${nameKey(pair, "right")}`,
    ]);
  });
});

const STORE = {
  "store/store.go": `package store

type Repo interface {
	Find(id int, /* the key */ name string) error
	Log(string, ...any)
	Close()
}

type Store struct{}

func (s *Store) Find(a, // first
	b string) error {
	return nil
}

func (Store) Log(format string, args ...any) {}

func helper(a, b int) {}
`,
  "store/store_test.go": `package store

type fakeRepo struct{}

func (fakeRepo) Close() {}
`,
  "store/mocks/repo.go": `package mocks

type Repo struct{}
`,
  "store/storetest/repo.go": `package storetest

type Repo struct{}
`,
  "internal/testlib/repo.go": `package testlib

type Repo struct{}
`,
  "store/cache.go": `package store

import (
	"io"
	"os"
	locks "sync"

	"github.com/acme/rest"
)

type Cache struct {
	*locks.RWMutex
	rest.Repository
	locks.WaitGroup
	os.ProcAttr
	*os.Root
}

type Source interface {
	io.Closer
	Next() bool
}
`,
};

describe("what tells which interfaces a type implements", () => {
  const file = "store/store.go";

  it("marks an interface type", async () => {
    const at = await project(STORE);

    expect(
      at.rows("interfaceType", at.key(file, "Repo interface", "type_spec")),
    ).toEqual([""]);
    expect(
      at.rows("interfaceType", at.key(file, "Store struct", "type_spec")),
    ).toEqual([]);
  });

  it("counts a method's parameters past comments, with a name list, an unnamed one and a variadic one", async () => {
    const at = await project(STORE);
    const count = (text: string, type: string): string[] =>
      at.rows("paramCount", at.key(file, text, type));

    expect(count("Find(id int", "method_elem")).toEqual(["2"]);
    expect(count("Log(string", "method_elem")).toEqual(["2"]);
    expect(count("Close()", "method_elem")).toEqual(["0"]);
    expect(count("func (s *Store) Find", "method_declaration")).toEqual(["2"]);
    expect(count("func (Store) Log", "method_declaration")).toEqual(["2"]);
    expect(count("func helper", "function_declaration")).toEqual([]);
  });

  it("numbers a parameter past a comment before it", async () => {
    const at = await project(STORE);
    const find = at.key(file, "func (s *Store) Find", "method_declaration");

    expect(at.rows("paramOf", find)).toEqual([
      `0 ${nameKey(find, "a")}`,
      `1 ${nameKey(find, "b")}`,
    ]);
  });

  it("marks a type in test code, a mocks folder or a test helper package, and no other", async () => {
    const at = await project(STORE);
    const marked = (relative: string, text: string): string[] =>
      at.rows("typeInTests", at.key(relative, text, "type_spec"));

    expect(marked("store/store_test.go", "fakeRepo struct")).toEqual([""]);
    expect(marked("store/mocks/repo.go", "Repo struct")).toEqual([""]);
    expect(marked("store/storetest/repo.go", "Repo struct")).toEqual([""]);
    expect(marked("internal/testlib/repo.go", "Repo struct")).toEqual([""]);
    expect(marked(file, "Store struct")).toEqual([]);
  });

  it("states the methods of a standard library base by its import, and none for another library's", async () => {
    const at = await project(STORE);
    const cache = "store/cache.go";
    const methods = (text: string): string[] =>
      at.rows("libraryMethod", at.key(cache, text, "qualified_type")).sort();

    expect(methods("locks.RWMutex")).toEqual([
      "Lock 0",
      "RLock 0",
      "RLocker 0",
      "RUnlock 0",
      "TryLock 0",
      "TryRLock 0",
      "Unlock 0",
    ]);
    expect(methods("io.Closer")).toEqual(["Close 0"]);
    expect(methods("rest.Repository")).toEqual([]);
    expect(
      at.rows("extends", at.key(cache, "Cache struct", "type_spec")),
    ).toContain(at.key(cache, "locks.RWMutex", "qualified_type"));
  });

  it("states a standard library base as the module's go line sees it, and no other library's", async () => {
    const at = await project(STORE);
    const cache = "store/cache.go";
    const known = (text: string): string[] =>
      at.rows("libraryType", at.key(cache, text, "qualified_type"));
    const methods = (text: string): string[] =>
      at.rows("libraryMethod", at.key(cache, text, "qualified_type")).sort();

    expect(methods("locks.WaitGroup")).toEqual(["Add 1", "Done 0", "Wait 0"]);
    expect(known("os.ProcAttr")).toEqual([""]);
    expect(methods("os.ProcAttr")).toEqual([]);
    expect(known("os.Root")).toEqual([]);
    expect(known("rest.Repository")).toEqual([]);
  });
});
