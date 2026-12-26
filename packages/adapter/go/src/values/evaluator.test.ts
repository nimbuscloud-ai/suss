import { afterEach, describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import {
  evaluatedProject as project,
  removeProjects,
  render,
  soundAt,
  valueAt,
} from "./__fixtures__/evaluatedProject.js";
import {
  calledDefinition,
  evaluatedValue,
  forgetEvaluations,
  forksAt,
  soundValueOf,
  stringValueOf,
  writtenNodeOf,
} from "./evaluator.js";

afterEach(removeProjects);

describe("route paths", () => {
  it("reads a prefix built by fmt.Sprintf from constants", async () => {
    const at = await project({
      "api/routes.go": `package api

import (
	"fmt"
	"net/http"
)

const base = "/api"
const version = 2

func Routes(mux *http.ServeMux) {
	prefix := fmt.Sprintf("%s/v%d", base, version)
	mux.HandleFunc(prefix+"/orders", nil)
}
`,
    });

    expect(
      valueAt(at, "api/routes.go", `prefix+"/orders"`, "binary_expression"),
    ).toBe("/api/v2/orders");
  });

  it("keeps a verb it can't write exactly as a hole named after its argument", async () => {
    const at = await project({
      "api/routes.go": `package api

import "fmt"

func use(values ...any) {}

func Path(id string, ratio float64) {
	use(fmt.Sprintf("/users/%s/%%/%.2f", id, ratio))
}
`,
    });

    expect(
      valueAt(
        at,
        "api/routes.go",
        `fmt.Sprintf("/users/%s/%%/%.2f", id, ratio)`,
        "call_expression",
      ),
    ).toBe("/users/{id}/%/{ratio}");
  });

  it("joins path elements the way path.Join does", async () => {
    const at = await project({
      "api/routes.go": `package api

import (
	"path"
	"strings"
)

func use(values ...any) {}

func Paths(id string) {
	use(path.Join("/api/", "v1", "../v2", "orders/"))
	use(path.Join("/api", id, "items"))
	use(strings.Join([]string{"", "api", "v3"}, "/"))
}
`,
    });
    const file = "api/routes.go";

    expect(
      valueAt(
        at,
        file,
        `path.Join("/api/", "v1", "../v2", "orders/")`,
        "call_expression",
      ),
    ).toBe("/api/v2/orders");
    expect(
      valueAt(at, file, `path.Join("/api", id, "items")`, "call_expression"),
    ).toBe("/api/{id}/items");
    expect(
      valueAt(
        at,
        file,
        `strings.Join([]string{"", "api", "v3"}, "/")`,
        "call_expression",
      ),
    ).toBe("/api/v3");
  });

  it("matches a library row on the import path, not on the callee's name", async () => {
    const at = await project({
      "api/routes.go": `package api

func use(values ...any) {}

type paths struct{}

func (paths) Join(elements ...string) string { return "" }

func Paths(p paths, id string) {
	use(p.Join("/a", id))
}
`,
    });

    expect(
      valueAt(at, "api/routes.go", `p.Join("/a", id)`, "call_expression"),
    ).not.toBe("/a/{id}");
  });

  it("names the hole after a field the facts don't settle without a construction", async () => {
    const at = await project({
      "api/server.go": `package api

import "net/http"

type Server struct {
	prefix string
}

func New() *Server {
	return &Server{prefix: "/v1"}
}

func (s *Server) Routes(mux *http.ServeMux) {
	mux.HandleFunc(s.prefix+"/health", nil)
}
`,
    });

    expect(
      valueAt(at, "api/server.go", `s.prefix+"/health"`, "binary_expression"),
    ).toBe("{prefix}/health");
  });
});

describe("constants", () => {
  it("counts iota on through specs that repeat the one before", async () => {
    const at = await project({
      "shop/kinds.go": `package shop

type Kind int

const (
	First Kind = iota + 1
	Second
	Third
)

func use(values ...any) {}

func Read() {
	use(Third, Second)
}
`,
    });

    expect(valueAt(at, "shop/kinds.go", "Third, Second", "identifier")).toBe(
      "3",
    );
    expect(valueAt(at, "shop/kinds.go", "Second)", "identifier")).toBe("2");
  });

  it("runs the function a package variable is set to with the arguments of that call", async () => {
    const at = await project({
      "shop/paths.go": `package shop

func join(name string) string { return "/api/" + name }

func outer(name string) string { return join(name) }

var First = join("a")
var Second = join("b")
var Third = outer("c")
var Fourth = outer("d")
`,
      "shop/read.go": `package shop

func use(values ...any) {}

func Read() {
	use(First, Second, Third, Fourth)
}
`,
    });

    expect(
      ["First,", "Second,", "Third,", "Fourth)"].map((text) =>
        valueAt(at, "shop/read.go", text, "identifier"),
      ),
    ).toEqual(["/api/a", "/api/b", "/api/c", "/api/d"]);
  });

  it("gives a constant both values when build constraints pick between two files", async () => {
    const at = await project({
      "shop/mode_linux.go": `//go:build linux

package shop

const Mode = "linux"
`,
      "shop/mode_other.go": `//go:build !linux

package shop

const Mode = "other"
`,
      "shop/read.go": `package shop

func use(values ...any) {}

func Read() {
	use(Mode)
}
`,
    });

    expect(valueAt(at, "shop/read.go", "Mode)", "identifier")).toBe(
      "(linux|other)",
    );
  });

  it("doesn't let a test caller give production code a value", async () => {
    const at = await project({
      "shop/flow.go": `package shop

func use(values ...any) {}

func single(code string) { use(code) }

func callsSingle() { single("only") }
`,
      "shop/flow_test.go": `package shop

func testCaller() { single("fromTest") }
`,
    });

    expect(valueAt(at, "shop/flow.go", "code) }", "identifier")).toBe("only");
  });

  it("reads net/http's status names as their numbers", async () => {
    const at = await project({
      "api/errors.go": `package api

import (
	"net/http"
	"strconv"
)

func use(values ...any) {}

func Fail(w http.ResponseWriter) {
	w.WriteHeader(http.StatusTeapot)
	use(strconv.Itoa(http.StatusNotFound), http.StatusText)
}
`,
    });
    const file = "api/errors.go";

    expect(valueAt(at, file, "http.StatusTeapot", "selector_expression")).toBe(
      "418",
    );
    expect(valueAt(at, file, "http.StatusText", "selector_expression")).toBe(
      "{StatusText}",
    );
    expect(
      valueAt(at, file, "strconv.Itoa(http.StatusNotFound)", "call_expression"),
    ).toBe("404");
  });

  it("reads a status name off the package, and off a parameter with the package's name in that body alone", async () => {
    const at = await project({
      "api/client.go": `package api

import "net/http"

type settings struct{ StatusOK string }

func use(values ...any) {}

func Send(http *http.Client) { use(http.StatusOK) }

func Local() {
	http := settings{StatusOK: "fine"}
	use(http.StatusOK, 1)
}

func Reply() { use(http.StatusOK, 2) }
`,
    });
    const file = "api/client.go";
    const read = (text: string): string =>
      valueAt(at, file, text, "selector_expression");

    expect(read("http.StatusOK)")).not.toBe("200");
    expect(read("http.StatusOK, 1")).toBe("fine");
    expect(read("http.StatusOK, 2")).toBe("200");
  });
});

describe("assignments", () => {
  it("gives each name of a multi-assignment the result at its position", async () => {
    const at = await project({
      "shop/pair.go": `package shop

func use(values ...any) {}

func pair() (string, int) { return "p", 2 }

func Read() {
	a, b := pair()
	use(a, b)
}
`,
    });

    expect(valueAt(at, "shop/pair.go", "a, b)", "identifier")).toBe("p");
    expect(valueAt(at, "shop/pair.go", "b)", "identifier")).toBe("2");
  });

  it("reads url.JoinPath's URL and its nil error", async () => {
    const at = await project({
      "client/url.go": `package client

import "net/url"

func use(values ...any) {}

func Endpoint() {
	u, err := url.JoinPath("https://api.example.test/v1/", "orders", "list")
	failed := err != nil
	use(u, failed)
}
`,
    });
    const file = "client/url.go";

    expect(valueAt(at, file, "u, failed", "identifier")).toBe(
      "https://api.example.test/v1/orders/list",
    );
    expect(valueAt(at, file, "failed)", "identifier")).toBe("false");
  });

  it("swaps two names through values read before either is written", async () => {
    const at = await project({
      "shop/swap.go": `package shop

func use(values ...any) {}

func Swap() {
	x, y := "a", "b"
	x, y = y, x
	use(x, y)
}
`,
    });

    expect(valueAt(at, "shop/swap.go", "x, y)", "identifier")).toBe("b");
    expect(valueAt(at, "shop/swap.go", "y)\n}", "identifier")).toBe("a");
  });

  it("keeps a name a block declares again apart from the outer one", async () => {
    const at = await project({
      "shop/shadow.go": `package shop

func use(values ...any) {}

func get() (string, error) { return "/inner", nil }

func Shadow() {
	p := "/outer"
	if p, err := get(); err == nil {
		use(p)
	}
	use(p)
}
`,
    });
    const file = "shop/shadow.go";

    expect(valueAt(at, file, "p)\n\t}", "identifier")).toBe("/inner");
    expect(valueAt(at, file, "p)\n}", "identifier")).toBe("/outer");
  });

  it("reads a named result a bare return gives back", async () => {
    const at = await project({
      "shop/named.go": `package shop

func use(values ...any) {}

func base() (url string) {
	url = "/named"
	return
}

func Read() {
	use(base())
}
`,
    });

    expect(valueAt(at, "shop/named.go", "base()", "call_expression", 1)).toBe(
      "/named",
    );
  });
});

describe("conditions and switches", () => {
  it("settles a switch whose value is known", async () => {
    const at = await project({
      "api/status.go": `package api

func use(values ...any) {}

func Status() {
	code := 500
	mode := "bad"
	switch mode {
	case "missing":
		code = 404
	case "bad", "invalid":
		code = 400
	}
	use(code)
}
`,
    });

    expect(valueAt(at, "api/status.go", "code)", "identifier")).toBe("400");
  });

  it("joins the arms of a switch it can't settle, and takes one when asked", async () => {
    const at = await project({
      "api/status.go": `package api

func use(values ...any) {}

func Status(kind string) {
	code := 500
	switch kind {
	case "missing":
		code = 404
	case "bad", "invalid":
		code = 400
	}
	use(code)
}
`,
    });
    const node = at.node("api/status.go", "code)", "identifier");

    expect(render(evaluatedValue(node, at.db))).toBe("400|404|500");
    expect(
      render(
        evaluatedValue(
          node,
          at.db,
          undefined,
          new Map([[`kind == "missing"`, 0]]),
        ),
      ),
    ).toBe("404");
    expect(
      forksAt([node], at.db, new Map())?.forks.map((fork) => fork.key),
    ).toEqual([`kind == "missing"`]);
    expect(
      forksAt([node], at.db, new Map([[`kind == "missing"`, 1]]))?.forks.map(
        (fork) => [fork.key, fork.under],
      ),
    ).toEqual([[`kind == "bad" || kind == "invalid"`, `kind == "missing"`]]);
  });

  it("gives a case that falls through no fork to take", async () => {
    const at = await project({
      "api/status.go": `package api

func use(values ...any) {}

func Status(kind string) {
	code := 500
	switch kind {
	case "missing":
		code = 404
		fallthrough
	case "gone":
		code = 410
	}
	use(code)
}
`,
    });
    const node = at.node("api/status.go", "code)", "identifier");

    expect(forksAt([node], at.db, new Map())?.forks).toEqual([]);
    expect(render(evaluatedValue(node, at.db))).toBe("410|500");
  });

  it("reads an error from errors.New as never nil", async () => {
    const at = await project({
      "api/fail.go": `package api

import "errors"

func use(values ...any) {}

func Fail() {
	code := 200
	err := errors.New("broken")
	if err != nil {
		code = 500
	}
	use(code)
}
`,
    });

    expect(valueAt(at, "api/fail.go", "code)", "identifier")).toBe("500");
  });

  it("follows a function literal called in place", async () => {
    const at = await project({
      "api/literal.go": `package api

func use(values ...any) {}

func Read() {
	use(func() string { return "/now" }())
}
`,
    });

    expect(
      valueAt(
        at,
        "api/literal.go",
        `func() string { return "/now" }()`,
        "call_expression",
      ),
    ).toBe("/now");
  });
});

describe("a parameter its callers fill", () => {
  it("doesn't settle a test of a parameter when another caller passes a field nothing settles", async () => {
    const at = await project({
      "shop/match.go": `package shop

func use(values ...any) {}

type match struct{ boundary string }

func allows(boundary string) {
	use(boundary == "")
}

func fromMatch(m match) { allows(m.boundary) }

func open() { allows("") }
`,
    });

    expect(
      valueAt(at, "shop/match.go", `boundary == "")`, "binary_expression"),
    ).toBe("{value}");
  });

  it("doesn't settle a nil test when one caller passes nil and another a field", async () => {
    const at = await project({
      "shop/attrs.go": `package shop

func use(values ...any) {}

type command struct{}

type flags struct{ Attrs map[string]string }

func attrs(cmd command, extra map[string]string) {
	use(extra == nil)
}

func plain(cmd command) { attrs(cmd, nil) }

func withFlags(cmd command, f flags) { attrs(cmd, f.Attrs) }
`,
    });

    expect(
      valueAt(at, "shop/attrs.go", "extra == nil", "binary_expression"),
    ).toBe("{value}");
  });

  it("settles the test when every caller passes the same constant", async () => {
    const at = await project({
      "shop/match.go": `package shop

func use(values ...any) {}

const open = ""

func allows(boundary string) {
	use(boundary == "")
}

func first() { allows(open) }

func second() { allows(open) }
`,
    });

    expect(
      valueAt(at, "shop/match.go", `boundary == "")`, "binary_expression"),
    ).toBe("true");
  });
});

describe("the sound reader", () => {
  it("settles an operator over booleans by either side, which the plain one can't", async () => {
    const at = await project({
      "app/check.go": `package app

func use(values ...any) {}

func Check(open bool) {
	on, off := true, false
	use(open && off, open || on)
}
`,
    });

    const read = (text: string) =>
      [valueAt, soundAt].map((reader) =>
        reader(at, "app/check.go", text, "binary_expression"),
      );
    expect(read("open && off")).toEqual(["{open}", "false"]);
    expect(read("open || on")).toEqual(["{open}", "true"]);
  });

  it("keeps a slice settled when a callee appends to its own copy", async () => {
    const at = await project({
      "app/check.go": `package app

func use(values ...any) {}

func add(errs []string) {
	errs = append(errs, "late")
}

func Check() {
	errs := []string{}
	add(errs)
	empty := len(errs) == 0
	use(empty)
}
`,
    });

    expect(
      soundAt(at, "app/check.go", "len(errs) == 0", "binary_expression"),
    ).toBe("true");
  });

  it("doesn't settle a slice handed out by pointer", async () => {
    const at = await project({
      "app/check.go": `package app

func use(values ...any) {}

func fill(errs *[]string) {
	*errs = append(*errs, "late")
}

func Check() {
	errs := []string{}
	fill(&errs)
	empty := len(errs) == 0
	use(empty)
}
`,
    });

    expect(
      soundAt(at, "app/check.go", "len(errs) == 0", "binary_expression"),
    ).toBe("{value}");
  });

  it("doesn't settle a map passed to a call", async () => {
    const at = await project({
      "app/check.go": `package app

func use(values ...any) {}

func touch(seen map[string]bool) {
	seen["x"] = true
}

func Check() {
	seen := map[string]bool{}
	touch(seen)
	empty := len(seen) == 0
	use(empty)
}
`,
    });

    expect(
      soundAt(at, "app/check.go", "len(seen) == 0", "binary_expression"),
    ).toBe("{value}");
  });

  it("doesn't settle an error a closure assigns", async () => {
    const at = await project({
      "app/check.go": `package app

import "errors"

func use(values ...any) {}

func run(step func()) { step() }

func Check() {
	var err error
	run(func() { err = errors.New("x") })
	failed := err != nil
	use(failed)
}

func Plain() {
	var err error
	failed := err != nil
	use(failed)
}
`,
    });

    expect(
      soundAt(at, "app/check.go", "err != nil\n\tuse", "binary_expression"),
    ).toBe("{value}");
    expect(
      render(
        soundValueOf(
          at.node("app/check.go", "err != nil", "binary_expression", 1),
          at.db,
        ),
      ),
    ).toBe("false");
  });

  it("doesn't settle a slice field a callee appends to through a pointer", async () => {
    const at = await project({
      "app/check.go": `package app

func use(values ...any) {}

type batch struct{ errs []string }

func record(b *batch) { b.errs = append(b.errs, "x") }

func Check() {
	b := &batch{}
	record(b)
	empty := len(b.errs) == 0
	use(empty)
}
`,
    });

    expect(
      soundAt(at, "app/check.go", "len(b.errs) == 0", "binary_expression"),
    ).toBe("{value}");
  });
});

describe("without facts", () => {
  it("reads what one function writes from a single parsed file", async () => {
    const at = await project({
      "api/routes.go": `package api

func use(values ...any) {}

func Routes() {
	base := "/api"
	base += "/v1"
	use(base)
}
`,
    });
    const node = at.node("api/routes.go", "base)", "identifier");

    expect(render(evaluatedValue(node))).toBe("/api/v1");
    expect(stringValueOf(node)).toBe("/api/v1");
  });

  it("reads a node from a file the bound project doesn't have as though it had no facts", async () => {
    const at = await project({
      "shop/a.go": `package shop

func A() {}
`,
    });
    const other = await project({
      "shop/b.go": `package shop

func use(values ...any) {}

var base = "/b"

func helper() string { return "/x" }

func Read() {
	use(base, helper())
}
`,
    });
    const read = (text: string, type: string, nth = 0): string =>
      render(evaluatedValue(other.node("shop/b.go", text, type, nth), at.db));

    expect(read("base,", "identifier")).toBe("{base}");
    expect(read("helper()", "call_expression", 1)).toBe("{value}");
  });
});

describe("lookups through the facts", () => {
  it("finds the function a call runs and the expression a name was written as", async () => {
    const at = await project({
      "shop/flow.go": `package shop

const Base = "/base"

func use(values ...any) {}

func helper() string { return Base }

func Read() {
	use(helper(), Base)
}
`,
    });
    const file = "shop/flow.go";

    const call = at.node(file, "helper()", "call_expression", 1);
    expect(calledDefinition(call, at.db)?.type).toBe("function_declaration");
    const written = writtenNodeOf(at.node(file, "Base)", "identifier"), at.db);
    expect(written !== null && "text" in written ? written.text : null).toBe(
      `"/base"`,
    );
    forgetEvaluations(at.db);
    expect(render(evaluatedValue(call, at.db))).toBe("/base");
  });

  it("answers nothing for a database no project was bound to", async () => {
    const at = await project({
      "shop/flow.go": `package shop

func use(values ...any) {}

func helper() string { return "/x" }

func Read() {
	use(helper())
}
`,
    });
    const call = at.node("shop/flow.go", "helper()", "call_expression", 1);
    const unbound = new Database();

    forgetEvaluations(unbound);
    expect(calledDefinition(call, undefined)).toBeNull();
    expect(writtenNodeOf(call, unbound)).toBeNull();
    expect(forksAt([call], unbound, new Map())).toBeNull();
    expect(forksAt([], at.db, new Map())).toBeNull();
  });

  it("reads a field under a construction the facts don't state as a hole named after it", async () => {
    const at = await project({
      "shop/client.go": `package shop

type client struct{ base string }

func (c *client) url() string { return c.base + "/orders" }
`,
    });
    const read = at.node(
      "shop/client.go",
      `c.base + "/orders"`,
      "binary_expression",
    );

    expect(render(evaluatedValue(read, at.db, "nowhere"))).toBe(
      "{base}/orders",
    );
  });
});

describe("calls that can give back nil", () => {
  it("doesn't settle a test of a result its function returns nil for on some path", async () => {
    const at = await project({
      "shop/find.go": `package shop

func use(values ...any) {}

type store struct{ ready bool }

type item struct{}

func (s *store) find(ids []string) *item {
	if !s.ready {
		return &item{}
	}
	for _, id := range ids {
		if id == "" {
			return &item{}
		}
	}
	return nil
}

func (s *store) lookup(ids []string) *item {
	for range ids {
	}
	return s.find(ids)
}

func (s *store) make(ids []string) *item {
	for range ids {
	}
	return &item{}
}

func Read(s *store, ids []string) {
	use(s.find(ids) != nil, s.lookup(ids) != nil, s.make(ids) != nil)
}
`,
    });
    const file = "shop/find.go";

    expect(valueAt(at, file, "s.find(ids) != nil", "binary_expression")).toBe(
      "{value}",
    );
    expect(valueAt(at, file, "s.lookup(ids) != nil", "binary_expression")).toBe(
      "{value}",
    );
    expect(valueAt(at, file, "s.make(ids) != nil", "binary_expression")).toBe(
      "true",
    );
  });

  it("takes a chain of calls deeper than four to give nil somewhere", async () => {
    const at = await project({
      "shop/chain.go": `package shop

func use(values ...any) {}

type store struct{}

type item struct{}

func (s *store) c1(ids []string) *item {
	for range ids {
	}
	return s.c2(ids)
}

func (s *store) c2(ids []string) *item {
	for range ids {
	}
	return s.c3(ids)
}

func (s *store) c3(ids []string) *item {
	for range ids {
	}
	return s.c4(ids)
}

func (s *store) c4(ids []string) *item {
	for range ids {
	}
	return s.c5(ids)
}

func (s *store) c5(ids []string) *item {
	for range ids {
	}
	return &item{}
}

func Read(s *store, ids []string) {
	use(s.c1(ids) != nil, s.c4(ids) != nil)
}
`,
    });
    const file = "shop/chain.go";

    expect(valueAt(at, file, "s.c1(ids) != nil", "binary_expression")).toBe(
      "{value}",
    );
    expect(valueAt(at, file, "s.c4(ids) != nil", "binary_expression")).toBe(
      "true",
    );
  });
});

describe("kinds of value", () => {
  it("gives back a slice, a slice of unknown length and a struct", async () => {
    const at = await project({
      "shop/kinds.go": `package shop

func use(values ...any) {}

type pair struct{ a string }

func Kinds(p string) {
	list := []string{"a", p}
	spread := []string{"a"}
	spread[len(p)] = "b"
	use(list, spread, pair{a: p})
}
`,
    });
    const file = "shop/kinds.go";

    expect(valueAt(at, file, "list, spread", "identifier")).toBe("[a, {p}]");
    expect(valueAt(at, file, "spread, pair", "identifier")).toBe("[(a|b)...]");
    expect(valueAt(at, file, "pair{a: p}", "composite_literal")).toBe("record");
  });
});

describe("forks", () => {
  it("keys two tests of a variable written once alike, and two err checks apart", async () => {
    const at = await project({
      "shop/forks.go": `package shop

func use(values ...any) {}

type job struct{ ready bool }

func Forks(debug bool, read func() error, j *job) {
	code := 200
	if err := read(); err != nil {
		code = 500
	}
	if err := read(); err != nil {
		code = 502
	}
	if debug {
		code = 418
	}
	if !debug {
		code = 419
	}
	if j.ready {
		code = 420
	}
	use(code)
}
`,
    });
    const node = at.node("shop/forks.go", "code)", "identifier");
    const forks = forksAt([node], at.db, new Map())?.forks ?? [];
    const keys = forks.map((fork) => fork.key);

    expect(keys).toHaveLength(4);
    expect(new Set(keys).size).toBe(4);
    expect(keys).toContain("debug");
    expect(keys.filter((key) => key.startsWith("err"))).toHaveLength(2);
    expect(keys.find((key) => key.startsWith("j.ready@"))).toBeDefined();
    expect(
      render(evaluatedValue(node, at.db, undefined, new Map([["debug", 1]]))),
    ).toBe("419|420");
  });

  it("keys a test of a variable from the function around a closure by where it is", async () => {
    const at = await project({
      "shop/closure.go": `package shop

func use(values ...any) {}

func Outer(debug bool) {
	flag := debug
	run := func() {
		code := 200
		if flag {
			code = 418
		}
		use(code)
	}
	run()
}
`,
    });
    const node = at.node("shop/closure.go", "code)", "identifier");
    const keys = forksAt([node], at.db, new Map())?.forks.map(
      (fork) => fork.key,
    );

    expect(keys).toHaveLength(1);
    expect(keys?.[0]?.startsWith("flag@")).toBe(true);
  });

  it("takes the arm a later case test of the same value was given", async () => {
    const at = await project({
      "shop/cases.go": `package shop

func use(values ...any) {}

func Cases(kind string) {
	code := 200
	switch kind {
	case "a":
		code = 400
	}
	switch kind {
	case "a":
		code = 401
	default:
		code = 402
	}
	use(code)
}
`,
    });
    const node = at.node("shop/cases.go", "code)", "identifier");

    expect(
      forksAt([node], at.db, new Map())?.forks.map((fork) => fork.key),
    ).toEqual([`kind == "a"`]);
    expect(
      render(
        evaluatedValue(node, at.db, undefined, new Map([[`kind == "a"`, 1]])),
      ),
    ).toBe("402");
  });

  it("evaluates net/http Method* constants to their HTTP verb strings", async () => {
    const at = await project({
      "api/methods.go": `package api

import "net/http"

func use(values ...any) {}

func Verbs() {
	use(http.MethodGet, http.MethodPost, http.MethodPatch, http.MethodDelete)
}
`,
    });
    const verbs = ["Get", "Post", "Patch", "Delete"].map((name) =>
      valueAt(
        at,
        "api/methods.go",
        `http.Method${name}`,
        "selector_expression",
      ),
    );

    expect(verbs).toEqual(["GET", "POST", "PATCH", "DELETE"]);
  });
});
