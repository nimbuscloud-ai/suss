import { afterEach, describe, expect, it } from "vitest";

import { goFixture } from "../__fixtures__/goProject.js";
import { parseGo } from "../parser.js";
import { assumedPackageName } from "./modules.js";
import { nameKey, readName } from "./names.js";

import type { GoFixture } from "../__fixtures__/goProject.js";

const GO_MOD = `module example.com/app

go 1.22

require (
	github.com/go-chi/chi/v5 v5.0.12
	gopkg.in/yaml.v3 v3.0.1
)
`;

let fixture: GoFixture | null = null;

afterEach(() => {
  fixture?.remove();
  fixture = null;
});

async function project(
  files: Record<string, string>,
  parse?: (source: string) => ReturnType<typeof parseGo>,
): Promise<GoFixture> {
  fixture = await goFixture({ "go.mod": GO_MOD, ...files }, parse);
  return fixture;
}

describe("reading the files", () => {
  it("lists a file whose parse throws as unread, and reads the rest", async () => {
    const at = await project(
      {
        "app/broken.go": "package app\n\n// BREAK\n",
        "app/app.go": "package app\n\nfunc Run() {}\n",
        "cmd/main.go":
          'package main\n\nimport "example.com/app/app"\n\nfunc main() { app.Run() }\n',
      },
      (source) =>
        source.includes("BREAK")
          ? Promise.reject(new Error("the parser ran out of memory"))
          : parseGo(source),
    );
    const run = at.key("app/app.go", "func Run", "function_declaration");

    expect(at.read.unread).toEqual([
      {
        path: at.path("app/broken.go"),
        reason: "the parser ran out of memory",
      },
    ]);
    expect(
      at.resolvesTo(at.key("cmd/main.go", "app.Run", "selector_expression")),
    ).toEqual([run]);
  });

  it("marks a package called after a standard library package with test after it as a test helper", async () => {
    const at = await project({
      "db/sqltest/db.go": "package sqltest\n",
      "conf/configtest/conf.go": "package configtest\n",
      "conf/conf.go": "package conf\n",
    });
    const mock = (relative: string): string | null | undefined =>
      at.read.files.find((file) => file.path === at.path(relative))?.mock;

    expect(mock("db/sqltest/db.go")).toBe("testHelper");
    expect(mock("conf/configtest/conf.go")).toBeNull();
  });

  it("lists a file with no package clause as unread", async () => {
    const at = await project({
      "app/empty.go": "// nothing here\n",
      "app/app.go": "package app\n",
    });

    expect(at.read.unread).toEqual([
      {
        path: at.path("app/empty.go"),
        reason: "the file has no package clause",
      },
    ]);
  });
});

describe("the packages in a folder", () => {
  it("keys the folder's main package on the folder and any other on its name too", async () => {
    const at = await project({
      "shop/a.go": "package shop\n",
      "shop/b.go": "package shop\n",
      "shop/gen.go": "//go:build ignore\n\npackage main\n",
      "shop/shop_test.go": "package shop_test\n",
    });
    const dir = at.path("shop");

    expect(at.facts.scopes.map((scope) => scope.key).sort()).toEqual(
      [dir, `${dir}@main`, `${dir}@shop_test`].sort(),
    );
  });

  it("prefers the folder's own name when two packages have as many production files", async () => {
    const at = await project({
      "tool/a.go": "package other\n",
      "tool/b.go": "package tool\n",
    });

    expect(at.names("tool/b.go").package.key).toBe(at.path("tool"));
  });

  it("takes the first name in alphabetical order when nothing else decides", async () => {
    const at = await project({
      "tool/a.go": "package beta\n",
      "tool/b.go": "package alpha\n",
    });

    expect(at.names("tool/b.go").package.key).toBe(at.path("tool"));
    expect(at.names("tool/a.go").package.key).toBe(`${at.path("tool")}@beta`);
  });
});

describe("an import", () => {
  it("binds the name goimports assumes when suss has not read the package", () => {
    expect(assumedPackageName("github.com/go-chi/chi/v5")).toBe("chi");
    expect(assumedPackageName("gopkg.in/yaml.v3")).toBe("yaml");
    expect(assumedPackageName("github.com/mattn/go-sqlite3")).toBe("sqlite3");
    expect(assumedPackageName("net/http")).toBe("http");
    expect(assumedPackageName("example.com/v2")).toBe("example");
  });

  it("makes `pkg.Name` come from the import path, for a package outside the run", async () => {
    const at = await project({
      "web/router.go": `package web

import (
	"github.com/go-chi/chi/v5"
	yml "gopkg.in/yaml.v3"
)

func build() {
	chi.NewRouter()
	yml.Marshal(nil)
}
`,
    });

    expect(
      at.comesFrom(
        at.key("web/router.go", "chi.NewRouter", "selector_expression"),
      ),
    ).toEqual(["github.com/go-chi/chi/v5.NewRouter"]);
    expect(
      at.comesFrom(
        at.key("web/router.go", "yml.Marshal", "selector_expression"),
      ),
    ).toEqual(["gopkg.in/yaml.v3.Marshal"]);
  });

  it("binds a local package's own clause name, and reaches its declaration", async () => {
    const at = await project({
      "internal/db/open.go": "package database\n\nfunc Open() {}\n",
      "cmd/main.go": `package main

import "example.com/app/internal/db"

func main() { database.Open() }
`,
    });
    const open = at.key(
      "internal/db/open.go",
      "func Open",
      "function_declaration",
    );
    const selector = at.key(
      "cmd/main.go",
      "database.Open",
      "selector_expression",
    );

    expect(at.resolvesTo(selector)).toEqual([open]);
    expect(at.comesFrom(selector)).toContain(
      "example.com/app/internal/db.Open",
    );
  });

  it("finds a method through a parameter whose type another package declares", async () => {
    const at = await project({
      "store/store.go":
        "package store\n\ntype Store struct{}\n\nfunc (s *Store) Get() int { return 1 }\n",
      "web/web.go": `package web

import "example.com/app/store"

func page(s *store.Store) int { return s.Get() }
`,
    });
    const get = at.key(
      "store/store.go",
      "func (s *Store) Get",
      "method_declaration",
    );

    expect(
      at.resolvesTo(at.key("web/web.go", "s.Get", "selector_expression")),
    ).toEqual([get]);
  });

  it("passes an argument into the parameter of another package's function", async () => {
    const at = await project({
      "jobs/jobs.go": "package jobs\n\nfunc Run(work func()) { work() }\n",
      "cmd/main.go": `package main

import background "example.com/app/jobs"

func main() { background.Run(sync) }

func sync() {}
`,
    });
    const run = at.key("jobs/jobs.go", "func Run", "function_declaration");
    const sync = at.key("cmd/main.go", "func sync", "function_declaration");

    expect(at.resolvesTo(nameKey(run, "work"))).toEqual([sync]);
  });

  it("states a blank import as imported and binds nothing", async () => {
    const at = await project({
      "app/app.go": 'package app\n\nimport _ "github.com/lib/pq"\n',
    });
    const names = at.names("app/app.go");

    expect(at.rows("importsModule", at.path("app/app.go"))).toEqual([
      "github.com/lib/pq",
    ]);
    expect([...names.imports.keys()]).toEqual([]);
  });

  it("brings a dot import's exported names into the file", async () => {
    const at = await project({
      "util/util.go": "package util\n\nfunc Clamp() {}\n\nfunc hidden() {}\n",
      "app/app.go": `package app

import . "example.com/app/util"

func run() {
	Clamp()
	hidden()
}
`,
    });
    const clamp = at.key("util/util.go", "func Clamp", "function_declaration");
    const names = at.names("app/app.go");
    const read = readName(
      names,
      at.node("app/app.go", "Clamp()", "identifier"),
    );

    expect(read.kind).toBe("dotImport");
    expect(at.resolvesTo(nameKey(at.path("app/app.go"), "Clamp"))).toEqual([
      clamp,
    ]);
    expect(at.comesFrom(nameKey(at.path("app/app.go"), "Clamp"))).toContain(
      "example.com/app/util.Clamp",
    );
    expect(
      readName(names, at.node("app/app.go", "hidden()", "identifier")).kind,
    ).toBe("undeclared");
  });

  it("does not guess between two dot imports outside the run", async () => {
    const at = await project({
      "app/app_test.go": `package app

import (
	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
)

func check() { Expect() }
`,
    });
    const names = at.names("app/app_test.go");

    expect(
      readName(names, at.node("app/app_test.go", "Expect()", "identifier"))
        .kind,
    ).toBe("undeclared");
  });

  it("guesses a name comes from the one dot import outside the run", async () => {
    const at = await project({
      "app/app_test.go": `package app

import . "github.com/onsi/gomega"

func check() { Expect() }
`,
    });

    expect(at.comesFrom(nameKey(at.path("app/app_test.go"), "Expect"))).toEqual(
      ["github.com/onsi/gomega.Expect"],
    );
  });

  it("does not let production code import a package that is all test code", async () => {
    const at = await project({
      "testing/fake.go": "package testing\n\nfunc Fake() {}\n",
      "app/app.go": `package app

import "example.com/app/testing"

func run() { testing.Fake() }
`,
      "app/dot.go": 'package app\n\nimport . "example.com/app/testing"\n',
    });

    expect(at.names("app/app.go").imports.get("testing")?.scope).toBeNull();
    expect(at.names("app/dot.go").dotImports[0]?.exported).toEqual(new Set());
    expect(
      at.resolvesTo(
        at.key("app/app.go", "testing.Fake", "selector_expression"),
      ),
    ).toEqual([]);
  });
});
